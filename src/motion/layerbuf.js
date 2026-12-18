// Drawing one layer on its own into a comp-size canvas, as the renderer does it (transform,
// masks, effects): for track mattes, and for effects that need the layer at another time (에코,
// 포스터화 시간).
//
// layerState(layer, comp, t, env) → L (see render.js)
// renderLayerInto(canvas, L, { processors = true }) → canvas

import { clamp } from '../util.js';
import { layerTime, BLEND_MODES } from './model.js';
import { layerMatrix, valueAt } from './eval.js';
import { PROP_DEFS } from './props.js';
import { drawLayer, renderHooks } from './render.js';

export function layerState(layer, comp, t, env, index = comp.layers.indexOf(layer)) {
  const lt = layerTime(layer, t);
  return {
    layer, comp, t, lt, index, env,
    matrix: layerMatrix(comp, layer, t),
    opacity: clamp(valueAt(layer.props.transform.opacity, PROP_DEFS['transform.opacity'], lt) / 100, 0, 1),
    blend: BLEND_MODES[layer.blend]?.[1] || 'source-over',
  };
}

export function renderLayerInto(canvas, L, { processors = true } = {}) {
  const x = canvas.getContext('2d');
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.globalAlpha = 1;
  x.globalCompositeOperation = 'source-over';
  x.clearRect(0, 0, canvas.width, canvas.height);
  x.save();
  drawLayer(x, L);
  x.restore();
  if (processors) for (const fn of renderHooks.processors) fn(canvas, L);
  return canvas;
}

const pool = new Map();
/** A canvas kept per key (reused between frames), sized and cleared. */
export function scratchCanvas(key, w, h) {
  let c = pool.get(key);
  if (!c) pool.set(key, (c = document.createElement('canvas')));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  } else c.getContext('2d').clearRect(0, 0, w, h);
  return c;
}
