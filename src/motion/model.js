// Data model of the motion editor (After Effects' project, compositions and layers).
// Plain JSON objects so a whole project can be saved, copied and restored for undo.
//
// Project = { version, name, items: { [id]: Item }, order: [id] (프로젝트 panel order), nextLayerNo }
// Item:
//   comp     { id, type: 'comp', name, width, height, pixelAspect: 1, fps, duration, bgColor,
//              workArea: { start, end }, layers: [Layer] (index 0 = top of the timeline, drawn last),
//              markers: [], shutterAngle: 180, label }
//   footage  { id, type: 'footage', kind: 'image' | 'video' | 'audio', name, width, height, duration,
//              fps, hasAudio, mime, fileKey (blob key in storage), label }
//   solid    { id, type: 'solid', name, width, height, color, label }
//   folder   { id, type: 'folder', name, label }   (placeholder: items keep folder: id)
// Layer = { id, type: 'solid' | 'null' | 'footage' | 'precomp' | 'text' | 'shape' (later 'camera',
//   'light'), name, source (item id of solid / footage / precomp), label (LABELS index),
//   inPoint, outPoint, startTime (comp seconds; layer time = (compTime - startTime) / stretch),
//   stretch: 1, parent: layer id | null, blend: BLEND_MODES key,
//   enabled (video eye), audio, solo, locked, shy, motionBlur, threeD, adjustment, fx (effects on),
//   matte: null | { layer: id, type: 'alpha' | 'luma', invert } (stored for later),
//   props: { transform: {anchor, position, scale, rotation, opacity}, text?, contents?, effects?, masks? } }

import { uid, clamp } from '../util.js';
import { makeProp, TRANSFORM_KEYS, cloneValue } from './props.js';

export const VERSION = 1;

/** After Effects' label colours (환경 설정 ▸ 레이블). */
export const LABELS = [
  ['없음', '#6b6b6b'], ['빨간색', '#b53838'], ['노란색', '#e4d84c'], ['아쿠아', '#a9cbc7'], ['분홍', '#e5bcc9'],
  ['라벤더', '#a9a9ca'], ['피치', '#e7c19e'], ['씨폼', '#b3c7b3'], ['파란색', '#677de0'], ['녹색', '#4aa44c'],
  ['자주', '#8e2c9a'], ['주황', '#e8920d'], ['갈색', '#7f452a'], ['핑크', '#f46dd6'], ['청록', '#3da2a5'], ['모래', '#a89677'], ['진한 녹색', '#1e401e'],
];
/** Default labels by layer kind, as After Effects assigns them. */
export const DEFAULT_LABEL = { comp: 15, footage: 3, video: 3, audio: 6, image: 5, solid: 1, null: 1, adjustment: 1, text: 1, shape: 8, precomp: 15, folder: 2 };

/** Blend modes (레이어 ▸ 혼합 모드) → canvas composite operations. */
export const BLEND_MODES = {
  normal: ['표준', 'source-over'],
  darken: ['어둡게 하기', 'darken'],
  multiply: ['곱하기', 'multiply'],
  colorBurn: ['색상 번', 'color-burn'],
  lighten: ['밝게 하기', 'lighten'],
  screen: ['스크린', 'screen'],
  colorDodge: ['색상 닷지', 'color-dodge'],
  add: ['더하기', 'lighter'],
  overlay: ['오버레이', 'overlay'],
  softLight: ['소프트 라이트', 'soft-light'],
  hardLight: ['하드 라이트', 'hard-light'],
  difference: ['차이', 'difference'],
  exclusion: ['제외', 'exclusion'],
  hue: ['색조', 'hue'],
  saturation: ['채도', 'saturation'],
  color: ['색상', 'color'],
  luminosity: ['광도', 'luminosity'],
};
/** Menu grouping of the blend modes, with separators like After Effects. */
export const BLEND_GROUPS = [['normal'], ['darken', 'multiply', 'colorBurn'], ['lighten', 'screen', 'colorDodge', 'add'], ['overlay', 'softLight', 'hardLight'], ['difference', 'exclusion'], ['hue', 'saturation', 'color', 'luminosity']];

/** 컴포지션 설정 presets. */
export const COMP_PRESETS = [
  { id: 'hd30', name: 'HDTV 1080 30', width: 1920, height: 1080, fps: 30 },
  { id: 'hd2997', name: 'HDTV 1080 29.97', width: 1920, height: 1080, fps: 29.97 },
  { id: 'hd24', name: 'HDTV 1080 24', width: 1920, height: 1080, fps: 24 },
  { id: 'hd25', name: 'HDTV 1080 25', width: 1920, height: 1080, fps: 25 },
  { id: 'hd60', name: 'HDTV 1080 60', width: 1920, height: 1080, fps: 60 },
  { id: 'hd720', name: 'HDV/HDTV 720 29.97', width: 1280, height: 720, fps: 29.97 },
  { id: 'uhd30', name: 'UHD 4K 30', width: 3840, height: 2160, fps: 30 },
  { id: 'social-v', name: '소셜 미디어 세로 HD · 1080x1920 · 30fps', width: 1080, height: 1920, fps: 30 },
  { id: 'social-sq', name: '소셜 미디어 정사각형 HD · 1080x1080 · 30fps', width: 1080, height: 1080, fps: 30 },
  { id: 'social-45', name: '소셜 미디어 세로 4:5 · 1080x1350 · 30fps', width: 1080, height: 1350, fps: 30 },
];
export const FPS_CHOICES = [8, 10, 12, 12.5, 15, 23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

// ---------------------------------------------------------------- project and items

export function newProject(name = '제목 없음') {
  return { version: VERSION, name, items: {}, order: [], nextLayerNo: {} };
}

export function newComp({ name = '컴포지션 1', width = 1920, height = 1080, fps = 30, duration = 10, bgColor = '#000000' } = {}) {
  return {
    id: uid('comp'), type: 'comp', name, width, height, pixelAspect: 1, fps, duration, bgColor,
    workArea: { start: 0, end: duration }, layers: [], markers: [], shutterAngle: 180, label: DEFAULT_LABEL.comp,
  };
}

export function newSolidItem({ name = '단색 1', width = 1920, height = 1080, color = '#3a3a8c' } = {}) {
  return { id: uid('solid'), type: 'solid', name, width, height, color, label: DEFAULT_LABEL.solid };
}

export function newFootageItem({ name, kind, width = 0, height = 0, duration = 0, fps = 0, hasAudio = false, mime = '' }) {
  const id = uid('ftg');
  return { id, type: 'footage', kind, name, width, height, duration, fps, hasAudio, mime, fileKey: id, label: DEFAULT_LABEL[kind] ?? 3 };
}

export function addItem(project, item) {
  project.items[item.id] = item;
  project.order.push(item.id);
  return item;
}

export const comps = (project) => project.order.map((id) => project.items[id]).filter((it) => it?.type === 'comp');

/** Whether comp `a` contains comp `b` (directly or nested): b cannot be put inside a. */
export function compUses(project, a, b, seen = new Set()) {
  if (a.id === b.id) return true;
  if (seen.has(a.id)) return false;
  seen.add(a.id);
  for (const l of a.layers) {
    const src = l.type === 'precomp' ? project.items[l.source] : null;
    if (src && compUses(project, src, b, seen)) return true;
  }
  return false;
}

/** The next free numbered name ("단색 3") among names already used. */
export function nextName(base, used) {
  const set = new Set(used);
  for (let n = 1; ; n++) if (!set.has(`${base} ${n}`)) return `${base} ${n}`;
}

// ---------------------------------------------------------------- layers

/** The pixel size of a layer's source (null for layers without one: text, shape). */
export function layerSize(project, layer) {
  if (layer.type === 'null') return { w: 100, h: 100 };
  const src = project.items[layer.source];
  if (!src) return null;
  if (src.type === 'comp' || src.type === 'solid') return { w: src.width, h: src.height };
  if (src.type === 'footage' && src.kind !== 'audio') return { w: src.width || 0, h: src.height || 0 };
  return null;
}

/** The default 변형 values: anchor in the middle of the source, position in the middle of the comp. */
export function defaultTransform(comp, size) {
  return {
    anchor: size ? [size.w / 2, size.h / 2] : [0, 0],
    position: [comp.width / 2, comp.height / 2],
    scale: [100, 100],
    rotation: 0,
    opacity: 100,
  };
}

/**
 * A new layer (not yet in a comp). spec: { type, name, source, inPoint, outPoint, startTime }.
 * Its transform starts at defaultTransform; `extra` props (text, contents…) are merged in.
 */
export function newLayer(project, comp, spec, extraProps = {}) {
  const layer = {
    id: uid('lyr'), type: spec.type, name: spec.name || '레이어', source: spec.source || null,
    label: spec.label ?? DEFAULT_LABEL[spec.labelKind || spec.type] ?? 1,
    inPoint: spec.inPoint ?? 0, outPoint: spec.outPoint ?? comp.duration, startTime: spec.startTime ?? 0, stretch: 1,
    parent: null, blend: 'normal',
    enabled: true, audio: !!spec.audio, solo: false, locked: false, shy: false, motionBlur: false, threeD: false, adjustment: !!spec.adjustment, fx: true,
    matte: null,
    props: {},
  };
  const tr = defaultTransform(comp, layerSize(project, layer));
  layer.props.transform = Object.fromEntries(TRANSFORM_KEYS.map((k) => [k, makeProp(tr[k])]));
  Object.assign(layer.props, extraProps);
  return layer;
}

/** Find a layer by id in a comp. */
export const layerById = (comp, id) => comp?.layers.find((l) => l.id === id) || null;

/** The layer index as After Effects numbers it (1 = top). */
export const layerNo = (comp, layer) => comp.layers.indexOf(layer) + 1;

/** Whether a layer shows at comp time t (in point inclusive, out point exclusive). */
export const layerActiveAt = (layer, t) => t >= layer.inPoint - 1e-9 && t < layer.outPoint - 1e-9;

/** Layer time (seconds from the layer's start) of a comp time. */
export const layerTime = (layer, t) => (t - layer.startTime) / (layer.stretch || 1);

/** Comp time of a layer time. */
export const compTime = (layer, lt) => layer.startTime + lt * (layer.stretch || 1);

/** How long a footage layer's source runs (Infinity for stills, solids, text…). */
export function sourceDuration(project, layer) {
  const src = project.items[layer.source];
  // 시간 다시 매핑: the layer can run as long as wanted (its frames come from the remap keyframes)
  if (!src || layer.props?.timeRemap) return Infinity;
  if (src.type === 'comp') return src.duration;
  if (src.type === 'footage' && (src.kind === 'video' || src.kind === 'audio') && src.duration > 0) return src.duration;
  return Infinity;
}

/** Keep in / out inside the source (for time-limited footage) and in < out. */
export function clampLayerTimes(project, layer, fps) {
  const dur = sourceDuration(project, layer) * (layer.stretch || 1);
  const minLen = 1 / (fps || 30);
  if (Number.isFinite(dur)) {
    layer.inPoint = clamp(layer.inPoint, layer.startTime, layer.startTime + dur - minLen);
    layer.outPoint = clamp(layer.outPoint, layer.inPoint + minLen, layer.startTime + dur);
  } else if (layer.outPoint < layer.inPoint + minLen) layer.outPoint = layer.inPoint + minLen;
}

/** Every layer id that has `id` as ancestor (children first), to avoid parenting loops. */
export function descendants(comp, id) {
  const out = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of comp.layers) {
      if (l.parent && (l.parent === id || out.has(l.parent)) && !out.has(l.id)) {
        out.add(l.id);
        grew = true;
      }
    }
  }
  return out;
}

/** A deep copy of a layer with fresh ids (keyframes and shape items too). */
export function cloneLayer(layer) {
  const copy = JSON.parse(JSON.stringify(layer));
  copy.id = uid('lyr');
  const fresh = (o) => {
    if (Array.isArray(o)) o.forEach(fresh);
    else if (o && typeof o === 'object') {
      if (typeof o.id === 'string' && o !== copy) o.id = uid(o.id.split('_')[0] || 'id');
      for (const v of Object.values(o)) fresh(v);
    }
  };
  fresh(copy.props);
  return copy;
}

export { cloneValue };
