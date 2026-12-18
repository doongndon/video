// The effects a beginner After Effects course uses, in After Effects' categories with its Korean
// names. Each effect changes the layer's comp-size buffer (comp space, after the transform); its
// points, angles and distances are given in layer space like After Effects and converted here.
// Most run as one WebGL2 pass through the shared engine (glfx.js); without WebGL2 they are skipped.

import { clamp } from '../util.js';
import { registerEffect } from './effects.js';
import { layerContentBounds } from './render.js';
import { layerSize } from './model.js';
import { shade } from '../glfx.js';
import { blurCanvas } from '../fx-video.js';
import { curveLut, levelsLut } from '../photo/adjust.js';
import { valueAt } from './eval.js';
import { PROP_DEFS } from './props.js';
import { toPath2D } from './pathgeom.js';
import { renderLayerInto, scratchCanvas } from './layerbuf.js';
import { M } from './core.js';

const RAD = Math.PI / 180;

// ---------------------------------------------------------------- helpers

/** The layer's box in layer space (for default points). */
function boxOf(layer) {
  const b = M.project && layerContentBounds(M.project, layer, 0);
  if (b && b.w > 0) return b;
  const c = M.comp();
  const s = M.project && layerSize(M.project, layer);
  if (s) return { x: 0, y: 0, w: s.w, h: s.h };
  return c ? { x: -c.width / 2, y: -c.height / 2, w: c.width, h: c.height } : { x: 0, y: 0, w: 1920, h: 1080 };
}
const at = (fx, fy) => (layer) => {
  const b = boxOf(layer);
  return [Math.round(b.x + b.w * fx), Math.round(b.y + b.h * fy)];
};
const center = at(0.5, 0.5);

/** Layer space → buffer pixels. */
function bufMatrix(L) {
  const s = L.env.scale || 1;
  return new DOMMatrix([s, 0, 0, s, 0, 0]).multiply(L.matrix);
}
const toBuf = (L, p) => {
  const q = bufMatrix(L).transformPoint(new DOMPoint(p[0], p[1]));
  return [q.x, q.y];
};
/** Buffer pixels per layer pixel. */
const pxOf = (L) => {
  const m = bufMatrix(L);
  return Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
};
/** The layer's rotation on screen (degrees), for directions given in layer space. */
const rotOf = (L) => (Math.atan2(L.matrix.b, L.matrix.a) * 180) / Math.PI;

/** Uniforms mapping buffer px ↔ layer space (see GEO). */
function geo(L) {
  const f = bufMatrix(L);
  const i = f.inverse();
  return { Mi: [i.a, i.b, i.c, i.d], Mt: [i.e, i.f], Mf: [f.a, f.b, f.c, f.d], Mft: [f.e, f.f] };
}
const GEO = `
uniform vec4 Mi; uniform vec2 Mt; uniform vec4 Mf; uniform vec2 Mft;
vec2 LP(vec2 p){ return vec2(Mi.x * p.x + Mi.z * p.y + Mt.x, Mi.y * p.x + Mi.w * p.y + Mt.y); }
vec2 BP(vec2 l){ return vec2(Mf.x * l.x + Mf.z * l.y + Mft.x, Mf.y * l.x + Mf.w * l.y + Mft.y); }
`;

/** Replace a canvas with an image (same size). */
function put(canvas, img, op = 'copy', alpha = 1) {
  const x = canvas.getContext('2d');
  x.save();
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.filter = 'none';
  x.globalAlpha = alpha;
  x.globalCompositeOperation = op;
  x.drawImage(img, 0, 0);
  x.restore();
}

/** Run a shader on the buffer in place; false when WebGL2 is missing. */
function run(canvas, key, body, uniforms = {}, textures = {}) {
  const out = shade(`mfx-${key}`, body, canvas, { uniforms, textures });
  if (!out) return false;
  put(canvas, out);
  return true;
}

/** Mix the processed buffer with a copy of the original (원본과 혼합 %). */
function keepOriginal(canvas, blend) {
  if (!(blend > 0)) return null;
  const c = scratchCanvas('fx-orig', canvas.width, canvas.height);
  c.getContext('2d').drawImage(canvas, 0, 0);
  return () => put(canvas, c, 'source-over', clamp(blend / 100, 0, 1));
}

const MODES = [['none', '없음'], ['normal', '표준'], ['add', '더하기'], ['multiply', '곱하기'], ['screen', '스크린'], ['overlay', '오버레이'], ['softLight', '소프트 라이트'], ['stencilAlpha', '스텐실 알파']];
const CANVAS_OPS = { normal: 'source-atop', add: 'lighter', multiply: 'multiply', screen: 'screen', overlay: 'overlay', softLight: 'soft-light' };

/** Put a generated picture onto the layer with a 혼합 모드 (없음: the picture replaces the layer). */
function composite(canvas, gen, mode, opacity) {
  const op = clamp(opacity / 100, 0, 1);
  if (mode === 'none') {
    // the picture replaces the layer inside the layer's own shape
    const g = gen.getContext('2d');
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(canvas, 0, 0);
    g.globalCompositeOperation = 'source-over';
    put(canvas, gen, 'copy', op);
    return;
  }
  if (mode === 'stencilAlpha') {
    put(canvas, gen, 'destination-in', 1);
    return;
  }
  if (mode === 'normal') {
    put(canvas, gen, 'source-atop', op);
    return;
  }
  // blend inside the layer's own alpha
  const tmp = scratchCanvas('fx-gen-clip', canvas.width, canvas.height);
  const t = tmp.getContext('2d');
  t.drawImage(gen, 0, 0);
  t.globalCompositeOperation = 'destination-in';
  t.drawImage(canvas, 0, 0);
  t.globalCompositeOperation = 'source-over';
  put(canvas, tmp, CANVAS_OPS[mode] || 'source-over', op);
}

/** Run a generator shader into its own canvas, then composite it. */
function generate(canvas, key, body, uniforms, mode, opacity) {
  const out = shade(`mfx-${key}`, body, canvas, { uniforms });
  if (!out) return;
  const g = scratchCanvas('fx-gen', canvas.width, canvas.height);
  g.getContext('2d').drawImage(out, 0, 0);
  composite(canvas, g, mode, opacity);
}

const P = (id, name, type, def, more = {}) => ({ id, name, type, default: def, ...more });
const num = (id, name, def, min, max, more = {}) => P(id, name, 'number', def, { min, max, ...more });
const pct = (id, name, def = 100, more = {}) => num(id, name, def, 0, 100, { unit: '%', decimals: 0, ...more });
const ang = (id, name, def = 0) => P(id, name, 'angle', def);
const pt = (id, name, def = center) => P(id, name, 'vec2', def, { decimals: 1 });
const col = (id, name, hex) => P(id, name, 'color', [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255, 1]);
const bool = (id, name, def = false) => P(id, name, 'bool', def);
const pick = (id, name, options, def = options[0][0]) => P(id, name, 'enum', def, { options });
const rgb = (c) => [c[0], c[1], c[2]];

// ---------------------------------------------------------------- 흐림 및 선명

registerEffect({
  id: 'directionalBlur', name: '방향 흐림', category: '흐림 및 선명',
  params: [ang('direction', '방향', 0), num('length', '흐림 길이', 10, 0, 1000)],
  apply(ctx, canvas, v, L) {
    const len = (v.length * pxOf(L)) / 2;
    if (!(len > 0.3)) return;
    const a = (v.direction + rotOf(L)) * RAD;
    run(canvas, 'dirblur', `
uniform vec2 dir; uniform float len;
void main(){
  vec2 p = P(); float n = min(64.0, ceil(len)); vec4 acc = vec4(0.0); float ws = 0.0;
  for (int i = -64; i <= 64; i++) { float fi = float(i); if (abs(fi) > n) continue;
    float w = 1.0 - abs(fi) / (n + 1.0); acc += St(p + dir * (fi / n * len)) * w; ws += w; }
  o = acc / ws;
}`, { dir: [Math.sin(a), -Math.cos(a)], len });
  },
});

registerEffect({
  id: 'radialBlur', name: '방사형 흐림', category: '흐림 및 선명',
  params: [num('amount', '양', 10, 0, 273), pt('center', '중심'), pick('type', '유형', [['spin', '회전'], ['zoom', '확대/축소']])],
  apply(ctx, canvas, v, L) {
    if (!(v.amount > 0)) return;
    run(canvas, 'radblur', `
uniform vec2 c; uniform float amt; uniform float zoom;
void main(){
  vec2 p = P(); vec4 acc = vec4(0.0);
  for (int i = 0; i < 48; i++) { float f = float(i) / 47.0 - 0.5; vec2 d = p - c;
    vec2 q = zoom > 0.5 ? c + d * (1.0 + f * amt * 0.01) : c + mat2(cos(f * amt * PI / 180.0), sin(f * amt * PI / 180.0), -sin(f * amt * PI / 180.0), cos(f * amt * PI / 180.0)) * d;
    acc += St(q); }
  o = acc / 48.0;
}`, { c: toBuf(L, v.center), amt: v.amount, zoom: v.type === 'zoom' ? 1 : 0 });
  },
});

registerEffect({
  id: 'fastBoxBlur', name: '빠른 상자 흐림', category: '흐림 및 선명',
  params: [num('radius', '흐림 반경', 5, 0, 1000), num('iterations', '반복', 3, 1, 50, { decimals: 0 }), pick('dims', '흐림 차원', [['both', '가로 및 세로'], ['h', '가로'], ['v', '세로']]), bool('repeat', '가장자리 픽셀 반복')],
  apply(ctx, canvas, v, L) {
    const s = v.radius * pxOf(L) * Math.sqrt(Math.max(1, v.iterations) / 3);
    if (!(s > 0.25)) return;
    const out = blurCanvas(canvas, v.dims === 'v' ? 0 : s, v.dims === 'h' ? 0 : s, !!v.repeat, 'mfx-box');
    if (out !== canvas) put(canvas, out);
  },
});

// ---------------------------------------------------------------- 스타일화

registerEffect({
  id: 'glow', name: '글로우', category: '스타일화',
  params: [pct('threshold', '글로우 임계값', 60), num('radius', '글로우 반경', 10, 0, 1000), num('intensity', '글로우 강도', 1, 0, 255, { step: 0.1, decimals: 1 })],
  apply(ctx, canvas, v, L) {
    const bright = shade('mfx-glow-pass', `
uniform float th; uniform float k;
void main(){ vec4 c = S(P()); vec3 u = unpm(c).rgb; float m = smoothstep(th - 0.04, th + 0.04, luma(u)); o = c * m * k; }`, canvas, { uniforms: { th: v.threshold / 100, k: v.intensity } });
    if (!bright) return;
    const g = scratchCanvas('fx-glow', canvas.width, canvas.height);
    g.getContext('2d').drawImage(bright, 0, 0);
    const r = (v.radius * pxOf(L)) / 2;
    const blurred = blurCanvas(g, r, r, false, 'mfx-glow');
    put(canvas, blurred, 'lighter');
  },
});

registerEffect({
  id: 'motionTile', name: '모션 타일', category: '스타일화',
  params: [pt('tileCenter', '타일 중심'), num('tileW', '타일 너비', 100, 1, 3200, { unit: '%' }), num('tileH', '타일 높이', 100, 1, 3200, { unit: '%' }),
    num('outW', '출력 너비', 100, 1, 3200, { unit: '%' }), num('outH', '출력 높이', 100, 1, 3200, { unit: '%' }), bool('mirror', '미러 가장자리'), ang('phase', '위상'), bool('hShift', '가로 위상 이동')],
  apply(ctx, canvas, v, L) {
    const b = boxOf(L.layer);
    run(canvas, 'mtile', `${GEO}
uniform vec4 box; uniform vec2 tc; uniform vec2 tile; uniform vec2 outS; uniform float mir; uniform float ph; uniform float hs;
float wrap(float x, float m){ return mir > 0.5 ? m - abs(mod(x, 2.0 * m) - m) : mod(x, m); }
void main(){
  vec2 l = LP(P());
  vec2 c = box.xy + box.zw * 0.5;
  vec2 half_ = box.zw * outS * 0.5;
  if (abs(l.x - c.x) > half_.x || abs(l.y - c.y) > half_.y) { o = vec4(0.0); return; }
  vec2 tw = box.zw * tile;
  vec2 d = l - tc + tw * 0.5;
  float row = floor(d.y / tw.y); float colm = floor(d.x / tw.x);
  if (hs > 0.5) d.y += fract(ph) * tw.y * mod(colm, 2.0); else d.x += fract(ph) * tw.x * mod(row, 2.0);
  vec2 u = vec2(wrap(d.x, tw.x), wrap(d.y, tw.y)) / tw;
  o = St(BP(box.xy + u * box.zw));
}`, { ...geo(L), box: [b.x, b.y, b.w, b.h], tc: v.tileCenter, tile: [v.tileW / 100, v.tileH / 100], outS: [v.outW / 100, v.outH / 100], mir: v.mirror, ph: v.phase / 360, hs: v.hShift });
  },
});

// ---------------------------------------------------------------- 원근

registerEffect({
  id: 'dropShadow', name: '그림자', category: '원근',
  params: [col('color', '그림자 색상', '#000000'), pct('opacity', '불투명도', 50), ang('direction', '방향', 135), num('distance', '거리', 5, 0, 4000), num('softness', '부드러움', 0, 0, 250), bool('only', '그림자만')],
  apply(ctx, canvas, v, L) {
    const W = canvas.width;
    const H = canvas.height;
    const sh = scratchCanvas('fx-shadow', W, H);
    const g = sh.getContext('2d');
    const k = pxOf(L);
    const a = (v.direction + rotOf(L)) * RAD;
    const r = (v.softness * k) / 2;
    if (r > 0.3) g.filter = `blur(${r}px)`;
    g.drawImage(canvas, Math.sin(a) * v.distance * k, -Math.cos(a) * v.distance * k);
    g.filter = 'none';
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = `rgba(${Math.round(v.color[0] * 255)},${Math.round(v.color[1] * 255)},${Math.round(v.color[2] * 255)},${clamp(v.opacity / 100, 0, 1)})`;
    g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'source-over';
    put(canvas, sh, v.only ? 'copy' : 'destination-over');
  },
});

// ---------------------------------------------------------------- 색상 교정

registerEffect({
  id: 'hueSaturation', name: '색조/채도', category: '색상 교정',
  params: [ang('hue', '마스터 색조', 0), num('sat', '마스터 채도', 0, -100, 100, { decimals: 0 }), num('light', '마스터 밝기', 0, -100, 100, { decimals: 0 }),
    bool('colorize', '색상화'), ang('cHue', '색상화 색조', 0), num('cSat', '색상화 채도', 25, 0, 100, { decimals: 0 }), num('cLight', '색상화 밝기', 0, -100, 100, { decimals: 0 })],
  apply(ctx, canvas, v) {
    run(canvas, 'huesat', `
uniform float hue; uniform float sat; uniform float lig; uniform float colz; uniform vec3 cz;
void main(){
  vec4 c = unpm(S(P())); vec3 h = rgb2hsl(c.rgb);
  if (colz > 0.5) { h = vec3(cz.x, cz.y, h.z); h.z = cz.z < 0.0 ? h.z * (1.0 + cz.z) : h.z + (1.0 - h.z) * cz.z; }
  else { h.x = fract(h.x + hue); h.y = clamp(sat < 0.0 ? h.y * (1.0 + sat) : h.y + (1.0 - h.y) * sat * h.y, 0.0, 1.0);
    h.z = lig < 0.0 ? h.z * (1.0 + lig) : h.z + (1.0 - h.z) * lig; }
  o = pm(vec4(hsl2rgb(h), c.a));
}`, { hue: v.hue / 360, sat: v.sat / 100, lig: v.light / 100, colz: v.colorize, cz: [((v.cHue % 360) + 360) % 360 / 360, v.cSat / 100, v.cLight / 100] });
  },
});

const LUT_SHADER = `
uniform sampler2D lut; uniform float mixv;
void main(){
  vec4 c = unpm(S(P()));
  vec3 r = vec3(texture(lut, vec2((c.r * 255.0 + 0.5) / 256.0, 0.5)).r, texture(lut, vec2((c.g * 255.0 + 0.5) / 256.0, 0.5)).g, texture(lut, vec2((c.b * 255.0 + 0.5) / 256.0, 0.5)).b);
  float a = texture(lut, vec2((c.a * 255.0 + 0.5) / 256.0, 0.5)).a;
  o = pm(vec4(mix(c.rgb, r, mixv), a));
}`;
/** A 256×1 table canvas: per channel lookup (r, g, b, a). */
function lutCanvas(fr, fg, fb) {
  const c = scratchCanvas('fx-lut', 256, 1);
  const x = c.getContext('2d');
  const img = x.createImageData(256, 1);
  for (let i = 0; i < 256; i++) {
    img.data[i * 4] = fr(i);
    img.data[i * 4 + 1] = fg(i);
    img.data[i * 4 + 2] = fb(i);
    img.data[i * 4 + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return c;
}
/** Apply per-channel tables (channel: 'rgb' | 'r' | 'g' | 'b' picks which ones change). */
function applyLut(canvas, channel, table) {
  const id = (i) => i;
  const f = (ch) => (channel === 'rgb' || channel === ch ? (i) => table[i] : id);
  const c = lutCanvas(f('r'), f('g'), f('b'));
  if (channel === 'alpha') {
    // alpha: the table works on the alpha channel; colour channels stay
    const img = c.getContext('2d').getImageData(0, 0, 256, 1);
    for (let i = 0; i < 256; i++) img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = i;
    c.getContext('2d').putImageData(img, 0, 0);
    run(canvas, 'lut-a', `
uniform sampler2D lut; uniform sampler2D alut;
void main(){ vec4 c = unpm(S(P())); o = pm(vec4(c.rgb, texture(alut, vec2((c.a * 255.0 + 0.5) / 256.0, 0.5)).r)); }`, {}, { lut: c, alut: alphaLut(table) });
    return;
  }
  run(canvas, 'lut', LUT_SHADER, { mixv: 1 }, { lut: c });
}
function alphaLut(table) {
  const c = scratchCanvas('fx-alut', 256, 1);
  const x = c.getContext('2d');
  const img = x.createImageData(256, 1);
  for (let i = 0; i < 256; i++) {
    img.data[i * 4] = table[i];
    img.data[i * 4 + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return c;
}
const CHANNELS = [['rgb', 'RGB'], ['r', '빨강'], ['g', '녹색'], ['b', '파랑'], ['alpha', '알파']];

registerEffect({
  id: 'curves', name: '곡선', category: '색상 교정',
  params: [pick('channel', '채널', CHANNELS), num('p0', '검정 (입력 0)', 0, 0, 255, { decimals: 0 }), num('p1', '어두운 영역 (입력 64)', 64, 0, 255, { decimals: 0 }),
    num('p2', '중간 영역 (입력 128)', 128, 0, 255, { decimals: 0 }), num('p3', '밝은 영역 (입력 192)', 192, 0, 255, { decimals: 0 }), num('p4', '흰색 (입력 255)', 255, 0, 255, { decimals: 0 })],
  apply(ctx, canvas, v) {
    const pts = [[0, v.p0], [64, v.p1], [128, v.p2], [192, v.p3], [255, v.p4]];
    if (pts.every(([x, y]) => Math.abs(x - y) < 0.5)) return;
    applyLut(canvas, v.channel, curveLut(pts));
  },
});

registerEffect({
  id: 'levels', name: '레벨', category: '색상 교정',
  params: [pick('channel', '채널', CHANNELS), num('inBlack', '입력 검정', 0, 0, 255), num('inWhite', '입력 흰색', 255, 0, 255), num('gamma', '감마', 1, 0.1, 10, { step: 0.01, decimals: 2 }),
    num('outBlack', '출력 검정', 0, 0, 255), num('outWhite', '출력 흰색', 255, 0, 255)],
  apply(ctx, canvas, v) {
    const lut = levelsLut([v.inBlack, v.gamma, v.inWhite, v.outBlack, v.outWhite]);
    applyLut(canvas, v.channel, Array.from(lut, (x) => Math.round(clamp(x, 0, 255))));
  },
});

registerEffect({
  id: 'brightnessContrast', name: '밝기 및 대비', category: '색상 교정',
  params: [num('brightness', '밝기', 0, -150, 150, { decimals: 0 }), num('contrast', '대비', 0, -100, 100, { decimals: 0 })],
  apply(ctx, canvas, v) {
    if (!v.brightness && !v.contrast) return;
    run(canvas, 'bc', `
uniform float br; uniform float ct;
void main(){ vec4 c = unpm(S(P())); vec3 x = c.rgb + br;
  float k = ct >= 0.0 ? 1.0 / max(0.01, 1.0 - ct * 0.99) : 1.0 + ct;
  x = (x - 0.5) * k + 0.5; o = pm(vec4(clamp(x, 0.0, 1.0), c.a)); }`, { br: v.brightness / 255, ct: v.contrast / 100 });
  },
});

registerEffect({
  id: 'tint', name: '색조', category: '색상 교정',
  params: [col('black', '검정으로 매핑', '#000000'), col('white', '흰색으로 매핑', '#ffffff'), pct('amount', '색조 양', 100)],
  apply(ctx, canvas, v) {
    run(canvas, 'tint', `
uniform vec3 b; uniform vec3 w; uniform float amt;
void main(){ vec4 c = unpm(S(P())); vec3 t = mix(b, w, luma(c.rgb)); o = pm(vec4(mix(c.rgb, t, amt), c.a)); }`, { b: rgb(v.black), w: rgb(v.white), amt: v.amount / 100 });
  },
});

registerEffect({
  id: 'threeWay', name: '3방향 색상 교정', category: '색상 교정',
  params: [col('shadow', '어두운 영역', '#808080'), col('mid', '중간 영역', '#808080'), col('high', '밝은 영역', '#808080'), num('sat', '마스터 채도', 100, 0, 200, { unit: '%', decimals: 0 })],
  apply(ctx, canvas, v) {
    run(canvas, '3way', `
uniform vec3 sh; uniform vec3 mi; uniform vec3 hi; uniform float sat;
void main(){ vec4 c = unpm(S(P())); float l = luma(c.rgb);
  vec3 x = c.rgb + (sh - 0.5) * (1.0 - smoothstep(0.0, 0.5, l)) + (mi - 0.5) * (1.0 - abs(l - 0.5) * 2.0) + (hi - 0.5) * smoothstep(0.5, 1.0, l);
  x = mix(vec3(luma(x)), x, sat); o = pm(vec4(clamp(x, 0.0, 1.0), c.a)); }`, { sh: rgb(v.shadow), mi: rgb(v.mid), hi: rgb(v.high), sat: v.sat / 100 });
  },
});

// ---------------------------------------------------------------- 채널

registerEffect({
  id: 'invert', name: '반전', category: '채널',
  params: [pick('channel', '채널', [['rgb', 'RGB'], ['r', '빨강'], ['g', '녹색'], ['b', '파랑'], ['alpha', '알파']]), pct('blend', '원본과 혼합', 0)],
  apply(ctx, canvas, v) {
    run(canvas, 'invert', `
uniform float ch; uniform float mixv;
void main(){ vec4 c = unpm(S(P())); vec4 x = c;
  if (ch < 0.5) x.rgb = 1.0 - c.rgb; else if (ch < 1.5) x.r = 1.0 - c.r; else if (ch < 2.5) x.g = 1.0 - c.g; else if (ch < 3.5) x.b = 1.0 - c.b; else x.a = 1.0 - c.a;
  o = pm(mix(x, c, mixv)); }`, { ch: ['rgb', 'r', 'g', 'b', 'alpha'].indexOf(v.channel), mixv: v.blend / 100 });
  },
});

// ---------------------------------------------------------------- 노이즈 및 그레인

registerEffect({
  id: 'noise', name: '노이즈', category: '노이즈 및 그레인',
  params: [pct('amount', '노이즈 양', 10), bool('color', '색상 노이즈 사용', true), bool('clip', '결과 값 클리핑', true)],
  apply(ctx, canvas, v, L) {
    if (!(v.amount > 0)) return;
    run(canvas, 'noise', `
uniform float amt; uniform float colr; uniform float seed; uniform float clp;
void main(){ vec2 p = P(); vec4 c = unpm(S(p));
  vec3 n = colr > 0.5 ? vec3(hash(p + seed), hash(p + seed + 17.1), hash(p + seed + 33.7)) : vec3(hash(p + seed));
  vec3 x = c.rgb + (n - 0.5) * amt * 2.0; if (clp > 0.5) x = clamp(x, 0.0, 1.0); else x = fract(x);
  o = pm(vec4(x, c.a)); }`, { amt: v.amount / 100, colr: v.color, clp: v.clip, seed: (Math.round(L.lt * (L.comp.fps || 30)) % 997) * 1.37 });
  },
});

registerEffect({
  id: 'fractalNoise', name: '프랙탈 노이즈', category: '노이즈 및 그레인',
  params: [pick('type', '프랙탈 유형', [['basic', '기본'], ['turbulent', '난류 부드럽게']]), bool('invert', '반전'), num('contrast', '대비', 100, 0, 10000), num('brightness', '밝기', 0, -200, 200),
    num('scale', '비율', 100, 20, 10000), pt('offset', '오프셋 난류'), num('complexity', '복잡도', 6, 1, 20), ang('evolution', '진화', 0), pct('opacity', '불투명도'), pick('mode', '혼합 모드', MODES)],
  apply(ctx, canvas, v, L) {
    generate(canvas, 'fractal', `${GEO}
uniform vec2 off; uniform float sc; uniform float oct; uniform float evo; uniform float con; uniform float bri; uniform float inv; uniform float turb;
void main(){ vec2 l = (LP(P()) - off) / (sc * 0.5);
  float n = turb > 0.5 ? abs(fbm3(vec3(l, evo), oct) * 2.0 - 1.0) : fbm3(vec3(l, evo), oct);
  n = clamp((n - 0.5) * con + 0.5 + bri, 0.0, 1.0); if (inv > 0.5) n = 1.0 - n;
  o = vec4(vec3(n), 1.0); }`, { ...geo(L), off: v.offset, sc: Math.max(1, v.scale), oct: v.complexity, evo: v.evolution / 360 * 2, con: v.contrast / 100, bri: v.brightness / 100, inv: v.invert, turb: v.type === 'turbulent' }, v.mode, v.opacity);
  },
});

// ---------------------------------------------------------------- 생성

registerEffect({
  id: 'gradientRamp', name: '그레이디언트 램프', category: '생성',
  params: [pt('start', '램프 시작', at(0.5, 0)), col('startColor', '시작 색상', '#000000'), pt('end', '램프 끝', at(0.5, 1)), col('endColor', '끝 색상', '#ffffff'),
    pick('shape', '램프 모양', [['linear', '선형 램프'], ['radial', '방사형 램프']]), num('scatter', '램프 분산', 0, 0, 1024), pct('blend', '원본과 혼합', 0)],
  apply(ctx, canvas, v, L) {
    run(canvas, 'ramp', `
uniform vec2 a; uniform vec2 b; uniform vec3 ca; uniform vec3 cb; uniform float rad; uniform float sca; uniform float mixv;
void main(){ vec2 p = P(); vec4 c = S(p); vec2 d = b - a; float t = rad > 0.5 ? length(p - a) / max(1.0, length(d)) : dot(p - a, d) / max(1.0, dot(d, d));
  t = clamp(t + (hash(p) - 0.5) * sca, 0.0, 1.0); vec3 g = mix(ca, cb, t);
  vec3 u = unpm(c).rgb; o = vec4(mix(g, u, mixv) * c.a, c.a); }`, { a: toBuf(L, v.start), b: toBuf(L, v.end), ca: rgb(v.startColor), cb: rgb(v.endColor), rad: v.shape === 'radial', sca: v.scatter / 256, mixv: v.blend / 100 });
  },
});

registerEffect({
  id: 'fourColorGradient', name: '4색 그레이디언트', category: '생성',
  params: [pt('p1', '점 1', at(0.1, 0.1)), col('c1', '색상 1', '#ffff00'), pt('p2', '점 2', at(0.9, 0.1)), col('c2', '색상 2', '#00ff00'),
    pt('p3', '점 3', at(0.1, 0.9)), col('c3', '색상 3', '#ff00ff'), pt('p4', '점 4', at(0.9, 0.9)), col('c4', '색상 4', '#0000ff'),
    num('blend', '혼합', 100, 1, 5000), pct('opacity', '불투명도'), pick('mode', '혼합 모드', MODES, 'none')],
  apply(ctx, canvas, v, L) {
    const k = pxOf(L);
    generate(canvas, '4color', `
uniform vec2 p1; uniform vec2 p2; uniform vec2 p3; uniform vec2 p4; uniform vec3 c1; uniform vec3 c2; uniform vec3 c3; uniform vec3 c4; uniform float bl;
void main(){ vec2 p = P(); float e = 2.0 + 300.0 / bl;
  float w1 = 1.0 / pow(length(p - p1) + 1.0, e); float w2 = 1.0 / pow(length(p - p2) + 1.0, e); float w3 = 1.0 / pow(length(p - p3) + 1.0, e); float w4 = 1.0 / pow(length(p - p4) + 1.0, e);
  o = vec4((c1 * w1 + c2 * w2 + c3 * w3 + c4 * w4) / (w1 + w2 + w3 + w4), 1.0); }`, { p1: toBuf(L, v.p1), p2: toBuf(L, v.p2), p3: toBuf(L, v.p3), p4: toBuf(L, v.p4), c1: rgb(v.c1), c2: rgb(v.c2), c3: rgb(v.c3), c4: rgb(v.c4), bl: Math.max(1, v.blend * Math.min(1, k)) }, v.mode, v.opacity);
  },
});

registerEffect({
  id: 'circle', name: '원', category: '생성',
  params: [pt('center', '중심'), num('radius', '반경', 75, 0, 10000), pick('edge', '가장자리', [['none', '없음'], ['thickness', '두께']]), num('thickness', '두께', 10, 0, 10000),
    num('feather', '페더 바깥쪽 가장자리', 0, 0, 1000), bool('invert', '원 반전'), col('color', '색상', '#ffffff'), pct('opacity', '불투명도'), pick('mode', '혼합 모드', MODES)],
  apply(ctx, canvas, v, L) {
    const k = pxOf(L);
    generate(canvas, 'circle', `
uniform vec2 c; uniform float r; uniform float th; uniform float fe; uniform float inv; uniform vec3 col;
void main(){ float d = length(P() - c); float a = 1.0 - smoothstep(r - 0.5, r + 0.5 + fe, d);
  if (th > 0.0) a *= smoothstep(r - th - 0.5, r - th + 0.5, d);
  if (inv > 0.5) a = 1.0 - a; o = vec4(col * a, a); }`, { c: toBuf(L, v.center), r: v.radius * k, th: v.edge === 'thickness' ? v.thickness * k : 0, fe: v.feather * k, inv: v.invert, col: rgb(v.color) }, v.mode, v.opacity);
  },
});

registerEffect({
  id: 'grid', name: '격자', category: '생성',
  params: [pt('anchor', '고정점'), num('width', '너비', 50, 1, 4000), num('height', '높이', 50, 1, 4000), num('border', '테두리', 3, 0, 1000), num('feather', '페더', 0, 0, 100), bool('invert', '격자 반전'),
    col('color', '색상', '#ffffff'), pct('opacity', '불투명도'), pick('mode', '혼합 모드', MODES)],
  apply(ctx, canvas, v, L) {
    generate(canvas, 'grid', `${GEO}
uniform vec2 an; uniform vec2 cell; uniform float bd; uniform float fe; uniform float inv; uniform vec3 col; uniform float k;
void main(){ vec2 l = LP(P()) - an; vec2 m = mod(l, cell); vec2 e = min(m, cell - m);
  float d = min(e.x, e.y) * k; float a = 1.0 - smoothstep(bd * 0.5 * k - 0.5, bd * 0.5 * k + 0.5 + fe * k, d);
  if (inv > 0.5) a = 1.0 - a; o = vec4(col * a, a); }`, { ...geo(L), an: v.anchor, cell: [v.width, v.height], bd: v.border, fe: v.feather, inv: v.invert, col: rgb(v.color), k: pxOf(L) }, v.mode, v.opacity);
  },
});

registerEffect({
  id: 'checkerboard', name: '체커보드', category: '생성',
  params: [pt('anchor', '고정점'), num('width', '너비', 64, 1, 4000), num('height', '높이', 64, 1, 4000), num('feather', '페더', 0, 0, 100), col('color', '색상', '#ffffff'), pct('opacity', '불투명도'), pick('mode', '혼합 모드', MODES)],
  apply(ctx, canvas, v, L) {
    generate(canvas, 'checker', `${GEO}
uniform vec2 an; uniform vec2 cell; uniform vec3 col;
void main(){ vec2 l = (LP(P()) - an) / cell; float a = mod(floor(l.x) + floor(l.y), 2.0) < 0.5 ? 1.0 : 0.0; o = vec4(col * a, a); }`, { ...geo(L), an: v.anchor, cell: [v.width, v.height], col: rgb(v.color) }, v.mode, v.opacity);
  },
});

registerEffect({
  id: 'lensFlare', name: '렌즈 플레어', category: '생성',
  params: [pt('center', '플레어 중심', at(0.3, 0.3)), num('brightness', '플레어 밝기', 100, 0, 300, { unit: '%', decimals: 0 }), pick('lens', '렌즈 유형', [['50', '50-300mm 확대/축소'], ['35', '35mm 프라임'], ['105', '105mm 프라임']]), pct('blend', '원본과 혼합', 0)],
  apply(ctx, canvas, v, L) {
    const out = shade('mfx-flare', `
uniform vec2 c; uniform vec2 mid; uniform float br; uniform float sz; uniform float mixv;
float ring(vec2 p, vec2 q, float r, float w){ return exp(-pow((length(p - q) - r) / w, 2.0)); }
float blob(vec2 p, vec2 q, float r){ return exp(-pow(length(p - q) / r, 2.0)); }
void main(){ vec2 p = P(); vec2 ax = mid - c; float s = sz;
  vec3 col = vec3(1.0, 0.9, 0.75) * (blob(p, c, 0.05 * s) * 1.6 + blob(p, c, 0.25 * s) * 0.35);
  vec2 d = p - c; float ang = atan(d.y, d.x);
  col += vec3(1.0, 0.85, 0.7) * pow(abs(cos(ang * 6.0)), 60.0) * blob(p, c, 0.3 * s) * 0.5;
  col += vec3(0.9, 0.5, 0.3) * ring(p, c, 0.12 * s, 0.012 * s) * 0.25;
  col += vec3(0.3, 0.6, 1.0) * blob(p, c + ax * 0.6, 0.03 * s) * 0.35;
  col += vec3(0.4, 1.0, 0.5) * blob(p, c + ax * 1.2, 0.05 * s) * 0.25;
  col += vec3(1.0, 0.4, 0.7) * ring(p, c + ax * 1.5, 0.06 * s, 0.01 * s) * 0.3;
  col += vec3(0.6, 0.7, 1.0) * blob(p, c + ax * 1.9, 0.09 * s) * 0.15;
  col = clamp(col * br * (1.0 - mixv), 0.0, 1.0); o = vec4(col, max(col.r, max(col.g, col.b))); }`, canvas, { uniforms: { c: toBuf(L, v.center), mid: [canvas.width / 2, canvas.height / 2], br: v.brightness / 100, sz: Math.max(canvas.width, canvas.height) * (v.lens === '35' ? 0.8 : v.lens === '105' ? 1.25 : 1), mixv: v.blend / 100 } });
    if (out) put(canvas, out, 'lighter');
  },
});

registerEffect({
  id: 'stroke', name: '획', category: '생성',
  params: [bool('allMasks', '모든 마스크'), num('maskNo', '경로 (마스크 번호)', 1, 1, 64, { decimals: 0 }), col('color', '색상', '#ffffff'), num('size', '브러시 크기', 2, 0, 1000),
    pct('opacity', '불투명도'), pct('start', '시작', 0), pct('end', '끝', 100), pick('style', '페인트 스타일', [['on', '원본 이미지에서'], ['transparent', '투명 위'], ['reveal', '원본 이미지 표시']])],
  apply(ctx, canvas, v, L) {
    const masks = L.layer.props.masks || [];
    const list = v.allMasks ? masks : masks.slice(Math.round(v.maskNo) - 1, Math.round(v.maskNo));
    if (!list.length) return;
    const W = canvas.width;
    const H = canvas.height;
    const g = scratchCanvas('fx-stroke', W, H);
    const x = g.getContext('2d');
    const m = bufMatrix(L);
    x.strokeStyle = `rgba(${Math.round(v.color[0] * 255)},${Math.round(v.color[1] * 255)},${Math.round(v.color[2] * 255)},1)`;
    x.lineWidth = Math.max(0.1, v.size * pxOf(L));
    x.lineCap = 'round';
    x.lineJoin = 'round';
    for (const mask of list) {
      const p = valueAt(mask.path, PROP_DEFS['mask.path'], L.lt) || [];
      const path = toPath2D(p, mask.closed !== false, m);
      const len = pathLength(p, mask.closed !== false, m);
      const a = Math.min(v.start, v.end) / 100;
      const b = Math.max(v.start, v.end) / 100;
      if (b - a <= 0) continue;
      if (a > 0 || b < 1) {
        x.setLineDash([len * (b - a), len * 2 + 10]);
        x.lineDashOffset = -len * a;
      } else x.setLineDash([]);
      x.stroke(path);
    }
    x.setLineDash([]);
    const op = clamp(v.opacity / 100, 0, 1);
    if (v.style === 'transparent') put(canvas, g, 'copy', op);
    else if (v.style === 'reveal') put(canvas, g, 'destination-in', 1);
    else put(canvas, g, 'source-over', op);
  },
});

/** Approximate length of a path through a matrix (sampled). */
function pathLength(p, closed, m) {
  const n = Math.floor(p.length / 6);
  let len = 0;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = i * 6;
    const b = ((i + 1) % n) * 6;
    let prev = null;
    for (let k = 0; k <= 16; k++) {
      const u = k / 16;
      const mu = 1 - u;
      const bz = (q0, q1, q2, q3) => mu * mu * mu * q0 + 3 * mu * mu * u * q1 + 3 * mu * u * u * q2 + u * u * u * q3;
      const x = bz(p[a], p[a] + p[a + 4], p[b] + p[b + 2], p[b]);
      const y = bz(p[a + 1], p[a + 1] + p[a + 5], p[b + 1] + p[b + 3], p[b + 1]);
      const q = m.transformPoint(new DOMPoint(x, y));
      if (prev) len += Math.hypot(q.x - prev.x, q.y - prev.y);
      prev = q;
    }
  }
  return len;
}

// ---------------------------------------------------------------- 왜곡

registerEffect({
  id: 'transformFx', name: '변환', category: '왜곡',
  params: [pt('anchor', '앵커 포인트'), pt('position', '위치'), bool('uniform', '균일 비율', true), num('scaleH', '비율 높이', 100, -10000, 10000, { unit: '%' }), num('scaleW', '비율 너비', 100, -10000, 10000, { unit: '%' }),
    num('skew', '기울이기', 0, -70, 70), ang('skewAxis', '기울이기 축', 0), ang('rotation', '회전', 0), pct('opacity', '불투명도')],
  apply(ctx, canvas, v, L) {
    const sw = v.scaleW / 100;
    const sh = v.uniform ? sw : v.scaleH / 100;
    const t = new DOMMatrix().translate(v.position[0], v.position[1]).rotate(v.rotation)
      .rotate(v.skewAxis).multiply(new DOMMatrix([1, 0, Math.tan(-v.skew * RAD), 1, 0, 0])).rotate(-v.skewAxis)
      .scale(sw, sh).translate(-v.anchor[0], -v.anchor[1]);
    const f = bufMatrix(L);
    const m = f.multiply(t).multiply(f.inverse());
    const c = scratchCanvas('fx-xf', canvas.width, canvas.height);
    c.getContext('2d').drawImage(canvas, 0, 0);
    const x = canvas.getContext('2d');
    x.save();
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, canvas.width, canvas.height);
    x.globalAlpha = clamp(v.opacity / 100, 0, 1);
    x.setTransform(m);
    x.drawImage(c, 0, 0);
    x.restore();
  },
});

registerEffect({
  id: 'mirror', name: '미러', category: '왜곡',
  params: [pt('center', '반사 중심'), ang('angle', '반사 각도', 0)],
  apply(ctx, canvas, v, L) {
    const a = (v.angle + rotOf(L)) * RAD;
    run(canvas, 'mirror', `
uniform vec2 c; uniform vec2 n;
void main(){ vec2 p = P(); float d = dot(p - c, n); o = d > 0.0 ? St(p - 2.0 * d * n) : St(p); }`, { c: toBuf(L, v.center), n: [Math.cos(a), Math.sin(a)] });
  },
});

registerEffect({
  id: 'polar', name: '극좌표', category: '왜곡',
  params: [pct('interp', '보간', 0), pick('type', '변환 유형', [['rectToPolar', '직각을 극좌표로'], ['polarToRect', '극좌표를 직각으로']])],
  apply(ctx, canvas, v, L) {
    if (!(v.interp > 0)) return;
    const b = boxOf(L.layer);
    run(canvas, 'polar', `${GEO}
uniform vec4 box; uniform float amt; uniform float toPolar;
void main(){ vec2 l = LP(P()); vec2 u = (l - box.xy) / box.zw; vec2 q;
  if (toPolar > 0.5) { vec2 d = u - 0.5; float r = length(d) * 2.0; float an = atan(d.x, -d.y) / (2.0 * PI) + 0.5; q = vec2(an, r); }
  else { float an = (u.x - 0.5) * 2.0 * PI; float r = u.y * 0.5; q = vec2(0.5 + sin(an) * r, 0.5 - cos(an) * r); }
  q = mix(u, q, amt); o = St(BP(box.xy + q * box.zw)); }`, { ...geo(L), box: [b.x, b.y, b.w, b.h], amt: v.interp / 100, toPolar: v.type === 'rectToPolar' });
  },
});

registerEffect({
  id: 'turbulentDisplace', name: '터뷸런트 디스플레이스', category: '왜곡',
  params: [pick('type', '변위', [['turbulent', '난류'], ['bulge', '돌출'], ['twist', '비틀기'], ['horizontal', '가로 변위'], ['vertical', '세로 변위']]), num('amount', '양', 50, -1000, 1000), num('size', '크기', 100, 2, 1000),
    pt('offset', '오프셋 (난류)'), num('complexity', '복잡도', 1, 1, 10, { step: 0.1 }), ang('evolution', '진화', 0)],
  apply(ctx, canvas, v, L) {
    if (!v.amount) return;
    run(canvas, 'turb', `${GEO}
uniform vec2 off; uniform float amt; uniform float sz; uniform float oct; uniform float evo; uniform float kind;
void main(){ vec2 l = LP(P()); vec2 q = (l - off) / sz;
  float nx = fbm3(vec3(q, evo), oct) - 0.5; float ny = fbm3(vec3(q + 19.7, evo), oct) - 0.5;
  vec2 d = vec2(nx, ny);
  if (kind > 3.5) d = vec2(0.0, nx); else if (kind > 2.5) d = vec2(nx, 0.0);
  else if (kind > 1.5) d = vec2(-ny, nx); else if (kind > 0.5) d = normalize(l - off + 1e-4) * nx;
  o = St(BP(l + d * amt * 2.0)); }`, { ...geo(L), off: v.offset, amt: v.amount, sz: v.size, oct: v.complexity, evo: v.evolution / 360 * 2, kind: ['turbulent', 'bulge', 'twist', 'horizontal', 'vertical'].indexOf(v.type) });
  },
});

registerEffect({
  id: 'waveWarp', name: '웨이브 워프', category: '왜곡',
  params: [pick('wave', '웨이브 유형', [['sine', '사인'], ['square', '사각형'], ['triangle', '삼각형'], ['saw', '톱니'], ['circle', '원'], ['noise', '노이즈']]), num('height', '웨이브 높이', 10, -1000, 1000),
    num('width', '웨이브 폭', 40, 1, 1000), ang('direction', '방향', 90), num('speed', '웨이브 속도', 1, -100, 100, { step: 0.1 }), ang('phase', '위상', 0)],
  apply(ctx, canvas, v, L) {
    if (!v.height) return;
    const a = v.direction * RAD;
    run(canvas, 'wave', `${GEO}
uniform vec2 dir; uniform float hgt; uniform float wid; uniform float ph; uniform float kind;
float wave(float x){ float f = fract(x);
  if (kind < 0.5) return sin(x * 2.0 * PI);
  if (kind < 1.5) return f < 0.5 ? 1.0 : -1.0;
  if (kind < 2.5) return 1.0 - 4.0 * abs(f - 0.5);
  if (kind < 3.5) return f * 2.0 - 1.0;
  if (kind < 4.5) return sqrt(max(0.0, 1.0 - pow(f * 2.0 - 1.0, 2.0))) * (fract(x * 0.5) < 0.5 ? 1.0 : -1.0);
  return vnoise(vec2(x * 4.0, 0.5)) * 2.0 - 1.0; }
void main(){ vec2 l = LP(P()); vec2 perp = vec2(-dir.y, dir.x);
  float x = dot(l, dir) / wid - ph; o = St(BP(l - perp * wave(x) * hgt)); }`, { ...geo(L), dir: [Math.sin(a), -Math.cos(a)], hgt: v.height, wid: Math.max(1, v.width), ph: v.phase / 360 + v.speed * L.lt, kind: ['sine', 'square', 'triangle', 'saw', 'circle', 'noise'].indexOf(v.wave) });
  },
});

// ---------------------------------------------------------------- 키잉 · 매트

/** Choke (shrink) and feather the alpha of a buffer: positive choke thins the edges. */
function refineAlpha(canvas, choke, feather) {
  if (!(choke > 0.05) && !(feather > 0.3)) return;
  const a = shade('mfx-alpha', 'void main(){ o = vec4(0.0, 0.0, 0.0, S(P()).a); }', canvas);
  if (!a) return;
  let m = scratchCanvas('fx-alpha', canvas.width, canvas.height);
  m.getContext('2d').drawImage(a, 0, 0);
  if (choke > 0.05) {
    const b = blurCanvas(m, choke, choke, false, 'mfx-choke');
    const t = shade('mfx-choke-th', 'void main(){ float a = S(P()).a; a = smoothstep(0.5, 0.98, a); o = vec4(0.0, 0.0, 0.0, a); }', b);
    if (t) {
      m = scratchCanvas('fx-alpha2', canvas.width, canvas.height);
      m.getContext('2d').drawImage(t, 0, 0);
    }
  }
  if (feather > 0.3) m = blurCanvas(m, feather / 2, feather / 2, false, 'mfx-feather');
  run(canvas, 'alpha-set', `
uniform sampler2D am;
void main(){ vec2 p = P(); vec4 c = S(p); float a = min(c.a, texture(am, p / srcRes).a); o = c.a > 0.0 ? c * (a / c.a) : vec4(0.0); }`, {}, { am: m });
}

registerEffect({
  id: 'colorKey', name: '색상 키', category: '키잉',
  params: [col('key', '키 색상', '#0000ff'), num('tol', '색상 허용치', 0, 0, 255, { decimals: 0 }), num('thin', '가장자리 가늘게', 0, -5, 5, { decimals: 0 }), num('feather', '가장자리 페더', 0, 0, 500)],
  apply(ctx, canvas, v, L) {
    run(canvas, 'colorkey', `
uniform vec3 k; uniform float tol;
void main(){ vec4 c = S(P()); vec3 u = unpm(c).rgb; vec3 d = abs(u - k) * 255.0; o = max(d.r, max(d.g, d.b)) <= tol ? vec4(0.0) : c; }`, { k: rgb(v.key), tol: v.tol });
    refineAlpha(canvas, Math.max(0, v.thin) * pxOf(L), v.feather * pxOf(L));
  },
});

registerEffect({
  id: 'linearColorKey', name: '선형 색상 키', category: '키잉',
  params: [col('key', '키 색상', '#00ff00'), pct('tol', '일치 허용치', 10), pct('soft', '일치 부드러움', 0), pick('op', '키 작업', [['key', '색상 키'], ['keep', '색상 유지']])],
  apply(ctx, canvas, v) {
    run(canvas, 'linkey', `
uniform vec3 k; uniform float tol; uniform float soft; uniform float keep;
void main(){ vec4 c = S(P()); vec3 u = unpm(c).rgb; float d = length(u - k) / 1.732;
  float a = smoothstep(tol, tol + max(soft, 0.001), d); if (keep > 0.5) a = 1.0 - a; o = c * a; }`, { k: rgb(v.key), tol: v.tol / 100, soft: v.soft / 100, keep: v.op === 'keep' });
  },
});

registerEffect({
  id: 'lumaKey', name: '루마 키', category: '키잉',
  params: [pick('type', '키 유형', [['brighter', '밝은 영역 키 아웃'], ['darker', '어두운 영역 키 아웃'], ['similar', '유사한 영역 키 아웃'], ['dissimilar', '유사하지 않은 영역 키 아웃']], 'darker'),
    num('threshold', '임계값', 0, 0, 255, { decimals: 0 }), num('tol', '허용치', 0, 0, 255, { decimals: 0 }), num('thin', '가장자리 가늘게', 0, -5, 5, { decimals: 0 }), num('feather', '가장자리 페더', 0, 0, 500)],
  apply(ctx, canvas, v, L) {
    run(canvas, 'lumakey', `
uniform float th; uniform float tol; uniform float kind;
void main(){ vec4 c = S(P()); float l = luma(unpm(c).rgb) * 255.0; float a = 1.0;
  if (kind < 0.5) a = l > th ? 0.0 : 1.0; else if (kind < 1.5) a = l < th ? 0.0 : 1.0;
  else if (kind < 2.5) a = abs(l - th) <= tol ? 0.0 : 1.0; else a = abs(l - th) > tol ? 0.0 : 1.0;
  o = c * a; }`, { th: v.threshold, tol: v.tol, kind: ['brighter', 'darker', 'similar', 'dissimilar'].indexOf(v.type) });
    refineAlpha(canvas, Math.max(0, v.thin) * pxOf(L), v.feather * pxOf(L));
  },
});

registerEffect({
  id: 'simpleChoker', name: '단순 초크', category: '매트',
  params: [num('choke', '매트 초크', 0, -100, 100, { step: 0.1, decimals: 2 })],
  apply(ctx, canvas, v, L) {
    if (v.choke > 0) refineAlpha(canvas, v.choke * pxOf(L), 0);
    else if (v.choke < 0) {
      // spread: grow the matte by blurring it and lifting the alpha (colours from the blur)
      const r = -v.choke * pxOf(L);
      const b = blurCanvas(canvas, r / 2, r / 2, false, 'mfx-spread');
      run(canvas, 'spread', `
uniform sampler2D bl;
void main(){ vec2 p = P(); vec4 c = S(p); vec4 b = texture(bl, p / srcRes); float a = max(c.a, smoothstep(0.0, 0.5, b.a));
  vec3 rgb = c.a > 0.99 ? c.rgb / c.a : (b.a > 0.0 ? b.rgb / b.a : vec3(0.0)); o = vec4(rgb * a, a); }`, {}, { bl: b });
    }
  },
});

// ---------------------------------------------------------------- 시간

/** The layer re-drawn on its own at another layer time, with only the effects before `effectId`. */
function layerAtTime(L, lt, effectId, key, w, h) {
  const list = L.layer.props.effects || [];
  const idx = list.findIndex((e) => e.effect === effectId && e.enabled !== false);
  const layer = { ...L.layer, props: { ...L.layer.props, effects: list.slice(0, Math.max(0, idx)) } };
  return renderLayerInto(scratchCanvas(key, w, h), { ...L, layer, lt, mbSample: true });
}

registerEffect({
  id: 'echo', name: '에코', category: '시간',
  params: [num('time', '에코 시간 (초)', -0.033, -10, 10, { step: 0.01, decimals: 3 }), num('count', '에코 수', 1, 0, 50, { decimals: 0 }), num('start', '시작 강도', 1, 0, 1, { step: 0.01, decimals: 2 }),
    num('decay', '감쇠', 1, 0, 1, { step: 0.01, decimals: 2 }),
    pick('op', '에코 연산자', [['add', '더하기'], ['max', '최대값'], ['min', '최소값'], ['screen', '스크린'], ['back', '뒤에 합성'], ['front', '앞에 합성'], ['blend', '혼합']])],
  apply(ctx, canvas, v, L) {
    const n = Math.round(v.count);
    // time effects work on the layer's own picture (adjustment layers have none)
    if (n < 1 || !v.time || L.layer.adjustment) return;
    const W = canvas.width;
    const H = canvas.height;
    const acc = scratchCanvas('fx-echo-acc', W, H);
    const a = acc.getContext('2d');
    a.globalAlpha = clamp(v.start, 0, 1);
    a.drawImage(canvas, 0, 0);
    const ops = { add: 'lighter', max: 'lighten', min: 'darken', screen: 'screen', back: 'destination-over', front: 'source-over', blend: 'source-over' };
    for (let k = 1; k <= n; k++) {
      const frame = layerAtTime(L, L.lt + (k * v.time) / (L.layer.stretch || 1), 'echo', 'fx-echo-frame', W, H);
      const w = clamp(v.start * Math.pow(v.decay, k), 0, 1);
      a.globalCompositeOperation = ops[v.op] || 'lighter';
      a.globalAlpha = v.op === 'blend' ? 1 / (k + 1) : w;
      a.drawImage(frame, 0, 0);
    }
    a.globalAlpha = 1;
    a.globalCompositeOperation = 'source-over';
    put(canvas, acc);
  },
});

registerEffect({
  id: 'posterizeTime', name: '포스터화 시간', category: '시간',
  params: [num('fps', '프레임 속도', 12, 0.1, 99, { decimals: 1 })],
  apply(ctx, canvas, v, L) {
    if (L.layer.adjustment) return;
    const f = Math.max(0.1, v.fps);
    const lt = Math.floor(L.lt * f + 1e-6) / f;
    if (Math.abs(lt - L.lt) < 1e-6) return;
    put(canvas, layerAtTime(L, lt, 'posterizeTime', 'fx-post', canvas.width, canvas.height));
  },
});
