// 3D layers and cameras (basic), as in After Effects: the 3D switch gives a layer a Z position,
// anchor and scale, 방향 and X / Y / Z 회전; 3D layers are drawn in perspective through the active
// camera (the topmost camera layer, else the default comp camera) and sorted by depth among
// neighbouring 3D layers. 2D layers draw exactly as before.
//
// Coordinates: x right, y down, z away from the viewer. A camera layer (type 'camera') keeps its
// 관심 영역 in transform.anchor, 위치 in transform.position, and props.camera.zoom (px).
// Drawing: the layer's picture is rendered flat in layer space (masks applied there), then mapped
// onto its projected quad by a homography (one WebGL pass; canvas affine fallback).

import { clamp } from '../util.js';
import { makeProp, registerPropDef, registerGroup, GROUPS, PROP_DEFS } from './props.js';
import { valueAt } from './eval.js';
import { layerById, layerTime, layerActiveAt } from './model.js';
import { renderHooks, drawContent, layerContentBounds } from './render.js';
import { shade } from '../glfx.js';
import { maskCanvas, applyMaskTo } from './masks.js';
import { scratchCanvas } from './layerbuf.js';

registerPropDef('transform3d.anchor', { name: '앵커 포인트', type: 'vec3', decimals: 1, shortcut: 'A' });
registerPropDef('transform3d.position', { name: '위치', type: 'vec3', decimals: 1, spatial: true, shortcut: 'P' });
registerPropDef('transform3d.scale', { name: '비율', type: 'vec3', unit: '%', decimals: 1, linked: true, shortcut: 'S' });
registerPropDef('transform.orientation', { name: '방향', type: 'vec3', unit: '°', decimals: 1 });
registerPropDef('transform.rotationX', { name: 'X 회전', type: 'angle', unit: '°', decimals: 1 });
registerPropDef('transform.rotationY', { name: 'Y 회전', type: 'angle', unit: '°', decimals: 1 });
registerPropDef('transform3d.rotationZ', { name: 'Z 회전', type: 'angle', unit: '°', decimals: 1 });
registerPropDef('camera.poi', { name: '관심 영역', type: 'vec3', decimals: 1, spatial: true });
registerPropDef('camera.zoom', { name: '줌', type: 'number', unit: '픽셀', min: 1, decimals: 1 });

const D = (id) => PROP_DEFS[id];

/** The default camera's zoom: After Effects' 50 mm preset (36 mm film across the comp width). */
export const defaultZoom = (comp) => (comp.width * 50) / 36;

// ---------------------------------------------------------------- property tree

const node = (path, defId, name) => ({ kind: 'prop', path, name: name || D(defId).name, def: D(defId) });

const base = GROUPS.find((g) => g.id === 'transform');
registerGroup({
  ...base,
  nodes(layer, ctx) {
    if (layer.type === 'camera') {
      return [
        { kind: 'group', path: 'transform', name: '변형', children: [
          node('transform.anchor', 'camera.poi'),
          node('transform.position', 'transform3d.position'),
          node('transform.orientation', 'transform.orientation'),
          node('transform.rotationX', 'transform.rotationX'),
          node('transform.rotationY', 'transform.rotationY'),
          node('transform.rotation', 'transform3d.rotationZ'),
        ] },
        { kind: 'group', path: 'camera', name: '카메라 옵션', children: [node('camera.zoom', 'camera.zoom')] },
      ];
    }
    if (!layer.threeD) return base.nodes(layer, ctx);
    ensure3D(layer);
    return [{ kind: 'group', path: 'transform', name: '변형', children: [
      node('transform.anchor', 'transform3d.anchor'),
      node('transform.position', 'transform3d.position'),
      node('transform.scale', 'transform3d.scale'),
      node('transform.orientation', 'transform.orientation'),
      node('transform.rotationX', 'transform.rotationX'),
      node('transform.rotationY', 'transform.rotationY'),
      node('transform.rotation', 'transform3d.rotationZ'),
      node('transform.opacity', 'transform.opacity'),
    ] }];
  },
});

/** Give a layer its 3D properties (z values and the extra rotations) when it has none yet. */
export function ensure3D(layer) {
  const tr = layer.props.transform;
  const pad = (p, z) => {
    if (!p) return;
    if (Array.isArray(p.value) && p.value.length < 3) p.value = [...p.value, z];
    for (const k of p.keys || []) if (Array.isArray(k.v) && k.v.length < 3) k.v = [...k.v, z];
  };
  pad(tr.anchor, 0);
  pad(tr.position, 0);
  pad(tr.scale, 100);
  tr.orientation ||= makeProp([0, 0, 0]);
  tr.rotationX ||= makeProp(0);
  tr.rotationY ||= makeProp(0);
}

// ---------------------------------------------------------------- matrices

const v3 = (v, z = 0) => [v?.[0] ?? 0, v?.[1] ?? 0, v?.[2] ?? z];

/** Layer space → parent space as a 4×4 DOMMatrix (2D layers: their 2D transform at z = 0). */
export function localMatrix3D(layer, lt) {
  const tr = layer.props.transform;
  const m = new DOMMatrix();
  const pos = v3(valueAt(tr.position, D('transform.position'), lt));
  const rz = valueAt(tr.rotation, D('transform.rotation'), lt) || 0;
  if (!layer.threeD && layer.type !== 'camera') {
    const a = v3(valueAt(tr.anchor, D('transform.anchor'), lt));
    const s = v3(valueAt(tr.scale, D('transform.scale'), lt), 100);
    m.translateSelf(pos[0], pos[1], 0);
    m.rotateAxisAngleSelf(0, 0, 1, rz);
    m.scaleSelf(s[0] / 100, s[1] / 100, 1);
    m.translateSelf(-a[0], -a[1], 0);
    return m;
  }
  const o = v3(valueAt(tr.orientation, D('transform.orientation'), lt));
  const rx = valueAt(tr.rotationX, D('transform.rotationX'), lt) || 0;
  const ry = valueAt(tr.rotationY, D('transform.rotationY'), lt) || 0;
  m.translateSelf(pos[0], pos[1], pos[2]);
  if (layer.type === 'camera') {
    const poi = v3(valueAt(tr.anchor, D('transform.anchor'), lt));
    m.multiplySelf(lookAt(pos, poi));
  }
  if (o[0]) m.rotateAxisAngleSelf(1, 0, 0, o[0]);
  if (o[1]) m.rotateAxisAngleSelf(0, 1, 0, o[1]);
  if (o[2]) m.rotateAxisAngleSelf(0, 0, 1, o[2]);
  if (rx) m.rotateAxisAngleSelf(1, 0, 0, rx);
  if (ry) m.rotateAxisAngleSelf(0, 1, 0, ry);
  if (rz) m.rotateAxisAngleSelf(0, 0, 1, rz);
  if (layer.type !== 'camera') {
    const a = v3(valueAt(tr.anchor, D('transform.anchor'), lt));
    const s = v3(valueAt(tr.scale, D('transform.scale'), lt), 100);
    m.scaleSelf(s[0] / 100, s[1] / 100, s[2] / 100);
    m.translateSelf(-a[0], -a[1], -a[2]);
  }
  return m;
}

/** The rotation that turns +z towards `to` (y stays down), for two-node cameras. */
function lookAt(from, to) {
  let f = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const fl = Math.hypot(...f);
  if (fl < 1e-6) return new DOMMatrix();
  f = f.map((x) => x / fl);
  const d = [0, 1, 0];
  let x = [d[1] * f[2] - d[2] * f[1], d[2] * f[0] - d[0] * f[2], d[0] * f[1] - d[1] * f[0]];
  const xl = Math.hypot(...x);
  x = xl < 1e-6 ? [1, 0, 0] : x.map((v) => v / xl);
  const y = [f[1] * x[2] - f[2] * x[1], f[2] * x[0] - f[0] * x[2], f[0] * x[1] - f[1] * x[0]];
  return DOMMatrix.fromFloat64Array(new Float64Array([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, f[0], f[1], f[2], 0, 0, 0, 0, 1]));
}

/** Layer space → world (comp 3D space) through the parents, comp time t. */
export function worldMatrix(comp, layer, t) {
  let m = localMatrix3D(layer, layerTime(layer, t));
  const seen = new Set([layer.id]);
  let p = layer.parent ? layerById(comp, layer.parent) : null;
  while (p && !seen.has(p.id)) {
    seen.add(p.id);
    m = localMatrix3D(p, layerTime(p, t)).multiply(m);
    p = p.parent ? layerById(comp, p.parent) : null;
  }
  return m;
}

/** The camera in use at comp time t: { view (world → camera), zoom, layer | null }. */
export function activeCamera(comp, t) {
  const cam = comp.layers.find((l) => l.type === 'camera' && l.enabled !== false && layerActiveAt(l, t));
  if (cam) {
    const view = worldMatrix(comp, cam, t).inverse();
    const zoom = Math.max(1, valueAt(cam.props.camera?.zoom, D('camera.zoom'), layerTime(cam, t)) || defaultZoom(comp));
    return { view, zoom, layer: cam };
  }
  const z = defaultZoom(comp);
  return { view: new DOMMatrix().translate(-comp.width / 2, -comp.height / 2, z), zoom: z, layer: null };
}

const camCache = new Map();
function cameraFor(comp, t) {
  const hit = camCache.get(comp.id);
  if (hit && hit.t === t && hit.comp === comp) return hit.cam;
  const cam = activeCamera(comp, t);
  camCache.set(comp.id, { t, comp, cam });
  return cam;
}
export const clearCameraCache = () => camCache.clear();

/** The layer → camera space matrix of a 3D layer and its projection: { mv, cam }. */
function layerProjection(comp, layer, t) {
  const cam = cameraFor(comp, t);
  return { mv: cam.view.multiply(worldMatrix(comp, layer, t)), cam };
}

const NEAR = 1;
/** Project a layer-space point to comp pixels (null behind the camera). */
function project(mv, cam, comp, x, y) {
  const q = mv.transformPoint(new DOMPoint(x, y, 0, 1));
  if (q.z <= NEAR) return null;
  return [comp.width / 2 + (cam.zoom * q.x) / q.z, comp.height / 2 + (cam.zoom * q.y) / q.z];
}

/** The box of a layer's picture in layer space, padded for strokes and antialiasing. */
function contentBox(project_, layer, lt) {
  const b = layerContentBounds(project_, layer, lt);
  if (!b || !(b.w > 0) || !(b.h > 0)) return null;
  const pad = layer.type === 'solid' || layer.type === 'footage' || layer.type === 'precomp' ? 0 : 16;
  return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
}

// ---------------------------------------------------------------- drawing

const HOMOGRAPHY = `
uniform mat3 H;
void main(){
  vec3 q = H * vec3(P(), 1.0);
  if (q.z <= 0.0) { o = vec4(0.0); return; }
  o = St(q.xy / q.z);
}`;

const inv3 = (m) => {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
};
const mul3 = (x, y) => {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = x[r * 3] * y[c] + x[r * 3 + 1] * y[3 + c] + x[r * 3 + 2] * y[6 + c];
  return o;
};

/** Draw a 3D layer (ctx: comp pixels × env.scale; its alpha and blend are the caller's). */
export function draw3D(ctx, L) {
  const { layer, comp, env, lt } = L;
  const b = contentBox(env.project, layer, lt);
  if (!b) return;
  const s = env.scale || 1;
  const { mv, cam } = layerProjection(comp, layer, L.t);
  const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => project(mv, cam, comp, x, y));
  const front = corners.filter(Boolean);
  if (!front.length) return;
  // texture resolution: as fine as the largest projected edge needs
  let ratio = 0.05;
  if (front.length === 4) {
    for (let i = 0; i < 4; i++) {
      const p = corners[i];
      const q = corners[(i + 1) % 4];
      ratio = Math.max(ratio, Math.hypot(q[0] - p[0], q[1] - p[1]) / (i % 2 ? b.h : b.w));
    }
  } else ratio = 2;
  const pad = 2;
  let k = clamp(ratio * s, 0.05, 4);
  k = Math.min(k, 4096 / (b.w + 4), 4096 / (b.h + 4));
  const tw = Math.max(1, Math.ceil(b.w * k) + pad * 2);
  const th = Math.max(1, Math.ceil(b.h * k) + pad * 2);
  const tex = scratchCanvas(`l3d${env.depth || 0}`, tw, th);
  const tc = tex.getContext('2d');
  const tm = new DOMMatrix([k, 0, 0, k, pad - b.x * k, pad - b.y * k]);
  tc.save();
  tc.setTransform(tm);
  drawContent(tc, L);
  tc.restore();
  const mk = maskCanvas(layer, lt, tm, tw, th, `l3d${env.depth || 0}`);
  if (mk) applyMaskTo(tex, mk);
  // texture px → layer → camera → screen px (homogeneous 3×3, row-major)
  const T = [1 / k, 0, b.x - pad / k, 0, 1 / k, b.y - pad / k, 0, 0, 1];
  const A = [mv.m11, mv.m21, mv.m41, mv.m12, mv.m22, mv.m42, mv.m13, mv.m23, mv.m43];
  const P = [s * cam.zoom, 0, (s * comp.width) / 2, 0, s * cam.zoom, (s * comp.height) / 2, 0, 0, 1];
  const Hf = mul3(P, mul3(A, T));
  const Hi = inv3(Hf);
  if (!Hi) return;
  const W = ctx.canvas.width;
  const Hh = ctx.canvas.height;
  const out = shade('layer-3d', HOMOGRAPHY, tex, {
    width: W, height: Hh, mip: true,
    before: (gl, pr, loc) => gl.uniformMatrix3fv(loc('H'), false, new Float32Array([Hi[0], Hi[3], Hi[6], Hi[1], Hi[4], Hi[7], Hi[2], Hi[5], Hi[8]])),
  });
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (out) ctx.drawImage(out, 0, 0);
  else if (front.length === 4) {
    // no WebGL: the affine through three projected corners
    const [p0, p1, , p3] = corners;
    ctx.setTransform(s * (p1[0] - p0[0]) / (tw - pad * 2), s * (p1[1] - p0[1]) / (tw - pad * 2), s * (p3[0] - p0[0]) / (th - pad * 2), s * (p3[1] - p0[1]) / (th - pad * 2), s * p0[0], s * p0[1]);
    ctx.drawImage(tex, pad, pad, tw - pad * 2, th - pad * 2, 0, 0, tw - pad * 2, th - pad * 2);
  }
  ctx.restore();
}

/** Whether a layer is drawn in 3D (and the comp has a reason: always for 3D layers). */
export const is3D = (layer) => !!layer.threeD && layer.type !== 'camera' && !layer.adjustment;

renderHooks.drawLayer.push((ctx, L) => {
  if (!is3D(L.layer)) return false;
  draw3D(ctx, L);
  return true;
});
// 3D layers draw through a buffer (one clean pass, the layer's opacity applied once)
renderHooks.needsBuffer.push((L) => is3D(L.layer));

/** Depth of a 3D layer's centre in camera space (bigger: farther). */
function depthOf(comp, layer, t, project_) {
  const lt = layerTime(layer, t);
  const b = layerContentBounds(project_, layer, lt) || { x: 0, y: 0, w: 0, h: 0 };
  const { mv } = layerProjection(comp, layer, t);
  const q = mv.transformPoint(new DOMPoint(b.x + b.w / 2, b.y + b.h / 2, 0, 1));
  return q.z;
}

// cameras are not drawn; runs of neighbouring 3D layers are drawn far to near
renderHooks.order.push((list, comp, t, env) => {
  let out = list;
  if (list.some((x) => x.layer.type === 'camera')) out = list.filter((x) => x.layer.type !== 'camera');
  if (!out.some((x) => is3D(x.layer))) return out;
  camCache.delete(comp.id);
  const res = [];
  for (let i = 0; i < out.length;) {
    if (!is3D(out[i].layer)) {
      res.push(out[i++]);
      continue;
    }
    const run = [];
    while (i < out.length && is3D(out[i].layer)) run.push(out[i++]);
    // drawn bottom first: farthest first; ties keep the timeline order
    const d = new Map(run.map((x) => [x, depthOf(comp, x.layer, t, env.project)]));
    run.sort((a, c) => d.get(c) - d.get(a) || 0);
    res.push(...run);
  }
  return res;
});

// ---------------------------------------------------------------- the viewer's idea of a 3D layer

/**
 * A 2D matrix that maps a 3D layer's box onto where it shows (exact at three corners), so the
 * selection box, handles and picking follow the camera.
 */
export function screenMatrix(comp, layer, t, project_) {
  if (!is3D(layer)) return null;
  const lt = layerTime(layer, t);
  const b = layerContentBounds(project_, layer, lt) || { x: 0, y: 0, w: 100, h: 100 };
  const w = b.w || 100;
  const h = b.h || 100;
  const { mv, cam } = layerProjection(comp, layer, t);
  const p0 = project(mv, cam, comp, b.x, b.y);
  const p1 = project(mv, cam, comp, b.x + w, b.y);
  const p2 = project(mv, cam, comp, b.x, b.y + h);
  if (!p0 || !p1 || !p2) return null;
  const a = (p1[0] - p0[0]) / w;
  const bb = (p1[1] - p0[1]) / w;
  const c = (p2[0] - p0[0]) / h;
  const d = (p2[1] - p0[1]) / h;
  return new DOMMatrix([a, bb, c, d, p0[0] - a * b.x - c * b.y, p0[1] - bb * b.x - d * b.y]);
}
