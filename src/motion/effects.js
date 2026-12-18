// Effects (효과 및 사전 설정): a registry, the 효과 group in the timeline, and the render pipeline
// that runs a layer's effects on its picture (or, for adjustment layers, on everything below).
//
// registerEffect({ id, name, category, params: [{ id, name, type, default, min, max, step, unit,
//   decimals }], apply(ctx2d, canvas, values, L) })   apply() changes a comp-size canvas in place
//   (comp space, scaled by L.env.scale); values: { [paramId]: value at the layer time }
// applyEffect(layer, effectId) → instance; removeEffect(layer, instanceId)
// layer.props.effects = [{ id, effect (effect id), name, enabled, params: { [paramId]: Prop } }]
// Timeline paths: 'effects.<instanceId>.params.<paramId>'.

import { uid } from '../util.js';
import { makeProp, registerPropDef, registerGroup, PROP_DEFS } from './props.js';
import { renderHooks } from './render.js';
import { valueAt } from './eval.js';
import { colorToCss } from './shapes.js';

/** After Effects' effect categories in its menu order. */
export const EFFECT_CATEGORIES = ['3D 채널', '오디오', '흐림 및 선명', '채널', '색상 교정', '왜곡', '표현식 컨트롤', '생성', '키잉', '매트', '노이즈 및 그레인', '불투명', '원근', '시뮬레이션', '스타일화', '텍스트', '시간', '전환', '유틸리티'];

export const EFFECTS = {};

export function registerEffect(def) {
  EFFECTS[def.id] = def;
  for (const p of def.params) registerPropDef(`fx.${def.id}.${p.id}`, { step: 1, decimals: 1, ...p });
}

export function applyEffect(layer, effectId) {
  const def = EFFECTS[effectId];
  if (!def) return null;
  layer.props.effects ||= [];
  const n = layer.props.effects.filter((e) => e.effect === effectId).length + 1;
  const inst = {
    id: uid('fx'), effect: effectId, name: n > 1 ? `${def.name} ${n}` : def.name, enabled: true,
    params: Object.fromEntries(def.params.map((p) => [p.id, makeProp(typeof p.default === 'function' ? p.default(layer) : p.default)])),
  };
  layer.props.effects.push(inst);
  return inst;
}

export function removeEffect(layer, instanceId) {
  layer.props.effects = (layer.props.effects || []).filter((e) => e.id !== instanceId);
}

/** Param values of an effect instance at layer time lt. */
export function effectValues(inst, lt) {
  const def = EFFECTS[inst.effect];
  return Object.fromEntries((def?.params || []).map((p) => [p.id, valueAt(inst.params[p.id], PROP_DEFS[`fx.${def.id}.${p.id}`], lt)]));
}

const activeEffects = (layer) => (layer.fx !== false ? (layer.props.effects || []).filter((e) => e.enabled !== false && EFFECTS[e.effect]) : []);

// ---------------------------------------------------------------- timeline nodes

registerGroup({
  id: 'effects',
  name: '효과',
  order: 40,
  applies: (layer) => !!layer.props.effects?.length,
  nodes: (layer) => [{
    kind: 'group', path: 'effects', name: '효과',
    children: layer.props.effects.map((inst) => {
      const def = EFFECTS[inst.effect];
      return {
        kind: 'group', path: `effects.${inst.id}`, name: inst.name, effect: inst,
        children: (def?.params || []).map((p) => ({ kind: 'prop', path: `effects.${inst.id}.params.${p.id}`, name: p.name, def: PROP_DEFS[`fx.${def.id}.${p.id}`] })),
      };
    }),
  }],
});

// ---------------------------------------------------------------- rendering

renderHooks.needsBuffer.push((L) => !L.layer.adjustment && activeEffects(L.layer).length > 0);
renderHooks.processors.push((buf, L) => {
  const list = activeEffects(L.layer);
  if (!list.length || L.layer.adjustment) return;
  const ctx = buf.getContext('2d');
  for (const inst of list) EFFECTS[inst.effect].apply(ctx, buf, effectValues(inst, L.lt), L);
});

// adjustment layers: their effects change what is below, inside the layer's area
let adjCanvas = null;
renderHooks.adjust.push((ctx, L) => {
  const list = activeEffects(L.layer);
  if (!list.length || L.opacity <= 0) return;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  adjCanvas ||= document.createElement('canvas');
  if (adjCanvas.width !== W || adjCanvas.height !== H) {
    adjCanvas.width = W;
    adjCanvas.height = H;
  }
  const a = adjCanvas.getContext('2d');
  a.setTransform(1, 0, 0, 1, 0, 0);
  a.globalCompositeOperation = 'copy';
  a.drawImage(ctx.canvas, 0, 0);
  a.globalCompositeOperation = 'source-over';
  for (const inst of list) EFFECTS[inst.effect].apply(a, adjCanvas, effectValues(inst, L.lt), L);
  // only inside the adjustment layer's own area (its solid)
  const src = L.env.project.items[L.layer.source];
  const s = L.env.scale || 1;
  ctx.save();
  ctx.setTransform(s, 0, 0, s, 0, 0);
  ctx.transform(L.matrix.a, L.matrix.b, L.matrix.c, L.matrix.d, L.matrix.e, L.matrix.f);
  ctx.beginPath();
  ctx.rect(0, 0, src?.width || L.comp.width, src?.height || L.comp.height);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clip();
  // original × (1 − opacity) + adjusted × opacity
  ctx.globalAlpha = L.opacity;
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'lighter';
  ctx.drawImage(adjCanvas, 0, 0);
  ctx.restore();
});

// ---------------------------------------------------------------- two starter effects

let tmp = null;
registerEffect({
  id: 'gaussianBlur', name: '가우시안 흐림', category: '흐림 및 선명',
  params: [{ id: 'blurriness', name: '흐림 정도', type: 'number', default: 10, min: 0, max: 500, step: 0.5, decimals: 1 }],
  apply(ctx, canvas, v, L) {
    const r = v.blurriness * (L.env.scale || 1);
    if (!(r > 0)) return;
    tmp ||= document.createElement('canvas');
    tmp.width = canvas.width;
    tmp.height = canvas.height;
    const t = tmp.getContext('2d');
    t.filter = `blur(${r / 2}px)`;
    t.drawImage(canvas, 0, 0);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(tmp, 0, 0);
    ctx.restore();
  },
});

registerEffect({
  id: 'fill', name: '칠', category: '생성',
  params: [{ id: 'color', name: '색상', type: 'color', default: [1, 0, 0, 1] }, { id: 'opacity', name: '불투명도', type: 'number', unit: '%', default: 100, min: 0, max: 100, decimals: 0 }],
  apply(ctx, canvas, v) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = colorToCss(v.color, v.opacity / 100);
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  },
});

