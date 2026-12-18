// 그래프 편집기 (Shift+F3, or the graph button of the timeline): the value graph (값 그래프) and the
// speed graph (속도 그래프) of the properties being worked on, drawn over the timeline's track area
// with the same time scale. Keyframes are selected and dragged in both graphs (Shift: one
// direction only); in the value graph the bezier tangents, in the speed graph the influence
// handles (speed up and down, influence sideways) shape the easing. Alt drags one side alone.
// The bar at the bottom: graph type, 스냅, 자동 확대/축소 높이, fit, the interpolation buttons
// (정지 / 선형 / 자동 베지어), the easy ease buttons and 키프레임 속도….
//
// Shown properties: the ones with selected keyframes and the last clicked property; with neither,
// every animated property of the selected layers.

import { h, clamp } from '../../util.js';
import { showMenu } from '../../ui/common.js';
import { icon } from '../../ui/icons.js';
import { M } from '../core.js';
import { getProp, defOf, dimsOf, isHoldType, allPropNodes } from '../props.js';
import { valueAt } from '../eval.js';
import { compTime, layerTime } from '../model.js';
import * as K from '../keys.js';
import { keyframeMenu } from './keymenu.js';
import { timelineHooks } from './timeline.js';

const DIM_COLORS = ['#e2544f', '#58c35c', '#4f8fe2'];
const PROP_COLORS = ['#e8c547', '#4fb3e8', '#e8735f', '#7bd88f', '#c08ae8', '#e8a04f', '#5fd0c4'];
const raw = (prop, def, lt) => valueAt({ value: prop.value, keys: prop.keys }, def, lt);
const speedOf = (e, d) => (Array.isArray(e?.speed) ? e.speed[d] ?? 0 : e?.speed ?? 0);

/** The slope at key i used by 'auto' eases (as eval.js computes it). */
function autoSpeed(keys, i, d, spatial) {
  const a = keys[i - 1];
  const b = keys[i + 1];
  if (!a || !b) return 0;
  if (spatial) return Math.hypot(...b.v.map((x, k) => x - a.v[k])) / (b.t - a.t);
  return ((d == null ? b.v : b.v[d]) - (d == null ? a.v : a.v[d])) / (b.t - a.t);
}

/** Speed and influence of one side of a key for dimension d (null: no handle on that side). */
function sideOf(keys, i, side, d, def) {
  const k = keys[i];
  const nb = keys[side === 'o' ? i + 1 : i - 1];
  if (!nb) return null;
  const e = k[side] || { type: 'linear' };
  if (e.type === 'hold' || e.type === 'linear' || (side === 'i' && keys[i - 1]?.o?.type === 'hold')) return null;
  const dt = Math.abs(nb.t - k.t);
  if (e.type === 'auto') return { speed: autoSpeed(keys, i, def.spatial ? null : d, def.spatial), infl: 16.667, dt };
  return { speed: speedOf(e, def.spatial ? 0 : d), infl: e.influence ?? 33.333, dt };
}

function niceStep(span, px) {
  const raw0 = span / Math.max(1, px / 40);
  const p = Math.pow(10, Math.floor(Math.log10(raw0)));
  const m = raw0 / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

export function installGraphEditor(timeline) {
  const api = timeline.api;
  const canvas = h('canvas.mo-graph-cv');
  const typeSel = h('select.mo-graph-type', { title: '그래프 유형', 'aria-label': '그래프 유형' },
    h('option', { value: 'auto' }, '그래프 자동 선택'), h('option', { value: 'value' }, '값 그래프 편집'), h('option', { value: 'speed' }, '속도 그래프 편집'));
  const btn = (ic, title, fn, label = null) => h('button.mo-graph-btn', { title, 'aria-label': title, onclick: fn }, ic ? icon(ic, 14) : null, label);
  const snapBtn = btn('magnet', '스냅', () => { snap = !snap; snapBtn.classList.toggle('on', snap); });
  const autoBtn = btn('maximize', '자동 확대/축소 높이', () => { autoFit = !autoFit; autoBtn.classList.toggle('on', autoFit); paint(); });
  const sel = () => K.resolveKeys();
  const runKeys = (label, fn) => () => {
    const list = sel();
    if (list.length) M.edit(label, () => fn(list));
  };
  const bar = h('div.mo-graph-bar', typeSel, snapBtn, autoBtn,
    btn('frameTool', '모두 화면에 맞추기', () => fit(false)),
    btn(null, '선택 항목 화면에 맞추기', () => fit(true), '선택'),
    h('span.mo-graph-sep'),
    btn(null, '선택한 키프레임을 정지로 변환', runKeys('정지로 변환', (l) => K.setInterpolation(l, 'hold', 'o')), '정지'),
    btn(null, '선택한 키프레임을 선형으로 변환', runKeys('선형으로 변환', (l) => K.setInterpolation(l, 'linear')), '선형'),
    btn(null, '선택한 키프레임을 자동 베지어로 변환', runKeys('자동 베지어로 변환', (l) => K.setInterpolation(l, 'auto')), '자동'),
    h('span.mo-graph-sep'),
    btn('ease', '천천히 들어오고 나가기 (F9)', runKeys('천천히 들어오고 나가기', (l) => K.easeKeys(l, 'both'))),
    btn(null, '천천히 들어오기 (Shift+F9)', runKeys('천천히 들어오기', (l) => K.easeKeys(l, 'in')), '들어오기'),
    btn(null, '천천히 나가기 (Ctrl+Shift+F9)', runKeys('천천히 나가기', (l) => K.easeKeys(l, 'out')), '나가기'),
    btn(null, '키프레임 속도… (Ctrl+Shift+K)', () => M.dialogs.keyVelocity(), '속도…'),
    h('span.grow'),
    h('span.mo-graph-hint', '키프레임을 끌어 옮기기 · 핸들로 가속 조절 · Alt: 한쪽만'));
  const marquee = h('div.mo-graph-marquee', { hidden: true });
  const el = h('div.mo-graph', { hidden: true }, canvas, marquee, bar);
  api.body.insertBefore(el, api.body.querySelector('.mo-tl-overlay'));
  const toggleBtn = h('button.mo-sw-master', { title: '그래프 편집기 (Shift+F3)', 'aria-label': '그래프 편집기', onclick: () => toggle() }, icon('graph', 15));
  timeline.querySelector('.mo-tl-time')?.append(toggleBtn);

  let on = false;
  let snap = true;
  let autoFit = true;
  let yr = { min: 0, max: 100 };
  let list = [];
  let hits = [];
  let dragging = false;
  let selfSelect = false;
  snapBtn.classList.add('on');
  autoBtn.classList.add('on');

  // ---------------------------------------------------------------- what is shown
  function collect() {
    const map = new Map();
    const add = (layer, path) => {
      const prop = getProp(layer, path);
      if (!prop?.keys?.length) return;
      const def = defOf(layer, path);
      if (!def || isHoldType(def) || def.type === 'color' || !dimsOf(def)) return;
      map.set(`${layer.id}|${path}`, { layer, path, prop, def });
    };
    for (const r of sel()) add(r.layer, r.path);
    const sp = M.ui.selProp;
    const l = sp && M.layer(sp.layer);
    if (l) add(l, sp.path);
    if (!map.size) for (const ly of M.selectedLayers()) for (const n of allPropNodes(ly)) add(ly, n.path);
    list = [...map.values()];
  }
  /** Keep the shown list valid after edits (props may disappear on undo). */
  function refreshList() {
    list = list.map((x) => {
      const layer = M.layer(x.layer.id);
      const prop = layer && getProp(layer, x.path);
      return prop?.keys?.length ? { ...x, layer, prop } : null;
    }).filter(Boolean);
  }

  const kind = () => {
    if (typeSel.value !== 'auto') return typeSel.value;
    // After Effects: position-like properties open in the speed graph, others in the value graph
    return list.length && list.every((x) => x.def.spatial) ? 'speed' : 'value';
  };

  // ---------------------------------------------------------------- geometry
  let W = 1;
  let H = 1;
  const PAD = 14;
  const ty = (v) => PAD + (1 - (v - yr.min) / (yr.max - yr.min || 1)) * (H - PAD * 2);
  const yv = (y) => yr.min + (1 - (y - PAD) / (H - PAD * 2)) * (yr.max - yr.min || 1);
  const tx = (ct) => api.tx(ct);
  const xt = (x) => api.xt(x);

  /** The curve samples of a shown property: per dimension arrays of [x, y-value]. */
  function curves(item, k) {
    const { layer, prop, def } = item;
    const dims = def.spatial ? 1 : dimsOf(def);
    const out = Array.from({ length: dims }, () => []);
    const step = 2;
    let prev = null;
    for (let x = -step; x <= W + step; x += step) {
      const lt = layerTime(layer, xt(x));
      const v = raw(prop, def, lt);
      if (k === 'value') {
        if (def.spatial) {
          // position in the value graph: one curve per axis
          if (out.length < v.length) for (let d = out.length; d < v.length; d++) out.push([]);
          v.forEach((c, d) => out[d].push([x, c]));
        } else if (Array.isArray(v)) v.forEach((c, d) => d < dims && out[d].push([x, c]));
        else out[0].push([x, v]);
      } else if (prev) {
        const dt = (xt(x) - xt(x - step)) || 1e-6;
        if (def.spatial) out[0].push([x - step / 2, Math.hypot(...v.map((c, d) => c - prev[d])) / dt]);
        else if (Array.isArray(v)) v.forEach((c, d) => d < dims && out[d].push([x - step / 2, (c - prev[d]) / dt]));
        else out[0].push([x - step / 2, (v - prev) / dt]);
      }
      prev = v;
    }
    return out;
  }

  function fit(selectedOnly = false) {
    const k = kind();
    let lo = Infinity;
    let hi = -Infinity;
    const keySel = new Set(sel().map((r) => r.ref));
    for (const item of list) {
      if (selectedOnly) {
        for (const key of item.prop.keys) {
          if (!keySel.has(K.keyRef(item.layer, item.path, key))) continue;
          const vals = k === 'value' ? [].concat(key.v) : [0, ...[0, 1, 2].map((d) => sideOf(item.prop.keys, item.prop.keys.indexOf(key), 'o', d, item.def)?.speed ?? 0)];
          for (const v of vals) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
        }
        continue;
      }
      for (const c of curves(item, k)) for (const [, v] of c) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
    if (!Number.isFinite(lo)) { lo = 0; hi = 100; }
    if (k === 'speed') lo = Math.min(lo, 0);
    if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
    const m = (hi - lo) * 0.08;
    yr = { min: lo - m, max: hi + m };
    paint();
  }

  // ---------------------------------------------------------------- drawing
  let raf = 0;
  const schedule = () => {
    if (!on || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      paint();
    });
  };

  function paint() {
    if (!on) return;
    const dpr = window.devicePixelRatio || 1;
    W = Math.max(1, canvas.clientWidth);
    H = Math.max(1, canvas.clientHeight);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#1d1d1d';
    g.fillRect(0, 0, W, H);
    hits = [];
    if (!list.length) {
      g.fillStyle = '#8a8a8a';
      g.font = '12px system-ui, sans-serif';
      g.fillText('속성 이름을 누르거나 키프레임을 선택하면 그 속성의 그래프가 여기 나옵니다.', 12, 24);
      return;
    }
    const k = kind();
    const all = list.map((item) => ({ item, cs: curves(item, k) }));
    if (autoFit && !dragging) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const { cs } of all) for (const c of cs) for (const [, v] of c) if (Number.isFinite(v) && Math.abs(v) < 1e7) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      if (Number.isFinite(lo)) {
        if (k === 'speed') lo = Math.min(lo, 0);
        if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
        const m = (hi - lo) * 0.1;
        yr = { min: lo - m, max: hi + m };
      }
    }
    // grid with values
    const step = niceStep(yr.max - yr.min, H);
    g.font = '10px system-ui, sans-serif';
    g.textBaseline = 'bottom';
    for (let v = Math.ceil(yr.min / step) * step; v <= yr.max; v += step) {
      const y = Math.round(ty(v)) + 0.5;
      g.strokeStyle = Math.abs(v) < step / 1e6 ? '#4a4a4a' : '#2b2b2b';
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(W, y);
      g.stroke();
      g.fillStyle = '#7b7b7b';
      g.fillText(`${+v.toFixed(4)}`, 4, y - 1);
    }
    const unit = list.length === 1 ? (k === 'speed' ? `${list[0].def.spatial ? '픽셀' : list[0].def.unit || '단위'}/초` : list[0].def.unit || '') : '';
    g.fillStyle = '#9a9a9a';
    g.textAlign = 'right';
    g.fillText(`${k === 'speed' ? '속도 그래프' : '값 그래프'}${unit ? ` (${unit})` : ''}`, W - 8, H - 4);
    g.textAlign = 'left';
    g.textBaseline = 'top';
    const keySel = new Set(sel().map((r) => r.ref));
    all.forEach(({ item, cs }, pi) => {
      const multi = cs.length > 1;
      cs.forEach((c, d) => {
        g.strokeStyle = multi ? DIM_COLORS[d % 3] : PROP_COLORS[pi % PROP_COLORS.length];
        g.lineWidth = 1.5;
        g.beginPath();
        let started = false;
        for (const [x, v] of c) {
          if (!Number.isFinite(v)) { started = false; continue; }
          const y = clamp(ty(v), -1e4, 1e4);
          if (!started) g.moveTo(x, y);
          else g.lineTo(x, y);
          started = true;
        }
        g.stroke();
      });
      drawKeys(g, item, k, cs.length, keySel, pi);
      // the property name at the left of its first curve
      g.fillStyle = PROP_COLORS[pi % PROP_COLORS.length];
      g.fillText(`${item.layer.name} › ${item.def.name}`, 70, 4 + pi * 13);
    });
  }

  function drawKeys(g, item, k, dims, keySel, pi) {
    const { layer, path, prop, def } = item;
    const keys = prop.keys;
    keys.forEach((key, i) => {
      const ref = K.keyRef(layer, path, key);
      const selected = keySel.has(ref);
      const x = tx(compTime(layer, key.t));
      for (let d = 0; d < dims; d++) {
        let y;
        let yIn = null;
        if (k === 'value') y = ty(def.spatial ? key.v[d] : Array.isArray(key.v) ? key.v[d] : key.v);
        else {
          const sOut = speedAt(item, i, 'o', d);
          const sIn = speedAt(item, i, 'i', d);
          y = ty(sOut ?? sIn ?? 0);
          if (sIn != null && sOut != null && Math.abs(sIn - sOut) > 1e-6) yIn = ty(sIn);
        }
        // handles of the selected keyframes
        if (selected && !(k === 'value' && def.spatial)) {
          for (const side of ['i', 'o']) {
            const s = sideOf(keys, i, side, d, def);
            if (!s) continue;
            const dir = side === 'o' ? 1 : -1;
            const hxT = compTime(layer, key.t + dir * s.dt * (s.infl / 100));
            const hx = tx(hxT);
            const base = k === 'value' ? (Array.isArray(key.v) ? key.v[d] : key.v) : null;
            const hy = k === 'value' ? ty(base + dir * s.speed * s.dt * (s.infl / 100)) : ty(s.speed);
            const ky = k === 'speed' && side === 'i' && yIn != null ? yIn : y;
            g.strokeStyle = '#d8d8d8';
            g.lineWidth = 1;
            g.beginPath();
            g.moveTo(x, ky);
            g.lineTo(hx, hy);
            g.stroke();
            g.fillStyle = '#f2d94e';
            g.beginPath();
            g.arc(hx, hy, 3.5, 0, Math.PI * 2);
            g.fill();
            hits.push({ x: hx, y: hy, kind: side, item, i, d, ref });
          }
        }
        const draw = (yy) => {
          g.fillStyle = selected ? '#f2d94e' : '#1d1d1d';
          g.strokeStyle = selected ? '#f2d94e' : (dims > 1 ? DIM_COLORS[d % 3] : PROP_COLORS[pi % PROP_COLORS.length]);
          g.lineWidth = 1.5;
          g.fillRect(x - 3.5, yy - 3.5, 7, 7);
          g.strokeRect(x - 3.5, yy - 3.5, 7, 7);
          hits.push({ x, y: yy, kind: 'key', item, i, d, ref });
        };
        draw(y);
        if (yIn != null) draw(yIn);
      }
    });
  }

  /** Speed of one side of key i (numeric, as drawn); null when that side has no segment. */
  function speedAt(item, i, side, d) {
    const { prop, def } = item;
    const keys = prop.keys;
    const k = keys[i];
    if (!keys[side === 'o' ? i + 1 : i - 1]) return null;
    // a held segment does not move
    if ((side === 'o' ? k.o : keys[i - 1].o)?.type === 'hold') return 0;
    const e = 1e-4;
    const a = raw(prop, def, side === 'o' ? k.t : k.t - e);
    const b = raw(prop, def, side === 'o' ? k.t + e : k.t);
    if (def.spatial) return Math.hypot(...b.map((c, j) => c - a[j])) / e;
    return ((Array.isArray(b) ? b[d] : b) - (Array.isArray(a) ? a[d] : a)) / e;
  }

  // ---------------------------------------------------------------- editing
  const pt = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const hitAt = (x, y) => {
    let best = null;
    let bd = 7;
    // handles win over keyframes at the same spot
    for (const ht of hits) {
      const dd = Math.hypot(ht.x - x, ht.y - y) - (ht.kind === 'key' ? 0 : 1.5);
      if (dd < bd) {
        bd = dd;
        best = ht;
      }
    }
    return best;
  };

  /** Set the speed of one side for dimension d (arrays for multi-dimension non-spatial values). */
  function setSide(item, key, side, d, speed, infl) {
    const { def } = item;
    const dims = def.spatial ? 0 : dimsOf(def);
    const cur = key[side] || {};
    let sp = speed;
    if (dims > 1) {
      const arr = Array.isArray(cur.speed) ? cur.speed.slice() : Array(dims).fill(cur.type === 'bezier' ? cur.speed ?? 0 : 0);
      if (cur.type === 'auto') {
        const i = item.prop.keys.indexOf(key);
        for (let j = 0; j < dims; j++) arr[j] = autoSpeed(item.prop.keys, i, j, false);
      }
      arr[d] = speed;
      sp = arr;
    }
    key[side] = { type: 'bezier', speed: sp, influence: clamp(infl ?? cur.influence ?? 33.333, 0.1, 100) };
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const [x, y] = pt(e);
    const hit = hitAt(x, y);
    if (!hit) {
      marqueeDrag(e, x, y);
      return;
    }
    selfSelect = true;
    if (hit.kind === 'key') {
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (M.ui.sel.keys.has(hit.ref)) M.ui.sel.keys.delete(hit.ref);
        else M.ui.sel.keys.add(hit.ref);
      } else if (!M.ui.sel.keys.has(hit.ref)) {
        M.ui.sel.keys.clear();
        M.ui.sel.keys.add(hit.ref);
      }
      M.emit('selection');
    }
    selfSelect = false;
    if (hit.item.layer.locked) return;
    if (hit.kind === 'key') keyDrag(e, hit, x, y);
    else handleDrag(e, hit);
  });

  function keyDrag(e, hit, x0, y0) {
    const k = kind();
    const listK = sel().filter((r) => !r.layer.locked);
    const base = K.captureKeyTimes(listK);
    const v0 = new Map(listK.map((r) => [r.key.id, JSON.parse(JSON.stringify({ v: r.key.v, i: r.key.i, o: r.key.o }))]));
    const grabbed = hit.item.prop.keys[hit.i];
    const others = list.flatMap((it) => it.prop.keys.filter((kk) => !listK.some((r) => r.key === kk)).map((kk) => compTime(it.layer, kk.t)));
    let txn = null;
    let axis = null;
    dragging = true;
    track((ev) => {
      const [x, y] = pt(ev);
      if (!txn) {
        if (Math.hypot(x - x0, y - y0) < 3) return;
        txn = M.begin('그래프 편집');
      }
      if (ev.shiftKey && !axis) axis = Math.abs(x - x0) > Math.abs(y - y0) ? 'x' : 'y';
      if (!ev.shiftKey) axis = null;
      // time
      let dt = axis === 'y' ? 0 : xt(x) - xt(x0);
      if (snap && axis !== 'y' && grabbed) {
        const t = compTime(hit.item.layer, base.get(grabbed.id)) + dt;
        const near = [M.time(), ...others].find((s) => Math.abs(tx(s) - tx(t)) < 8);
        if (near != null) dt = near - compTime(hit.item.layer, base.get(grabbed.id));
      }
      K.moveKeys(listK, dt, base);
      // value / speed
      if (axis !== 'x') {
        if (k === 'value') {
          const dv = yv(y) - yv(y0);
          for (const r of listK) {
            const orig = v0.get(r.key.id).v;
            const lim = (x) => clamp(x, r.def?.min ?? -Infinity, r.def?.max ?? Infinity);
            if (Array.isArray(orig)) {
              const nv = orig.slice();
              const d = Math.min(hit.d, nv.length - 1);
              nv[d] = lim(orig[d] + dv);
              r.key.v = nv;
            } else if (typeof orig === 'number') r.key.v = lim(orig + dv);
          }
        } else if (k === 'speed') {
          const s = yv(y);
          const it = hit.item;
          const key = it.prop.keys[hit.i];
          if (key && !isHoldType(it.def)) {
            const o = v0.get(key.id);
            if (o) {
              key.i = JSON.parse(JSON.stringify(o.i));
              key.o = JSON.parse(JSON.stringify(o.o));
            }
            const idx = it.prop.keys.indexOf(key);
            const sp = it.def.spatial ? Math.max(0, s) : s;
            if (idx > 0) setSide(it, key, 'i', hit.d, sp);
            if (idx < it.prop.keys.length - 1) setSide(it, key, 'o', hit.d, sp);
          }
        }
      }
      M.changed('graph');
    }, () => {
      dragging = false;
      txn?.end();
      paint();
    });
  }

  function handleDrag(e, hit) {
    const it = hit.item;
    const keys = it.prop.keys;
    const key = keys[hit.i];
    const side = hit.kind;
    const s0 = sideOf(keys, hit.i, side, hit.d, it.def);
    if (!s0) return;
    const otherSide = side === 'o' ? 'i' : 'o';
    const s1 = sideOf(keys, hit.i, otherSide, hit.d, it.def);
    // continuous: both sides keep the same speed unless Alt is held (or they differ already)
    const linked = !e.altKey && s1 && Math.abs(s1.speed - s0.speed) < 1e-6;
    const k = kind();
    const dir = side === 'o' ? 1 : -1;
    const txn = M.begin('키프레임 속도');
    dragging = true;
    track((ev) => {
      const [x, y] = pt(ev);
      const lt = layerTime(it.layer, xt(x));
      const infl = clamp(((lt - key.t) * dir) / s0.dt * 100, 0.1, 100);
      let speed;
      if (k === 'value') {
        const base = Array.isArray(key.v) ? key.v[hit.d] : key.v;
        const dx = (lt - key.t) || 1e-6;
        speed = (yv(y) - base) / dx;
      } else speed = yv(y);
      if (it.def.spatial) speed = Math.max(0, speed);
      setSide(it, key, side, hit.d, speed, infl);
      if (linked) setSide(it, key, otherSide, hit.d, speed);
      M.changed('graph');
    }, () => {
      dragging = false;
      txn.end();
      paint();
    });
  }

  function marqueeDrag(e, x0, y0) {
    const add = e.shiftKey;
    let moved = false;
    track((ev) => {
      const [x, y] = pt(ev);
      if (!moved && Math.hypot(x - x0, y - y0) < 4) return;
      moved = true;
      Object.assign(marquee.style, { left: `${Math.min(x, x0)}px`, top: `${Math.min(y, y0)}px`, width: `${Math.abs(x - x0)}px`, height: `${Math.abs(y - y0)}px` });
      marquee.hidden = false;
    }, (ev) => {
      marquee.hidden = true;
      const [x, y] = pt(ev);
      selfSelect = true;
      if (!add) M.ui.sel.keys.clear();
      if (moved) {
        const a = { x0: Math.min(x, x0), x1: Math.max(x, x0), y0: Math.min(y, y0), y1: Math.max(y, y0) };
        for (const ht of hits) if (ht.kind === 'key' && ht.x >= a.x0 && ht.x <= a.x1 && ht.y >= a.y0 && ht.y <= a.y1) M.ui.sel.keys.add(ht.ref);
      }
      M.emit('selection');
      selfSelect = false;
    });
  }

  function track(move, up) {
    const mv = (ev) => move(ev);
    const fin = (ev) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', fin);
      window.removeEventListener('pointercancel', fin);
      up(ev);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', fin);
    window.addEventListener('pointercancel', fin);
  }

  canvas.addEventListener('wheel', (e) => {
    if (e.altKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    autoFit = false;
    autoBtn.classList.remove('on');
    const [, y] = pt(e);
    const span = yr.max - yr.min;
    if (e.ctrlKey || e.metaKey) {
      const f = Math.pow(1.0015, e.deltaY);
      const c = yv(y);
      yr = { min: c - (c - yr.min) * f, max: c + (yr.max - c) * f };
    } else {
      const d = (e.deltaY / Math.max(1, H)) * span;
      yr = { min: yr.min - d, max: yr.max - d };
    }
    paint();
  }, { passive: false });

  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const [x, y] = pt(e);
    const hit = hitAt(x, y);
    if (hit?.kind === 'key' && !M.ui.sel.keys.has(hit.ref)) {
      selfSelect = true;
      M.ui.sel.keys.clear();
      M.ui.sel.keys.add(hit.ref);
      M.emit('selection');
      selfSelect = false;
    }
    showMenu([
      ...keyframeMenu(),
      '-',
      { label: '값 그래프 편집', checked: typeSel.value === 'value', action: () => { typeSel.value = 'value'; fit(); } },
      { label: '속도 그래프 편집', checked: typeSel.value === 'speed', action: () => { typeSel.value = 'speed'; fit(); } },
      { label: '그래프 자동 선택', checked: typeSel.value === 'auto', action: () => { typeSel.value = 'auto'; fit(); } },
    ], e.clientX, e.clientY);
  });
  typeSel.addEventListener('change', () => fit());
  typeSel.addEventListener('keydown', (e) => e.stopPropagation());

  // ---------------------------------------------------------------- on / off
  function toggle(force) {
    on = force ?? !on;
    el.hidden = !on;
    toggleBtn.classList.toggle('on', on);
    timeline.classList.toggle('graph-on', on);
    if (on) {
      collect();
      requestAnimationFrame(() => fit());
    }
  }

  M.on('selection', () => {
    if (!on) return;
    if (!selfSelect) collect();
    schedule();
  });
  M.on('change', () => {
    if (!on) return;
    refreshList();
    if (!list.length) collect();
    schedule();
  });
  M.on('comp', () => { if (on) { collect(); schedule(); } });
  timeline.addEventListener('pointerdown', (e) => {
    // a click on a property name shows that property
    if (on && e.target.closest?.('.mo-row.prop .mo-row-l')) setTimeout(() => { collect(); schedule(); }, 0);
  });
  timelineHooks.paint.push(() => schedule());
  new ResizeObserver(() => schedule()).observe(el);

  M.graph = { toggle, get on() { return on; }, fit };
  return M.graph;
}
