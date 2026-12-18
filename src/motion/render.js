// The 2D renderer: draws a composition at a time onto a canvas. Pure (project + comp + time →
// pixels), so the viewer, thumbnails and the render queue all call the same function.
//
// renderComp(ctx, comp, t, env)
//   ctx: a 2D context whose canvas is comp.width * env.scale wide (the caller sizes it)
//   env: { project, footage (FootageStore), scale = 1, background = true (comp colour) | false
//          (transparent) | css colour, depth = 0, keyPrefix = '' }
// layerContentBounds(project, layer, lt)  layer-space box { x, y, w, h } (null: nothing to show)
// footageAt(project, comp, t, prefix)     [{ item, key, srcTime, audible, layer }] media playing at t
//
// Extension points (renderHooks), each a list later modules push functions to:
//   needsBuffer(L) → bool       draw this layer through a comp-size buffer (effects, masks, mattes,
//                               motion blur)
//   processors(buf, L)          runs on the buffer (comp space, already transformed), in order
//   adjust(ctx, L)              adjustment layers: change what is drawn below (ctx = the comp so far)
//   content(ctx, L) → bool      draw a layer type the renderer does not know (true when drawn)
//   compositeLayer(ctx, buf, L) → bool  take over compositing a buffered layer (track mattes)
// where L = { layer, comp, t (comp time), lt (layer time), matrix (DOMMatrix layer → comp),
//   opacity (0..1), blend (canvas op), env, index }

import { layerActiveAt, layerTime, layerSize, BLEND_MODES, layerById } from './model.js';
import { layerMatrix, valueAt } from './eval.js';
import { PROP_DEFS } from './props.js';
import { drawText, textBounds } from './text.js';
import { drawContents, contentsBounds } from './shapes.js';

export const renderHooks = { needsBuffer: [], processors: [], adjust: [], content: [], compositeLayer: [], drawLayer: [], order: [] };
//   drawLayer(ctx, L) → bool   draw a layer's picture itself (3D projection, motion blur samples)
//   order(list, comp, t, env) → list   change the drawing order of visibleLayers (3D depth sort, cameras)

/**
 * A layer's picture through its transform onto a context at comp pixel scale (the transform of
 * ctx is replaced). Hooks may take over; `skip` is a hook that calls back here for its own samples.
 */
export function drawLayer(ctx, L, skip = null) {
  for (const fn of renderHooks.drawLayer) if (fn !== skip && fn(ctx, L)) return;
  const s = L.env.scale || 1;
  const m = L.matrix;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
  drawContent(ctx, L);
}

/** The source time a footage / precomp layer shows at layer time lt (시간 다시 매핑, markers.js). */
export const sourceTime = (layer, lt) => (layer.props.timeRemap ? valueAt(layer.props.timeRemap, PROP_DEFS.timeRemap, lt) : lt);

const MAX_DEPTH = 12;
const pools = [];

/** A scratch canvas per nesting depth and slot, reused between frames. */
function scratch(depth, slot, w, h) {
  const key = depth * 4 + slot;
  let c = pools[key];
  if (!c) c = pools[key] = document.createElement('canvas');
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  } else c.getContext('2d').clearRect(0, 0, w, h);
  return c;
}

const OPACITY = PROP_DEFS['transform.opacity'];

/** Layers that draw at time t, bottom first, honouring the video switch and solo. */
export function visibleLayers(comp, t) {
  const anySolo = comp.layers.some((l) => l.solo && l.enabled !== false);
  const out = [];
  for (let i = comp.layers.length - 1; i >= 0; i--) {
    const l = comp.layers[i];
    if (l.enabled === false || l.type === 'null' || (anySolo && !l.solo)) continue;
    if (!layerActiveAt(l, t)) continue;
    // audio-only footage has no picture
    out.push({ layer: l, index: i });
  }
  return out;
}

export function renderComp(ctx, comp, t, env) {
  const scale = env.scale || 1;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, W, H);
  if (env.background !== false) {
    ctx.fillStyle = typeof env.background === 'string' ? env.background : comp.bgColor || '#000000';
    ctx.fillRect(0, 0, W, H);
  }
  const depth = env.depth || 0;
  if (depth > MAX_DEPTH) {
    ctx.restore();
    return;
  }
  const project = env.project;
  let list = visibleLayers(comp, t);
  for (const fn of renderHooks.order) list = fn(list, comp, t, env) || list;
  for (const { layer, index } of list) {
    const src = project.items[layer.source];
    if (src?.type === 'footage' && src.kind === 'audio') continue;
    const lt = layerTime(layer, t);
    const matrix = layerMatrix(comp, layer, t);
    const opacity = Math.max(0, Math.min(1, valueAt(layer.props.transform.opacity, OPACITY, lt) / 100));
    const blend = BLEND_MODES[layer.blend]?.[1] || 'source-over';
    const L = { layer, comp, t, lt, matrix, opacity, blend, env, index };
    if (layer.adjustment) {
      for (const fn of renderHooks.adjust) fn(ctx, L);
      continue;
    }
    if (opacity <= 0) continue;
    const buffered = renderHooks.needsBuffer.some((fn) => fn(L)) || ((layer.type === 'shape' || layer.type === 'text') && opacity < 1);
    if (!buffered) {
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.globalCompositeOperation = blend;
      drawLayer(ctx, L);
      ctx.restore();
      continue;
    }
    const buf = scratch(depth, 1, W, H);
    const bctx = buf.getContext('2d');
    bctx.save();
    drawLayer(bctx, L);
    bctx.restore();
    for (const fn of renderHooks.processors) fn(buf, L);
    if (renderHooks.compositeLayer.some((fn) => fn(ctx, buf, L))) continue;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = opacity;
    ctx.globalCompositeOperation = blend;
    ctx.drawImage(buf, 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

/** Draw a layer's own picture in layer space (the context holds its transform). */
export function drawContent(ctx, L) {
  const { layer, env, lt } = L;
  const project = env.project;
  const src = project.items[layer.source];
  switch (layer.type) {
    case 'solid': {
      if (!src) return;
      ctx.fillStyle = src.color || '#808080';
      ctx.fillRect(0, 0, src.width, src.height);
      return;
    }
    case 'footage': {
      if (!src) return;
      const img = env.footage?.drawable(src, sourceTime(layer, lt), `${env.keyPrefix || ''}${layer.id}`);
      if (img) ctx.drawImage(img, 0, 0, src.width, src.height);
      return;
    }
    case 'precomp': {
      if (!src || src.type !== 'comp') return;
      const depth = (env.depth || 0) + 1;
      if (depth > MAX_DEPTH) return;
      // nested comps render at the output scale times the layer's own scale (sharp when enlarged)
      const m = L.matrix;
      const k = Math.min(4, Math.max(env.scale || 1, (env.scale || 1) * Math.hypot(m.a, m.b), (env.scale || 1) * Math.hypot(m.c, m.d)));
      const w = Math.max(1, Math.round(src.width * k));
      const h = Math.max(1, Math.round(src.height * k));
      const c = scratch(depth, 0, w, h);
      renderComp(c.getContext('2d'), src, sourceTime(layer, lt), { ...env, scale: k, background: false, depth, keyPrefix: `${env.keyPrefix || ''}${layer.id}/` });
      ctx.drawImage(c, 0, 0, src.width, src.height);
      return;
    }
    case 'text': {
      const doc = valueAt(layer.props.text?.sourceText, PROP_DEFS['text.sourceText'], lt);
      drawText(ctx, doc, layer, lt);
      return;
    }
    case 'shape':
      drawContents(ctx, layer.props.contents, lt);
      return;
    default:
      for (const fn of renderHooks.content) if (fn(ctx, L)) return;
  }
}

/** The box a layer's picture covers in layer space (for handles and picking). */
export function layerContentBounds(project, layer, lt) {
  if (layer.type === 'text') return textBounds(valueAt(layer.props.text?.sourceText, PROP_DEFS['text.sourceText'], lt));
  if (layer.type === 'shape') return contentsBounds(layer.props.contents, lt);
  const s = layerSize(project, layer);
  return s && s.w > 0 ? { x: 0, y: 0, w: s.w, h: s.h } : null;
}

/**
 * Video and sound playing at comp time t (nested comps included): what playback keeps in step.
 * audible: the layer's audio switch is on (and solo / enabled allow it).
 */
export function footageAt(project, comp, t, prefix = '', audible = true, out = []) {
  const anySolo = comp.layers.some((l) => l.solo);
  for (const l of comp.layers) {
    if (!layerActiveAt(l, t)) continue;
    const src = project.items[l.source];
    if (!src) continue;
    // time-remapped layers are seeked frame by frame (and kept silent), not played along
    if (l.props.timeRemap) continue;
    const lt = layerTime(l, t);
    if (src.type === 'footage' && (src.kind === 'video' || src.kind === 'audio')) {
      const shown = l.enabled !== false || src.kind === 'audio';
      out.push({ item: src, key: `${prefix}${l.id}`, srcTime: lt, audible: audible && l.audio !== false && src.hasAudio && (!anySolo || l.solo), layer: l, shown });
    } else if (src.type === 'comp' && l.type === 'precomp') {
      footageAt(project, src, lt, `${prefix}${l.id}/`, audible && l.audio !== false, out);
    }
  }
  return out;
}

/** The parent chain is valid (no loops, parents in the comp). */
export function parentOk(comp, layer) {
  const seen = new Set([layer.id]);
  let p = layer.parent ? layerById(comp, layer.parent) : null;
  while (p) {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    p = p.parent ? layerById(comp, p.parent) : null;
  }
  return true;
}
