// 컴포지션 panel: the composition drawn at the current time with zoom, resolution and the
// transparency grid, plus the layer controls of the selected layers (bounding box, handles, anchor
// point, motion path) and the tools working on them with the mouse:
// 선택 (move, scale by the handles), 회전, 앵커 포인트, 손, 확대/축소, 사각형 / 타원, 문자.
//
// createViewer(M) → element; element.api = { fit(), zoomTo(z), zoomStep(dir), setResolution(r),
//   toggleGrid(), editText(layer), frame (the last rendered canvas), pointerComp (last pointer
//   position in comp pixels) }.
// viewerHooks.overlay(ctx, view) lets later modules draw (masks, pen paths, 3D cameras…);
// viewerHooks.pointerDown(e, at, view) → true when a tool of theirs took the pointer.

import { h, clamp } from '../../util.js';
import { toast, showMenu } from '../../ui/common.js';
import { icon } from '../../ui/icons.js';
import { M } from '../core.js';
import { C, moveAnchorTo } from '../commands.js';
import { renderComp, layerContentBounds, visibleLayers } from '../render.js';
import { layerMatrix as layerMatrix2D, parentMatrix, valueAt, spatialPath } from '../eval.js';
import { layerActiveAt, layerTime, LABELS } from '../model.js';
import { PROP_DEFS, isAnimated } from '../props.js';
import * as K from '../keys.js';

export const viewerHooks = { overlay: [], pointerDown: [], layerMatrix: null };
// layerMatrix(comp, layer, t) → DOMMatrix | null: where a layer appears on screen when that is not
// its 2D matrix (3D layers seen through the camera: the handles and picking follow it)
const layerMatrix = (c, l, t) => viewerHooks.layerMatrix?.(c, l, t) || layerMatrix2D(c, l, t);

const ZOOMS = [0.015, 0.03, 0.0625, 0.125, 0.25, 0.333, 0.5, 0.667, 1, 1.5, 2, 4, 8, 16];
const RESOLUTIONS = [['auto', '자동'], [1, '전체'], [0.5, '절반'], [1 / 3, '3분의 1'], [0.25, '4분의 1']];

export function createViewer() {
  const canvas = h('canvas.mo-view');
  const textBox = h('textarea.mo-textedit', { hidden: true, spellcheck: false, 'aria-label': '텍스트 입력' });
  const stage = h('div.mo-stage', canvas, textBox);
  const crumbs = h('div.mo-crumbs');
  const zoomSel = h('select.mo-zoomsel', { title: '확대/축소 비율', 'aria-label': '확대/축소 비율' });
  const resSel = h('select.mo-ressel', { title: '해상도/다운샘플링 비율', 'aria-label': '해상도' }, RESOLUTIONS.map(([v, l]) => h('option', { value: String(v) }, l)));
  const gridBtn = h('button.mo-vbtn', { title: '투명 격자 켜기/끄기', 'aria-label': '투명 격자', onclick: () => api.toggleGrid() }, icon('grid', 15));
  const tcView = h('span.mo-vtc');
  const playBtn = h('button.mo-vbtn', { title: '재생/정지 (Space)', 'aria-label': '재생', onclick: () => M.togglePlay() }, icon('play', 15));
  const bar = h('div.mo-vbar', zoomSel, resSel, gridBtn, h('span.grow'), playBtn, tcView);
  const empty = h('div.mo-view-empty', h('p', '새 컴포지션을 만들거나 샘플을 열어 시작하세요.'), h('div', h('button.primary', { onclick: () => M.dialogs.newComp() }, '새 컴포지션'), ' ', h('button', { onclick: () => M.dialogs.compFromFootage() }, '푸티지에서 컴포지션'), ' ', h('button', { onclick: () => M.sample() }, '샘플 열기')));
  const el = h('div.mo-viewer', crumbs, stage, bar, empty);

  // ---------------------------------------------------------------- view state
  const views = new Map(); // comp id → { z, x, y, fit }
  let grid = false;
  let res = 'auto';
  const frame = document.createElement('canvas');
  const fctx = frame.getContext('2d', { willReadFrequently: false });
  let frameDirty = true;
  let frameKey = '';
  let pointer = null; // comp coordinates under the mouse
  let preview = null; // shape being drawn { a: [x,y], b: [x,y] }

  const vs = () => {
    const c = M.comp();
    if (!c) return { z: 1, x: 0, y: 0, fit: true };
    let v = views.get(c.id);
    if (!v) {
      v = { z: 1, x: 0, y: 0, fit: true };
      views.set(c.id, v);
      fitView(v, c);
    }
    return v;
  };
  const stageSize = () => ({ w: stage.clientWidth || 1, h: stage.clientHeight || 1 });
  function fitView(v, c) {
    const { w, h: hh } = stageSize();
    const z = Math.min((w - 24) / c.width, (hh - 24) / c.height);
    v.z = Math.max(0.01, Math.min(z, 16));
    v.x = (w - c.width * v.z) / 2;
    v.y = (hh - c.height * v.z) / 2;
    v.fit = true;
  }
  /** Stage (CSS px) ↔ comp pixels. */
  const toComp = (sx, sy) => {
    const v = vs();
    return [(sx - v.x) / v.z, (sy - v.y) / v.z];
  };
  const viewMatrix = () => {
    const v = vs();
    return new DOMMatrix([v.z, 0, 0, v.z, v.x, v.y]);
  };
  const resFactor = () => {
    if (res !== 'auto') return +res;
    const z = vs().z * (window.devicePixelRatio || 1);
    return z >= 0.9 ? 1 : z >= 0.45 ? 0.5 : z >= 0.3 ? 1 / 3 : 0.25;
  };

  function zoomAt(z, sx, sy) {
    const c = M.comp();
    if (!c) return;
    const v = vs();
    z = clamp(z, 0.01, 16);
    const [cx, cy] = toComp(sx, sy);
    v.z = z;
    v.x = sx - cx * z;
    v.y = sy - cy * z;
    v.fit = false;
    frameDirty = true;
    paintZoomSel();
    draw();
  }
  function zoomStep(dir, at = null) {
    const v = vs();
    const { w, h: hh } = stageSize();
    const z = dir > 0 ? ZOOMS.find((x) => x > v.z * 1.01) || 16 : [...ZOOMS].reverse().find((x) => x < v.z / 1.01) || 0.01;
    zoomAt(z, at?.[0] ?? w / 2, at?.[1] ?? hh / 2);
  }
  function paintZoomSel() {
    const v = vs();
    zoomSel.replaceChildren(
      h('option', { value: 'fit' }, '맞추기'),
      ...ZOOMS.filter((z) => z >= 0.0625 && z <= 8).map((z) => h('option', { value: String(z) }, `${Math.round(z * 1000) / 10}%`)),
      h('option', { value: 'cur', hidden: true }, `${Math.round(v.z * 1000) / 10}%`));
    zoomSel.value = v.fit ? 'fit' : ZOOMS.includes(v.z) ? String(v.z) : 'cur';
  }
  zoomSel.addEventListener('change', () => {
    const c = M.comp();
    if (!c) return;
    if (zoomSel.value === 'fit') {
      fitView(vs(), c);
      frameDirty = true;
      draw();
    } else if (zoomSel.value !== 'cur') {
      const { w, h: hh } = stageSize();
      const v = vs();
      v.z = +zoomSel.value;
      v.x = (w - c.width * v.z) / 2;
      v.y = (hh - c.height * v.z) / 2;
      v.fit = false;
      frameDirty = true;
      draw();
    }
    paintZoomSel();
  });
  resSel.addEventListener('change', () => api.setResolution(resSel.value === 'auto' ? 'auto' : +resSel.value));

  // ---------------------------------------------------------------- drawing
  let raf = 0;
  const request = (dirty = true) => {
    if (dirty) frameDirty = true;
    if (!raf) raf = requestAnimationFrame(() => {
      raf = 0;
      draw();
    });
  };

  function renderFrame(c) {
    const k = resFactor();
    const w = Math.max(1, Math.round(c.width * k));
    const hh = Math.max(1, Math.round(c.height * k));
    if (frame.width !== w || frame.height !== hh) {
      frame.width = w;
      frame.height = hh;
    }
    renderComp(fctx, c, M.time(), { project: M.project, footage: M.footage, scale: w / c.width, background: grid ? false : true });
    frameDirty = false;
  }

  function draw() {
    const c = M.comp();
    el.classList.toggle('no-comp', !c);
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const { w, h: hh } = stageSize();
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hh * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(hh * dpr);
    }
    const v = vs();
    if (v.fit) fitView(v, c);
    const key = `${c.id}|${resFactor()}|${grid}`;
    if (key !== frameKey) {
      frameKey = key;
      frameDirty = true;
    }
    if (frameDirty) renderFrame(c);
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = getComputedStyle(stage).getPropertyValue('--mo-paste') || '#232323';
    g.fillRect(0, 0, w, hh);
    const cw = c.width * v.z;
    const ch = c.height * v.z;
    if (grid) drawChecker(g, v.x, v.y, cw, ch);
    g.imageSmoothingEnabled = v.z * dpr < resFactor() * 1.5;
    g.imageSmoothingQuality = 'high';
    g.drawImage(frame, v.x, v.y, cw, ch);
    // comp edge
    g.strokeStyle = 'rgba(255,255,255,.18)';
    g.lineWidth = 1;
    g.strokeRect(Math.round(v.x) - 0.5, Math.round(v.y) - 0.5, Math.round(cw) + 1, Math.round(ch) + 1);
    drawOverlay(g, c);
    tcView.textContent = `${(M.time()).toFixed(2)}초 · ${Math.round(v.z * 1000) / 10}%`;
    playBtn.replaceChildren(icon(M.ui.playing ? 'stop' : 'play', 15));
  }

  function drawChecker(g, x, y, w, hh) {
    g.save();
    g.beginPath();
    g.rect(x, y, w, hh);
    g.clip();
    const s = 10;
    g.fillStyle = '#bdbdbd';
    g.fillRect(x, y, w, hh);
    g.fillStyle = '#8e8e8e';
    for (let yy = 0; yy * s < hh; yy++) for (let xx = (yy % 2); xx * s < w; xx += 2) g.fillRect(x + xx * s, y + yy * s, s, s);
    g.restore();
  }

  /** Layer controls of the selected layers (After Effects draws them in the label colour). */
  function drawOverlay(g, c) {
    const t = M.time();
    const vm = viewMatrix();
    if (!M.ui.playing) {
      for (const layer of M.selectedLayers(c)) {
        if (!layerActiveAt(layer, t) && layer.type !== 'null') continue;
        const col = LABELS[layer.label]?.[1] || '#4b9cf5';
        const lt = layerTime(layer, t);
        const m = vm.multiply(layerMatrix(c, layer, t));
        const b = layer.type === 'null' ? { x: 0, y: 0, w: 100, h: 100 } : layerContentBounds(M.project, layer, lt);
        drawMotionPath(g, c, layer, vm, col);
        if (b) {
          const pts = corners(b).map(([x, y]) => m.transformPoint(new DOMPoint(x, y)));
          g.strokeStyle = col;
          g.lineWidth = 1;
          g.beginPath();
          pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
          g.closePath();
          g.stroke();
          if (M.ui.tool === 'select' && layer.type !== 'null') {
            for (const [hx, hy] of handles(b)) {
              const p = m.transformPoint(new DOMPoint(hx, hy));
              g.fillStyle = col;
              g.fillRect(p.x - 3.5, p.y - 3.5, 7, 7);
              g.strokeStyle = '#000';
              g.strokeRect(p.x - 3.5, p.y - 3.5, 7, 7);
            }
          }
        }
        // anchor point: a circle with a cross
        const a = valueAt(layer.props.transform.anchor, PROP_DEFS['transform.anchor'], lt);
        const ap = m.transformPoint(new DOMPoint(a[0], a[1]));
        g.strokeStyle = '#000';
        g.lineWidth = 3;
        anchorMark(g, ap.x, ap.y);
        g.strokeStyle = '#fff';
        g.lineWidth = 1;
        anchorMark(g, ap.x, ap.y);
      }
    }
    if (preview) {
      const [ax, ay] = preview.a;
      const [bx, by] = preview.b;
      const p = vm.transformPoint(new DOMPoint(Math.min(ax, bx), Math.min(ay, by)));
      const q = vm.transformPoint(new DOMPoint(Math.max(ax, bx), Math.max(ay, by)));
      g.strokeStyle = '#4b9cf5';
      g.lineWidth = 1.5;
      g.beginPath();
      if (M.ui.shapeKind === 'ellipse') g.ellipse((p.x + q.x) / 2, (p.y + q.y) / 2, (q.x - p.x) / 2, (q.y - p.y) / 2, 0, 0, Math.PI * 2);
      else g.rect(p.x, p.y, q.x - p.x, q.y - p.y);
      g.stroke();
    }
    for (const fn of viewerHooks.overlay) fn(g, { comp: c, viewMatrix: vm, zoom: vs().z, time: t });
  }

  function anchorMark(g, x, y) {
    g.beginPath();
    g.arc(x, y, 5, 0, Math.PI * 2);
    g.moveTo(x - 9, y);
    g.lineTo(x + 9, y);
    g.moveTo(x, y - 9);
    g.lineTo(x, y + 9);
    g.stroke();
  }

  /** The motion path of an animated position: the path, a dot per frame and the keyframes. */
  function drawMotionPath(g, c, layer, vm, col) {
    const prop = layer.props.transform.position;
    if (!isAnimated(prop) || prop.keys.length < 2) return;
    const t = M.time();
    const pm = vm.multiply(parentMatrix(c, layer, t));
    const P = (x, y) => pm.transformPoint(new DOMPoint(x, y));
    g.strokeStyle = col;
    g.lineWidth = 1;
    g.beginPath();
    for (const seg of spatialPath(prop)) {
      const a = P(...seg.p0);
      const c0 = P(...seg.c0);
      const c1 = P(...seg.c1);
      const b = P(...seg.p1);
      g.moveTo(a.x, a.y);
      g.bezierCurveTo(c0.x, c0.y, c1.x, c1.y, b.x, b.y);
    }
    g.stroke();
    const def = PROP_DEFS['transform.position'];
    const k0 = prop.keys[0].t;
    const k1 = prop.keys.at(-1).t;
    const fps = c.fps;
    const n = Math.min(600, Math.round((k1 - k0) * fps));
    g.fillStyle = col;
    for (let i = 0; i <= n; i++) {
      const v = valueAt(prop, def, k0 + i / fps);
      const p = P(v[0], v[1]);
      g.fillRect(p.x - 1, p.y - 1, 2, 2);
    }
    for (const k of prop.keys) {
      const p = P(k.v[0], k.v[1]);
      const sel = M.ui.sel.keys.has(K.keyRef(layer, 'transform.position', k));
      g.fillStyle = sel ? col : '#1c1c1c';
      g.strokeStyle = col;
      g.fillRect(p.x - 3, p.y - 3, 6, 6);
      g.strokeRect(p.x - 3, p.y - 3, 6, 6);
    }
  }

  const corners = (b) => [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
  const handles = (b) => {
    const xs = [b.x, b.x + b.w / 2, b.x + b.w];
    const ys = [b.y, b.y + b.h / 2, b.y + b.h];
    const out = [];
    for (const y of ys) for (const x of xs) if (!(x === xs[1] && y === ys[1])) out.push([x, y]);
    return out;
  };

  // ---------------------------------------------------------------- picking
  /** The top layer whose picture covers a comp point (locked and hidden layers skipped). */
  function layerAt(cx, cy) {
    const c = M.comp();
    const t = M.time();
    const pick = visibleLayers(c, t).reverse().map((x) => x.layer);
    // nulls are not drawn but can be picked by their box
    for (const l of c.layers) if (l.type === 'null' && layerActiveAt(l, t) && l.enabled !== false) pick.unshift(l);
    for (const l of pick) {
      if (l.locked) continue;
      const b = l.type === 'null' ? { x: 0, y: 0, w: 100, h: 100 } : layerContentBounds(M.project, l, layerTime(l, t));
      if (!b) continue;
      const p = layerMatrix(c, l, t).inverse().transformPoint(new DOMPoint(cx, cy));
      if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) return l;
    }
    return null;
  }

  /** A handle of a selected layer under a stage point: { layer, hx, hy, b }. */
  function handleAt(sx, sy) {
    const c = M.comp();
    const t = M.time();
    const vm = viewMatrix();
    for (const layer of M.selectedLayers(c)) {
      if (layer.locked || layer.type === 'null' || !layerActiveAt(layer, t)) continue;
      const b = layerContentBounds(M.project, layer, layerTime(layer, t));
      if (!b) continue;
      const m = vm.multiply(layerMatrix(c, layer, t));
      for (const [hx, hy] of handles(b)) {
        const p = m.transformPoint(new DOMPoint(hx, hy));
        if (Math.abs(p.x - sx) <= 6 && Math.abs(p.y - sy) <= 6) return { layer, hx, hy, b };
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- pointer
  const stagePt = (e) => {
    const r = stage.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  stage.addEventListener('wheel', (e) => {
    if (!M.comp()) return;
    e.preventDefault();
    const [sx, sy] = stagePt(e);
    if (e.ctrlKey || e.metaKey || !e.shiftKey) zoomAt(vs().z * Math.pow(1.0015, -e.deltaY), sx, sy);
    else {
      const v = vs();
      v.x -= e.deltaX || e.deltaY;
      v.fit = false;
      draw();
    }
  }, { passive: false });

  stage.addEventListener('pointermove', (e) => {
    if (!M.comp()) return;
    const [sx, sy] = stagePt(e);
    pointer = toComp(sx, sy);
    M.emit('pointer', pointer);
    if (M.ui.tool === 'select' && !e.buttons) {
      const hnd = handleAt(sx, sy);
      stage.style.cursor = hnd ? cursorFor(hnd) : '';
    }
  });
  stage.addEventListener('pointerleave', () => {
    pointer = null;
    M.emit('pointer', null);
  });

  function cursorFor({ hx, hy, b }) {
    const mx = hx === b.x || hx === b.x + b.w;
    const my = hy === b.y || hy === b.y + b.h;
    if (mx && my) return (hx === b.x) === (hy === b.y) ? 'nwse-resize' : 'nesw-resize';
    return mx ? 'ew-resize' : 'ns-resize';
  }

  stage.addEventListener('dblclick', (e) => {
    const c = M.comp();
    if (!c || M.ui.tool !== 'select') return;
    const [cx, cy] = toComp(...stagePt(e));
    const l = layerAt(cx, cy);
    if (l?.type === 'text') api.editText(l);
    else if (l?.type === 'precomp' && M.item(l.source)) M.openComp(l.source);
  });

  stage.addEventListener('pointerdown', (e) => {
    const c = M.comp();
    if (!c) return;
    commitText();
    const [sx, sy] = stagePt(e);
    const at = toComp(sx, sy);
    for (const fn of viewerHooks.pointerDown) if (fn(e, at, { comp: c, toComp, viewMatrix })) return;
    const tool = M.ui.tool;
    if (e.button === 1 || tool === 'hand' || (e.button === 0 && e.code === 'Space')) {
      panDrag(e);
      return;
    }
    if (e.button !== 0) return;
    if (tool === 'zoom') {
      zoomStep(e.altKey ? -1 : 1, [sx, sy]);
      return;
    }
    M.stop?.();
    if (tool === 'shape') {
      shapeDrag(e, at);
      return;
    }
    if (tool === 'text') {
      const hit = layerAt(...at);
      if (hit?.type === 'text') {
        M.selectLayers([hit.id]);
        api.editText(hit);
        return;
      }
      const l = C.newText({ text: '', position: at, doc: { justify: 'left' } });
      if (l) api.editText(l, true);
      return;
    }
    if (tool === 'select') {
      const hnd = handleAt(sx, sy);
      if (hnd) {
        scaleDrag(e, hnd);
        return;
      }
    }
    if (tool === 'anchor') {
      // the anchor point of a selected layer can be grabbed even outside its picture (nulls)
      const own = anchorAt(sx, sy);
      if (own) {
        anchorDrag(e, own, at);
        return;
      }
    }
    const hit = layerAt(...at);
    if (hit) {
      if (e.shiftKey || e.ctrlKey || e.metaKey) M.toggleLayer(hit.id);
      else if (!M.ui.sel.layers.includes(hit.id)) M.selectLayers([hit.id]);
    } else if (!e.shiftKey) {
      M.clearSelection();
      return;
    }
    if (!M.ui.sel.layers.includes(hit.id)) return;
    if (tool === 'rotate') rotateDrag(e, at);
    else if (tool === 'anchor') anchorDrag(e, hit, at);
    else moveDrag(e, at);
  });

  stage.addEventListener('contextmenu', (e) => {
    const c = M.comp();
    if (!c) return;
    e.preventDefault();
    const [cx, cy] = toComp(...stagePt(e));
    const hit = layerAt(cx, cy);
    if (hit && !M.ui.sel.layers.includes(hit.id)) M.selectLayers([hit.id]);
    showMenu(hit ? M.layerContextMenu() : M.compContextMenu(), e.clientX, e.clientY);
  });

  function track(e, move, up) {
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

  function panDrag(e) {
    e.preventDefault();
    const v = vs();
    const x0 = e.clientX - v.x;
    const y0 = e.clientY - v.y;
    stage.style.cursor = 'grabbing';
    track(e, (ev) => {
      v.x = ev.clientX - x0;
      v.y = ev.clientY - y0;
      v.fit = false;
      request(false);
    }, () => { stage.style.cursor = ''; paintZoomSel(); });
  }

  /** Move the selected layers (Shift: only across or only up and down). */
  function moveDrag(e, at) {
    const c = M.comp();
    const t = M.time();
    const layers = M.selectedLayers(c).filter((l) => !l.locked);
    const start = layers.map((l) => ({ l, pos: K.currentValue(l, 'transform.position').slice(), inv: parentMatrix(c, l, t).inverse() }));
    let txn = null;
    track(e, (ev) => {
      const p = toComp(...stagePt(ev));
      let dx = p[0] - at[0];
      let dy = p[1] - at[1];
      if (!txn) {
        if (Math.hypot(dx * vs().z, dy * vs().z) < 3) return;
        txn = M.begin('위치 바꾸기');
      }
      if (ev.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      for (const s of start) {
        // the drag in the parent's space (rotated / scaled parents)
        const o = s.inv.transformPoint(new DOMPoint(0, 0));
        const d = s.inv.transformPoint(new DOMPoint(dx, dy));
        K.setValue(s.l, 'transform.position', [s.pos[0] + d.x - o.x, s.pos[1] + d.y - o.y]);
      }
      M.changed('move');
    }, () => txn?.end());
  }

  /** Scale by a handle, around the anchor point (Shift: keep the proportions). */
  function scaleDrag(e, { layer, hx, hy, b }) {
    const c = M.comp();
    const t = M.time();
    const lt = layerTime(layer, t);
    const anchor = valueAt(layer.props.transform.anchor, PROP_DEFS['transform.anchor'], lt);
    const s0 = valueAt(layer.props.transform.scale, PROP_DEFS['transform.scale'], lt).slice();
    const inv = layerMatrix(c, layer, t).inverse();
    const corner = (hx === b.x || hx === b.x + b.w) && (hy === b.y || hy === b.y + b.h);
    const useX = hx !== b.x + b.w / 2;
    const useY = hy !== b.y + b.h / 2;
    const txn = M.begin('비율 바꾸기');
    track(e, (ev) => {
      const p = inv.transformPoint(new DOMPoint(...toComp(...stagePt(ev))));
      let fx = useX && Math.abs(hx - anchor[0]) > 1e-6 ? (p.x - anchor[0]) / (hx - anchor[0]) : 1;
      let fy = useY && Math.abs(hy - anchor[1]) > 1e-6 ? (p.y - anchor[1]) / (hy - anchor[1]) : 1;
      if (ev.shiftKey && corner) fx = fy = Math.abs(fx) > Math.abs(fy) ? fx : fy;
      K.setValue(layer, 'transform.scale', [s0[0] * fx, s0[1] * fy]);
      M.changed('scale');
    }, () => txn.end());
  }

  /** 회전 도구: turn the selected layers around their anchor points (Shift: 45° steps). */
  function rotateDrag(e, at) {
    const c = M.comp();
    const t = M.time();
    const layers = M.selectedLayers(c).filter((l) => !l.locked);
    const start = layers.map((l) => {
      const lt = layerTime(l, t);
      const a = valueAt(l.props.transform.anchor, PROP_DEFS['transform.anchor'], lt);
      const p = layerMatrix(c, l, t).transformPoint(new DOMPoint(a[0], a[1]));
      return { l, r0: K.currentValue(l, 'transform.rotation'), cx: p.x, cy: p.y, a0: Math.atan2(at[1] - p.y, at[0] - p.x) };
    });
    const txn = M.begin('회전');
    track(e, (ev) => {
      const p = toComp(...stagePt(ev));
      for (const s of start) {
        let d = ((Math.atan2(p[1] - s.cy, p[0] - s.cx) - s.a0) * 180) / Math.PI;
        if (d > 180) d -= 360;
        if (d < -180) d += 360;
        let r = s.r0 + d;
        if (ev.shiftKey) r = Math.round(r / 45) * 45;
        K.setValue(s.l, 'transform.rotation', r);
      }
      M.changed('rotate');
    }, () => txn.end());
  }

  /** The anchor point of a selected layer under a stage point. */
  function anchorAt(sx, sy) {
    const c = M.comp();
    const t = M.time();
    const vm = viewMatrix();
    for (const l of M.selectedLayers(c)) {
      if (l.locked) continue;
      const a = valueAt(l.props.transform.anchor, PROP_DEFS['transform.anchor'], layerTime(l, t));
      const p = vm.multiply(layerMatrix(c, l, t)).transformPoint(new DOMPoint(a[0], a[1]));
      if (Math.hypot(p.x - sx, p.y - sy) <= 10) return l;
    }
    return null;
  }

  /** 앵커 포인트 도구 (Y): move the anchor (by the pointer's travel) without moving the picture. */
  function anchorDrag(e, layer, at) {
    const c = M.comp();
    const t = M.time();
    const inv = layerMatrix(c, layer, t).inverse();
    const a0 = valueAt(layer.props.transform.anchor, PROP_DEFS['transform.anchor'], layerTime(layer, t)).slice();
    const p0 = inv.transformPoint(new DOMPoint(at[0], at[1]));
    let txn = null;
    track(e, (ev) => {
      const p = inv.transformPoint(new DOMPoint(...toComp(...stagePt(ev))));
      if (!txn) txn = M.begin('앵커 포인트 이동');
      moveAnchorTo(c, layer, [a0[0] + p.x - p0.x, a0[1] + p.y - p0.y]);
      M.changed('anchor');
    }, () => txn?.end());
  }

  /** 사각형 / 타원 도구: drag out a shape (Shift: square / circle). */
  function shapeDrag(e, at) {
    preview = { a: at, b: at };
    track(e, (ev) => {
      let b = toComp(...stagePt(ev));
      if (ev.shiftKey) {
        const s = Math.max(Math.abs(b[0] - at[0]), Math.abs(b[1] - at[1]));
        b = [at[0] + Math.sign(b[0] - at[0] || 1) * s, at[1] + Math.sign(b[1] - at[1] || 1) * s];
      }
      preview.b = b;
      request(false);
    }, () => {
      const { a, b } = preview;
      preview = null;
      const w = Math.abs(b[0] - a[0]);
      const hh = Math.abs(b[1] - a[1]);
      if (w * vs().z < 3 || hh * vs().z < 3) {
        request(false);
        return;
      }
      const center = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const sel = M.selectedLayers();
      if (sel.length === 1 && sel[0].type === 'shape' && !sel[0].locked) C.addShapeTo(sel[0], M.ui.shapeKind, { size: [w, hh], center });
      else C.newShape({ kind: M.ui.shapeKind, size: [w, hh], center });
    });
  }

  // ---------------------------------------------------------------- text editing
  let editing = null;
  function placeTextBox() {
    if (!editing) return;
    const c = M.comp();
    const l = editing.layer;
    const t = M.time();
    const b = layerContentBounds(M.project, l, layerTime(l, t)) || { x: 0, y: -40, w: 100, h: 50 };
    const m = viewMatrix().multiply(layerMatrix(c, l, t));
    const p = m.transformPoint(new DOMPoint(b.x, b.y + b.h));
    textBox.style.left = `${Math.max(4, Math.min(stage.clientWidth - 260, p.x))}px`;
    textBox.style.top = `${Math.max(4, Math.min(stage.clientHeight - 90, p.y + 6))}px`;
  }
  function commitText() {
    if (!editing) return;
    const { layer, txn, fresh } = editing;
    editing = null;
    textBox.hidden = true;
    if (!textBox.value.trim() && fresh) {
      // nothing typed: the new text layer goes away without leaving an undo step
      txn.cancel();
      if (M.layer(layer.id)) {
        M.undo();
        M.hist.redoStack = [];
        M.emit('history');
      }
      return;
    }
    txn.end();
  }
  textBox.addEventListener('input', () => {
    if (!editing) return;
    const l = editing.layer;
    const doc = { ...K.currentValue(l, 'text.sourceText'), text: textBox.value };
    K.setValue(l, 'text.sourceText', doc);
    if (l.autoName !== false) l.name = textBox.value.split('\n')[0].slice(0, 40) || '텍스트';
    M.changed('text');
    placeTextBox();
  });
  textBox.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      commitText();
      el.focus();
    }
  });
  textBox.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== textBox) commitText(); }, 0));

  // ---------------------------------------------------------------- api
  const api = {
    fit() {
      const c = M.comp();
      if (!c) return;
      fitView(vs(), c);
      frameDirty = true;
      paintZoomSel();
      draw();
    },
    zoomTo(z) {
      const { w, h: hh } = stageSize();
      zoomAt(z, w / 2, hh / 2);
    },
    zoomStep,
    // two-finger pinch and pan on touch screens (ui/touch.js)
    zoomAt,
    get zoom() { return vs().z; },
    panBy(dx, dy) {
      const v = vs();
      v.x += dx;
      v.y += dy;
      v.fit = false;
      paintZoomSel();
      request(false);
    },
    setResolution(r) {
      res = r;
      resSel.value = String(r);
      request();
    },
    toggleGrid() {
      grid = !grid;
      gridBtn.classList.toggle('on', grid);
      request();
    },
    /** Type into a text layer (fresh: just made by the 문자 도구; an empty one is removed). */
    editText(layer, fresh = false) {
      commitText();
      const doc = K.currentValue(layer, 'text.sourceText');
      editing = { layer, txn: M.begin('텍스트 편집'), fresh };
      textBox.value = doc?.text || '';
      textBox.hidden = false;
      placeTextBox();
      setTimeout(() => {
        textBox.focus();
        if (!fresh) textBox.select();
      }, 0);
      toast('글자를 입력하세요. 끝나면 Esc 또는 다른 곳을 누릅니다.');
    },
    commitText,
    get frame() { return frame; },
    get pointerComp() { return pointer; },
    get grid() { return grid; },
    get resolution() { return res; },
    request,
  };
  el.api = api;

  function paintCrumbs() {
    const c = M.comp();
    crumbs.replaceChildren(c ? h('span', icon('comp', 13), ` 컴포지션: ${c.name}`) : '');
  }

  M.on('change', () => request());
  M.on('time', () => request());
  M.on('view', () => request());
  M.on('selection', () => request(false));
  M.on('tool', () => {
    commitText();
    stage.dataset.tool = M.ui.tool;
    request(false);
  });
  M.on('comp', () => {
    commitText();
    paintCrumbs();
    paintZoomSel();
    request();
  });
  M.on('play', () => request(false));
  new ResizeObserver(() => request()).observe(stage);
  stage.dataset.tool = M.ui.tool;
  paintCrumbs();
  paintZoomSel();
  return el;
}
