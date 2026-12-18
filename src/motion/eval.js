// Evaluation: the value of any property at a time (keyframe interpolation like After Effects:
// linear, bezier easing by speed / influence, auto bezier, hold, spatial paths for position) and
// layer transforms with parenting.
//
// valueAt(prop, def, t)        value of a Prop at layer time t
// transformAt(layer, lt)       { anchor, position, scale, rotation, opacity } at layer time lt
// localMatrix(layer, lt)       DOMMatrix: layer space → parent space
// layerMatrix(comp, layer, t)  DOMMatrix: layer space → comp space (parents included), comp time t
// spatialPath(prop, def)       [{ p0, c0, c1, p1, t0, t1 }] the motion path segments of a spatial prop

import { dimsOf, isHoldType, cloneValue, getProp, PROP_DEFS, TRANSFORM_KEYS } from './props.js';
import { layerTime, layerById } from './model.js';

/** Hook for expressions (added later): fn(prop, def, t, value, ctx) → value. */
export const evalHooks = { expression: null };

const isNum = (v) => typeof v === 'number';
const sub = (a, b) => a.map((x, i) => x - b[i]);
const add = (a, b) => a.map((x, i) => x + b[i]);
const mul = (a, s) => a.map((x) => x * s);
const len = (a) => Math.hypot(...a);

/** Index of the last keyframe at or before t (-1 before the first). */
export function keyIndexAt(keys, t) {
  let lo = 0;
  let hi = keys.length - 1;
  if (!keys.length || t < keys[0].t) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (keys[mid].t <= t + 1e-9) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Value of a Prop at layer time t. ctx is passed to expression hooks ({ layer, comp, project }). */
export function valueAt(prop, def, t, ctx = null) {
  if (!prop) return undefined;
  let v;
  const keys = prop.keys;
  if (!keys?.length) v = prop.value;
  else if (keys.length === 1 || t <= keys[0].t) v = keys[0].v;
  else if (t >= keys[keys.length - 1].t) v = keys[keys.length - 1].v;
  else {
    const i = keyIndexAt(keys, t);
    v = segmentValue(keys, i, t, def);
  }
  if (prop.expr?.enabled && evalHooks.expression) v = evalHooks.expression(prop, def, t, v, ctx);
  return v;
}

// ---------------------------------------------------------------- temporal interpolation

/**
 * Speed (units / second) of an 'auto' ease at key i: the slope between its neighbours, like After
 * Effects' auto bezier (0 at the first and last key). Per dimension for arrays.
 */
function autoSpeed(keys, i, dim, def) {
  const a = keys[i - 1];
  const b = keys[i + 1];
  if (!a || !b) return 0;
  if (def?.spatial) return len(sub(b.v, a.v)) / (b.t - a.t);
  const va = dim == null ? a.v : a.v[dim];
  const vb = dim == null ? b.v : b.v[dim];
  return (vb - va) / (b.t - a.t);
}

const speedOf = (ease, dim) => (Array.isArray(ease.speed) ? ease.speed[dim] ?? 0 : ease.speed ?? 0);

/**
 * One dimension of a segment as a cubic bezier in (time, value): returns the value at time u
 * (0..1 across the segment). d: the change across the segment; out / in: the eases; dt: seconds.
 */
function easeCurve(u, d, dt, out, inn, outSpeed, inSpeed) {
  const linOut = out.type === 'linear';
  const linIn = inn.type === 'linear';
  if (linOut && linIn) return d * u;
  const io = linOut ? 1 / 3 : Math.max(0.001, Math.min(1, (out.influence ?? 33.333) / 100));
  const ii = linIn ? 1 / 3 : Math.max(0.001, Math.min(1, (inn.influence ?? 33.333) / 100));
  const x1 = io;
  const y1 = linOut ? d / 3 : outSpeed * io * dt;
  const x2 = 1 - ii;
  const y2 = linIn ? d - d / 3 : d - inSpeed * ii * dt;
  // solve x(s) = u (x is monotonic for influences within 0..1)
  let s = u;
  for (let k = 0; k < 8; k++) {
    const x = bez(0, x1, x2, 1, s) - u;
    const dx = bezD(0, x1, x2, 1, s);
    if (Math.abs(x) < 1e-6) break;
    if (Math.abs(dx) < 1e-6) break;
    s = Math.min(1, Math.max(0, s - x / dx));
  }
  // a few bisection steps if Newton did not settle
  if (Math.abs(bez(0, x1, x2, 1, s) - u) > 1e-4) {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 30; k++) {
      s = (lo + hi) / 2;
      if (bez(0, x1, x2, 1, s) < u) lo = s;
      else hi = s;
    }
  }
  return bez(0, y1, y2, d, s);
}
const bez = (a, b, c, d, s) => {
  const m = 1 - s;
  return m * m * m * a + 3 * m * m * s * b + 3 * m * s * s * c + s * s * s * d;
};
const bezD = (a, b, c, d, s) => {
  const m = 1 - s;
  return 3 * m * m * (b - a) + 6 * m * s * (c - b) + 3 * s * s * (d - c);
};

function easeOf(keys, i, side, def, dim) {
  const k = keys[i];
  const e = k[side] || { type: 'linear' };
  if (e.type === 'auto') return { e: { type: 'bezier', influence: 16.667 }, speed: autoSpeed(keys, i, dim, def) };
  return { e, speed: speedOf(e, dim ?? 0) };
}

/** Value between keys[i] and keys[i + 1] at layer time t. */
function segmentValue(keys, i, t, def) {
  const k0 = keys[i];
  const k1 = keys[i + 1];
  if (!k1) return k0.v;
  if (isHoldType(def) || k0.o?.type === 'hold') return k0.v;
  const dt = k1.t - k0.t;
  if (dt <= 0) return k1.v;
  const u = (t - k0.t) / dt;
  if (def?.spatial && Array.isArray(k0.v)) {
    const seg = spatialSegment(keys, i);
    const L = seg.length;
    if (L < 1e-9) return cloneValue(k0.v);
    const o = easeOf(keys, i, 'o', def, null);
    const n = easeOf(keys, i + 1, 'i', def, null);
    const s = easeCurve(u, L, dt, o.e, n.e, o.speed, n.speed);
    return pointAtLength(seg, s);
  }
  if (isNum(k0.v)) {
    const o = easeOf(keys, i, 'o', def, null);
    const n = easeOf(keys, i + 1, 'i', def, null);
    return k0.v + easeCurve(u, k1.v - k0.v, dt, o.e, n.e, o.speed, n.speed);
  }
  if (Array.isArray(k0.v)) {
    return k0.v.map((a, d) => {
      const o = easeOf(keys, i, 'o', def, d);
      const n = easeOf(keys, i + 1, 'i', def, d);
      return a + easeCurve(u, (k1.v[d] ?? a) - a, dt, o.e, n.e, o.speed, n.speed);
    });
  }
  return k0.v;
}

// ---------------------------------------------------------------- spatial paths

/** Tangents (to of key i, ti of key i + 1) of a spatial segment: explicit, auto bezier or linear. */
export function segmentTangents(keys, i) {
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const tan = (k, j, side) => {
    const mode = k.sp || 'auto';
    if (mode === 'linear') return k.v.map(() => 0);
    if (mode === 'bezier' && k[side]) return k[side];
    // auto bezier: parallel to the line between the neighbours, a third of the way to the next key
    const prev = keys[j - 1];
    const next = keys[j + 1];
    if (!prev || !next) {
      // ends: a third of the way towards the neighbour (a straight segment)
      const other = side === 'to' ? next : prev;
      return other ? mul(sub(other.v, k.v), 1 / 3) : k.v.map(() => 0);
    }
    const dir = sub(next.v, prev.v);
    const dl = len(dir);
    if (dl < 1e-9) return k.v.map(() => 0);
    const to = side === 'to' ? next : prev;
    const reach = len(sub(to.v, k.v)) / 3;
    return mul(dir, (side === 'to' ? 1 : -1) * reach / dl);
  };
  return { to: tan(k0, i, 'to'), ti: tan(k1, i + 1, 'ti') };
}

const LUT_N = 24;

/** A spatial segment with an arc-length table: { p0, c0, c1, p1, lut: [cumulative lengths], length }. */
export function spatialSegment(keys, i) {
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const { to, ti } = segmentTangents(keys, i);
  const p0 = k0.v;
  const p1 = k1.v;
  const c0 = add(p0, to);
  const c1 = add(p1, ti);
  const lut = [0];
  let prev = p0;
  let total = 0;
  for (let n = 1; n <= LUT_N; n++) {
    const s = n / LUT_N;
    const p = p0.map((_, d) => bez(p0[d], c0[d], c1[d], p1[d], s));
    total += len(sub(p, prev));
    lut.push(total);
    prev = p;
  }
  return { p0, c0, c1, p1, lut, length: total, t0: k0.t, t1: k1.t };
}

/** The point at arc length s along a segment. */
export function pointAtLength(seg, s) {
  const { lut, p0, c0, c1, p1 } = seg;
  let n = 1;
  while (n < LUT_N && lut[n] < s) n++;
  const a = lut[n - 1];
  const b = lut[n];
  const f = b > a ? (s - a) / (b - a) : 0;
  const u = (n - 1 + Math.min(1, Math.max(0, f))) / LUT_N;
  return p0.map((_, d) => bez(p0[d], c0[d], c1[d], p1[d], u));
}

/** The motion path of a spatial prop: one segment per pair of keyframes. */
export function spatialPath(prop) {
  const keys = prop?.keys || [];
  const out = [];
  for (let i = 0; i + 1 < keys.length; i++) out.push(spatialSegment(keys, i));
  return out;
}

// ---------------------------------------------------------------- transforms

const TDEFS = Object.fromEntries(TRANSFORM_KEYS.map((k) => [k, PROP_DEFS[`transform.${k}`]]));

/** The 변형 values of a layer at layer time lt. */
export function transformAt(layer, lt, ctx = null) {
  const tr = layer.props.transform;
  const out = {};
  for (const k of TRANSFORM_KEYS) out[k] = valueAt(tr[k], TDEFS[k], lt, ctx);
  return out;
}

/** Layer space → parent space: translate(position) · rotate · scale · translate(-anchor). */
export function matrixOf(tr) {
  const m = new DOMMatrix();
  m.translateSelf(tr.position[0], tr.position[1]);
  if (tr.rotation) m.rotateSelf(tr.rotation);
  m.scaleSelf(tr.scale[0] / 100, tr.scale[1] / 100);
  m.translateSelf(-tr.anchor[0], -tr.anchor[1]);
  return m;
}

export const localMatrix = (layer, lt, ctx = null) => matrixOf(transformAt(layer, lt, ctx));

/** Layer space → comp space at comp time t, through the parent chain (each parent at its own layer time). */
export function layerMatrix(comp, layer, t, ctx = null) {
  let m = localMatrix(layer, layerTime(layer, t), ctx);
  let p = layer.parent ? layerById(comp, layer.parent) : null;
  const seen = new Set([layer.id]);
  while (p && !seen.has(p.id)) {
    seen.add(p.id);
    m = localMatrix(p, layerTime(p, t), ctx).multiply(m);
    p = p.parent ? layerById(comp, p.parent) : null;
  }
  return m;
}

/** The comp-space matrix of a layer's parent chain only (identity without parent). */
export function parentMatrix(comp, layer, t, ctx = null) {
  const p = layer.parent ? layerById(comp, layer.parent) : null;
  return p ? layerMatrix(comp, p, t, ctx) : new DOMMatrix();
}

/** The value of a property of a layer at comp time t. */
export function propValueAtComp(layer, path, def, t, ctx = null) {
  return valueAt(getProp(layer, path), def, layerTime(layer, t), ctx);
}

/** Decompose a 2D matrix into { rotation (degrees), scaleX, scaleY } (no skew assumed). */
export function decompose(m) {
  const sx = Math.hypot(m.a, m.b);
  const det = m.a * m.d - m.b * m.c;
  const sy = sx ? det / sx : Math.hypot(m.c, m.d);
  return { rotation: (Math.atan2(m.b, m.a) * 180) / Math.PI, scaleX: sx, scaleY: sy };
}
