// Mask and path tools in the 컴포지션 panel, as in After Effects:
//  - the masks of selected layers are drawn in their colours; their points and handles can be
//    dragged with the 선택 도구 (Shift: add to the point selection, Delete: remove points)
//  - 사각형 / 타원 도구 with a (non-shape) layer selected draws a mask instead of a shape layer
//  - 펜 도구 (G): click to add points, drag for curves, click the first point to close; on a
//    selected layer it draws a mask, otherwise (or on a shape layer) a shape path. On an existing
//    mask path it adds a point; Alt+click a point to switch it between corner and smooth.
//  - 레이어 ▸ 마스크 menu, Ctrl+Shift+N (새 마스크), Ctrl+Shift+I (반전), M / MM / F

import { h, uid } from '../../util.js';
import { toast, openModal, formRow } from '../../ui/common.js';
import { M } from '../core.js';
import { C } from '../commands.js';
import * as K from '../keys.js';
import { layerMatrix } from '../eval.js';
import { layerContentBounds } from '../render.js';
import { layerActiveAt, layerTime } from '../model.js';
import { getProp } from '../props.js';
import { newShapeItem, groupTransform, hexToColor } from '../shapes.js';
import { newMask, addMask, removeMask, MASK_MODES, bindMasks, pathValueEditor } from '../masks.js';
import { STRIDE, vertexCount, vertex, rectPath, ellipsePath, tracePath, nearestSegment, splitSegment, toggleSmooth, pathBounds } from '../pathgeom.js';
import { viewerHooks } from './viewer.js';
import { shortcutHooks } from './shortcuts.js';
import { TOOLS } from './toolbar.js';
import { valueHooks } from './values.js';
import { mod } from './keynames.js';

bindMasks(M);
valueHooks.path = pathValueEditor;
if (!TOOLS.some((t) => t[0] === 'pen')) {
  const at = TOOLS.findIndex((t) => t[0] === 'text');
  TOOLS.splice(at < 0 ? TOOLS.length : at, 0, ['pen', 'pen', '펜 도구', 'G']);
}

const screenOf = (c, l, t) => viewerHooks.layerMatrix?.(c, l, t) || layerMatrix(c, l, t);
const request = () => M.viewer?.api.request(false);
const maskPath = (m) => `masks.${m.id}.path`;

/** Selected mask points: { layer, mask, verts: Set } (one mask at a time, like After Effects). */
let pointSel = null;
/** The path the 펜 도구 is drawing: { layerId, path (prop path), owner (mask or shape item) }. */
let pen = null;
let pointer = null;
let rubber = null; // rectangle / ellipse mask being dragged { a, b, kind }

const editable = (l) => l && !l.locked && l.type !== 'camera' && l.type !== 'null';

// ---------------------------------------------------------------- drawing

function drawPath(g, p, closed, m) {
  g.beginPath();
  tracePath(g, p, closed, m);
  g.stroke();
}

viewerHooks.overlay.push((g, { comp, viewMatrix, time }) => {
  if (M.ui.playing) return;
  for (const layer of M.selectedLayers(comp)) {
    const masks = layer.props.masks || [];
    if (!masks.length) continue;
    if (!layerActiveAt(layer, time)) continue;
    const m = viewMatrix.multiply(screenOf(comp, layer, time));
    for (const mask of masks) {
      const p = K.currentValue(layer, maskPath(mask)) || [];
      g.strokeStyle = mask.color || '#e8d44d';
      g.lineWidth = 1;
      drawPath(g, p, mask.closed, m);
      const selected = pointSel?.mask === mask;
      for (let i = 0; i < vertexCount(p); i++) {
        const v = vertex(p, i);
        const q = m.transformPoint(new DOMPoint(v.x, v.y));
        const on = selected && pointSel.verts.has(i);
        if (on && (v.ix || v.iy || v.ox || v.oy)) {
          for (const [dx, dy] of [[v.ix, v.iy], [v.ox, v.oy]]) {
            const hq = m.transformPoint(new DOMPoint(v.x + dx, v.y + dy));
            g.beginPath();
            g.moveTo(q.x, q.y);
            g.lineTo(hq.x, hq.y);
            g.stroke();
            g.beginPath();
            g.arc(hq.x, hq.y, 3, 0, Math.PI * 2);
            g.fillStyle = mask.color;
            g.fill();
          }
        }
        g.fillStyle = on ? mask.color : '#1c1c1c';
        g.fillRect(q.x - 3, q.y - 3, 6, 6);
        g.strokeRect(q.x - 3, q.y - 3, 6, 6);
      }
    }
  }
  // the next segment of the pen path follows the pointer
  if (pen && pointer && M.ui.tool === 'pen') {
    const l = M.layer(pen.layerId, comp);
    const prop = l && getProp(l, pen.path);
    if (prop) {
      const p = K.currentValue(l, pen.path) || [];
      const n = vertexCount(p);
      if (n) {
        const m = viewMatrix.multiply(screenOf(comp, l, time));
        if (!pen.path.startsWith('masks.')) {
          g.fillStyle = '#4b9cf5';
          for (let i = 0; i < n; i++) {
            const q = m.transformPoint(new DOMPoint(p[i * STRIDE], p[i * STRIDE + 1]));
            g.fillRect(q.x - 3, q.y - 3, 6, 6);
          }
        }
        const v = vertex(p, n - 1);
        const a = m.transformPoint(new DOMPoint(v.x, v.y));
        const b = viewMatrix.transformPoint(new DOMPoint(pointer[0], pointer[1]));
        g.strokeStyle = '#4b9cf5';
        g.setLineDash([4, 3]);
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke();
        g.setLineDash([]);
        if (!pen.owner.closed && n > 1) {
          const f = vertex(p, 0);
          const fq = m.transformPoint(new DOMPoint(f.x, f.y));
          if (Math.hypot(fq.x - b.x, fq.y - b.y) < 9) {
            g.strokeStyle = '#fff';
            g.beginPath();
            g.arc(fq.x, fq.y, 6, 0, Math.PI * 2);
            g.stroke();
          }
        }
      }
    }
  }
  if (rubber) {
    const p = viewMatrix.transformPoint(new DOMPoint(Math.min(rubber.a[0], rubber.b[0]), Math.min(rubber.a[1], rubber.b[1])));
    const q = viewMatrix.transformPoint(new DOMPoint(Math.max(rubber.a[0], rubber.b[0]), Math.max(rubber.a[1], rubber.b[1])));
    g.strokeStyle = '#e8d44d';
    g.lineWidth = 1.5;
    g.beginPath();
    if (rubber.kind === 'ellipse') g.ellipse((p.x + q.x) / 2, (p.y + q.y) / 2, Math.abs(q.x - p.x) / 2, Math.abs(q.y - p.y) / 2, 0, 0, Math.PI * 2);
    else g.rect(p.x, p.y, q.x - p.x, q.y - p.y);
    g.stroke();
  }
});

// ---------------------------------------------------------------- pointer

function follow(move, up) {
  const mv = (ev) => move(ev);
  const fin = (ev) => {
    window.removeEventListener('pointermove', mv);
    window.removeEventListener('pointerup', fin);
    window.removeEventListener('pointercancel', fin);
    up?.(ev);
  };
  window.addEventListener('pointermove', mv);
  window.addEventListener('pointerup', fin);
  window.addEventListener('pointercancel', fin);
}

/** A mask point or handle of a selected layer near a stage point: { layer, mask, i, part }. */
function maskHit(comp, view, sx, sy) {
  const t = M.time();
  const vm = view.viewMatrix();
  for (const layer of M.selectedLayers(comp)) {
    if (layer.locked || !layer.props.masks?.length || !layerActiveAt(layer, t)) continue;
    const m = vm.multiply(screenOf(comp, layer, t));
    for (const mask of layer.props.masks) {
      const p = K.currentValue(layer, maskPath(mask)) || [];
      for (let i = 0; i < vertexCount(p); i++) {
        const v = vertex(p, i);
        if (pointSel?.mask === mask && pointSel.verts.has(i)) {
          for (const [part, dx, dy] of [['in', v.ix, v.iy], ['out', v.ox, v.oy]]) {
            if (!dx && !dy) continue;
            const q = m.transformPoint(new DOMPoint(v.x + dx, v.y + dy));
            if (Math.hypot(q.x - sx, q.y - sy) <= 6) return { layer, mask, i, part, m };
          }
        }
        const q = m.transformPoint(new DOMPoint(v.x, v.y));
        if (Math.hypot(q.x - sx, q.y - sy) <= 6) return { layer, mask, i, part: 'pt', m };
      }
    }
  }
  return null;
}

const stageXY = (view, at) => {
  const q = view.viewMatrix().transformPoint(new DOMPoint(at[0], at[1]));
  return [q.x, q.y];
};

/** Drag mask points (or one handle) of the hit; Shift adds points to the selection. */
function dragPoints(e, view, hit) {
  const { layer, mask, i, part } = hit;
  if (part === 'pt') {
    if (pointSel?.mask !== mask) pointSel = { layer, mask, verts: new Set() };
    if (e.shiftKey) {
      if (pointSel.verts.has(i)) pointSel.verts.delete(i);
      else pointSel.verts.add(i);
    } else if (!pointSel.verts.has(i)) pointSel.verts = new Set([i]);
  }
  request();
  const comp = M.comp();
  const inv = screenOf(comp, layer, M.time()).inverse();
  const toLayer = (ev) => {
    const r = M.viewer.querySelector('.mo-stage').getBoundingClientRect();
    const c = view.toComp(ev.clientX - r.left, ev.clientY - r.top);
    const q = inv.transformPoint(new DOMPoint(c[0], c[1]));
    return [q.x, q.y];
  };
  const p0 = toLayer(e);
  const start = (K.currentValue(layer, maskPath(mask)) || []).slice();
  let txn = null;
  follow((ev) => {
    const p = toLayer(ev);
    const dx = p[0] - p0[0];
    const dy = p[1] - p0[1];
    if (!txn) {
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      txn = M.begin(part === 'pt' ? '마스크 점 이동' : '마스크 핸들');
    }
    const out = start.slice();
    if (part === 'pt') {
      for (const j of pointSel.verts) {
        out[j * STRIDE] += dx;
        out[j * STRIDE + 1] += dy;
      }
    } else {
      const o = i * STRIDE;
      const k = part === 'in' ? 2 : 4;
      const other = part === 'in' ? 4 : 2;
      out[o + k] = start[o + k] + dx;
      out[o + k + 1] = start[o + k + 1] + dy;
      if (!ev.altKey) {
        // keep the point smooth: the other handle turns with this one (its length stays)
        const len = Math.hypot(start[o + other], start[o + other + 1]);
        const hl = Math.hypot(out[o + k], out[o + k + 1]) || 1;
        out[o + other] = (-out[o + k] / hl) * len;
        out[o + other + 1] = (-out[o + k + 1] / hl) * len;
      }
    }
    K.setValue(layer, maskPath(mask), out);
    M.changed('mask');
  }, () => txn?.end());
}

/** 사각형 / 타원 도구 with a layer selected: a mask in the layer's own space. */
function maskShapeDrag(e, view, at, layer) {
  rubber = { a: at, b: at, kind: M.ui.shapeKind };
  const r = M.viewer.querySelector('.mo-stage').getBoundingClientRect();
  follow((ev) => {
    let b = view.toComp(ev.clientX - r.left, ev.clientY - r.top);
    if (ev.shiftKey) {
      const s = Math.max(Math.abs(b[0] - at[0]), Math.abs(b[1] - at[1]));
      b = [at[0] + Math.sign(b[0] - at[0] || 1) * s, at[1] + Math.sign(b[1] - at[1] || 1) * s];
    }
    rubber.b = b;
    request();
  }, () => {
    const { a, b, kind } = rubber;
    rubber = null;
    request();
    const comp = M.comp();
    const inv = screenOf(comp, layer, M.time()).inverse();
    const pa = inv.transformPoint(new DOMPoint(a[0], a[1]));
    const pb = inv.transformPoint(new DOMPoint(b[0], b[1]));
    const x = Math.min(pa.x, pb.x);
    const y = Math.min(pa.y, pb.y);
    const w = Math.abs(pb.x - pa.x);
    const hh = Math.abs(pb.y - pa.y);
    if (w < 2 || hh < 2) return;
    const path = kind === 'ellipse' ? ellipsePath(x + w / 2, y + hh / 2, w / 2, hh / 2) : rectPath(x, y, w, hh);
    let mask;
    M.edit('새 마스크', () => { mask = addMask(layer, newMask(layer, path)); });
    showMasks(layer, false);
    pointSel = { layer, mask, verts: new Set() };
  });
}

// ---------------------------------------------------------------- 펜 도구

function endPen() {
  if (!pen) return;
  pen = null;
  request();
}

/** Start a path for the pen: a mask on `layer`, or a shape path (new shape layer when needed). */
function startPen(layer) {
  if (layer && layer.type !== 'shape') {
    let mask;
    M.edit('새 마스크', () => { mask = addMask(layer, newMask(layer, [], { closed: false })); });
    showMasks(layer, false);
    pen = { layerId: layer.id, path: maskPath(mask), owner: mask };
    pointSel = { layer, mask, verts: new Set() };
    return true;
  }
  const target = layer || C.newShape();
  if (!target) return false;
  let path;
  let item;
  M.edit('펜 패스', () => {
    const fill = M.ui.shapeFill ? hexToColor(M.ui.shapeFill) : null;
    const strokeW = M.ui.shapeStrokeWidth > 0 ? M.ui.shapeStrokeWidth : fill ? 0 : 4;
    item = newShapeItem('path', [], { path: [], closed: false });
    const g = { id: uid('shp'), type: 'group', name: `모양 ${(target.props.contents || []).filter((x) => x.type === 'group').length + 1}`, enabled: true, contents: [item], transform: groupTransform() };
    if (strokeW > 0) g.contents.push(newShapeItem('stroke', [], { color: hexToColor(M.ui.shapeStroke || '#ffffff'), width: strokeW }));
    if (fill) g.contents.push(newShapeItem('fill', [], { color: fill }));
    target.props.contents ||= [];
    target.props.contents.unshift(g);
    path = `contents.${g.id}.contents.${item.id}.path`;
  });
  pen = { layerId: target.id, path, owner: item };
  return true;
}

function penDown(e, view, at) {
  const comp = M.comp();
  if (e.button !== 0) return;
  let layer = pen && M.layer(pen.layerId, comp);
  if (pen && (!layer || !getProp(layer, pen.path))) endPen();
  const [sx, sy] = stageXY(view, at);
  if (!pen) {
    const sel = M.selectedLayers(comp).filter(editable);
    layer = sel.length === 1 ? sel[0] : null;
    if (M.selectedLayers(comp).length && !layer) {
      toast('레이어를 하나만 선택하거나 선택을 해제하세요');
      return;
    }
    // on an existing mask: Alt+click converts a point, a click on the path adds one
    if (layer?.props.masks?.length) {
      const hit = maskHit(comp, view, sx, sy);
      if (hit && hit.part === 'pt' && e.altKey) {
        M.edit('정점 변환', () => K.setValue(hit.layer, maskPath(hit.mask), toggleSmooth(K.currentValue(hit.layer, maskPath(hit.mask)), hit.i, hit.mask.closed)));
        return;
      }
      if (hit) {
        dragPoints(e, view, hit);
        return;
      }
      const m = view.viewMatrix().multiply(screenOf(comp, layer, M.time()));
      for (const mask of layer.props.masks) {
        const p = K.currentValue(layer, maskPath(mask)) || [];
        const near = vertexCount(p) > 1 && nearestSegment(p, mask.closed, [sx, sy], m);
        if (near && near.dist < 6) {
          addPointEverywhere(layer, mask, near.seg, near.u);
          return;
        }
      }
    }
    if (!startPen(layer)) return;
    layer = M.layer(pen.layerId, comp);
  }
  const m = view.viewMatrix().multiply(screenOf(comp, layer, M.time()));
  const p = K.currentValue(layer, pen.path) || [];
  const n = vertexCount(p);
  // click on the first point closes the path
  if (n > 1) {
    const f = m.transformPoint(new DOMPoint(p[0], p[1]));
    if (Math.hypot(f.x - sx, f.y - sy) < 9) {
      M.edit('패스 닫기', () => { pen.owner.closed = true; });
      endPen();
      return;
    }
  }
  const inv = screenOf(comp, layer, M.time()).inverse();
  const q = inv.transformPoint(new DOMPoint(at[0], at[1]));
  const txn = M.begin('정점 추가');
  K.setValue(layer, pen.path, [...p, q.x, q.y, 0, 0, 0, 0]);
  M.changed('pen');
  const r = M.viewer.querySelector('.mo-stage').getBoundingClientRect();
  follow((ev) => {
    // dragging pulls out the new point's handles (a smooth curve)
    const c = view.toComp(ev.clientX - r.left, ev.clientY - r.top);
    const d = inv.transformPoint(new DOMPoint(c[0], c[1]));
    const dx = d.x - q.x;
    const dy = d.y - q.y;
    if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
    K.setValue(layer, pen.path, [...p, q.x, q.y, -dx, -dy, dx, dy]);
    M.changed('pen');
  }, () => txn.end());
}

/** Insert a point into a mask path at segment / u, in every keyframe so the shape keeps animating. */
function addPointEverywhere(layer, mask, seg, u) {
  M.edit('정점 추가', () => {
    const prop = mask.path;
    if (prop.keys?.length) for (const k of prop.keys) k.v = splitSegment(k.v, seg, u);
    else prop.value = splitSegment(prop.value, seg, u);
  });
  pointSel = { layer, mask, verts: new Set([seg + 1]) };
}

viewerHooks.pointerDown.push((e, at, view) => {
  const comp = view.comp;
  if (e.button !== 0) return false;
  const tool = M.ui.tool;
  if (tool === 'pen') {
    M.stop?.();
    penDown(e, view, at);
    return true;
  }
  if (tool === 'shape') {
    const sel = M.selectedLayers(comp);
    if (sel.length === 1 && editable(sel[0]) && sel[0].type !== 'shape') {
      M.stop?.();
      maskShapeDrag(e, view, at, sel[0]);
      return true;
    }
    return false;
  }
  if (tool === 'select') {
    const [sx, sy] = stageXY(view, at);
    const hit = maskHit(comp, view, sx, sy);
    if (hit) {
      M.stop?.();
      dragPoints(e, view, hit);
      return true;
    }
    if (pointSel) {
      pointSel = null;
      request();
    }
  }
  return false;
});

M.on('pointer', (p) => {
  pointer = p;
  if (pen) request();
});
M.on('tool', () => { if (M.ui.tool !== 'pen') endPen(); });
M.on('comp', () => {
  endPen();
  pointSel = null;
});
M.on('selection', () => {
  if (pen && !M.ui.sel.layers.includes(pen.layerId)) endPen();
  if (pointSel && !M.ui.sel.layers.includes(pointSel.layer.id)) pointSel = null;
});
M.on('change', (why) => {
  if (why === 'undo' || why === 'redo') {
    pointSel = null;
    endPen();
  }
});

// ---------------------------------------------------------------- commands

/** Twirl a layer open to its masks (MM) or show only the mask paths (M). */
function showMasks(layer, all) {
  const masks = layer.props.masks || [];
  if (!masks.length) return;
  if (all) {
    delete M.ui.reveal[layer.id];
    M.ui.expanded.add(layer.id);
    M.ui.expanded.add(`${layer.id}|masks`);
    for (const m of masks) M.ui.expanded.add(`${layer.id}|masks.${m.id}`);
    M.ui.expanded.delete(`${layer.id}|transform`);
  } else {
    M.ui.reveal[layer.id] = masks.map((m) => maskPath(m));
    M.ui.expanded.delete(layer.id);
  }
  M.emit('expand');
}

function revealOnly(fn) {
  const c = M.comp();
  if (!c) return;
  const layers = M.selectedLayers().length ? M.selectedLayers() : c.layers;
  for (const l of layers) {
    const paths = fn(l);
    if (paths.length) M.ui.reveal[l.id] = paths;
    else delete M.ui.reveal[l.id];
    M.ui.expanded.delete(l.id);
  }
  M.emit('expand');
}

/** 레이어 ▸ 마스크 ▸ 새 마스크 (Ctrl+Shift+N): a rectangle around each selected layer. */
export function newMaskCmd() {
  const ls = M.selectedLayers().filter(editable);
  if (!ls.length) {
    toast('마스크를 만들 레이어를 선택하세요');
    return;
  }
  M.edit('새 마스크', () => {
    for (const l of ls) {
      const b = layerContentBounds(M.project, l, layerTime(l, M.time())) || { x: 0, y: 0, w: 100, h: 100 };
      addMask(l, newMask(l, rectPath(b.x, b.y, b.w, b.h)));
    }
  });
  for (const l of ls) showMasks(l, true);
}

/** The masks a mask command works on: the one with selected points, else all on the selected layers. */
const targetMasks = () => (pointSel && M.layer(pointSel.layer.id) ? [[pointSel.layer, pointSel.mask]] : M.selectedLayers().flatMap((l) => (l.props.masks || []).map((m) => [l, m])));

function setMode(mode) {
  M.edit('마스크 모드', () => { for (const [, m] of targetMasks()) m.mode = mode; });
}

function invertMasks() {
  const list = targetMasks();
  if (!list.length) return;
  M.edit('마스크 반전', () => { for (const [, m] of list) m.inverted = !m.inverted; });
}

function deletePoints() {
  const { layer, mask, verts } = pointSel;
  const p = K.currentValue(layer, maskPath(mask)) || [];
  const keep = vertexCount(p) - verts.size;
  M.edit(keep < 2 ? '마스크 삭제' : '정점 삭제', () => {
    if (keep < 2) {
      removeMask(layer, mask.id);
      return;
    }
    const cut = (arr) => arr.filter((_, i) => !verts.has(Math.floor(i / STRIDE)));
    if (mask.path.keys?.length) for (const k of mask.path.keys) k.v = cut(k.v);
    else mask.path.value = cut(mask.path.value);
  });
  pointSel = null;
}

/** The 마스크 모양 dialog (After Effects: 마스크 패스 ▸ 모양…): a rectangle or ellipse by its edges. */
function maskShapeDialog(layer, path) {
  const p = K.currentValue(layer, path) || [];
  const b = pathBounds(p) || layerContentBounds(M.project, layer, layerTime(layer, M.time())) || { x: 0, y: 0, w: 100, h: 100 };
  const n = (v) => h('input', { type: 'number', value: Math.round(v * 10) / 10, step: 1 });
  const top = n(b.y);
  const left = n(b.x);
  const right = n(b.x + b.w);
  const bottom = n(b.y + b.h);
  const kind = h('select', h('option', { value: 'rect' }, '사각형'), h('option', { value: 'ellipse' }, '타원'));
  const full = h('button', { onclick: () => {
    const lb = layerContentBounds(M.project, layer, layerTime(layer, M.time()));
    if (!lb) return;
    top.value = lb.y;
    left.value = lb.x;
    right.value = lb.x + lb.w;
    bottom.value = lb.y + lb.h;
  } }, '레이어 크기에 맞추기');
  openModal({
    title: '마스크 모양',
    body: h('div.mo-form', formRow('위쪽 / 왼쪽', top, left), formRow('오른쪽 / 아래쪽', right, bottom), formRow('', full), formRow('모양', kind)),
    buttons: [{ label: '취소' }, { label: '확인', primary: true, action: () => {
      const x0 = Math.min(+left.value, +right.value);
      const y0 = Math.min(+top.value, +bottom.value);
      const w = Math.abs(+right.value - +left.value);
      const hh = Math.abs(+bottom.value - +top.value);
      if (!(w > 0 && hh > 0)) return false;
      M.edit('마스크 모양', () => {
        K.setValue(layer, path, kind.value === 'ellipse' ? ellipsePath(x0 + w / 2, y0 + hh / 2, w / 2, hh / 2) : rectPath(x0, y0, w, hh));
        const mask = (layer.props.masks || []).find((m) => path === maskPath(m));
        if (mask) mask.closed = true;
      });
      return true;
    } }],
  });
}

export function installMaskTools() {
  M.dialogs.maskShape = maskShapeDialog;
  M.masks = { newMask: newMaskCmd, invert: invertMasks, show: showMasks, get pen() { return pen; }, get points() { return pointSel; } };
  M.extendMenu('레이어', (items) => {
    const noSel = !M.selectedLayers().length;
    const hasMasks = M.selectedLayers().some((l) => l.props.masks?.length);
    const maskMenu = { label: '마스크', disabled: noSel, submenu: [
      { label: '새 마스크', key: `${mod}Shift+N`, action: newMaskCmd },
      { label: '마스크 모양…', disabled: !hasMasks, action: () => { const [l, m] = targetMasks()[0] || []; if (l) maskShapeDialog(l, maskPath(m)); } },
      { label: '마스크 모드', disabled: !hasMasks, submenu: Object.entries(MASK_MODES).map(([k, l]) => ({ label: l, checked: targetMasks()[0]?.[1].mode === k, action: () => setMode(k) })) },
      { label: '반전', key: `${mod}Shift+I`, disabled: !hasMasks, action: invertMasks },
      '-',
      { label: '모든 마스크 제거', disabled: !hasMasks, action: () => M.edit('모든 마스크 제거', () => { for (const l of M.selectedLayers()) delete l.props.masks; }) },
    ] };
    const out = [...items];
    const at = out.findIndex((it) => it?.label === '레이어 설정…');
    out.splice(at < 0 ? 1 : at + 1, 0, maskMenu);
    return out;
  });
  let lastM = 0;
  shortcutHooks.push((e, combo) => {
    switch (combo) {
      case 'KeyG':
        M.setTool('pen');
        return true;
      case 'Ctrl+Shift+KeyN':
        newMaskCmd();
        return true;
      case 'Ctrl+Shift+KeyI':
        invertMasks();
        return true;
      case 'KeyM': {
        const now = performance.now();
        const twice = now - lastM < 400;
        lastM = twice ? 0 : now;
        const c = M.comp();
        if (!c) return true;
        if (twice) for (const l of (M.selectedLayers().length ? M.selectedLayers() : c.layers)) showMasks(l, true);
        else revealOnly((l) => (l.props.masks || []).map(maskPath));
        return true;
      }
      case 'KeyF':
        revealOnly((l) => (l.props.masks || []).map((m) => `masks.${m.id}.feather`));
        return true;
      case 'Enter':
      case 'Escape':
        if (!pen) return false;
        endPen();
        return true;
      case 'Delete':
      case 'Backspace':
        if (!pointSel?.verts.size || !M.layer(pointSel.layer.id)) return false;
        deletePoints();
        return true;
      default:
        return false;
    }
  });
}
