// Masks (마스크): bezier paths on a layer that cut its picture, as in After Effects. Also the
// path value type ('path') and the shape-layer 패스 item, which share the bezier code (pathgeom.js).
//
// layer.props.masks = [Mask]
// Mask = { id, name, mode: MASK_MODES key, inverted, closed, color, path: Prop (path value),
//   feather: Prop [x, y], opacity: Prop %, expansion: Prop px }
// Timeline paths: 'masks.<maskId>.path' / .feather / .opacity / .expansion (group order 30).
// Rendering: a processor that runs before the effects (After Effects applies masks first) and
// maskCanvas() for other modules (3D layers apply masks in layer space).

import { uid } from '../util.js';
import { h } from '../util.js';
import { icon } from '../ui/icons.js';
import { VALUE_TYPES, makeProp, registerPropDef, registerGroup, PROP_DEFS } from './props.js';
import { valueAt } from './eval.js';
import { renderHooks } from './render.js';
import { SHAPE_TYPES, registerShapeType, ADD_MENU } from './shapes.js';
import { toPath2D, tracePath, pathBounds, rectPath } from './pathgeom.js';
import { shade } from '../glfx.js';
import { blurCanvas } from '../fx-video.js';

VALUE_TYPES.path ||= { dims: 1 };

registerPropDef('mask.path', { name: '마스크 패스', type: 'path' });
registerPropDef('mask.feather', { name: '마스크 페더', type: 'vec2', unit: '픽셀', linked: true, min: 0, step: 0.5, decimals: 1 });
registerPropDef('mask.opacity', { name: '마스크 불투명도', type: 'number', unit: '%', min: 0, max: 100, decimals: 0 });
registerPropDef('mask.expansion', { name: '마스크 확장', type: 'number', unit: '픽셀', step: 0.5, decimals: 1 });
registerPropDef('shape.path', { name: '패스', type: 'path' });

/** Mask modes in After Effects' order. */
export const MASK_MODES = { none: '없음', add: '더하기', subtract: '빼기', intersect: '교차', lighten: '밝게', darken: '어둡게', difference: '차이' };
/** Mask colours (After Effects cycles through them for new masks). */
const MASK_COLORS = ['#e8d44d', '#6fa2ff', '#d368e0', '#53d36d', '#ff8a3d', '#60e0e0', '#ff5b6b'];

const MASK_PROPS = [['path', 'mask.path'], ['feather', 'mask.feather'], ['opacity', 'mask.opacity'], ['expansion', 'mask.expansion']];

/** A new mask with a path (layer space), named after the masks already on the layer. */
export function newMask(layer, path, { closed = true, mode = 'add' } = {}) {
  const list = layer.props.masks || [];
  let n = list.length + 1;
  while (list.some((m) => m.name === `마스크 ${n}`)) n++;
  return {
    id: uid('msk'), name: `마스크 ${n}`, mode, inverted: false, closed,
    color: MASK_COLORS[list.length % MASK_COLORS.length],
    path: makeProp(path), feather: makeProp([0, 0]), opacity: makeProp(100), expansion: makeProp(0),
  };
}

export function addMask(layer, mask) {
  layer.props.masks ||= [];
  layer.props.masks.push(mask);
  return mask;
}

export function removeMask(layer, id) {
  layer.props.masks = (layer.props.masks || []).filter((m) => m.id !== id);
  if (!layer.props.masks.length) delete layer.props.masks;
}

/** Values of a mask at layer time lt. */
export function maskValues(mask, lt) {
  const out = {};
  for (const [k, d] of MASK_PROPS) out[k] = valueAt(mask[k], PROP_DEFS[d], lt);
  return out;
}

/** The masks that cut the picture: closed, with a mode, at least two points. */
export const activeMasks = (layer) => (layer.props.masks || []).filter((m) => m.mode !== 'none' && m.closed && (m.path?.value?.length || m.path?.keys?.length));

// ---------------------------------------------------------------- the path value editor

/** Hook for the timeline: path values show the number of points and open the 모양 dialog. */
export function pathValueEditor(M, layer, { path }) {
  const span = h('button.mo-link.mo-pathval', { title: '마스크 모양 (사각형 / 타원으로 바꾸기)' }, '모양…');
  span.addEventListener('pointerdown', (e) => e.stopPropagation());
  span.addEventListener('click', (e) => {
    e.stopPropagation();
    M.dialogs.maskShape?.(layer, path);
  });
  return { el: h('span.mo-val', span), update() {} };
}

// ---------------------------------------------------------------- timeline nodes

registerGroup({
  id: 'masks',
  name: '마스크',
  order: 30,
  applies: (layer) => !!layer.props.masks?.length,
  nodes: (layer) => [{
    kind: 'group', path: 'masks', name: '마스크',
    children: layer.props.masks.map((m) => ({
      kind: 'group', path: `masks.${m.id}`, name: m.name, mask: m, extra: () => maskRowControls(layer, m),
      children: MASK_PROPS.map(([k, d]) => ({ kind: 'prop', path: `masks.${m.id}.${k}`, name: PROP_DEFS[d].name, def: PROP_DEFS[d] })),
    })),
  }],
});

let Mref = null;
export const bindMasks = (M) => { Mref = M; };

/** The mode pop-up and 반전 check box of a mask row (After Effects shows them on the mask's row). */
function maskRowControls(layer, mask) {
  const M = Mref;
  const sel = h('select.mo-mode.mo-maskmode', { title: '마스크 모드', 'aria-label': '마스크 모드' }, Object.entries(MASK_MODES).map(([k, l]) => h('option', { value: k }, l)));
  sel.value = mask.mode;
  sel.addEventListener('pointerdown', (e) => e.stopPropagation());
  sel.addEventListener('change', () => {
    sel.blur();
    M.edit('마스크 모드', () => { mask.mode = sel.value; });
  });
  const inv = h('input', { type: 'checkbox', checked: !!mask.inverted, title: '반전', 'aria-label': '반전' });
  inv.addEventListener('pointerdown', (e) => e.stopPropagation());
  inv.addEventListener('change', () => M.edit('마스크 반전', () => { mask.inverted = inv.checked; }));
  const sw = h('i.mo-maskcol', { style: { background: mask.color } });
  const del = h('button.mo-link', { title: '마스크 삭제', 'aria-label': '마스크 삭제' }, icon('trash', 12));
  del.addEventListener('pointerdown', (e) => e.stopPropagation());
  del.addEventListener('click', (e) => {
    e.stopPropagation();
    M.edit('마스크 삭제', () => removeMask(layer, mask.id));
  });
  return h('span.mo-maskctl', sw, sel, h('label.mo-check', inv, ' 반전'), del);
}

// ---------------------------------------------------------------- rendering

const cache = new Map();
function canvasFor(key, w, h) {
  let c = cache.get(key);
  if (!c) cache.set(key, (c = document.createElement('canvas')));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const g = c.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  return c;
}

const GRAY_TO_ALPHA = 'void main(){ o = vec4(0.0, 0.0, 0.0, S(P()).r); }';

/** A grey (opaque) canvas → the same values as alpha (in place when WebGL is missing). */
export function grayToAlpha(c, key) {
  const g = shade('mask-gray-alpha', GRAY_TO_ALPHA, c);
  const out = canvasFor(`${key}:a`, c.width, c.height);
  const x = out.getContext('2d');
  x.clearRect(0, 0, c.width, c.height);
  if (g) {
    x.drawImage(g, 0, 0);
    return out;
  }
  const img = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i + 3] = d[i];
    d[i] = d[i + 1] = d[i + 2] = 0;
  }
  x.putImageData(img, 0, 0);
  return out;
}

/**
 * The combined mask of a layer as an alpha canvas w × h, or null without active masks.
 * m: DOMMatrix layer space → canvas pixels; key: cache slot (nesting depth).
 */
export function maskCanvas(layer, lt, m, w, h, key = 'm0') {
  const list = activeMasks(layer);
  if (!list.length) return null;
  const k = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
  const acc = canvasFor(`${key}:acc`, w, h);
  const a = acc.getContext('2d');
  const first = list[0].mode;
  a.fillStyle = first === 'subtract' || first === 'intersect' || first === 'darken' ? '#fff' : '#000';
  a.fillRect(0, 0, w, h);
  const one = canvasFor(`${key}:one`, w, h);
  const g = one.getContext('2d');
  for (const mask of list) {
    const v = maskValues(mask, lt);
    g.globalCompositeOperation = 'source-over';
    g.filter = 'none';
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    const fx = Math.max(0, v.feather?.[0] || 0) * k;
    const fy = Math.max(0, v.feather?.[1] ?? v.feather?.[0] ?? 0) * k;
    const same = Math.abs(fx - fy) < 0.5;
    if (same && fx > 0.3) g.filter = `blur(${fx / 2}px)`;
    const path = toPath2D(v.path, true, m);
    g.fillStyle = '#fff';
    g.fill(path);
    const e = (v.expansion || 0) * k;
    if (Math.abs(e) > 0.01) {
      g.lineJoin = 'round';
      g.lineWidth = Math.abs(e) * 2;
      g.strokeStyle = e > 0 ? '#fff' : '#000';
      g.stroke(path);
    }
    g.filter = 'none';
    if (!same && (fx > 0.3 || fy > 0.3)) {
      const b = blurCanvas(one, fx / 2, fy / 2, true, `mask:${key}`);
      if (b !== one) {
        g.globalCompositeOperation = 'copy';
        g.drawImage(b, 0, 0);
      }
    }
    g.fillStyle = '#fff';
    if (mask.inverted) {
      g.globalCompositeOperation = 'difference';
      g.fillRect(0, 0, w, h);
    }
    const op = Math.max(0, Math.min(1, (v.opacity ?? 100) / 100));
    if (op < 1) {
      g.globalCompositeOperation = 'multiply';
      const c = Math.round(op * 255);
      g.fillStyle = `rgb(${c},${c},${c})`;
      g.fillRect(0, 0, w, h);
    }
    g.globalCompositeOperation = 'source-over';
    switch (mask.mode) {
      case 'subtract':
        // acc × (1 − m): invert m, then multiply
        g.globalCompositeOperation = 'difference';
        g.fillStyle = '#fff';
        g.fillRect(0, 0, w, h);
        g.globalCompositeOperation = 'source-over';
        a.globalCompositeOperation = 'multiply';
        break;
      case 'intersect': a.globalCompositeOperation = 'multiply'; break;
      case 'lighten': a.globalCompositeOperation = 'lighten'; break;
      case 'darken': a.globalCompositeOperation = 'darken'; break;
      case 'difference': a.globalCompositeOperation = 'difference'; break;
      default: a.globalCompositeOperation = 'screen';
    }
    a.drawImage(one, 0, 0);
    a.globalCompositeOperation = 'source-over';
  }
  return grayToAlpha(acc, key);
}

/** Cut a canvas by a mask canvas (alpha). */
export function applyMaskTo(canvas, maskC) {
  const x = canvas.getContext('2d');
  x.save();
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.globalAlpha = 1;
  x.globalCompositeOperation = 'destination-in';
  x.drawImage(maskC, 0, 0);
  x.restore();
}

renderHooks.needsBuffer.push((L) => !L.layer.adjustment && activeMasks(L.layer).length > 0);
// masks come before the effects (unshift: effects.js registered its processor first)
renderHooks.processors.unshift((buf, L) => {
  if (L.layer.threeD || L.layer.adjustment) return;
  const s = L.env.scale || 1;
  const m = new DOMMatrix([s, 0, 0, s, 0, 0]).multiply(L.matrix);
  const mk = maskCanvas(L.layer, L.lt, m, buf.width, buf.height, `d${L.env.depth || 0}`);
  if (mk) applyMaskTo(buf, mk);
});

// ---------------------------------------------------------------- shape-layer path item

if (!SHAPE_TYPES.path) {
  registerShapeType('path', {
    name: '패스', pathName: '패스', kind: 'path',
    props: [['path', 'shape.path']],
    create: ({ path = [], closed = true } = {}) => ({ path: makeProp(path), closed }),
    path(item, lt) {
      const p = valueAt(item.path, PROP_DEFS['shape.path'], lt) || [];
      const b = pathBounds(p) || { x: 0, y: 0, w: 0, h: 0 };
      return { path: toPath2D(p, item.closed !== false), bounds: b };
    },
  });
  if (!ADD_MENU.flat().includes('path')) ADD_MENU[1]?.push('path');
}

export { tracePath, rectPath };
