// Expressions (표현식) at run time: the After Effects expression API on top of exprlang.js, plugged
// into eval.js through evalHooks.expression.
//
// Prop.expr = { text, enabled, error? }   error: the message of the last failure; like After
// Effects, a failing expression is switched off (enabled = false) until it is edited again.
//
// API (names as in After Effects): time, value, index, name, thisComp, thisLayer, thisProperty,
// comp(name), transform / position / scale / rotation / opacity / anchorPoint, effect(name)(param),
// content(name), text.sourceText, text.animator(name), inPoint, outPoint, startTime, width,
// height, parent, hasParent, toComp, fromComp, toWorld, fromWorld, sourceRectAtTime,
// valueAtTime, velocity, speed, velocityAtTime, speedAtTime, numKeys, key(n), nearestKey(t),
// wiggle, smooth, loopIn / loopOut (cycle, pingpong, offset, continue), loopInDuration /
// loopOutDuration, linear, ease, easeIn, easeOut, clamp, random, seedRandom, gaussRandom, noise,
// add, sub, mul, div, length, normalize, dot, cross, degreesToRadians, radiansToDegrees,
// timeToFrames, framesToTime, timeToTimecode, posterizeTime, rgbToHsl, hslToRgb, hexToRgb.
// Random numbers and wiggle are deterministic: the same property gives the same result at the same
// time, so renders match the preview. Results are cached per property and time until the project
// changes.

import { M } from './core.js';
import { evalHooks, valueAt, layerMatrix } from './eval.js';
import { defOf, dimsOf } from './props.js';
import { layerTime, compTime } from './model.js';
import { layerContentBounds } from './render.js';
import { compile, ExprError, FORBIDDEN_KEYS, SAFE_GLOBALS } from './exprlang.js';
import { EFFECTS } from './effects.js';

// ---------------------------------------------------------------- owners of props

let owners = new WeakMap();
let indexedProject = null;
let indexedGen = -1;
let gen = 0;

function walkProps(o, path, fn) {
  if (Array.isArray(o)) {
    for (const it of o) if (it && typeof it === 'object' && it.id) walkProps(it, path ? `${path}.${it.id}` : it.id, fn);
    return;
  }
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (!v || typeof v !== 'object') continue;
    const p = path ? `${path}.${k}` : k;
    if (!Array.isArray(v) && ('value' in v || 'keys' in v)) fn(v, p);
    else walkProps(v, p, fn);
  }
}

function reindex() {
  owners = new WeakMap();
  indexedProject = M.project;
  indexedGen = gen;
  for (const it of Object.values(M.project.items)) {
    if (it.type !== 'comp') continue;
    for (const layer of it.layers) walkProps(layer.props, '', (prop, path) => owners.set(prop, { layer, comp: it, path }));
  }
}

/** { layer, comp, path } of a Prop of the open project (null when it is not part of it). */
export function ownerOf(prop) {
  let o = indexedProject === M.project ? owners.get(prop) : null;
  if (!o && indexedGen !== gen) {
    reindex();
    o = owners.get(prop);
  }
  return o || null;
}

// ---------------------------------------------------------------- numbers

const un = (x) => (x instanceof Number || x instanceof String ? x.valueOf() : x);
function vop(a, b, f) {
  a = un(a);
  b = un(b);
  const A = Array.isArray(a);
  const B = Array.isArray(b);
  if (!A && !B) return f(a, b);
  const n = Math.max(A ? a.length : 0, B ? b.length : 0);
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = f(A ? un(a[i]) ?? 0 : a, B ? un(b[i]) ?? 0 : b);
  return out;
}
const isStr = (x) => typeof x === 'string';
const vadd = (a, b) => {
  a = un(a);
  b = un(b);
  return isStr(a) || isStr(b) ? `${a}${b}` : vop(a, b, (x, y) => x + y);
};
const vsub = (a, b) => vop(a, b, (x, y) => x - y);
const vmul = (a, b) => vop(a, b, (x, y) => x * y);
const vdiv = (a, b) => vop(a, b, (x, y) => x / y);
const vlen = (a, b) => {
  const d = b === undefined ? un(a) : vsub(a, b);
  return Array.isArray(d) ? Math.hypot(...d) : Math.abs(d);
};

function hash32(a, b) {
  let x = (a ^ 0x9e3779b9) + Math.imul(b | 0, 0x85ebca6b) | 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}
const r01 = (a, b) => hash32(a, b) / 4294967296;
export function strHash(s) {
  let x = 2166136261;
  for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619);
  return x >>> 0;
}
/** Smooth 1D gradient noise in about -1..1 (the same seed and x give the same value). */
export function noise1(seed, x) {
  const i = Math.floor(x);
  const f = x - i;
  const g0 = r01(seed, i) * 2 - 1;
  const g1 = r01(seed, i + 1) * 2 - 1;
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  return (g0 * f * (1 - u) + g1 * (f - 1) * u) * 2;
}
/** wiggle noise of one dimension: octaves of noise1. */
export function wiggleNoise(seed, t, freq, octaves = 1, mult = 0.5) {
  let s = 0;
  let a = 1;
  let f = freq;
  // a phase per seed so whole seconds are not lattice points (where gradient noise is 0)
  const phase = (seed % 997) * 0.6180339;
  for (let o = 0; o < Math.max(1, Math.min(10, octaves | 0)); o++) {
    s += noise1(seed + o * 7919, t * f + phase) * a;
    a *= mult;
    f *= 2;
  }
  return s;
}

const easeInF = (u) => u * u * (2 - u);
const easeOutF = (u) => 1 - easeInF(1 - u);
const easeF = (u) => u * u * (3 - 2 * u);
function interp(shape, args) {
  let [t, tMin, tMax, v1, v2] = args.map(un);
  if (args.length === 3) {
    v1 = tMin;
    v2 = tMax;
    tMin = 0;
    tMax = 1;
  }
  if (args.length === 1) return shape(Math.max(0, Math.min(1, t)));
  let u = tMax === tMin ? (t >= tMax ? 1 : 0) : (t - tMin) / (tMax - tMin);
  if (tMax < tMin) u = (t - tMax) / (tMin - tMax);
  u = shape(Math.max(0, Math.min(1, u)));
  return vop(v1, v2, (a, b) => a + (b - a) * u);
}

function rgbToHsl(c) {
  const [r, g, b, a = 1] = un(c);
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l, a];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l, a];
}
function hslToRgb(c) {
  const [h, s, l, a = 1] = un(c);
  if (!s) return [l, l, l, a];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    t = ((t % 1) + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3), a];
}

// ---------------------------------------------------------------- property access

/** The keyframed value without the expression. */
const rawAt = (prop, def, lt) => valueAt({ value: prop.value, keys: prop.keys }, def, lt);

/** A value handed to expressions: numbers become Number objects and arrays copies, both carrying the property methods. */
function wrapValue(v, methods) {
  let w;
  if (Array.isArray(v)) w = v.slice();
  else if (typeof v === 'number') w = new Number(v);
  else if (typeof v === 'boolean') w = new Boolean(v);
  else if (typeof v === 'string') w = new String(v);
  else if (v && typeof v === 'object' && typeof v.text === 'string') {
    // a text document: behaves as its text, with the style as properties
    w = new String(v.text);
    Object.assign(w, { text: v.text, fontSize: v.size, font: v.font, fillColor: v.fill, strokeColor: v.stroke, strokeWidth: v.strokeWidth, tracking: v.tracking, leading: v.leading, allCaps: v.allCaps });
  } else return v;
  return Object.assign(w, methods);
}

const stack = new Set();

/**
 * Property object for expressions: its value (wrapped) with valueAtTime, velocity, key… .
 * self: the property the expression belongs to (valueAtTime reads its keyframes, not itself).
 */
function propApi(E, layer, path, self = false) {
  const prop = walkPath(layer.props, path);
  if (!prop) throw new ExprError(`속성을 찾을 수 없습니다: ${path}`);
  // the expression's own property reads its keyframes (After Effects: transform.rotation in its own expression)
  if (prop === E.prop) self = true;
  const def = defOf(layer, path) || {};
  const at = (t) => {
    const lt = layerTime(layer, un(t));
    return self ? rawAt(prop, def, lt) : valueAt(prop, def, lt);
  };
  const keys = prop.keys || [];
  const vel = (t) => {
    const d = 1 / 1000;
    return vdiv(vsub(at(un(t) + d), at(un(t) - d)), 2 * d);
  };
  const key = (n) => {
    const k = keys[un(n) - 1];
    if (!k) throw new ExprError(`키프레임 ${n}번이 없습니다 (키프레임 수: ${keys.length})`);
    return wrapValue(k.v, { time: compTime(layer, k.t), value: k.v, index: un(n) });
  };
  const loop = (dir, type = 'cycle', n = 0, dur = 0) => {
    const t = E.h.time;
    const lt = layerTime(layer, t);
    if (keys.length < 2) return at(t);
    const last = dir > 0 ? keys[keys.length - 1] : keys[0];
    if ((dir > 0 && lt <= last.t) || (dir < 0 && lt >= last.t)) return at(t);
    n = un(n) | 0;
    let other;
    if (dur > 0) {
      const ot = dir > 0 ? last.t - dur : last.t + dur;
      other = { t: ot, v: rawAt(prop, def, ot) };
    } else {
      const k = n > 0 ? Math.min(keys.length - 1, n) : keys.length - 1;
      other = dir > 0 ? keys[keys.length - 1 - k] : keys[k];
    }
    const a = dir > 0 ? other : last;
    const b = dir > 0 ? last : other;
    const p = b.t - a.t;
    if (p <= 0) return at(t);
    const v = (x) => rawAt(prop, def, x);
    if (type === 'continue') {
      const d = 1 / 1000;
      const slope = dir > 0 ? vdiv(vsub(v(b.t), v(b.t - d)), d) : vdiv(vsub(v(a.t + d), v(a.t)), d);
      return vadd(v(last.t), vmul(slope, lt - last.t));
    }
    const rel = lt - a.t;
    const cyc = Math.floor(rel / p);
    let f = rel - cyc * p;
    if (type === 'pingpong' && cyc % 2) f = p - f;
    const base = v(a.t + f);
    if (type === 'offset') return vadd(base, vmul(vsub(v(b.t), v(a.t)), cyc));
    return base;
  };
  const seed = strHash(`${layer.id}|${path}`);
  const methods = {
    valueAtTime: (t) => at(t),
    velocityAtTime: (t) => vel(t),
    speedAtTime: (t) => vlen(vel(t)),
    get velocity() { return vel(E.h.time); },
    get speed() { return vlen(vel(E.h.time)); },
    numKeys: keys.length,
    name: def.name || path.split('.').pop(),
    key,
    nearestKey: (t) => {
      if (!keys.length) throw new ExprError('키프레임이 없습니다');
      const lt = layerTime(layer, un(t));
      let best = 0;
      keys.forEach((k, i) => { if (Math.abs(k.t - lt) < Math.abs(keys[best].t - lt)) best = i; });
      return key(best + 1);
    },
    wiggle: (freq, amp, octaves = 1, mult = 0.5, t = E.h.time) => {
      const base = at(t);
      const w = (d) => wiggleNoise(seed + d * 1013, un(t), un(freq), un(octaves), un(mult)) * un(amp);
      return Array.isArray(base) ? base.map((x, d) => x + w(d)) : base + w(0);
    },
    smooth: (width = 0.2, samples = 5, t = E.h.time) => {
      const n = Math.max(1, un(samples) | 0);
      let s = 0;
      for (let i = 0; i < n; i++) s = i ? vadd(s, at(un(t) - un(width) / 2 + (n > 1 ? (un(width) * i) / (n - 1) : 0))) : at(un(t) - (n > 1 ? un(width) / 2 : 0));
      return vdiv(s, n);
    },
    loopOut: (type, n) => loop(1, type, n),
    loopIn: (type, n) => loop(-1, type, n),
    loopOutDuration: (type = 'cycle', d = 0) => loop(1, type, 0, un(d) || 0),
    loopInDuration: (type = 'cycle', d = 0) => loop(-1, type, 0, un(d) || 0),
  };
  return wrapValue(at(E.h.time), methods);
}

function walkPath(root, path) {
  let o = root;
  for (const seg of String(path).split('.')) {
    if (o == null) return undefined;
    o = Array.isArray(o) ? o.find((x) => x && x.id === seg) : o[seg];
  }
  return o;
}

const TR_NAMES = { position: 'position', scale: 'scale', rotation: 'rotation', opacity: 'opacity', anchorPoint: 'anchor' };

function transformApi(E, layer, base = 'transform') {
  const o = {};
  for (const [n, k] of Object.entries(TR_NAMES)) Object.defineProperty(o, n, { enumerable: true, get: () => propApi(E, layer, `${base}.${k}`) });
  Object.defineProperty(o, 'zRotation', { get: () => o.rotation });
  return o;
}

function findByName(list, n, what) {
  const x = un(n);
  const hit = typeof x === 'number' ? list[x - 1] : list.find((it) => it.name === x);
  if (!hit) throw new ExprError(`${what} "${x}"이(가) 없습니다`);
  return hit;
}

/** content("그룹 1").content("사각형 패스 1").size … of shape layers. */
function contentApi(E, layer, list, base) {
  return (n) => {
    const it = findByName(list || [], n, '모양');
    const path = `${base}.${it.id}`;
    const o = { name: it.name };
    if (Array.isArray(it.contents)) {
      o.content = contentApi(E, layer, it.contents, `${path}.contents`);
      o.numProperties = it.contents.length;
    }
    if (it.transform) o.transform = transformApi(E, layer, `${path}.transform`);
    for (const k of Object.keys(it)) {
      const v = it[k];
      if (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v) Object.defineProperty(o, k, { enumerable: true, get: () => propApi(E, layer, `${path}.${k}`) });
    }
    return o;
  };
}

function effectApi(E, layer) {
  return (n) => {
    const inst = findByName(layer.props.effects || [], n, '효과');
    const def = EFFECTS[inst.effect];
    const param = (p) => {
      const x = un(p);
      const pd = typeof x === 'number' ? def?.params[x - 1] : def?.params.find((q) => q.name === x || q.id === x);
      if (!pd) throw new ExprError(`효과 "${inst.name}"에 "${x}" 속성이 없습니다`);
      return propApi(E, layer, `effects.${inst.id}.params.${pd.id}`);
    };
    param.param = param;
    Object.defineProperty(param, 'name', { value: inst.name });
    param.active = inst.enabled !== false;
    return param;
  };
}

function textApi(E, layer) {
  const t = layer.props.text;
  if (!t) return undefined;
  const o = {};
  Object.defineProperty(o, 'sourceText', { get: () => propApi(E, layer, 'text.sourceText') });
  o.animator = (n) => {
    const a = findByName(t.animators || [], n, '애니메이터');
    const base = `text.animators.${a.id}`;
    const property = {};
    for (const k of Object.keys(a.props || {})) Object.defineProperty(property, k, { enumerable: true, get: () => propApi(E, layer, `${base}.props.${k}`) });
    const selector = (m) => {
      const s = findByName(a.selectors || [], m, '선택기');
      const so = { name: s.name };
      for (const k of Object.keys(s)) if (s[k] && typeof s[k] === 'object' && 'value' in s[k]) Object.defineProperty(so, k, { enumerable: true, get: () => propApi(E, layer, `${base}.selectors.${s.id}.${k}`) });
      return so;
    };
    return { name: a.name, property, selector };
  };
  return o;
}

function layerApi(E, comp, layer) {
  const L = {
    name: layer.name,
    get index() { return comp.layers.indexOf(layer) + 1; },
    inPoint: layer.inPoint,
    outPoint: layer.outPoint,
    startTime: layer.startTime,
    hasParent: !!layer.parent,
    get parent() {
      const p = comp.layers.find((l) => l.id === layer.parent);
      if (!p) throw new ExprError(`"${layer.name}"에 상위 레이어가 없습니다`);
      return layerApi(E, comp, p);
    },
    get width() { return layerContentBounds(M.project, layer, layerTime(layer, E.h.time))?.w ?? 0; },
    get height() { return layerContentBounds(M.project, layer, layerTime(layer, E.h.time))?.h ?? 0; },
    get transform() { return transformApi(E, layer); },
    effect: effectApi(E, layer),
    content: contentApi(E, layer, layer.props.contents, 'contents'),
    get text() { return textApi(E, layer); },
    toComp: (p, t = E.h.time) => {
      const q = layerMatrix(comp, layer, un(t)).transformPoint(new DOMPoint(un(p)[0], un(p)[1]));
      return [q.x, q.y];
    },
    fromComp: (p, t = E.h.time) => {
      const q = layerMatrix(comp, layer, un(t)).inverse().transformPoint(new DOMPoint(un(p)[0], un(p)[1]));
      return [q.x, q.y];
    },
    sourceRectAtTime: (t = E.h.time) => {
      const b = layerContentBounds(M.project, layer, layerTime(layer, un(t))) || { x: 0, y: 0, w: 0, h: 0 };
      return { top: b.y, left: b.x, width: b.w, height: b.h };
    },
  };
  L.toWorld = L.toComp;
  L.fromWorld = L.fromComp;
  for (const [n, k] of Object.entries(TR_NAMES)) Object.defineProperty(L, n, { enumerable: true, get: () => propApi(E, layer, `transform.${k}`) });
  return L;
}

function compApi(E, comp) {
  return {
    name: comp.name,
    width: comp.width,
    height: comp.height,
    duration: comp.duration,
    frameDuration: 1 / (comp.fps || 30),
    numLayers: comp.layers.length,
    pixelAspect: 1,
    displayStartTime: 0,
    layer: (n, rel) => {
      if (n && typeof n === 'object' && rel != null) n = un(n.index) + un(rel);
      return layerApi(E, comp, findByName(comp.layers, n, '레이어'));
    },
  };
}

// ---------------------------------------------------------------- the API object

const GLOBALS = new Set([Math, JSON, Number, String, Array, Boolean, Date]);
const plain = (o) => {
  const p = Object.getPrototypeOf(o);
  return p === Array.prototype || p === Object.prototype || p === null;
};
let loopCount = 0;
const guard = () => {
  if (++loopCount > 2e6) throw new ExprError('반복문이 너무 오래 돕니다 (무한 반복?)');
};
const keyOk = (k) => {
  const s = typeof k === 'symbol' ? '' : String(un(k));
  if (typeof k === 'symbol' || FORBIDDEN_KEYS.has(s)) throw new ExprError(`'${s || 'symbol'}'은(는) 표현식에서 쓸 수 없습니다`);
  return s;
};

const HELPERS = {
  __add: vadd, __sub: vsub, __mul: vmul, __div: vdiv,
  __neg: (a) => vop(a, 0, (x) => -x),
  __key: keyOk,
  __get: (o, k) => {
    keyOk(k);
    const v = o[un(k)];
    return typeof v === 'function' ? v.bind(o) : v;
  },
  __set: (o, k, v) => {
    keyOk(k);
    if (o == null || typeof o !== 'object' || GLOBALS.has(o) || !plain(o)) throw new ExprError('이 값은 바꿀 수 없습니다');
    o[un(k)] = v;
    return v;
  },
  __call: (o, k, args) => {
    const f = HELPERS.__get(o, k);
    if (typeof f !== 'function') throw new ExprError(`${String(un(k))}은(는) 함수가 아닙니다`);
    return f(...args);
  },
  __g: guard,
};

/** Build the API for one evaluation. E = { h, layer, comp, prop, def, path, lt, seed, rng }. */
function makeApi(E) {
  const { layer, comp, path } = E;
  const fps = comp.fps || 30;
  const rng = { seed: E.seed, timeless: false, n: 0 };
  const rand = () => {
    const frame = rng.timeless ? 0 : Math.round(E.h.time * fps);
    return r01(hash32(rng.seed, frame), rng.n++);
  };
  const randArgs = (gen, args) => {
    const [a, b] = args.map(un);
    if (a === undefined) return gen();
    const lo = b === undefined ? (Array.isArray(a) ? a.map(() => 0) : 0) : a;
    const hi = b === undefined ? a : b;
    return vop(lo, hi, (x, y) => x + (y - x) * gen());
  };
  const gauss = () => {
    let u = 0;
    while (u < 1e-9) u = rand();
    const n = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
    return Math.max(0, Math.min(1, 0.5 + n * 0.3));
  };
  let thisLayer = null;
  let thisProperty = null;
  const me = () => (thisProperty ||= propApi(E, layer, path, true));
  const lay = () => (thisLayer ||= layerApi(E, comp, layer));
  const h = {
    ...HELPERS,
    time: compTime(layer, E.lt),
    value: wrapValue(E.value, {}),
    get thisComp() { return compApi(E, comp); },
    get thisLayer() { return lay(); },
    get thisProperty() { return me(); },
    comp: (n) => {
      const c = Object.values(M.project.items).find((it) => it.type === 'comp' && it.name === un(n));
      if (!c) throw new ExprError(`컴포지션 "${un(n)}"이(가) 없습니다`);
      return compApi(E, c);
    },
    get index() { return comp.layers.indexOf(layer) + 1; },
    get name() { return layer.name; },
    get inPoint() { return layer.inPoint; },
    get outPoint() { return layer.outPoint; },
    get startTime() { return layer.startTime; },
    get hasParent() { return !!layer.parent; },
    get parent() { return lay().parent; },
    get width() { return lay().width; },
    get height() { return lay().height; },
    get transform() { return lay().transform; },
    get position() { return lay().position; },
    get scale() { return lay().scale; },
    get rotation() { return lay().rotation; },
    get opacity() { return lay().opacity; },
    get anchorPoint() { return lay().anchorPoint; },
    get text() { return lay().text; },
    effect: (n) => lay().effect(n),
    content: (n) => lay().content(n),
    toComp: (p, t) => lay().toComp(p, t),
    fromComp: (p, t) => lay().fromComp(p, t),
    toWorld: (p, t) => lay().toComp(p, t),
    fromWorld: (p, t) => lay().fromComp(p, t),
    sourceRectAtTime: (t) => lay().sourceRectAtTime(t),
    valueAtTime: (t) => me().valueAtTime(t),
    velocityAtTime: (t) => me().velocityAtTime(t),
    speedAtTime: (t) => me().speedAtTime(t),
    get velocity() { return me().velocity; },
    get speed() { return me().speed; },
    get numKeys() { return me().numKeys; },
    key: (n) => me().key(n),
    nearestKey: (t) => me().nearestKey(t),
    wiggle: (...a) => me().wiggle(...a),
    smooth: (...a) => me().smooth(...a),
    loopOut: (type = 'cycle', n = 0) => me().loopOut(type, n),
    loopIn: (type = 'cycle', n = 0) => me().loopIn(type, n),
    loopOutDuration: (type, d) => me().loopOutDuration(type, d),
    loopInDuration: (type, d) => me().loopInDuration(type, d),
    linear: (...a) => interp((u) => u, a),
    ease: (...a) => interp(easeF, a),
    easeIn: (...a) => interp(easeInF, a),
    easeOut: (...a) => interp(easeOutF, a),
    clamp: (v, lo, hi) => vop(vop(v, lo, Math.max), hi, Math.min),
    random: (...a) => randArgs(rand, a),
    gaussRandom: (...a) => randArgs(gauss, a),
    seedRandom: (offset, timeless = false) => {
      rng.seed = hash32(E.seed, un(offset) | 0);
      rng.timeless = !!un(timeless);
      rng.n = 0;
    },
    noise: (x) => {
      const v = un(x);
      const arr = Array.isArray(v) ? v : [v];
      return noise1(arr.length > 1 ? strHash(arr.slice(1).join(',')) : 1, arr[0]);
    },
    add: vadd,
    sub: vsub,
    mul: vmul,
    div: vdiv,
    length: vlen,
    normalize: (v) => {
      const l = vlen(v);
      return l ? vdiv(v, l) : un(v);
    },
    dot: (a, b) => un(a).reduce((s, x, i) => s + un(x) * (un(un(b)[i]) || 0), 0),
    cross: (a, b) => {
      const [x1, y1, z1 = 0] = un(a);
      const [x2, y2, z2 = 0] = un(b);
      return [y1 * z2 - z1 * y2, z1 * x2 - x1 * z2, x1 * y2 - y1 * x2];
    },
    degreesToRadians: (d) => (un(d) * Math.PI) / 180,
    radiansToDegrees: (r) => (un(r) * 180) / Math.PI,
    timeToFrames: (t = E.h.time, f = fps) => Math.floor(un(t) * un(f) + 1e-6),
    framesToTime: (n, f = fps) => un(n) / un(f),
    timeToTimecode: (t = E.h.time, base = 30) => {
      const fr = Math.floor(un(t) * un(base) + 1e-6);
      const b = Math.round(un(base));
      const p = (x) => String(x).padStart(2, '0');
      return `${Math.floor(fr / (3600 * b))}:${p(Math.floor(fr / (60 * b)) % 60)}:${p(Math.floor(fr / b) % 60)}:${p(fr % b)}`;
    },
    posterizeTime: (f) => {
      const q = Math.max(0.001, un(f));
      h.time = Math.floor(h.time * q + 1e-6) / q;
      h.value = wrapValue(rawAt(E.prop, E.def, layerTime(layer, h.time)), {});
    },
    rgbToHsl,
    hslToRgb,
    hexToRgb: (s) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(un(s)));
      const n = m ? parseInt(m[1], 16) : 0;
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
    },
  };
  E.h = h;
  return h;
}

/** Names the API offers (for the compiler and the 표현식 언어 메뉴). */
export const API_NAMES = new Set(Object.keys(Object.getOwnPropertyDescriptors({
  time: 0, value: 0, thisComp: 0, thisLayer: 0, thisProperty: 0, comp: 0, index: 0, name: 0, inPoint: 0, outPoint: 0, startTime: 0,
  hasParent: 0, parent: 0, width: 0, height: 0, transform: 0, position: 0, scale: 0, rotation: 0, opacity: 0, anchorPoint: 0, text: 0,
  effect: 0, content: 0, toComp: 0, fromComp: 0, toWorld: 0, fromWorld: 0, sourceRectAtTime: 0, valueAtTime: 0, velocityAtTime: 0,
  speedAtTime: 0, velocity: 0, speed: 0, numKeys: 0, key: 0, nearestKey: 0, wiggle: 0, smooth: 0, loopOut: 0, loopIn: 0,
  loopOutDuration: 0, loopInDuration: 0, linear: 0, ease: 0, easeIn: 0, easeOut: 0, clamp: 0, random: 0, gaussRandom: 0,
  seedRandom: 0, noise: 0, add: 0, sub: 0, mul: 0, div: 0, length: 0, normalize: 0, dot: 0, cross: 0, degreesToRadians: 0,
  radiansToDegrees: 0, timeToFrames: 0, framesToTime: 0, timeToTimecode: 0, posterizeTime: 0, rgbToHsl: 0, hslToRgb: 0, hexToRgb: 0,
})));

// ---------------------------------------------------------------- results

/** Turn an expression result into a value of the property's type (After Effects' dimension rules). */
function coerce(r, def, value) {
  r = un(r);
  const type = def?.type || (Array.isArray(value) ? 'vec2' : typeof value === 'number' ? 'number' : 'text');
  const num = (x) => {
    x = un(x);
    if (typeof x === 'boolean') x = +x;
    if (typeof x !== 'number' || !Number.isFinite(x)) throw new ExprError(`결과가 숫자가 아닙니다 (${String(x)})`);
    return x;
  };
  if (r === undefined) throw new ExprError('표현식의 결과가 없습니다 (마지막 줄이 값이어야 합니다)');
  if (type === 'text') {
    if (r && typeof r === 'object' && !Array.isArray(r) && typeof r.text === 'string') return { ...value, ...r };
    return { ...(value || {}), text: Array.isArray(r) ? r.map(un).join(',') : String(r) };
  }
  if (type === 'bool') return !!r;
  if (type === 'enum') {
    const s = String(r);
    if (def.options && !def.options.some(([v]) => String(v) === s)) throw new ExprError(`"${s}"은(는) 고를 수 있는 값이 아닙니다`);
    return def.options?.find(([v]) => String(v) === s)?.[0] ?? s;
  }
  const dims = def ? dimsOf(def) : Array.isArray(value) ? value.length : 1;
  if (type === 'number' || type === 'angle' || dims === 1) {
    if (Array.isArray(r)) throw new ExprError(`결과는 1차원이어야 합니다 (지금 ${r.length}차원)`);
    return num(r);
  }
  if (!Array.isArray(r)) throw new ExprError(`결과는 ${dims}차원이어야 합니다 (지금 1차원)`);
  if (type === 'color' && r.length === 3) r = [...r, 1];
  if (r.length < dims) throw new ExprError(`결과는 ${dims}차원이어야 합니다 (지금 ${r.length}차원)`);
  return r.slice(0, dims).map(num);
}

// ---------------------------------------------------------------- evaluation

const cache = new WeakMap();
let errorTimer = 0;
let lastError = null;

/** Report a failing expression: switched off with its message, like After Effects. */
function fail(prop, owner, err) {
  const msg = err instanceof ExprError ? err.message : `${err?.name || '오류'}: ${err?.message || err}`;
  prop.expr.enabled = false;
  prop.expr.error = msg;
  lastError = { layer: owner?.layer, path: owner?.path, msg, comp: owner?.comp };
  if (!errorTimer) errorTimer = setTimeout(() => {
    errorTimer = 0;
    M.emit('exprError', lastError);
    M.changed('expr');
  }, 0);
}

/**
 * Evaluate a Prop's expression at layer time lt (value: the keyframed value).
 * Throws on errors when `strict` (used to test an expression when it is applied).
 */
export function evaluate(prop, def, lt, value, { strict = false } = {}) {
  const owner = ownerOf(prop);
  if (!owner) return value;
  if (!def) def = defOf(owner.layer, owner.path);
  let c = cache.get(prop);
  if (!c || c.gen !== gen || c.text !== prop.expr.text) {
    c = { gen, text: prop.expr.text, map: new Map() };
    cache.set(prop, c);
  }
  if (c.map.has(lt)) {
    const v = c.map.get(lt);
    return Array.isArray(v) ? v.slice() : v;
  }
  if (stack.has(prop)) throw new ExprError('순환 참조: 표현식이 자기 자신을 다시 읽습니다');
  stack.add(prop);
  const outer = stack.size === 1;
  if (outer) loopCount = 0;
  let out;
  try {
    const fn = compile(prop.expr.text, API_NAMES);
    const E = { layer: owner.layer, comp: owner.comp, path: owner.path, prop, def, lt, value, seed: strHash(`${owner.layer.id}|${owner.path}`) };
    const h = makeApi(E);
    out = coerce(fn(h), def, value);
  } catch (err) {
    stack.delete(prop);
    if (strict) throw err;
    fail(prop, owner, err);
    return value;
  }
  stack.delete(prop);
  if (c.map.size > 2000) c.map.clear();
  c.map.set(lt, out);
  return Array.isArray(out) ? out.slice() : out;
}

/** Try an expression text on a Prop now: null when it works, else the error message. */
export function testExpression(prop, def, lt) {
  try {
    const owner = ownerOf(prop);
    if (!owner) return null;
    const pre = rawAt(prop, def || defOf(owner.layer, owner.path), lt);
    evaluate(prop, def, lt, pre, { strict: true });
    return null;
  } catch (err) {
    return err instanceof ExprError ? err.message : `${err?.name || '오류'}: ${err?.message || err}`;
  }
}

export const isExprName = (n) => API_NAMES.has(n) || SAFE_GLOBALS.has(n);

evalHooks.expression = (prop, def, t, value) => {
  if (!prop.expr?.text) return value;
  return evaluate(prop, def, t, value);
};

M.on('change', () => { gen++; });

/** Alt+click on a stopwatch: add an expression (the property's own reference) or remove it. */
export function exprReference(layer, path, from = null) {
  const same = !from || from.id === layer.id;
  const lref = same ? '' : `thisComp.layer(${JSON.stringify(layer.name)}).`;
  const parts = path.split('.');
  if (parts[0] === 'transform') {
    const n = Object.entries(TR_NAMES).find(([, k]) => k === parts[1])?.[0] || parts[1];
    return `${lref}transform.${n}`;
  }
  if (parts[0] === 'effects') {
    const inst = (layer.props.effects || []).find((e) => e.id === parts[1]);
    const pd = EFFECTS[inst?.effect]?.params.find((p) => p.id === parts[3]);
    return `${lref}effect(${JSON.stringify(inst?.name || '')})(${JSON.stringify(pd?.name || parts[3])})`;
  }
  if (path === 'text.sourceText') return `${lref}text.sourceText`;
  if (parts[0] === 'text' && parts[1] === 'animators') {
    const a = layer.props.text.animators?.find((x) => x.id === parts[2]);
    if (parts[3] === 'props') return `${lref}text.animator(${JSON.stringify(a?.name)}).property.${parts[4]}`;
    const s = a?.selectors?.find((x) => x.id === parts[4]);
    return `${lref}text.animator(${JSON.stringify(a?.name)}).selector(${JSON.stringify(s?.name)}).${parts[5]}`;
  }
  if (parts[0] === 'contents') {
    let list = layer.props.contents;
    let code = lref ? lref.slice(0, -1) : '';
    let i = 1;
    for (; i < parts.length; i++) {
      const it = list?.find((x) => x.id === parts[i]);
      if (!it) break;
      code += `${code ? '.' : ''}content(${JSON.stringify(it.name)})`;
      if (parts[i + 1] === 'contents') {
        list = it.contents;
        i++;
      } else {
        const rest = parts.slice(i + 1);
        if (rest[0] === 'transform') return `${code}.transform.${Object.entries(TR_NAMES).find(([, k]) => k === rest[1])?.[0] || rest[1]}`;
        return `${code}.${rest.join('.')}`;
      }
    }
    return code || 'value';
  }
  return 'value';
}
