// Motion blur (모션 블러), as in After Effects: layers whose 모션 블러 switch is on are drawn as
// the average of several samples across the shutter (컴포지션 설정 ▸ 셔터 각도 / 셔터 위상), when the
// composition's 모션 블러 button is on (comp.motionBlur !== false). The number of samples adapts to
// how far the layer moves during the shutter.

import { clamp } from '../util.js';
import { layerTime } from './model.js';
import { layerMatrix } from './eval.js';
import { renderHooks, drawLayer, layerContentBounds } from './render.js';
import { scratchCanvas } from './layerbuf.js';
import { screenMatrix } from './layer3d.js';

export const motionBlurOn = (L) => !!L.layer.motionBlur && L.comp.motionBlur !== false && !L.mbSample
  && L.layer.type !== 'camera' && !L.layer.adjustment && (L.comp.shutterAngle ?? 180) > 0;

/** Where the layer's box sits on screen at comp time t (2D matrix, 3D layers through the camera). */
function screenAt(L, t) {
  return screenMatrix(L.comp, L.layer, t, L.env.project) || layerMatrix(L.comp, L.layer, t);
}

/** The farthest any corner (or the centre) of the layer travels across the shutter (comp px). */
function travel(L, times) {
  const b = layerContentBounds(L.env.project, L.layer, L.lt) || { x: 0, y: 0, w: 100, h: 100 };
  const pts = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h], [b.x + b.w / 2, b.y + b.h / 2]];
  const at = times.map((t) => {
    const m = screenAt(L, t);
    return pts.map(([x, y]) => m.transformPoint(new DOMPoint(x, y)));
  });
  let mx = 0;
  for (let j = 0; j < pts.length; j++) {
    let s = 0;
    for (let i = 1; i < at.length; i++) s += Math.hypot(at[i][j].x - at[i - 1][j].x, at[i][j].y - at[i - 1][j].y);
    mx = Math.max(mx, s);
  }
  return mx;
}

function blurHook(ctx, L) {
  if (!motionBlurOn(L)) return false;
  const comp = L.comp;
  const fps = comp.fps || 30;
  const angle = clamp(comp.shutterAngle ?? 180, 0, 720);
  const phase = comp.shutterPhase ?? -angle / 2;
  const t0 = L.t + phase / 360 / fps;
  const span = angle / 360 / fps;
  const s = L.env.scale || 1;
  const dist = travel(L, [t0, t0 + span / 2, t0 + span]) * s;
  if (dist < 1) return false;
  const limit = L.layer.type === 'precomp' ? 16 : 32;
  const n = clamp(Math.ceil(dist / 2), 2, limit);
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const tmp = scratchCanvas(`mb${L.env.depth || 0}`, W, H);
  const tc = tmp.getContext('2d');
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  for (let k = 1; k <= n; k++) {
    const t = t0 + (span * (k - 0.5)) / n;
    const S = { ...L, t, lt: layerTime(L.layer, t), matrix: layerMatrix(comp, L.layer, t), mbSample: true };
    tc.setTransform(1, 0, 0, 1, 0, 0);
    tc.clearRect(0, 0, W, H);
    tc.save();
    drawLayer(tc, S, blurHook);
    tc.restore();
    // running average: acc × (1 − 1/k) + sample / k (premultiplied, so every channel scales)
    if (k > 1) {
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = `rgba(0,0,0,${1 - 1 / k})`;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 1 / k;
    ctx.drawImage(tmp, 0, 0);
  }
  ctx.restore();
  return true;
}

// first in the list: it calls drawLayer again for its samples (3D layers included)
renderHooks.drawLayer.unshift(blurHook);
renderHooks.needsBuffer.push(motionBlurOn);
