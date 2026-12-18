// Property system of the motion editor (After Effects' property tree).
//
// Every animatable value of a layer is a Prop stored somewhere under layer.props and addressed by a
// dotted path ('transform.position', 'text.sourceText', 'contents.<groupId>.<itemId>.size'). A path
// segment names an object key or, inside an array, the item whose `id` matches.
//
//   Prop      = { value, keys?: Keyframe[], expr?: { text, enabled } }
//               animated when keys has at least one keyframe (the stopwatch is on)
//   Keyframe  = { id, t, v, i: Ease, o: Ease, sp?, ti?, to?, roving? }
//               t: layer time in seconds (keyframes move with the layer)
//               i / o: incoming / outgoing temporal interpolation
//               sp ('auto' | 'bezier' | 'linear'), ti / to ([dx, dy] relative to v): spatial path of
//               position-like props (def.spatial)
//   Ease      = { type: 'linear' | 'bezier' | 'auto' | 'hold', speed: number | number[], influence: % }
//               speed in value units per second (per dimension for non-spatial vectors, along the
//               path for spatial ones); influence 0.1..100 (After Effects' easy ease is speed 0,
//               influence 33.33)
//
// What a layer shows in the timeline comes from GROUPS: each group provider lists the nodes of one
// part of the tree for a layer (변형, 텍스트, 내용, later 마스크, 효과…). A node is
//   { kind: 'prop',  path, name, def }                       def: see PropDef below
//   { kind: 'group', path, name, children: Node[], menu?: () => menuItems, enabled?: path of a bool }
// Later modules call registerGroup() to add groups and registerPropDef() for new value kinds.

/**
 * Value types: dims (numbers per value; 0 = not interpolated), hold (never interpolates).
 * number / angle: a number; vec2 / vec3: [x, y(, z)]; color: [r, g, b, a] in 0..1;
 * text: a text document object; bool / enum: switches and pop-ups (hold only).
 */
export const VALUE_TYPES = {
  number: { dims: 1 },
  angle: { dims: 1 },
  vec2: { dims: 2 },
  vec3: { dims: 3 },
  color: { dims: 4 },
  text: { dims: 0, hold: true },
  bool: { dims: 0, hold: true },
  enum: { dims: 0, hold: true },
};

/**
 * PropDef = { name, type, default (value or (layer, ctx) => value), unit, min, max, step, decimals,
 *   linked (vec: the dimensions change together, e.g. 비율), spatial (moves along a path in the
 *   viewer, e.g. 위치), shortcut (P/S/R/T/A: the key that shows it alone), labels (per dimension) }
 * Defs are shared by id so the same kind of value behaves the same everywhere.
 */
export const PROP_DEFS = {};

export function registerPropDef(id, def) {
  PROP_DEFS[id] = { id, step: 1, ...def };
  return PROP_DEFS[id];
}

registerPropDef('transform.anchor', { name: '앵커 포인트', type: 'vec2', unit: '', step: 1, decimals: 1, shortcut: 'A' });
registerPropDef('transform.position', { name: '위치', type: 'vec2', unit: '', step: 1, decimals: 1, spatial: true, shortcut: 'P' });
registerPropDef('transform.scale', { name: '비율', type: 'vec2', unit: '%', step: 1, decimals: 1, linked: true, shortcut: 'S' });
registerPropDef('transform.rotation', { name: '회전', type: 'angle', unit: '°', step: 1, decimals: 1, shortcut: 'R' });
registerPropDef('transform.opacity', { name: '불투명도', type: 'number', unit: '%', step: 1, decimals: 0, min: 0, max: 100, shortcut: 'T' });
registerPropDef('text.sourceText', { name: '소스 텍스트', type: 'text' });

/** The five 변형 properties in After Effects' order. */
export const TRANSFORM_KEYS = ['anchor', 'position', 'scale', 'rotation', 'opacity'];

// ---------------------------------------------------------------- props

/** A new Prop holding a static value. */
export const makeProp = (value) => ({ value: cloneValue(value) });

export function cloneValue(v) {
  if (Array.isArray(v)) return v.slice();
  if (v && typeof v === 'object') return JSON.parse(JSON.stringify(v));
  return v;
}

export const isAnimated = (prop) => !!prop?.keys?.length;

/** Walk a dotted path from a root object (array segments match item ids). */
export function walk(root, path) {
  let o = root;
  for (const seg of String(path).split('.')) {
    if (o == null) return undefined;
    o = Array.isArray(o) ? o.find((x) => x && x.id === seg) : o[seg];
  }
  return o;
}

/** The Prop at a path under layer.props (undefined when missing). */
export const getProp = (layer, path) => walk(layer.props, path);

/** The PropDef of a path: registered by full path, else by its last two segments' kind. */
export function defOf(layer, path) {
  if (PROP_DEFS[path]) return PROP_DEFS[path];
  const node = findNode(layer, path);
  return node?.def || null;
}

// ---------------------------------------------------------------- groups (the property tree)

/** Group providers in timeline order: { id, name, order, applies(layer), nodes(layer, ctx) }. */
export const GROUPS = [];

export function registerGroup(g) {
  const at = GROUPS.findIndex((x) => x.id === g.id);
  if (at >= 0) GROUPS.splice(at, 1);
  GROUPS.push({ order: 50, ...g });
  GROUPS.sort((a, b) => a.order - b.order);
}

const propNode = (path, def, name = def.name) => ({ kind: 'prop', path, name, def });

// 변형 comes last in After Effects (after 텍스트, 내용, 마스크, 효과)
registerGroup({
  id: 'transform',
  name: '변형',
  order: 90,
  applies: () => true,
  nodes: () => [{
    kind: 'group', path: 'transform', name: '변형',
    children: TRANSFORM_KEYS.map((k) => propNode(`transform.${k}`, PROP_DEFS[`transform.${k}`])),
  }],
});

registerGroup({
  id: 'text',
  name: '텍스트',
  order: 10,
  applies: (layer) => layer.type === 'text',
  nodes: () => [{ kind: 'group', path: 'text', name: '텍스트', children: [propNode('text.sourceText', PROP_DEFS['text.sourceText'])] }],
});

/** The property tree of a layer: [Node] from every group that applies to it. */
export function propTree(layer, ctx = {}) {
  const out = [];
  for (const g of GROUPS) if (g.applies(layer, ctx)) out.push(...g.nodes(layer, ctx));
  return out;
}

/** Every prop node of a layer, flattened (tree order). */
export function allPropNodes(layer, ctx = {}) {
  const out = [];
  const rec = (list) => {
    for (const n of list) {
      if (n.kind === 'prop') out.push(n);
      else rec(n.children || []);
    }
  };
  rec(propTree(layer, ctx));
  return out;
}

export function findNode(layer, path, ctx = {}) {
  let hit = null;
  const rec = (list) => {
    for (const n of list) {
      if (hit) return;
      if (n.path === path) hit = n;
      else if (n.children) rec(n.children);
    }
  };
  rec(propTree(layer, ctx));
  return hit;
}

// ---------------------------------------------------------------- value helpers

export const dimsOf = (def) => VALUE_TYPES[def?.type]?.dims ?? 1;
export const isHoldType = (def) => !!VALUE_TYPES[def?.type]?.hold || !!def?.hold;

export function valuesEqual(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 1e-9);
  if (a && b && typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}
