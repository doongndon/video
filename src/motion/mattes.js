// Track mattes (트랙 매트): a layer shows only where the layer above it (the matte) is opaque or
// bright, as in After Effects. The matte layer's video is switched off when it becomes a matte.
//
// layer.matte = null | { layer: matte layer id, type: 'alpha' | 'luma', invert: bool }
// Rendered in renderHooks.compositeLayer: the matte layer is drawn on its own (transform, masks,
// effects, its opacity) and cuts the buffered layer before it is composited.

import { h } from '../util.js';
import { layerById, layerActiveAt } from './model.js';
import { renderHooks } from './render.js';
import { shade } from '../glfx.js';
import { layerState, renderLayerInto, scratchCanvas } from './layerbuf.js';

/** The 트랙 매트 menu: [key, label] (key: type + invert). */
export const MATTE_CHOICES = [['', '매트 없음'], ['alpha', '알파 매트'], ['alphaInv', '알파 반전 매트'], ['luma', '루마 매트'], ['lumaInv', '루마 반전 매트']];

export const matteKey = (layer) => (layer.matte ? `${layer.matte.type}${layer.matte.invert ? 'Inv' : ''}` : '');

export const matteLayerOf = (comp, layer) => (layer.matte ? layerById(comp, layer.matte.layer) : null);

/**
 * Set the track matte of layers to the layer above each of them (key from MATTE_CHOICES).
 * Changes the project: call inside M.edit().
 */
export function setMatte(comp, layer, key) {
  const old = matteLayerOf(comp, layer);
  const i = comp.layers.indexOf(layer);
  const above = comp.layers[i - 1];
  if (!key || !above) {
    layer.matte = null;
    // a matte nobody uses any more shows again
    if (old && !comp.layers.some((l) => l.matte?.layer === old.id)) old.enabled = true;
    return;
  }
  const target = old || above;
  layer.matte = { layer: target.id, type: key.startsWith('luma') ? 'luma' : 'alpha', invert: key.endsWith('Inv') };
  target.enabled = false;
}

// ---------------------------------------------------------------- rendering

const MATTE_SHADER = `
uniform float useLuma; uniform float inv; uniform float op;
void main(){
  vec4 c = S(P());
  float a = useLuma > 0.5 ? dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)) : c.a;
  a = clamp(a * op, 0.0, 1.0);
  if (inv > 0.5) a = 1.0 - a;
  o = vec4(0.0, 0.0, 0.0, a);
}`;

function matteAlpha(src, luma, invert, op, key) {
  const g = shade('track-matte', MATTE_SHADER, src, { uniforms: { useLuma: luma ? 1 : 0, inv: invert ? 1 : 0, op } });
  const out = scratchCanvas(`${key}:alpha`, src.width, src.height);
  const x = out.getContext('2d');
  if (g) {
    x.drawImage(g, 0, 0);
    return out;
  }
  const img = src.getContext('2d').getImageData(0, 0, src.width, src.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    let a = luma ? (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255 : d[i + 3] / 255;
    a = Math.min(1, a * op);
    if (invert) a = 1 - a;
    d[i] = d[i + 1] = d[i + 2] = 0;
    d[i + 3] = Math.round(a * 255);
  }
  x.putImageData(img, 0, 0);
  return out;
}

renderHooks.needsBuffer.push((L) => !!(L.layer.matte && matteLayerOf(L.comp, L.layer)));
renderHooks.compositeLayer.push((ctx, buf, L) => {
  const ml = matteLayerOf(L.comp, L.layer);
  if (!ml || ml === L.layer) return false;
  const key = `matte${L.env.depth || 0}`;
  const mc = scratchCanvas(key, buf.width, buf.height);
  const on = layerActiveAt(ml, L.t);
  let op = 0;
  if (on) {
    const ML = layerState(ml, L.comp, L.t, L.env);
    op = ML.opacity;
    renderLayerInto(mc, ML);
  }
  const alpha = matteAlpha(mc, L.layer.matte.type === 'luma', !!L.layer.matte.invert, op, key);
  const x = buf.getContext('2d');
  x.save();
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.globalAlpha = 1;
  x.globalCompositeOperation = 'destination-in';
  x.drawImage(alpha, 0, 0);
  x.restore();
  return false;
});

// ---------------------------------------------------------------- timeline column and menu

/** The 트랙 매트 column cell of a layer row. */
export function matteCell(M, layer) {
  const sel = h('select.mo-mode.mo-matte', { title: '트랙 매트 (위 레이어를 매트로 사용)', 'aria-label': '트랙 매트' });
  const paint = () => {
    const c = M.comp();
    const i = c ? c.layers.indexOf(layer) : -1;
    const ml = c && matteLayerOf(c, layer);
    const above = ml || (c && i > 0 ? c.layers[i - 1] : null);
    const name = above ? ` "${above.name}"` : '';
    sel.replaceChildren(...MATTE_CHOICES.map(([k, l]) => h('option', { value: k, disabled: !!k && !above }, k ? `${l}${name}` : l)));
    sel.value = matteKey(layer);
    sel.title = above ? `트랙 매트: ${above.name}` : '트랙 매트 (위에 레이어가 있어야 합니다)';
  };
  sel.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    paint();
  });
  sel.addEventListener('change', () => {
    sel.blur();
    const c = M.comp();
    if (!c) return;
    M.edit('트랙 매트', () => setMatte(c, layer, sel.value));
  });
  paint();
  let last = '';
  return {
    el: h('span.c-matte', sel),
    update() {
      const c = M.comp();
      const s = `${matteKey(layer)}|${c?.layers.indexOf(layer)}|${matteLayerOf(c, layer)?.name || ''}`;
      if (s !== last) {
        last = s;
        paint();
      }
    },
  };
}

/** 레이어 ▸ 트랙 매트 submenu for the selected layers. */
export function matteMenu(M) {
  const ls = M.selectedLayers();
  const cur = ls[0] ? matteKey(ls[0]) : '';
  return MATTE_CHOICES.map(([k, l]) => ({
    label: l, checked: cur === k, disabled: !ls.length,
    action: () => M.edit('트랙 매트', () => { for (const l2 of ls) setMatte(M.comp(), l2, k); }),
  }));
}
