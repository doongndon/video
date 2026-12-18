// Composition panel extras of the selection tool:
//  - the motion path of position: keyframe points can be dragged (moves the keyframe's value) and
//    every keyframe shows its spatial bezier handles; dragging a handle makes the keyframe a bezier
//    (공간 보간) and moves both handles together (Alt or Ctrl: only that one)
//  - shape layer groups: double-click a shape to select its group (again: the group inside it),
//    or click a group in the timeline; the group's box is shown and dragging moves the group
//    (변형: 그룹 ▸ 위치). Clicking outside the group goes back to the layer.

import { M } from '../core.js';
import { layerMatrix, parentMatrix, segmentTangents, spatialSegment, valueAt } from '../eval.js';
import { layerActiveAt, layerTime, LABELS } from '../model.js';
import { PROP_DEFS, isAnimated, getProp } from '../props.js';
import * as K from '../keys.js';
import { viewerHooks } from './viewer.js';
import { groupBounds, groupMatrixAt } from '../shapes2.js';

const POS = 'transform.position';
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);

/** Screen positions of the keyframes and handles of a layer's motion path. */
function pathPoints(c, layer, vm) {
  const prop = layer.props.transform.position;
  if (!isAnimated(prop) || prop.keys.length < 2 || layer.locked) return null;
  const pm = vm.multiply(parentMatrix(c, layer, M.time()));
  const P = (v) => {
    const q = pm.transformPoint(new DOMPoint(v[0], v[1]));
    return [q.x, q.y];
  };
  const keys = prop.keys;
  return keys.map((k, i) => {
    const out = { k, i, at: P(k.v) };
    if (i < keys.length - 1) out.out = P(add(k.v, segmentTangents(keys, i).to));
    if (i > 0) out.in = P(add(k.v, segmentTangents(keys, i - 1).ti));
    return out;
  }).map((x) => ({ ...x, pm }));
}

let lastVM = null;

function drawPaths(g, { comp, viewMatrix }) {
  lastVM = viewMatrix;
  if (M.ui.playing || M.ui.tool !== 'select') return;
  for (const layer of M.selectedLayers(comp)) {
    const pts = pathPoints(comp, layer, viewMatrix);
    if (!pts) continue;
    const col = LABELS[layer.label]?.[1] || '#4b9cf5';
    for (const p of pts) {
      for (const hnd of [p.in, p.out]) {
        if (!hnd || Math.hypot(hnd[0] - p.at[0], hnd[1] - p.at[1]) < 1) continue;
        g.strokeStyle = col;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(p.at[0], p.at[1]);
        g.lineTo(hnd[0], hnd[1]);
        g.stroke();
        g.fillStyle = p.k.sp === 'bezier' ? col : '#1c1c1c';
        g.beginPath();
        g.arc(hnd[0], hnd[1], 3, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
    }
  }
}

function pathHit(sx, sy, comp, vm) {
  for (const layer of M.selectedLayers(comp)) {
    const pts = pathPoints(comp, layer, vm);
    if (!pts) continue;
    for (const p of pts) {
      for (const side of ['in', 'out']) {
        const hnd = p[side];
        if (hnd && Math.hypot(hnd[0] - sx, hnd[1] - sy) <= 5 && Math.hypot(hnd[0] - p.at[0], hnd[1] - p.at[1]) >= 1) return { layer, p, side };
      }
    }
    for (const p of pts) if (Math.abs(p.at[0] - sx) <= 5 && Math.abs(p.at[1] - sy) <= 5) return { layer, p, side: 'key' };
  }
  return null;
}

function track(move, up) {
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

function pathDown(e, hit) {
  const { layer, p, side } = hit;
  const keys = layer.props.transform.position.keys;
  const key = p.k;
  const inv = p.pm.inverse();
  const stage = M.viewer.querySelector('.mo-stage');
  const local = (ev) => {
    const r = stage.getBoundingClientRect();
    const q = inv.transformPoint(new DOMPoint(ev.clientX - r.left, ev.clientY - r.top));
    return [q.x, q.y];
  };
  const ref = K.keyRef(layer, POS, key);
  if (side === 'key') {
    if (e.shiftKey) {
      if (M.ui.sel.keys.has(ref)) M.ui.sel.keys.delete(ref);
      else M.ui.sel.keys.add(ref);
    } else if (!M.ui.sel.keys.has(ref)) {
      M.ui.sel.keys.clear();
      M.ui.sel.keys.add(ref);
    }
    M.emit('selection');
    const v0 = key.v.slice();
    const a = local(e);
    let txn = null;
    track((ev) => {
      const b = local(ev);
      if (!txn) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
        txn = M.begin('위치 키프레임 이동');
      }
      let d = sub(b, a);
      if (ev.shiftKey) d = Math.abs(d[0]) > Math.abs(d[1]) ? [d[0], 0] : [0, d[1]];
      key.v = add(v0, d);
      M.changed('motionpath');
    }, () => txn?.end());
    return;
  }
  // a handle: make the keyframe bezier with its current handles, then move this one
  const i = keys.indexOf(key);
  const txn = M.begin('공간 보간 핸들');
  const curTo = i < keys.length - 1 ? segmentTangents(keys, i).to : null;
  const curTi = i > 0 ? segmentTangents(keys, i - 1).ti : null;
  key.sp = 'bezier';
  key.to = curTo ? curTo.slice() : key.v.map(() => 0);
  key.ti = curTi ? curTi.slice() : key.v.map(() => 0);
  const split = e.altKey || e.ctrlKey || e.metaKey;
  const mine = side === 'out' ? 'to' : 'ti';
  const other = side === 'out' ? 'ti' : 'to';
  const otherLen = Math.hypot(...key[other]);
  track((ev) => {
    const d = sub(local(ev), key.v);
    key[mine] = d;
    if (!split) {
      const l = Math.hypot(...d) || 1;
      key[other] = d.map((x) => (-x / l) * otherLen);
    }
    M.changed('motionpath');
  }, () => txn.end());
}

// ---------------------------------------------------------------- shape groups

const selGroup = () => {
  const s = M.ui.shapeGroup;
  const l = s && M.layer(s.layer);
  return l && l.type === 'shape' && M.ui.sel.layers.includes(l.id) ? { layer: l, path: s.path } : null;
};

/** Layer space → screen matrix and the group's box / parent matrix. */
function groupGeom(comp, layer, path, vm) {
  const t = M.time();
  const lt = layerTime(layer, t);
  const gb = groupBounds(layer, path, lt);
  if (!gb?.box) return null;
  const lm = vm.multiply(layerMatrix(comp, layer, t));
  return { ...gb, lm, lt };
}

function drawGroup(g, { comp, viewMatrix }) {
  const s = selGroup();
  if (!s || M.ui.playing) return;
  const geo = groupGeom(comp, s.layer, s.path, viewMatrix);
  if (!geo) return;
  const b = geo.box;
  const pts = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => geo.lm.transformPoint(new DOMPoint(x, y)));
  g.save();
  g.strokeStyle = '#f2d94e';
  g.setLineDash([4, 3]);
  g.lineWidth = 1;
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
  g.closePath();
  g.stroke();
  g.setLineDash([]);
  // the group's anchor point
  const a = valueAt(geo.group.transform.anchor, PROP_DEFS['shape.tr.anchor'], geo.lt);
  const own = groupMatrixAt(geo.group, geo.lt).m;
  const ap = geo.lm.multiply(geo.parentM).multiply(own).transformPoint(new DOMPoint(a[0], a[1]));
  g.beginPath();
  g.arc(ap.x, ap.y, 4, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = '#f2d94e';
  g.font = '11px system-ui, sans-serif';
  g.fillText(geo.group.name, pts[0].x, pts[0].y - 4);
  g.restore();
}

function inBox(geo, sx, sy) {
  const p = geo.lm.inverse().transformPoint(new DOMPoint(sx, sy));
  const b = geo.box;
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
}

function groupDown(e, view, sx, sy) {
  const s = selGroup();
  if (!s) return false;
  const geo = groupGeom(view.comp, s.layer, s.path, view.viewMatrix());
  if (!geo || !inBox(geo, sx, sy)) {
    M.ui.shapeGroup = null;
    M.requestRender();
    return false;
  }
  if (s.layer.locked) return true;
  const path = `${s.path}.transform.position`;
  const p0 = K.currentValue(s.layer, path).slice();
  // pointer travel in the group's parent space
  const inv = geo.lm.multiply(geo.parentM).inverse();
  const o = inv.transformPoint(new DOMPoint(sx, sy));
  const stage = M.viewer.querySelector('.mo-stage');
  let txn = null;
  track((ev) => {
    const r = stage.getBoundingClientRect();
    const q = inv.transformPoint(new DOMPoint(ev.clientX - r.left, ev.clientY - r.top));
    let d = [q.x - o.x, q.y - o.y];
    if (!txn) {
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
      txn = M.begin('그룹 위치 바꾸기');
    }
    if (ev.shiftKey) d = Math.abs(d[0]) > Math.abs(d[1]) ? [d[0], 0] : [0, d[1]];
    K.setValue(s.layer, path, add(p0, d));
    M.changed('shapegroup');
  }, () => txn?.end());
  return true;
}

/** Double-click on a shape layer: select the group under the pointer (one level deeper each time). */
function groupDblClick(e) {
  const c = M.comp();
  if (!c || M.ui.tool !== 'select') return;
  const stage = e.currentTarget;
  const r = stage.getBoundingClientRect();
  const sx = e.clientX - r.left;
  const sy = e.clientY - r.top;
  const vm = lastVM;
  if (!vm) return;
  const t = M.time();
  const layers = M.selectedLayers(c).filter((l) => l.type === 'shape' && layerActiveAt(l, t));
  for (const layer of layers) {
    const cur = selGroup();
    const base = cur?.layer === layer ? cur.path : null;
    const lists = [];
    if (base) {
      const g = getProp(layer, base);
      if (g?.contents) lists.push([g.contents, `${base}.contents`]);
    }
    lists.push([layer.props.contents, 'contents']);
    for (const [list, prefix] of lists) {
      for (const it of list || []) {
        if (it.type !== 'group' || it.enabled === false) continue;
        const path = `${prefix}.${it.id}`;
        const geo = groupGeom(c, layer, path, vm);
        if (geo && inBox(geo, sx, sy)) {
          M.ui.shapeGroup = { layer: layer.id, path };
          M.requestRender();
          e.stopImmediatePropagation();
          return;
        }
      }
    }
  }
}

export function installViewerExtras(viewer, timeline) {
  viewerHooks.overlay.push(drawPaths, drawGroup);
  viewerHooks.pointerDown.push((e, at, view) => {
    if (e.button !== 0 || M.ui.tool !== 'select') return false;
    const stage = viewer.querySelector('.mo-stage');
    const r = stage.getBoundingClientRect();
    const sx = e.clientX - r.left;
    const sy = e.clientY - r.top;
    const hit = pathHit(sx, sy, view.comp, view.viewMatrix());
    if (hit) {
      M.stop?.();
      pathDown(e, hit);
      return true;
    }
    return groupDown(e, view, sx, sy);
  });
  viewer.querySelector('.mo-stage').addEventListener('dblclick', groupDblClick, true);
  // a click on a group row in the timeline selects that group
  timeline.addEventListener('pointerdown', (e) => {
    const row = e.target.closest?.('.mo-row.group[data-path]');
    if (!row || e.target.closest('button')) return;
    const l = M.layer(row.dataset.layer);
    const it = l && getProp(l, row.dataset.path);
    if (l?.type === 'shape' && it?.type === 'group') {
      M.ui.shapeGroup = { layer: l.id, path: row.dataset.path };
      M.requestRender();
    }
  }, true);
  M.on('selection', () => {
    if (M.ui.shapeGroup && !M.ui.sel.layers.includes(M.ui.shapeGroup.layer)) M.ui.shapeGroup = null;
  });
}

// ---------------------------------------------------------------- roving keyframes (로빙 키프레임)

/**
 * Roving position keyframes take the times that give an even speed between the keyframes around
 * them that do not rove (After Effects' 시간 전체에 걸쳐 로빙). Recomputed after every change.
 */
export function applyRoving(prop) {
  const keys = prop?.keys;
  if (!keys || keys.length < 3 || !keys.some((k) => k.roving)) return false;
  let changed = false;
  let a = 0;
  for (let b = 1; b < keys.length; b++) {
    if (keys[b].roving && b < keys.length - 1) continue;
    if (b - a > 1) {
      const lens = [];
      let total = 0;
      for (let i = a; i < b; i++) {
        total += spatialSegment(keys, i).length;
        lens.push(total);
      }
      for (let i = a + 1; i < b; i++) {
        const t = keys[a].t + (keys[b].t - keys[a].t) * (total > 1e-9 ? lens[i - a - 1] / total : (i - a) / (b - a));
        if (Math.abs(keys[i].t - t) > 1e-9) {
          keys[i].t = t;
          changed = true;
        }
      }
    }
    a = b;
  }
  return changed;
}

export function installRoving() {
  M.on('change', () => {
    for (const l of M.comp()?.layers || []) applyRoving(l.props.transform?.position);
  });
  M.extendMenu('애니메이션', (items) => {
    const list = K.resolveKeys().filter((r) => r.def?.spatial);
    const inner = list.filter((r) => {
      const ks = r.prop.keys;
      const i = ks.indexOf(r.key);
      return i > 0 && i < ks.length - 1;
    });
    const all = inner.length && inner.every((r) => r.key.roving);
    return [...items, { label: '시간 전체에 걸쳐 로빙', checked: !!all, disabled: !inner.length, action: () => M.edit('로빙 키프레임', () => {
      for (const r of inner) {
        if (all) delete r.key.roving;
        else r.key.roving = true;
        applyRoving(r.prop);
      }
    }) }];
  });
}
