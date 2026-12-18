// Shape layers (모양 레이어): the 내용 tree of groups, paths and paints, its timeline nodes and drawing.
//
// layer.props.contents = [ShapeItem]
// ShapeItem = { id, type, name, enabled, ...Props }; type is a key of SHAPE_TYPES:
//   group   { contents: [ShapeItem], transform: { anchor, position, scale, rotation, opacity } }
//   rect    { size [w, h], position [x, y], roundness }        (path)
//   ellipse { size, position }                                 (path)
//   fill    { color [r, g, b, a] 0..1, opacity % }              (paint: fills the paths above it)
//   stroke  { color, opacity, width }                          (paint)
// Items higher in a group's list draw on top; a paint paints every path above it in its group, as
// in After Effects. Later modules add types (trim paths, repeater, gradient fill, polystar, pen
// paths…) with registerShapeType().

import { uid } from '../util.js';
import { makeProp, registerPropDef, registerGroup, PROP_DEFS } from './props.js';
import { valueAt } from './eval.js';

registerPropDef('shape.size', { name: '크기', type: 'vec2', step: 1, decimals: 1 });
registerPropDef('shape.position', { name: '위치', type: 'vec2', step: 1, decimals: 1 });
registerPropDef('shape.roundness', { name: '둥근 정도', type: 'number', step: 1, decimals: 1, min: 0 });
registerPropDef('shape.color', { name: '색상', type: 'color' });
registerPropDef('shape.opacity', { name: '불투명도', type: 'number', unit: '%', min: 0, max: 100, decimals: 0 });
registerPropDef('shape.strokeWidth', { name: '선 폭', type: 'number', min: 0, step: 0.5, decimals: 1 });
registerPropDef('shape.tr.anchor', { name: '앵커 포인트', type: 'vec2', decimals: 1 });
registerPropDef('shape.tr.position', { name: '위치', type: 'vec2', decimals: 1 });
registerPropDef('shape.tr.scale', { name: '비율', type: 'vec2', unit: '%', decimals: 1, linked: true });
registerPropDef('shape.tr.rotation', { name: '회전', type: 'angle', unit: '°', decimals: 1 });
registerPropDef('shape.tr.opacity', { name: '불투명도', type: 'number', unit: '%', min: 0, max: 100, decimals: 0 });

// ---------------------------------------------------------------- colours

export function hexToColor(hex, a = 1) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  const n = m ? parseInt(m[1], 16) : 0xffffff;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a];
}
export function colorToHex(c) {
  const p = (x) => Math.round(Math.max(0, Math.min(1, x ?? 0)) * 255).toString(16).padStart(2, '0');
  return `#${p(c?.[0])}${p(c?.[1])}${p(c?.[2])}`;
}
export const colorToCss = (c, alpha = 1) => `rgba(${Math.round((c[0] ?? 0) * 255)},${Math.round((c[1] ?? 0) * 255)},${Math.round((c[2] ?? 0) * 255)},${(c[3] ?? 1) * alpha})`;

// ---------------------------------------------------------------- types

/**
 * SHAPE_TYPES[type] = { name (base name for new items), kind: 'group' | 'path' | 'paint' | 'operator',
 *   props: [[key, defId]], create(opts) → item fields, path(item, lt) → { path: Path2D, bounds }
 *   (paths), paint(ctx, paths, item, lt) (paints) }
 */
export const SHAPE_TYPES = {};

export function registerShapeType(type, def) {
  SHAPE_TYPES[type] = { type, ...def };
}

const v = (item, key, defId, lt) => valueAt(item[key], PROP_DEFS[defId], lt);

registerShapeType('group', {
  name: '그룹', kind: 'group', addName: '그룹 (비어 있음)',
  create: () => ({ contents: [], transform: groupTransform() }),
});
registerShapeType('rect', {
  name: '사각형', pathName: '사각형 패스', kind: 'path',
  props: [['size', 'shape.size'], ['position', 'shape.position'], ['roundness', 'shape.roundness']],
  create: ({ size = [200, 200], position = [0, 0] } = {}) => ({ size: makeProp(size), position: makeProp(position), roundness: makeProp(0) }),
  path(item, lt) {
    const [w, h] = v(item, 'size', 'shape.size', lt);
    const [x, y] = v(item, 'position', 'shape.position', lt);
    const r = Math.max(0, Math.min(Math.abs(w) / 2, Math.abs(h) / 2, v(item, 'roundness', 'shape.roundness', lt) || 0));
    const p = new Path2D();
    if (r > 0 && p.roundRect) p.roundRect(x - w / 2, y - h / 2, w, h, r);
    else p.rect(x - w / 2, y - h / 2, w, h);
    return { path: p, bounds: { x: x - Math.abs(w) / 2, y: y - Math.abs(h) / 2, w: Math.abs(w), h: Math.abs(h) } };
  },
});
registerShapeType('ellipse', {
  name: '타원', pathName: '타원 패스', kind: 'path',
  props: [['size', 'shape.size'], ['position', 'shape.position']],
  create: ({ size = [200, 200], position = [0, 0] } = {}) => ({ size: makeProp(size), position: makeProp(position) }),
  path(item, lt) {
    const [w, h] = v(item, 'size', 'shape.size', lt);
    const [x, y] = v(item, 'position', 'shape.position', lt);
    const p = new Path2D();
    p.ellipse(x, y, Math.abs(w) / 2, Math.abs(h) / 2, 0, 0, Math.PI * 2);
    return { path: p, bounds: { x: x - Math.abs(w) / 2, y: y - Math.abs(h) / 2, w: Math.abs(w), h: Math.abs(h) } };
  },
});
registerShapeType('fill', {
  name: '칠', kind: 'paint',
  props: [['color', 'shape.color'], ['opacity', 'shape.opacity']],
  create: ({ color = [1, 0.25, 0.25, 1] } = {}) => ({ color: makeProp(color), opacity: makeProp(100) }),
  paint(ctx, paths, item, lt) {
    ctx.fillStyle = colorToCss(v(item, 'color', 'shape.color', lt), v(item, 'opacity', 'shape.opacity', lt) / 100);
    for (const p of paths) ctx.fill(p.path, 'nonzero');
  },
});
registerShapeType('stroke', {
  name: '선', kind: 'paint',
  props: [['color', 'shape.color'], ['opacity', 'shape.opacity'], ['width', 'shape.strokeWidth']],
  create: ({ color = [1, 1, 1, 1], width = 4 } = {}) => ({ color: makeProp(color), opacity: makeProp(100), width: makeProp(width) }),
  paint(ctx, paths, item, lt) {
    const w = v(item, 'width', 'shape.strokeWidth', lt);
    if (!(w > 0)) return;
    ctx.strokeStyle = colorToCss(v(item, 'color', 'shape.color', lt), v(item, 'opacity', 'shape.opacity', lt) / 100);
    ctx.lineWidth = w;
    ctx.lineJoin = 'miter';
    for (const p of paths) ctx.stroke(p.path);
  },
});

const TR = [['anchor', 'shape.tr.anchor'], ['position', 'shape.tr.position'], ['scale', 'shape.tr.scale'], ['rotation', 'shape.tr.rotation'], ['opacity', 'shape.tr.opacity']];

export function groupTransform() {
  return { anchor: makeProp([0, 0]), position: makeProp([0, 0]), scale: makeProp([100, 100]), rotation: makeProp(0), opacity: makeProp(100) };
}

/** A new shape item of a type, numbered after the items already in the list. */
export function newShapeItem(type, siblings = [], opts = {}) {
  const T = SHAPE_TYPES[type];
  const base = T.pathName || T.name;
  const n = siblings.filter((x) => x.type === type).length + 1;
  return { id: uid('shp'), type, name: `${base} ${n}`, enabled: true, ...T.create(opts) };
}

/**
 * A group holding one rectangle or ellipse with a fill and (optionally) a stroke, as the 사각형 / 타원
 * tools make it: { size, position, fill: [r,g,b,a] | null, stroke: [r,g,b,a] | null, strokeWidth }.
 */
export function newShapeGroup(kind, siblings, { size, position = [0, 0], fill = [1, 0.25, 0.25, 1], stroke = null, strokeWidth = 4 } = {}) {
  const T = SHAPE_TYPES[kind];
  const n = siblings.filter((x) => x.type === 'group' && x.name.startsWith(T.name)).length + 1;
  const g = { id: uid('shp'), type: 'group', name: `${T.name} ${n}`, enabled: true, contents: [], transform: groupTransform() };
  g.contents.push(newShapeItem(kind, [], { size }));
  if (stroke && strokeWidth > 0) g.contents.push(newShapeItem('stroke', [], { color: stroke, width: strokeWidth }));
  if (fill) g.contents.push(newShapeItem('fill', [], { color: fill }));
  // the group sits where the shape was drawn; its path is centred on the group
  g.transform.position.value = position.slice();
  return g;
}

// ---------------------------------------------------------------- drawing

function groupMatrix(g, lt) {
  const t = Object.fromEntries(TR.map(([k, d]) => [k, valueAt(g.transform[k], PROP_DEFS[d], lt)]));
  const m = new DOMMatrix();
  m.translateSelf(t.position[0], t.position[1]);
  if (t.rotation) m.rotateSelf(t.rotation);
  m.scaleSelf(t.scale[0] / 100, t.scale[1] / 100);
  m.translateSelf(-t.anchor[0], -t.anchor[1]);
  return { m, opacity: t.opacity / 100 };
}

/**
 * shapeHooks.draw(ctx, contents, lt) → true and shapeHooks.bounds(contents, lt, m) → box | null
 * let a module take over the whole contents pipeline (shapes2.js: trim paths, repeater…).
 */
export const shapeHooks = { draw: null, bounds: null };

/** Draw a contents list (layer space; the context already holds the layer transform). */
export function drawContents(ctx, contents, lt) {
  if (shapeHooks.draw?.(ctx, contents, lt)) return;
  const list = contents || [];
  // bottom of the list first: earlier items end up on top
  for (let i = list.length - 1; i >= 0; i--) {
    const it = list[i];
    if (!it || it.enabled === false) continue;
    const T = SHAPE_TYPES[it.type];
    if (!T) continue;
    if (T.kind === 'group') {
      const { m, opacity } = groupMatrix(it, lt);
      ctx.save();
      ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
      ctx.globalAlpha *= opacity;
      drawContents(ctx, it.contents, lt);
      ctx.restore();
    } else if (T.kind === 'paint') {
      const paths = [];
      for (let j = 0; j < i; j++) {
        const p = list[j];
        const PT = SHAPE_TYPES[p?.type];
        if (p?.enabled !== false && PT?.kind === 'path') paths.push(PT.path(p, lt));
      }
      if (paths.length) T.paint(ctx, paths, it, lt);
    } else if (T.kind === 'operator') T.apply?.(ctx, list, i, lt);
  }
}

/** Bounds of a contents list in layer space { x, y, w, h } (null when empty). */
export function contentsBounds(contents, lt, m = new DOMMatrix()) {
  if (shapeHooks.bounds) return shapeHooks.bounds(contents, lt, m);
  let box = null;
  const addPt = (x, y) => {
    const p = m.transformPoint(new DOMPoint(x, y));
    if (!box) box = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    else {
      box.x0 = Math.min(box.x0, p.x);
      box.y0 = Math.min(box.y0, p.y);
      box.x1 = Math.max(box.x1, p.x);
      box.y1 = Math.max(box.y1, p.y);
    }
  };
  for (const it of contents || []) {
    if (!it || it.enabled === false) continue;
    const T = SHAPE_TYPES[it.type];
    if (T?.kind === 'group') {
      const b = contentsBounds(it.contents, lt, m.multiply(groupMatrix(it, lt).m));
      if (b) {
        addPt(b.x, b.y);
        addPt(b.x + b.w, b.y + b.h);
      }
    } else if (T?.kind === 'path') {
      const { bounds: b } = T.path(it, lt);
      for (const [x, y] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]) addPt(x, y);
    }
  }
  return box ? { x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0 } : null;
}

// ---------------------------------------------------------------- timeline nodes

const propNode = (path, defId) => ({ kind: 'prop', path, name: PROP_DEFS[defId].name, def: PROP_DEFS[defId] });

function itemNode(it, base) {
  const T = SHAPE_TYPES[it.type];
  const path = `${base}.${it.id}`;
  if (!T) return { kind: 'group', path, name: it.name, children: [] };
  if (T.kind === 'group') {
    return {
      kind: 'group', path, name: it.name, shapeItem: it,
      children: [
        { kind: 'group', path: `${path}.contents`, name: '내용', addMenu: true, children: it.contents.map((c) => itemNode(c, `${path}.contents`)) },
        { kind: 'group', path: `${path}.transform`, name: `변형: ${it.name}`, children: TR.map(([k, d]) => propNode(`${path}.transform.${k}`, d)) },
      ],
    };
  }
  return { kind: 'group', path, name: it.name, shapeItem: it, children: (T.props || []).map(([k, d]) => propNode(`${path}.${k}`, d)) };
}

registerGroup({
  id: 'contents',
  name: '내용',
  order: 20,
  applies: (layer) => layer.type === 'shape',
  nodes: (layer) => [{ kind: 'group', path: 'contents', name: '내용', addMenu: true, children: (layer.props.contents || []).map((it) => itemNode(it, 'contents')) }],
});

/** Types offered by the 내용 ▸ 추가 menu, in After Effects' order. */
export const ADD_MENU = [['group'], ['rect', 'ellipse'], ['fill', 'stroke']];
