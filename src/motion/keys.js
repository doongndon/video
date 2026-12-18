// Property values and keyframes: setting a value (a keyframe when the stopwatch is on, like After
// Effects), stopwatch, adding / deleting / moving keyframes, easing (F9) and interpolation.
// All functions change the project in place: call them inside M.edit() or M.begin().
//
// keyRef string: 'layerId|path|keyId' (M.ui.sel.keys holds these)

import { uid } from '../util.js';
import { M } from './core.js';
import { getProp, defOf, isAnimated, cloneValue, isHoldType, dimsOf, allPropNodes, valuesEqual } from './props.js';
import { valueAt } from './eval.js';
import { layerTime, compTime, layerById } from './model.js';

/** Half a frame of the active comp: keyframes this close count as "at" a time. */
const tol = () => 0.5 / M.fps();

export const keyRef = (layer, path, key) => `${layer.id}|${path}|${key.id}`;

/** The layer time of the current time indicator for a layer. */
export const nowFor = (layer) => layerTime(layer, M.time());

/** Snap a layer time so its comp time falls on a frame. */
export function snapLT(layer, lt) {
  const fps = M.fps();
  const ct = Math.round(compTime(layer, lt) * fps) / fps;
  return layerTime(layer, ct);
}

export function newKey(t, v, def) {
  const hold = isHoldType(def);
  const k = { id: uid('kf'), t, v: cloneValue(v), i: { type: hold ? 'hold' : 'linear', speed: 0, influence: 33.333 }, o: { type: hold ? 'hold' : 'linear', speed: 0, influence: 33.333 } };
  if (def?.spatial) k.sp = 'auto';
  return k;
}

export const keyAt = (prop, t) => prop?.keys?.find((k) => Math.abs(k.t - t) < tol()) || null;

function sortKeys(prop) {
  prop.keys.sort((a, b) => a.t - b.t);
}

/** The value of a prop at the current time. */
export function currentValue(layer, path) {
  return valueAt(getProp(layer, path), defOf(layer, path), nowFor(layer));
}

/**
 * Set a property: with the stopwatch on, a keyframe at the current time (new or changed),
 * otherwise the static value.
 */
export function setValue(layer, path, value, lt = nowFor(layer)) {
  const prop = getProp(layer, path);
  if (!prop) return;
  const def = defOf(layer, path);
  if (def?.min != null || def?.max != null) value = clampValue(value, def);
  // 2D edits of a 3D layer's values (dragging, arrow keys) keep the Z they do not mention
  const cur = Array.isArray(value) && def?.type !== 'path' ? valueAt(prop, def, lt) : null;
  if (Array.isArray(cur) && cur.length > value.length) value = [...value, ...cur.slice(value.length)];
  if (!isAnimated(prop)) {
    prop.value = cloneValue(value);
    return;
  }
  const k = keyAt(prop, lt);
  if (k) k.v = cloneValue(value);
  else {
    const nk = newKey(snapLT(layer, lt), value, def);
    // a new keyframe between others takes the interpolation of the one before (After Effects)
    const prev = [...prop.keys].reverse().find((x) => x.t < nk.t);
    if (prev && !isHoldType(def)) {
      nk.i = { ...prev.o };
      nk.o = { ...prev.o };
    }
    prop.keys.push(nk);
    sortKeys(prop);
  }
}

function clampValue(v, def) {
  const c = (x) => Math.min(def.max ?? Infinity, Math.max(def.min ?? -Infinity, x));
  return Array.isArray(v) ? v.map(c) : typeof v === 'number' ? c(v) : v;
}

/** The stopwatch: on adds a keyframe with the current value; off removes every keyframe. */
export function toggleStopwatch(layer, path) {
  const prop = getProp(layer, path);
  if (!prop) return;
  const def = defOf(layer, path);
  const lt = nowFor(layer);
  if (isAnimated(prop)) {
    prop.value = cloneValue(valueAt(prop, def, lt));
    delete prop.keys;
    for (const k of [...M.ui.sel.keys]) if (k.startsWith(`${layer.id}|${path}|`)) M.ui.sel.keys.delete(k);
  } else prop.keys = [newKey(snapLT(layer, lt), prop.value, def)];
}

/** Add a keyframe with the current value at the current time (Alt+Shift+P …); turns the stopwatch on. */
export function addKeyNow(layer, path) {
  const prop = getProp(layer, path);
  if (!prop) return null;
  const def = defOf(layer, path);
  const lt = nowFor(layer);
  if (!isAnimated(prop)) {
    prop.keys = [newKey(snapLT(layer, lt), prop.value, def)];
    return prop.keys[0];
  }
  const have = keyAt(prop, lt);
  if (have) return have;
  setValue(layer, path, valueAt(prop, def, lt), lt);
  return keyAt(prop, lt);
}

/** The ◆ button of the keyframe navigator: add a keyframe here, or remove the one here. */
export function toggleKeyNow(layer, path) {
  const prop = getProp(layer, path);
  if (!prop) return;
  const k = keyAt(prop, nowFor(layer));
  if (k && isAnimated(prop)) {
    removeKey(layer, path, k.id);
    return;
  }
  addKeyNow(layer, path);
}

export function removeKey(layer, path, keyId) {
  const prop = getProp(layer, path);
  if (!prop?.keys) return;
  const def = defOf(layer, path);
  const k = prop.keys.find((x) => x.id === keyId);
  if (!k) return;
  // the last keyframe: the stopwatch stays on in After Effects but the value holds still
  if (prop.keys.length === 1) {
    prop.value = cloneValue(k.v);
    delete prop.keys;
  } else prop.keys = prop.keys.filter((x) => x !== k);
  if (!def) return;
  M.ui.sel.keys.delete(`${layer.id}|${path}|${keyId}`);
}

/** Resolve keyRef strings to { layer, path, prop, key, def } (missing ones skipped). */
export function resolveKeys(refs = M.ui.sel.keys, comp = M.comp()) {
  const out = [];
  for (const r of refs) {
    const [lid, path, kid] = r.split('|');
    const layer = layerById(comp, lid);
    const prop = layer && getProp(layer, path);
    const key = prop?.keys?.find((k) => k.id === kid);
    if (key) out.push({ layer, path, prop, key, def: defOf(layer, path), ref: r });
  }
  return out;
}

export function deleteSelectedKeys() {
  const list = resolveKeys();
  for (const { layer, path, key } of list) removeKey(layer, path, key.id);
  M.ui.sel.keys.clear();
  return list.length;
}

/**
 * Move keyframes by dt seconds (comp time). Keys landing on another key of the same property
 * replace it. `base` (from captureKeyTimes) keeps a drag exact.
 */
export function moveKeys(list, dt, base = null) {
  const fps = M.fps();
  const touched = new Set();
  for (const r of list) {
    const t0 = base ? base.get(r.key.id) : r.key.t;
    const ct = Math.round((compTime(r.layer, t0) + dt) * fps) / fps;
    r.key.t = layerTime(r.layer, ct);
    touched.add(r.prop);
  }
  const moving = new Set(list.map((r) => r.key));
  for (const prop of touched) {
    prop.keys = prop.keys.filter((k) => moving.has(k) || !prop.keys.some((m) => moving.has(m) && Math.abs(m.t - k.t) < 0.5 / fps));
    sortKeys(prop);
  }
}

export const captureKeyTimes = (list) => new Map(list.map((r) => [r.key.id, r.key.t]));

// ---------------------------------------------------------------- easing and interpolation

const EASY = () => ({ type: 'bezier', speed: 0, influence: 33.333 });

/** 키프레임 도우미: 'both' (천천히 들어오고 나가기, F9), 'in' (Shift+F9), 'out' (Ctrl+Shift+F9). */
export function easeKeys(list, which = 'both') {
  for (const { key, def } of list) {
    if (isHoldType(def)) continue;
    if (which !== 'out') key.i = EASY();
    if (which !== 'in') key.o = EASY();
    if (def?.spatial && key.sp !== 'linear') key.sp = key.sp || 'auto';
  }
}

/**
 * 키프레임 보간 (Ctrl+Alt+K): temporal 'linear' | 'bezier' (keeps the current speed as a
 * continuous curve) | 'auto' | 'hold'; side 'both' | 'in' | 'out'.
 */
export function setInterpolation(list, type, side = 'both') {
  for (const r of list) {
    if (isHoldType(r.def) && type !== 'hold') continue;
    const sides = side === 'both' ? ['i', 'o'] : [side];
    for (const s of sides) {
      if (type === 'bezier') {
        const speed = naturalSpeed(r, s);
        r.key[s] = { type: 'bezier', speed, influence: r.key[s]?.influence > 0 ? r.key[s].influence : 33.333 };
      } else r.key[s] = { type, speed: 0, influence: 33.333 };
    }
  }
}

/** 정지 키프레임 전환 (Ctrl+Alt+H): the outgoing side holds, or goes back to linear. */
export function toggleHold(list) {
  const allHold = list.length && list.every((r) => r.key.o?.type === 'hold');
  for (const r of list) {
    if (isHoldType(r.def)) continue;
    r.key.o = allHold ? { type: 'linear', speed: 0, influence: 33.333 } : { type: 'hold', speed: 0, influence: 33.333 };
  }
}

/** The slope through a keyframe (units / s), for converting linear keyframes to bezier smoothly. */
function naturalSpeed(r, side) {
  const keys = r.prop.keys;
  const i = keys.indexOf(r.key);
  const a = keys[side === 'i' ? i - 1 : i];
  const b = keys[side === 'i' ? i : i + 1];
  if (!a || !b || b.t <= a.t) return dimsOf(r.def) > 1 && !r.def?.spatial ? r.key.v.map(() => 0) : 0;
  if (r.def?.spatial) return Math.hypot(...b.v.map((x, d) => x - a.v[d])) / (b.t - a.t);
  if (Array.isArray(a.v)) return a.v.map((x, d) => (b.v[d] - x) / (b.t - a.t));
  return (b.v - a.v) / (b.t - a.t);
}

/** Spatial interpolation of position keyframes: 'auto' (curved) or 'linear' (straight corners). */
export function setSpatial(list, mode) {
  for (const { key, def } of list) {
    if (!def?.spatial) continue;
    key.sp = mode;
    if (mode !== 'bezier') {
      delete key.ti;
      delete key.to;
    }
  }
}

// ---------------------------------------------------------------- navigation

/** Comp times of the keyframes of the given layers (all animated props). */
export function keyTimes(layers) {
  const out = [];
  for (const l of layers) {
    for (const n of allPropNodes(l)) {
      const p = getProp(l, n.path);
      for (const k of p?.keys || []) out.push(compTime(l, k.t));
    }
  }
  return out.sort((a, b) => a - b);
}

/** J / K: the time of the previous / next keyframe from now (null when none). */
export function neighbourKeyTime(dir) {
  const comp = M.comp();
  if (!comp) return null;
  const sel = M.selectedLayers();
  const times = keyTimes(sel.length ? sel : comp.layers);
  const now = M.time();
  const eps = 0.5 / M.fps();
  if (dir < 0) return [...times].reverse().find((t) => t < now - eps) ?? null;
  return times.find((t) => t > now + eps) ?? null;
}

/** Whether a prop differs from its default (UU: 수정된 속성 표시). */
export function isModified(prop, defaultValue) {
  return isAnimated(prop) || !!prop?.expr || (defaultValue !== undefined && !valuesEqual(prop?.value, defaultValue));
}
