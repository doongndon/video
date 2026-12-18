// Text animators (텍스트 애니메이터): per-character animation of text layers, as in After Effects.
//
// layer.props.text.animators = [Animator]
// Animator = { id, name, enabled, props: { [key]: Prop }, selectors: [Selector] }
//   keys: anchor (앵커 포인트), position, scale, skew, skewAxis, rotation, opacity, fillColor,
//   strokeColor, strokeWidth, tracking (자간 양), blur (흐림)
// Selector (범위 선택기) = { id, type: 'range', name, enabled, start, end, offset, units, basedOn,
//   mode, amount, shape, smoothness, easeHigh, easeLow, randomize, seed }   (Props)
// Selector (위글 선택기) = { id, type: 'wiggly', name, enabled, mode, maxAmount, minAmount, basedOn,
//   wps, correlation, tPhase, sPhase, lockDims, seed }
// Timeline paths: 'text.animators.<id>.props.<key>', 'text.animators.<id>.selectors.<id>.<key>'.
// Drawing: textHooks.drawLine draws each character with what the selectors pick, through its own
// transform (anchor at the character's baseline centre). Also: 애니메이션 사전 설정 ▸ 텍스트.

import { uid } from '../util.js';
import { M } from './core.js';
import { registerPropDef, registerGroup, PROP_DEFS, makeProp, getProp } from './props.js';
import { valueAt } from './eval.js';
import { textHooks, textDoc } from './text.js';
import { newKey } from './keys.js';
import { layerTime } from './model.js';
import { colorToCss, hexToColor } from './shapes.js';
import { noise1, strHash } from './expr.js';

// ---------------------------------------------------------------- definitions

const ENUMS = {
  units: [['percent', '퍼센트'], ['index', '색인']],
  basedOn: [['chars', '문자'], ['charsNoSpace', '공백 제외 문자'], ['words', '단어'], ['lines', '줄']],
  mode: [['add', '추가'], ['subtract', '빼기'], ['intersect', '교차'], ['min', '최소값'], ['max', '최대값'], ['difference', '차이']],
  shape: [['square', '사각형'], ['rampUp', '위로 경사'], ['rampDown', '아래로 경사'], ['triangle', '삼각형'], ['round', '원형'], ['smooth', '매끄럽게']],
};

/** Animator properties in After Effects' 애니메이트 menu order: key → [def, default]. */
const ANIM_PROPS = {
  anchor: [{ name: '앵커 포인트', type: 'vec2', decimals: 1 }, [0, 0]],
  position: [{ name: '위치', type: 'vec2', decimals: 1 }, [0, 0]],
  scale: [{ name: '비율', type: 'vec2', unit: '%', decimals: 1, linked: true }, [100, 100]],
  skew: [{ name: '기울이기', type: 'number', decimals: 1, min: -70, max: 70 }, 0],
  skewAxis: [{ name: '기울이기 축', type: 'angle', decimals: 1 }, 0],
  rotation: [{ name: '회전', type: 'angle', decimals: 1 }, 0],
  opacity: [{ name: '불투명도', type: 'number', unit: '%', min: 0, max: 100, decimals: 0 }, 100],
  fillColor: [{ name: '칠 색상', type: 'color' }, [1, 0, 0, 1]],
  strokeColor: [{ name: '선 색상', type: 'color' }, [1, 0, 0, 1]],
  strokeWidth: [{ name: '선 폭', type: 'number', min: 0, decimals: 1 }, 0],
  tracking: [{ name: '자간 양', type: 'number', decimals: 0 }, 0],
  blur: [{ name: '흐림', type: 'vec2', decimals: 1, min: 0 }, [0, 0]],
};
const TRANSFORM_SET = ['anchor', 'position', 'scale', 'skew', 'skewAxis', 'rotation', 'opacity'];

const RANGE_PROPS = {
  start: [{ name: '시작', type: 'number', unit: '%', decimals: 1 }, 0],
  end: [{ name: '끝', type: 'number', unit: '%', decimals: 1 }, 100],
  offset: [{ name: '오프셋', type: 'number', unit: '%', decimals: 1 }, 0],
  units: [{ name: '단위', type: 'enum', options: ENUMS.units }, 'percent'],
  basedOn: [{ name: '기준', type: 'enum', options: ENUMS.basedOn }, 'chars'],
  mode: [{ name: '모드', type: 'enum', options: ENUMS.mode }, 'add'],
  amount: [{ name: '양', type: 'number', unit: '%', decimals: 0, min: -100, max: 100 }, 100],
  shape: [{ name: '모양', type: 'enum', options: ENUMS.shape }, 'square'],
  smoothness: [{ name: '매끄러움', type: 'number', unit: '%', decimals: 0, min: 0, max: 100 }, 100],
  easeHigh: [{ name: '이징 높음', type: 'number', unit: '%', decimals: 0, min: -100, max: 100 }, 0],
  easeLow: [{ name: '이징 낮음', type: 'number', unit: '%', decimals: 0, min: -100, max: 100 }, 0],
  randomize: [{ name: '순서 임의 지정', type: 'bool' }, false],
  seed: [{ name: '임의 시드', type: 'number', decimals: 0, step: 1 }, 0],
};
const RANGE_MAIN = ['start', 'end', 'offset'];
const WIGGLE_PROPS = {
  mode: [{ name: '모드', type: 'enum', options: ENUMS.mode }, 'intersect'],
  maxAmount: [{ name: '최대 양', type: 'number', unit: '%', decimals: 0 }, 100],
  minAmount: [{ name: '최소 양', type: 'number', unit: '%', decimals: 0 }, -100],
  basedOn: [{ name: '기준', type: 'enum', options: ENUMS.basedOn }, 'chars'],
  wps: [{ name: '초당 위글', type: 'number', decimals: 1, min: 0 }, 2],
  correlation: [{ name: '상관', type: 'number', unit: '%', decimals: 0, min: 0, max: 100 }, 50],
  tPhase: [{ name: '시간 위상', type: 'angle', decimals: 1 }, 0],
  sPhase: [{ name: '공간 위상', type: 'angle', decimals: 1 }, 0],
  lockDims: [{ name: '차원 잠금', type: 'bool' }, false],
  seed: [{ name: '임의 시드', type: 'number', decimals: 0 }, 0],
};

const defs = {};
for (const [k, [d]] of Object.entries(ANIM_PROPS)) defs[`a.${k}`] = registerPropDef(`textAnim.${k}`, d);
for (const [k, [d]] of Object.entries(RANGE_PROPS)) defs[`r.${k}`] = registerPropDef(`textRange.${k}`, d);
for (const [k, [d]] of Object.entries(WIGGLE_PROPS)) defs[`w.${k}`] = registerPropDef(`textWiggle.${k}`, d);
const SEL = { range: [RANGE_PROPS, 'r'], wiggly: [WIGGLE_PROPS, 'w'] };

// ---------------------------------------------------------------- data

const animatorsOf = (layer) => layer.props.text?.animators || [];

export function newSelector(type, siblings = []) {
  const [P] = SEL[type];
  const n = siblings.filter((s) => s.type === type).length + 1;
  const s = { id: uid('tsel'), type, name: `${type === 'range' ? '범위 선택기' : '위글 선택기'} ${n}`, enabled: true };
  for (const [k, [, v]] of Object.entries(P)) s[k] = makeProp(v);
  return s;
}

export function newAnimator(layer, keys = [], name = null) {
  const list = animatorsOf(layer);
  const a = { id: uid('tani'), name: name || `애니메이터 ${list.length + 1}`, enabled: true, props: {}, selectors: [] };
  for (const k of keys) a.props[k] = makeProp(ANIM_PROPS[k][1]);
  a.selectors.push(newSelector('range'));
  layer.props.text.animators = [...list, a];
  return a;
}

/** Add properties to an animator (kept in the 애니메이트 menu order). */
export function addAnimatorProps(a, keys) {
  const next = {};
  for (const k of Object.keys(ANIM_PROPS)) {
    if (a.props[k]) next[k] = a.props[k];
    else if (keys.includes(k)) next[k] = makeProp(ANIM_PROPS[k][1]);
  }
  a.props = next;
}

// ---------------------------------------------------------------- timeline nodes

const pnode = (path, def) => ({ kind: 'prop', path, name: def.name, def });

function selectorNode(base, s) {
  const [P, pre] = SEL[s.type] || SEL.range;
  const path = `${base}.selectors.${s.id}`;
  const keys = Object.keys(P).filter((k) => s[k]);
  const main = s.type === 'range' ? keys.filter((k) => RANGE_MAIN.includes(k)) : keys;
  const adv = s.type === 'range' ? keys.filter((k) => !RANGE_MAIN.includes(k)) : [];
  const children = main.map((k) => pnode(`${path}.${k}`, unitDef(s, pre, k)));
  if (adv.length) children.push({ kind: 'group', path: `${path}.advanced`, name: '고급', children: adv.map((k) => pnode(`${path}.${k}`, defs[`${pre}.${k}`])) });
  return { kind: 'group', path, name: s.name, shapeItem: s, children };
}

// start / end / offset read as indices when 단위 is 색인
const indexDefs = {};
function unitDef(s, pre, k) {
  const d = defs[`${pre}.${k}`];
  if (pre !== 'r' || !RANGE_MAIN.includes(k) || s.units?.value !== 'index') return d;
  indexDefs[k] ||= registerPropDef(`textRange.${k}.index`, { ...d, unit: '', decimals: 2 });
  return indexDefs[k];
}

function animatorNode(layer, a) {
  const base = `text.animators.${a.id}`;
  return {
    kind: 'group', path: base, name: a.name, shapeItem: a,
    menu: () => animatorMenu(layer, a),
    children: [
      ...a.selectors.map((s) => selectorNode(base, s)),
      ...Object.keys(a.props).map((k) => pnode(`${base}.props.${k}`, defs[`a.${k}`])),
    ],
  };
}

registerGroup({
  id: 'text',
  name: '텍스트',
  order: 10,
  applies: (layer) => layer.type === 'text',
  nodes: (layer) => [{
    kind: 'group', path: 'text', name: '텍스트', menuLabel: '애니메이트',
    menu: () => animateMenu(layer),
    children: [pnode('text.sourceText', PROP_DEFS['text.sourceText']), ...animatorsOf(layer).map((a) => animatorNode(layer, a))],
  }],
});

// ---------------------------------------------------------------- menus

function propItems(run) {
  const it = (k) => ({ label: ANIM_PROPS[k][0].name, action: () => run([k]) });
  return [
    ...['anchor', 'position', 'scale', 'skew', 'rotation', 'opacity'].map(it),
    { label: '모든 변형 속성', action: () => run(TRANSFORM_SET) },
    '-',
    { label: '칠 색상', submenu: [{ label: 'RGB', action: () => run(['fillColor']) }] },
    { label: '선 색상', submenu: [{ label: 'RGB', action: () => run(['strokeColor']) }] },
    it('strokeWidth'),
    { label: '자간', action: () => run(['tracking']) },
    it('blur'),
  ];
}

function expandTo(layer, paths) {
  for (const p of paths) M.ui.expanded.add(`${layer.id}|${p}`);
  M.ui.expanded.add(layer.id);
  delete M.ui.reveal[layer.id];
  M.emit('expand');
}

/** 텍스트 ▸ 애니메이트: a new animator with the property and a 범위 선택기. */
export function animateMenu(layer) {
  return propItems((keys) => {
    let a;
    M.edit('텍스트 애니메이터 추가', () => { a = newAnimator(layer, keys); });
    expandTo(layer, ['text', `text.animators.${a.id}`, `text.animators.${a.id}.selectors.${a.selectors[0].id}`]);
  });
}

function animatorMenu(layer, a) {
  const live = () => animatorsOf(layer).find((x) => x.id === a.id) || a;
  return [
    { label: '속성', submenu: propItems((keys) => M.edit('애니메이터 속성 추가', () => addAnimatorProps(live(), keys))) },
    { label: '선택기', submenu: [
      { label: '범위', action: () => M.edit('범위 선택기 추가', () => { const x = live(); x.selectors.push(newSelector('range', x.selectors)); }) },
      { label: '위글', action: () => M.edit('위글 선택기 추가', () => { const x = live(); x.selectors.push(newSelector('wiggly', x.selectors)); }) },
    ] },
  ];
}

// ---------------------------------------------------------------- selection amounts

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const bez = (b, c, s) => 3 * (1 - s) * (1 - s) * s * b + 3 * (1 - s) * s * s * c + s * s * s;
const rnd = (seed, i) => {
  let x = (seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0;
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39) >>> 0;
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
};

/** Unit index of every character for a 기준 (null: the character is not counted). */
function unitsOf(chars, basedOn) {
  let n = 0;
  if (basedOn === 'lines') {
    const out = chars.map((c) => c.line);
    return { of: out, n: (chars.at(-1)?.line ?? -1) + 1 };
  }
  if (basedOn === 'words') {
    // spaces belong to the word before them; a new line starts a new word
    let inWord = false;
    const out = chars.map((c) => {
      if (c.lineStart) inWord = false;
      if (/\s/.test(c.ch)) {
        inWord = false;
        return n > 0 ? n - 1 : null;
      }
      if (!inWord) {
        inWord = true;
        n++;
      }
      return n - 1;
    });
    return { of: out, n };
  }
  const skip = basedOn === 'charsNoSpace';
  const out = chars.map((c) => (skip && /\s/.test(c.ch) ? null : n++));
  return { of: out, n };
}

function rangeValues(s, n, lt, layerSeed) {
  const g = (k) => valueAt(s[k], null, lt);
  const units = g('units') === 'index';
  const off = g('offset') || 0;
  let a = units ? g('start') + off : ((g('start') + off) / 100) * n;
  let b = units ? g('end') + off : ((g('end') + off) / 100) * n;
  if (a > b) [a, b] = [b, a];
  const shape = g('shape');
  const smooth = clamp01((g('smoothness') ?? 100) / 100);
  const amount = (g('amount') ?? 100) / 100;
  const eh = (g('easeHigh') || 0) / 100;
  const el = (g('easeLow') || 0) / 100;
  const eased = eh || el;
  const order = g('randomize') ? shuffle(n, strHash(`${layerSeed}|${g('seed') | 0}`)) : null;
  const out = new Array(n);
  for (let k = 0; k < n; k++) {
    const u = order ? order[k] : k;
    let y;
    if (shape === 'square') {
      const soft = clamp01(Math.min(u + 1, b) - Math.max(u, a));
      const hard = u + 0.5 >= a && u + 0.5 < b ? 1 : 0;
      y = hard + (soft - hard) * smooth;
    } else {
      const f = b > a ? (u + 0.5 - a) / (b - a) : u + 0.5 >= a ? 1 : 0;
      const inside = f >= 0 && f <= 1;
      if (shape === 'rampUp') y = clamp01(f);
      else if (shape === 'rampDown') y = 1 - clamp01(f);
      else if (shape === 'triangle') y = inside ? 1 - Math.abs(2 * f - 1) : 0;
      else if (shape === 'round') y = inside ? Math.sqrt(Math.max(0, 1 - (2 * f - 1) ** 2)) : 0;
      else y = inside ? 0.5 - 0.5 * Math.cos(2 * Math.PI * f) : 0;
    }
    if (eased && y > 0 && y < 1) y = bez((1 - el) / 3, 1 - (1 - eh) / 3, y);
    out[k] = y * amount;
  }
  return out;
}

function shuffle(n, seed) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd(seed, i) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function wiggleValues(s, n, lt, layerSeed, dim) {
  const g = (k) => valueAt(s[k], null, lt);
  const seed = strHash(`${layerSeed}|${s.id}|${g('seed') | 0}|${g('lockDims') ? 0 : dim}`);
  const corr = clamp01((g('correlation') ?? 50) / 100);
  // phases per seed and character keep whole seconds off the noise lattice (where it is 0)
  const T = lt * (g('wps') ?? 2) + (g('tPhase') || 0) / 360 + (seed % 991) * 0.618;
  const sp = (g('sPhase') || 0) / 360;
  const lo = (g('minAmount') ?? -100) / 100;
  const hi = (g('maxAmount') ?? 100) / 100;
  const shared = noise1(seed, T);
  const out = new Array(n);
  for (let k = 0; k < n; k++) {
    const own = noise1(seed + (k + 1) * 7331, T + sp * k + k * 0.381);
    const v = shared * corr + own * (1 - corr);
    out[k] = lo + ((Math.max(-1, Math.min(1, v)) + 1) / 2) * (hi - lo);
  }
  return out;
}

function combine(acc, v, mode) {
  switch (mode) {
    case 'subtract': return acc - v;
    case 'intersect': return acc * v;
    case 'min': return Math.min(acc, v);
    case 'max': return Math.max(acc, v);
    case 'difference': return Math.abs(acc - v);
    default: return acc + v;
  }
}

/** [[x, y] per character] selection amount of an animator (-1..1). */
function selection(a, chars, lt, layer) {
  const sels = (a.selectors || []).filter((s) => s.enabled !== false);
  if (!sels.length) return chars.map(() => [1, 1]);
  const out = chars.map(() => [0, 0]);
  sels.forEach((s, si) => {
    const mode = valueAt(s.mode, null, lt);
    const { of, n } = unitsOf(chars, valueAt(s.basedOn, null, lt));
    const wig = s.type === 'wiggly';
    const v0 = wig ? wiggleValues(s, n, lt, layer.id, 0) : rangeValues(s, n, lt, layer.id);
    const v1 = wig ? wiggleValues(s, n, lt, layer.id, 1) : v0;
    const start = ['add', 'max', 'difference'].includes(mode) ? 0 : 1;
    chars.forEach((c, i) => {
      const u = of[i];
      for (let dim = 0; dim < 2; dim++) {
        const v = u == null ? 0 : (dim ? v1 : v0)[u] ?? 0;
        out[i][dim] = Math.max(-1, Math.min(1, combine(si === 0 ? start : out[i][dim], v, mode)));
      }
    });
  });
  return out;
}

// ---------------------------------------------------------------- drawing

const layoutCache = new Map();

/** Characters of a line with their x (from the line's left end) and advance. */
function charLayout(ctx, text) {
  const key = `${ctx.font}|${ctx.letterSpacing || ''}|${text}`;
  let hit = layoutCache.get(key);
  if (hit) return hit;
  const chars = Array.from(text);
  const out = [];
  let prefix = '';
  let x0 = 0;
  for (const ch of chars) {
    prefix += ch;
    const x1 = ctx.measureText(prefix).width;
    out.push({ ch, x: x0, adv: x1 - x0 });
    x0 = x1;
  }
  if (layoutCache.size > 400) layoutCache.clear();
  layoutCache.set(key, out);
  return out;
}

let frame = null;
let gen = 0;
M.on('change', () => { gen++; });

/** Per-character state of a whole text layer at a time (computed once for all its lines). */
function frameFor(ctx, d, layer, lt) {
  const anims = animatorsOf(layer).filter((a) => a.enabled !== false);
  const key = `${layer.id}|${lt}|${d.text}|${ctx.font}`;
  if (frame?.key === key && frame.layer === layer && frame.gen === gen) return frame;
  const lines = String(d.allCaps ? d.text.toUpperCase() : d.text).split(/\r?\n/);
  const chars = [];
  lines.forEach((text, line) => {
    charLayout(ctx, text).forEach((c, i) => chars.push({ ...c, line, lineStart: i === 0 }));
  });
  const per = anims.map((a) => {
    const vals = {};
    for (const k of Object.keys(a.props)) vals[k] = valueAt(a.props[k], defs[`a.${k}`], lt);
    return { vals, sel: selection(a, chars, lt, layer) };
  });
  // tracking moves every character after a selected one
  const shift = new Array(chars.length).fill(0);
  let acc = 0;
  chars.forEach((c, i) => {
    if (c.lineStart) acc = 0;
    shift[i] = acc;
    for (const p of per) if (p.vals.tracking) acc += (p.vals.tracking / 1000) * d.size * p.sel[i][0];
  });
  const starts = [];
  let idx = 0;
  for (const text of lines) {
    starts.push(idx);
    idx += Array.from(text).length;
  }
  frame = { key, layer, gen, chars, per, shift, starts, lines };
  return frame;
}

const mix = (a, b, s) => a + (b - a) * s;

textHooks.drawLine = (ctx, line, d, layer, lt) => {
  if (!layer || !animatorsOf(layer).some((a) => a.enabled !== false)) return false;
  const F = frameFor(ctx, d, layer, lt);
  const lh = d.leading > 0 ? d.leading : d.size * 1.2;
  const li = Math.max(0, Math.min(F.lines.length - 1, Math.round(line.y / lh)));
  const base = F.starts[li];
  const spacing = ((d.tracking || 0) / 1000) * d.size;
  const fill0 = d.fill ? hexToColor(d.fill) : null;
  const stroke0 = d.stroke ? hexToColor(d.stroke) : null;
  const alpha0 = ctx.globalAlpha;
  const n = Array.from(line.text).length;
  for (let i = 0; i < n; i++) {
    const gi = base + i;
    const c = F.chars[gi];
    if (!c || /\s/.test(c.ch)) continue;
    let px = 0; let py = 0; let ax = 0; let ay = 0; let sx = 100; let sy = 100; let rot = 0; let skew = 0; let skewAxis = 0;
    let op = 1; let fill = fill0; let stroke = stroke0; let sw = d.strokeWidth || 0; let blur = 0;
    for (const { vals, sel } of F.per) {
      const [s, s2] = sel[gi];
      if (!s && !s2) continue;
      if (vals.position) { px += vals.position[0] * s; py += vals.position[1] * s2; }
      if (vals.anchor) { ax += vals.anchor[0] * s; ay += vals.anchor[1] * s2; }
      if (vals.scale) { sx *= 1 + (vals.scale[0] / 100 - 1) * s; sy *= 1 + (vals.scale[1] / 100 - 1) * s2; }
      if (vals.rotation) rot += vals.rotation * s;
      if (vals.skew) skew += vals.skew * s;
      if (vals.skewAxis) skewAxis += vals.skewAxis * s;
      if (vals.opacity != null) op *= Math.max(0, 1 + (vals.opacity / 100 - 1) * s);
      if (vals.fillColor && fill) fill = fill.map((x, k) => (k < 3 ? mix(x, vals.fillColor[k], Math.max(0, Math.min(1, s))) : x));
      if (vals.strokeColor && stroke) stroke = stroke.map((x, k) => (k < 3 ? mix(x, vals.strokeColor[k], Math.max(0, Math.min(1, s))) : x));
      if (vals.strokeWidth) sw += vals.strokeWidth * s;
      if (vals.blur) blur += ((vals.blur[0] + vals.blur[1]) / 2) * Math.abs(s);
    }
    if (op <= 0.001) continue;
    const w = Math.max(0, c.adv - spacing);
    ctx.save();
    ctx.globalAlpha = alpha0 * Math.min(1, op);
    ctx.translate(line.x + c.x + F.shift[gi] + w / 2 + px, line.y + py);
    if (rot) ctx.rotate((rot * Math.PI) / 180);
    if (skew) {
      const ax2 = (skewAxis * Math.PI) / 180;
      ctx.rotate(ax2);
      ctx.transform(1, 0, -Math.tan((skew * Math.PI) / 180), 1, 0, 0);
      ctx.rotate(-ax2);
    }
    if (sx !== 100 || sy !== 100) ctx.scale(sx / 100, sy / 100);
    ctx.translate(-ax, -ay);
    if (blur > 0.05) ctx.filter = `blur(${blur.toFixed(2)}px)`;
    const drawStroke = () => {
      if (!stroke || !(sw > 0)) return;
      ctx.strokeStyle = colorToCss(stroke);
      ctx.lineWidth = sw;
      ctx.strokeText(c.ch, -w / 2, 0);
    };
    if (!d.strokeOver) drawStroke();
    if (fill) {
      ctx.fillStyle = colorToCss(fill);
      ctx.fillText(c.ch, -w / 2, 0);
    }
    if (d.strokeOver) drawStroke();
    ctx.restore();
  }
  return true;
};

// ---------------------------------------------------------------- presets (애니메이션 사전 설정 ▸ 텍스트)

const EASY = () => ({ type: 'bezier', speed: 0, influence: 33.333 });

function keysOn(prop, def, list, ease = false) {
  prop.keys = list.map(([t, v]) => {
    const k = newKey(t, v, def);
    if (ease) {
      k.i = EASY();
      k.o = EASY();
    }
    return k;
  });
}

export const TEXT_PRESETS = [
  { id: 'typewriter', name: '타이프라이터', apply(layer, lt, d) {
    const a = newAnimator(layer, ['opacity'], '타이프라이터');
    a.props.opacity.value = 0;
    const s = a.selectors[0];
    s.smoothness.value = 0;
    const n = Math.max(1, Array.from(d.text).length);
    keysOn(s.start, defs['r.start'], [[lt, 0], [lt + Math.max(0.5, n * 0.08), 100]]);
  } },
  { id: 'fadeChars', name: '페이드 인 문자별', apply(layer, lt) {
    const a = newAnimator(layer, ['opacity'], '페이드 인 문자별');
    a.props.opacity.value = 0;
    const s = a.selectors[0];
    s.shape.value = 'rampUp';
    keysOn(s.offset, defs['r.offset'], [[lt, -100], [lt + 2, 100]]);
  } },
  { id: 'flyIn', name: '날아오기', apply(layer, lt, d) {
    const a = newAnimator(layer, ['position', 'opacity'], '날아오기');
    a.props.position.value = [0, Math.round(d.size * 1.5)];
    a.props.opacity.value = 0;
    const s = a.selectors[0];
    s.shape.value = 'rampUp';
    s.easeLow.value = 50;
    keysOn(s.offset, defs['r.offset'], [[lt, -100], [lt + 1.5, 100]], true);
  } },
];

/** Apply a text preset to the selected text layers at the current time. */
export function applyTextPreset(id) {
  const P = TEXT_PRESETS.find((p) => p.id === id);
  const ls = M.selectedLayers().filter((l) => l.type === 'text' && !l.locked);
  if (!P || !ls.length) return false;
  M.edit(`사전 설정: ${P.name}`, () => {
    for (const l of ls) {
      const lt = Math.round(layerTime(l, M.time()) * M.fps()) / M.fps();
      P.apply(l, lt, textDoc(valueAt(getProp(l, 'text.sourceText'), PROP_DEFS['text.sourceText'], lt)));
    }
  });
  for (const l of ls) {
    const a = animatorsOf(l).at(-1);
    if (a) expandTo(l, ['text', `text.animators.${a.id}`, `text.animators.${a.id}.selectors.${a.selectors[0].id}`]);
  }
  return true;
}

