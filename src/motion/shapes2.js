// Shape layer extras: 다각형 (polystar), 그레이디언트 칠 / 그레이디언트 선, 패스 트리밍, 리피터,
// 모서리 둥글게, 패스 오프셋, 선 끝 / 선 연결 / 파선 on strokes, 칠 규칙 on fills, and the contents
// pipeline that makes them work like After Effects (through shapeHooks of shapes.js):
//
//   Items are read from the top of a group down. Paths (and the paths of groups above) collect in
//   the group; a paint records which paths it paints; a path operator (패스 트리밍, 모서리
//   둥글게, 패스 오프셋) changes every path above it, also those of groups above and those a paint
//   above has recorded (so trim paths at the bottom of a layer trims every stroke above it); a
//   리피터 copies everything above it. Paints draw last, upper items on top.
//
// Path geometry uses pathgeom.js values: flat arrays [x, y, inX, inY, outX, outY, …] + closed.
// Entry = { subs: [{ p, closed }], M (entry space → layer space) }; Op = { item, T, entries, M, alpha }.

import { SHAPE_TYPES, ADD_MENU, registerShapeType, shapeHooks, colorToCss, groupTransform } from './shapes.js';
import { makeProp, registerPropDef, registerGroup, PROP_DEFS } from './props.js';
import { valueAt } from './eval.js';
import { STRIDE, vertexCount, rectPath, ellipsePath, tracePath, pathBounds } from './pathgeom.js';

const reg = (id, d) => registerPropDef(id, { decimals: 1, ...d });
reg('shape.star.type', { name: '유형', type: 'enum', options: [['star', '별'], ['polygon', '다각형']] });
reg('shape.star.points', { name: '점', type: 'number', min: 3, max: 100, step: 1, decimals: 1 });
reg('shape.star.rotation', { name: '회전', type: 'angle' });
reg('shape.star.innerRadius', { name: '내부 반경', type: 'number', min: 0 });
reg('shape.star.outerRadius', { name: '외부 반경', type: 'number', min: 0 });
reg('shape.star.innerRoundness', { name: '내부 둥글기', type: 'number', unit: '%', decimals: 0 });
reg('shape.star.outerRoundness', { name: '외부 둥글기', type: 'number', unit: '%', decimals: 0 });
reg('shape.grad.type', { name: '유형', type: 'enum', options: [['linear', '선형'], ['radial', '방사형']] });
reg('shape.grad.start', { name: '시작점', type: 'vec2' });
reg('shape.grad.end', { name: '끝점', type: 'vec2' });
reg('shape.grad.startColor', { name: '시작 색상', type: 'color' });
reg('shape.grad.endColor', { name: '끝 색상', type: 'color' });
reg('shape.fillRule', { name: '칠 규칙', type: 'enum', options: [['nonzero', '0이 아닌 와인딩'], ['evenodd', '짝수-홀수']] });
reg('shape.lineCap', { name: '선 끝', type: 'enum', options: [['butt', '단면 선 끝'], ['round', '원형 선 끝'], ['square', '돌출 선 끝']] });
reg('shape.lineJoin', { name: '선 연결', type: 'enum', options: [['miter', '비스듬히 연결'], ['round', '원형 연결'], ['bevel', '경사 연결']] });
reg('shape.miterLimit', { name: '제한 비율', type: 'number', min: 1, step: 0.5 });
reg('shape.dash', { name: '대시', type: 'number', min: 0 });
reg('shape.gap', { name: '간격', type: 'number', min: 0 });
reg('shape.dashOffset', { name: '오프셋', type: 'number' });
reg('shape.trim.start', { name: '시작', type: 'number', unit: '%', min: 0, max: 100 });
reg('shape.trim.end', { name: '끝', type: 'number', unit: '%', min: 0, max: 100 });
reg('shape.trim.offset', { name: '오프셋', type: 'angle' });
reg('shape.trim.mode', { name: '여러 모양 트리밍', type: 'enum', options: [['simultaneous', '동시에'], ['individual', '개별적으로']] });
reg('shape.rep.copies', { name: '복사본', type: 'number', min: 0, step: 1 });
reg('shape.rep.offset', { name: '오프셋', type: 'number', step: 1 });
reg('shape.rep.composite', { name: '합성', type: 'enum', options: [['below', '아래'], ['above', '위']] });
reg('shape.rep.anchor', { name: '앵커 포인트', type: 'vec2' });
reg('shape.rep.position', { name: '위치', type: 'vec2' });
reg('shape.rep.scale', { name: '비율', type: 'vec2', unit: '%', linked: true });
reg('shape.rep.rotation', { name: '회전', type: 'angle' });
reg('shape.rep.startOpacity', { name: '시작 불투명도', type: 'number', unit: '%', min: 0, max: 100, decimals: 0 });
reg('shape.rep.endOpacity', { name: '끝 불투명도', type: 'number', unit: '%', min: 0, max: 100, decimals: 0 });
reg('shape.round.radius', { name: '반경', type: 'number', min: 0 });
reg('shape.offset.amount', { name: '양', type: 'number' });

const D = PROP_DEFS;
const v = (it, key, defId, lt, fallback) => (it[key] ? valueAt(it[key], D[defId], lt) : fallback);

// ---------------------------------------------------------------- extra props of fill and stroke

/** Props added to existing types: [key, defId, default], kept on old items too (ensureProps). */
const EXTRA = {
  fill: [['fillRule', 'shape.fillRule', 'nonzero']],
  stroke: [['lineCap', 'shape.lineCap', 'butt'], ['lineJoin', 'shape.lineJoin', 'miter'], ['miterLimit', 'shape.miterLimit', 4], ['dash', 'shape.dash', 0], ['gap', 'shape.gap', 0], ['dashOffset', 'shape.dashOffset', 0]],
};
for (const [type, list] of Object.entries(EXTRA)) {
  const T = SHAPE_TYPES[type];
  const create = T.create;
  T.create = (opts) => ({ ...create(opts), ...Object.fromEntries(list.map(([k, , d]) => [k, makeProp(d)])) });
}
function ensureProps(it) {
  for (const [k, , d] of EXTRA[it.type] || []) if (!it[k]) it[k] = makeProp(d);
}

// ---------------------------------------------------------------- new types

const STROKE_EXTRA = [['lineCap', 'shape.lineCap'], ['lineJoin', 'shape.lineJoin'], ['miterLimit', 'shape.miterLimit']];
const DASH = [['dash', 'shape.dash'], ['gap', 'shape.gap'], ['dashOffset', 'shape.dashOffset']];
const GRAD = [['gradType', 'shape.grad.type'], ['start', 'shape.grad.start'], ['end', 'shape.grad.end'], ['startColor', 'shape.grad.startColor'], ['endColor', 'shape.grad.endColor'], ['opacity', 'shape.opacity']];
const REP_TR = [['trAnchor', 'shape.rep.anchor'], ['trPosition', 'shape.rep.position'], ['trScale', 'shape.rep.scale'], ['trRotation', 'shape.rep.rotation'], ['trStartOpacity', 'shape.rep.startOpacity'], ['trEndOpacity', 'shape.rep.endOpacity']];
const props = (list) => list.map(([k, d]) => [k, d]);
const mk = (o) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, makeProp(x)]));

registerShapeType('polystar', {
  name: '다각형', pathName: '다각형 패스', kind: 'path',
  props: [['starType', 'shape.star.type'], ['points', 'shape.star.points'], ['position', 'shape.position'], ['rotation', 'shape.star.rotation'], ['innerRadius', 'shape.star.innerRadius'], ['outerRadius', 'shape.star.outerRadius'], ['innerRoundness', 'shape.star.innerRoundness'], ['outerRoundness', 'shape.star.outerRoundness']],
  create: ({ position = [0, 0] } = {}) => mk({ starType: 'star', points: 5, position, rotation: 0, innerRadius: 50, outerRadius: 100, innerRoundness: 0, outerRoundness: 0 }),
  geom(it, lt) {
    const star = v(it, 'starType', 'shape.star.type', lt, 'star') !== 'polygon';
    const n = Math.max(3, Math.round(v(it, 'points', 'shape.star.points', lt, 5)));
    const [cx, cy] = v(it, 'position', 'shape.position', lt, [0, 0]);
    const rot = (v(it, 'rotation', 'shape.star.rotation', lt, 0) * Math.PI) / 180;
    const ro = v(it, 'outerRadius', 'shape.star.outerRadius', lt, 100);
    const ri = v(it, 'innerRadius', 'shape.star.innerRadius', lt, 50);
    const rdO = v(it, 'outerRoundness', 'shape.star.outerRoundness', lt, 0) / 100;
    const rdI = v(it, 'innerRoundness', 'shape.star.innerRoundness', lt, 0) / 100;
    const count = star ? n * 2 : n;
    const step = (Math.PI * 2) / count;
    const p = [];
    for (let i = 0; i < count; i++) {
      const outer = !star || i % 2 === 0;
      const r = outer ? ro : ri;
      const a = -Math.PI / 2 + rot + i * step;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      // roundness: handles along the tangent of the circle through the point
      const k = (outer ? rdO : rdI) * r * (4 / 3) * Math.tan(step / 4) * (star ? 2 : 1);
      const tx = -Math.sin(a) * k;
      const ty = Math.cos(a) * k;
      p.push(x, y, -tx, -ty, tx, ty);
    }
    return [{ p, closed: true }];
  },
});

registerShapeType('gradientFill', {
  name: '그레이디언트 칠', kind: 'paint',
  props: [['fillRule', 'shape.fillRule'], ...props(GRAD)],
  create: () => mk({ fillRule: 'nonzero', gradType: 'linear', start: [0, 0], end: [100, 0], startColor: [1, 1, 1, 1], endColor: [0, 0, 0, 1], opacity: 100 }),
});
registerShapeType('gradientStroke', {
  name: '그레이디언트 선', kind: 'paint',
  props: [...props(GRAD), ['width', 'shape.strokeWidth'], ...STROKE_EXTRA, ...DASH],
  create: () => mk({ gradType: 'linear', start: [0, 0], end: [100, 0], startColor: [1, 1, 1, 1], endColor: [0, 0, 0, 1], opacity: 100, width: 2, lineCap: 'butt', lineJoin: 'miter', miterLimit: 4, dash: 0, gap: 0, dashOffset: 0 }),
});
registerShapeType('offsetPaths', {
  name: '패스 오프셋', kind: 'operator',
  props: [['amount', 'shape.offset.amount'], ['lineJoin', 'shape.lineJoin'], ['miterLimit', 'shape.miterLimit']],
  create: () => mk({ amount: 10, lineJoin: 'miter', miterLimit: 4 }),
});
registerShapeType('repeater', {
  name: '리피터', kind: 'operator',
  props: [['copies', 'shape.rep.copies'], ['offset', 'shape.rep.offset'], ['composite', 'shape.rep.composite'], ...REP_TR],
  create: () => mk({ copies: 3, offset: 0, composite: 'below', trAnchor: [0, 0], trPosition: [100, 0], trScale: [100, 100], trRotation: 0, trStartOpacity: 100, trEndOpacity: 100 }),
});
registerShapeType('roundCorners', {
  name: '모서리 둥글게', kind: 'operator',
  props: [['radius', 'shape.round.radius']],
  create: () => mk({ radius: 10 }),
});
registerShapeType('trim', {
  name: '패스 트리밍', kind: 'operator',
  props: [['start', 'shape.trim.start'], ['end', 'shape.trim.end'], ['offset', 'shape.trim.offset'], ['trimMode', 'shape.trim.mode']],
  create: () => mk({ start: 0, end: 100, offset: 0, trimMode: 'simultaneous' }),
});

// 추가 menu in After Effects' order
{
  const paths = ADD_MENU[1];
  const at = paths.indexOf('path');
  paths.splice(at < 0 ? paths.length : at, 0, 'polystar');
  ADD_MENU[2].push('gradientFill', 'gradientStroke');
  ADD_MENU.push(['offsetPaths', 'repeater', 'roundCorners', 'trim']);
}

// ---------------------------------------------------------------- geometry

const KAPPA = 0.5522847498;

function rectGeom(it, lt) {
  const [w, h] = v(it, 'size', 'shape.size', lt, [100, 100]);
  const [x, y] = v(it, 'position', 'shape.position', lt, [0, 0]);
  const hw = Math.abs(w) / 2;
  const hh = Math.abs(h) / 2;
  const r = Math.max(0, Math.min(hw, hh, v(it, 'roundness', 'shape.roundness', lt, 0) || 0));
  if (!r) {
    // After Effects starts rectangles at the top right corner, clockwise
    const p = rectPath(x - hw, y - hh, hw * 2, hh * 2);
    return [{ p: [...p.slice(6), ...p.slice(0, 6)], closed: true }];
  }
  const k = r * KAPPA;
  const L = x - hw; const R = x + hw; const T = y - hh; const B = y + hh;
  // clockwise from the top right arc; each arc between a point with an out handle and one with an in handle
  const p = [
    R - r, T, 0, 0, k, 0, R, T + r, 0, -k, 0, 0,
    R, B - r, 0, 0, 0, k, R - r, B, k, 0, 0, 0,
    L + r, B, 0, 0, -k, 0, L, B - r, 0, k, 0, 0,
    L, T + r, 0, 0, 0, -k, L + r, T, -k, 0, 0, 0,
  ];
  return [{ p, closed: true }];
}
SHAPE_TYPES.rect.geom = rectGeom;
SHAPE_TYPES.ellipse.geom = (it, lt) => {
  const [w, h] = v(it, 'size', 'shape.size', lt, [100, 100]);
  const [x, y] = v(it, 'position', 'shape.position', lt, [0, 0]);
  return [{ p: ellipsePath(x, y, Math.abs(w) / 2, Math.abs(h) / 2), closed: true }];
};

/** The geometry of a path item: [{ p, closed }] (null: only a Path2D is known). */
function geomOf(it, lt) {
  const T = SHAPE_TYPES[it.type];
  if (T.geom) return T.geom(it, lt);
  if (it.path && typeof it.path === 'object' && 'value' in it.path) return [{ p: (valueAt(it.path, D['shape.path'], lt) || []).slice(), closed: it.closed !== false }];
  return null;
}

const bz = (a, b, c, d, s) => {
  const m = 1 - s;
  return m * m * m * a + 3 * m * m * s * b + 3 * m * s * s * c + s * s * s * d;
};

/** Segments of a sub path as cubic control points [[x0,y0,x1,y1,x2,y2,x3,y3]]. */
function segmentsOf(sp) {
  const n = vertexCount(sp.p);
  const out = [];
  const p = sp.p;
  const segs = sp.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = i * STRIDE;
    const b = ((i + 1) % n) * STRIDE;
    out.push([p[a], p[a + 1], p[a] + p[a + 4], p[a + 1] + p[a + 5], p[b] + p[b + 2], p[b + 1] + p[b + 3], p[b], p[b + 1]]);
  }
  return out;
}

const LUT = 16;
function segLut(s) {
  const lut = [0];
  let px = s[0];
  let py = s[1];
  let len = 0;
  for (let k = 1; k <= LUT; k++) {
    const u = k / LUT;
    const x = bz(s[0], s[2], s[4], s[6], u);
    const y = bz(s[1], s[3], s[5], s[7], u);
    len += Math.hypot(x - px, y - py);
    lut.push(len);
    px = x;
    py = y;
  }
  return lut;
}
const paramAt = (lut, d) => {
  if (d <= 0) return 0;
  const L = lut[LUT];
  if (d >= L) return 1;
  let k = 1;
  while (k < LUT && lut[k] < d) k++;
  return (k - 1 + (d - lut[k - 1]) / Math.max(1e-9, lut[k] - lut[k - 1])) / LUT;
};

/** The part u0..u1 of a cubic. */
function subCubic(s, u0, u1) {
  const split = (c, u) => {
    const l = (a, b) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
    const p0 = [c[0], c[1]]; const p1 = [c[2], c[3]]; const p2 = [c[4], c[5]]; const p3 = [c[6], c[7]];
    const q0 = l(p0, p1); const q1 = l(p1, p2); const q2 = l(p2, p3);
    const r0 = l(q0, q1); const r1 = l(q1, q2); const m = l(r0, r1);
    return [[...p0, ...q0, ...r0, ...m], [...m, ...r1, ...q2, ...p3]];
  };
  let c = s;
  if (u1 < 1) c = split(c, u1)[0];
  if (u0 > 0) c = split(c, u1 > 0 ? u0 / u1 : 0)[1];
  return c;
}

/** Join cubic pieces into an open sub path. */
function piecesToSub(pieces) {
  if (!pieces.length) return null;
  const p = [pieces[0][0], pieces[0][1], 0, 0, pieces[0][2] - pieces[0][0], pieces[0][3] - pieces[0][1]];
  pieces.forEach((c, i) => {
    const next = pieces[i + 1];
    p.push(c[6], c[7], c[4] - c[6], c[5] - c[7], next ? next[2] - c[6] : 0, next ? next[3] - c[7] : 0);
  });
  return { p, closed: false };
}

/** Sub paths covering arc lengths a..b of a sub path (lengths may wrap on closed paths). */
function trimSub(sp, a, b, info) {
  const { segs, luts, total } = info;
  const ranges = [];
  if (b - a >= total - 1e-6) return [sp];
  if (sp.closed) {
    a = ((a % total) + total) % total;
    b = a + (b - a);
    if (b > total) ranges.push([a, total], [0, b - total]);
    else ranges.push([a, b]);
  } else ranges.push([Math.max(0, a), Math.min(total, b)]);
  const pieces = [];
  const outSubs = [];
  for (const [r0, r1] of ranges) {
    if (r1 - r0 <= 1e-6) continue;
    let acc = 0;
    segs.forEach((s, i) => {
      const L = luts[i][LUT];
      const s0 = acc;
      const s1 = acc + L;
      acc = s1;
      if (s1 < r0 || s0 > r1 || L <= 1e-9) return;
      const u0 = paramAt(luts[i], r0 - s0);
      const u1 = paramAt(luts[i], r1 - s0);
      if (u1 - u0 > 1e-6) pieces.push(subCubic(s, u0, u1));
    });
    // on open paths, a wrapped range is a separate piece
    if (!sp.closed) {
      const sub = piecesToSub(pieces.splice(0));
      if (sub) outSubs.push(sub);
    }
  }
  if (sp.closed) {
    const sub = piecesToSub(pieces);
    if (sub) outSubs.push(sub);
  }
  return outSubs;
}

function measure(sp) {
  const segs = segmentsOf(sp);
  const luts = segs.map(segLut);
  return { segs, luts, total: luts.reduce((s, l) => s + l[LUT], 0) };
}

// ---------------------------------------------------------------- operators

function applyTrim(it, lt, entries) {
  let s = v(it, 'start', 'shape.trim.start', lt, 0) / 100;
  let e = v(it, 'end', 'shape.trim.end', lt, 100) / 100;
  const o = v(it, 'offset', 'shape.trim.offset', lt, 0) / 360;
  if (s > e) [s, e] = [e, s];
  const individual = v(it, 'trimMode', 'shape.trim.mode', lt, 'simultaneous') === 'individual';
  if (individual) {
    const all = [];
    for (const en of entries) for (const sp of en.subs) all.push({ en, sp, info: measure(sp) });
    const total = all.reduce((x, q) => x + q.info.total, 0);
    let a = (s + o) * total;
    let b = (e + o) * total;
    a = ((a % total) + total) % total;
    b = a + (e - s) * total;
    const want = b > total ? [[a, total], [0, b - total]] : [[a, b]];
    for (const en of entries) en.subs = [];
    let acc = 0;
    for (const q of all) {
      const q0 = acc;
      const q1 = acc + q.info.total;
      acc = q1;
      for (const [r0, r1] of want) {
        const lo = Math.max(r0, q0);
        const hi = Math.min(r1, q1);
        if (hi - lo > 1e-6) q.en.subs.push(...trimSub({ ...q.sp, closed: false }, lo - q0, hi - q0, q.info));
      }
    }
    return;
  }
  for (const en of entries) {
    const out = [];
    for (const sp of en.subs) {
      const info = measure(sp);
      if (e - s <= 1e-6 || !info.total) continue;
      out.push(...trimSub(sp, (s + o) * info.total, (e + o) * info.total, info));
    }
    en.subs = out;
  }
}

function applyRound(it, lt, entries) {
  const r = v(it, 'radius', 'shape.round.radius', lt, 0);
  if (!(r > 0)) return;
  for (const en of entries) {
    en.subs = en.subs.map((sp) => {
      const n = vertexCount(sp.p);
      if (n < 3) return sp;
      const P = sp.p;
      const out = [];
      for (let i = 0; i < n; i++) {
        const o = i * STRIDE;
        const corner = !P[o + 2] && !P[o + 3] && !P[o + 4] && !P[o + 5];
        const hasPrev = sp.closed || i > 0;
        const hasNext = sp.closed || i < n - 1;
        if (!corner || !hasPrev || !hasNext) {
          out.push(...P.slice(o, o + STRIDE));
          continue;
        }
        const pr = ((i - 1 + n) % n) * STRIDE;
        const nx = ((i + 1) % n) * STRIDE;
        const x = P[o]; const y = P[o + 1];
        const ax = P[pr] + P[pr + 4] - x; const ay = P[pr + 1] + P[pr + 5] - y;
        const bx = P[nx] + P[nx + 2] - x; const by = P[nx + 1] + P[nx + 3] - y;
        const la = Math.hypot(ax, ay) || 1;
        const lb = Math.hypot(bx, by) || 1;
        const d = Math.min(r, la / 2, lb / 2);
        const k = d * KAPPA;
        const A = [x + (ax / la) * d, y + (ay / la) * d];
        const B = [x + (bx / lb) * d, y + (by / lb) * d];
        out.push(A[0], A[1], 0, 0, (-ax / la) * k, (-ay / la) * k);
        out.push(B[0], B[1], (-bx / lb) * k, (-by / lb) * k, 0, 0);
      }
      return { p: out, closed: sp.closed };
    });
  }
}

function applyOffset(it, lt, entries) {
  const amt = v(it, 'amount', 'shape.offset.amount', lt, 0);
  if (!amt) return;
  const limit = v(it, 'miterLimit', 'shape.miterLimit', lt, 4);
  for (const en of entries) {
    en.subs = en.subs.map((sp) => {
      const n = vertexCount(sp.p);
      if (n < 2) return sp;
      const P = sp.p;
      let area = 0;
      for (let i = 0; i < n; i++) {
        const a = i * STRIDE;
        const b = ((i + 1) % n) * STRIDE;
        area += P[a] * P[b + 1] - P[b] * P[a + 1];
      }
      const sign = area >= 0 ? 1 : -1;
      const cx = P.filter((_, k) => k % STRIDE === 0).reduce((s, x) => s + x, 0) / n;
      const cy = P.filter((_, k) => k % STRIDE === 1).reduce((s, x) => s + x, 0) / n;
      const out = P.slice();
      for (let i = 0; i < n; i++) {
        const o = i * STRIDE;
        const pr = ((sp.closed ? (i - 1 + n) % n : Math.max(0, i - 1))) * STRIDE;
        const nx = ((sp.closed ? (i + 1) % n : Math.min(n - 1, i + 1))) * STRIDE;
        // edge normals (outward for clockwise paths on screen)
        const nrm = (x0, y0, x1, y1) => {
          const l = Math.hypot(x1 - x0, y1 - y0) || 1;
          return [((y1 - y0) / l) * -sign, ((x1 - x0) / l) * sign];
        };
        const n1 = pr !== o ? nrm(P[pr], P[pr + 1], P[o], P[o + 1]) : null;
        const n2 = nx !== o ? nrm(P[o], P[o + 1], P[nx], P[nx + 1]) : null;
        let mx = (n1?.[0] ?? 0) + (n2?.[0] ?? 0);
        let my = (n1?.[1] ?? 0) + (n2?.[1] ?? 0);
        const ml = Math.hypot(mx, my) || 1;
        mx /= ml;
        my /= ml;
        const cos = n1 && n2 ? Math.max(1 / limit, mx * n1[0] + my * n1[1]) : 1;
        out[o] = P[o] + (mx * amt) / cos;
        out[o + 1] = P[o + 1] + (my * amt) / cos;
        // curved paths: handles grow with the distance from the centre
        const r0 = Math.hypot(P[o] - cx, P[o + 1] - cy) || 1;
        const f = Math.max(0, Math.hypot(out[o] - cx, out[o + 1] - cy) / r0);
        for (let k = 2; k < 6; k++) out[o + k] = P[o + k] * f;
      }
      return { p: out, closed: sp.closed };
    });
  }
}

/** 리피터: copies of the entries and paints above it (returns the new lists). */
function applyRepeater(it, lt, entries, ops, GM) {
  const copies = Math.max(0, v(it, 'copies', 'shape.rep.copies', lt, 3));
  const off = v(it, 'offset', 'shape.rep.offset', lt, 0);
  const anchor = v(it, 'trAnchor', 'shape.rep.anchor', lt, [0, 0]);
  const pos = v(it, 'trPosition', 'shape.rep.position', lt, [100, 0]);
  const sc = v(it, 'trScale', 'shape.rep.scale', lt, [100, 100]);
  const rot = v(it, 'trRotation', 'shape.rep.rotation', lt, 0);
  const o0 = v(it, 'trStartOpacity', 'shape.rep.startOpacity', lt, 100) / 100;
  const o1 = v(it, 'trEndOpacity', 'shape.rep.endOpacity', lt, 100) / 100;
  const above = v(it, 'composite', 'shape.rep.composite', lt, 'below') === 'above';
  const n = Math.ceil(copies - 1e-9);
  const GMi = GM.inverse();
  const newEntries = [];
  const perCopy = [];
  for (let k = 0; k < n; k++) {
    const j = k + off;
    const R = new DOMMatrix()
      .translateSelf(pos[0] * j, pos[1] * j)
      .translateSelf(anchor[0], anchor[1])
      .rotateSelf(rot * j)
      .scaleSelf(Math.pow(sc[0] / 100, j), Math.pow(sc[1] / 100, j))
      .translateSelf(-anchor[0], -anchor[1]);
    const W = GM.multiply(R).multiply(GMi);
    const frac = k === n - 1 && copies % 1 ? copies % 1 : 1;
    const alpha = (n > 1 ? o0 + ((o1 - o0) * k) / (n - 1) : o0) * frac;
    const map = new Map();
    for (const en of entries) {
      const c = { subs: en.subs.map((sp) => ({ p: sp.p.slice(), closed: sp.closed })), M: W.multiply(en.M), path2d: en.path2d };
      map.set(en, c);
      newEntries.push(c);
    }
    perCopy.push(ops.map((op) => ({ ...op, M: W.multiply(op.M), alpha: op.alpha * alpha, entries: op.entries.map((e) => map.get(e) || e) })));
  }
  if (above) perCopy.reverse();
  return { entries: newEntries, ops: perCopy.flat() };
}

// ---------------------------------------------------------------- the pipeline

const TRK = [['anchor', 'shape.tr.anchor'], ['position', 'shape.tr.position'], ['scale', 'shape.tr.scale'], ['rotation', 'shape.tr.rotation'], ['opacity', 'shape.tr.opacity']];

/** A shape group's transform at lt: { m (group → parent), opacity }. */
export function groupMatrixAt(g, lt) {
  const t = Object.fromEntries(TRK.map(([k, d]) => [k, valueAt(g.transform?.[k], D[d], lt)]));
  const m = new DOMMatrix();
  m.translateSelf(t.position?.[0] ?? 0, t.position?.[1] ?? 0);
  if (t.rotation) m.rotateSelf(t.rotation);
  m.scaleSelf((t.scale?.[0] ?? 100) / 100, (t.scale?.[1] ?? 100) / 100);
  m.translateSelf(-(t.anchor?.[0] ?? 0), -(t.anchor?.[1] ?? 0));
  return { m, opacity: (t.opacity ?? 100) / 100 };
}

/** Read a contents list: { entries, ops } with matrices to the layer (GM: this group → layer). */
function processList(list, lt, GM, alpha) {
  let entries = [];
  let ops = [];
  for (const it of list || []) {
    if (!it || it.enabled === false) continue;
    const T = SHAPE_TYPES[it.type];
    if (!T) continue;
    if (T.kind === 'group') {
      const { m, opacity } = groupMatrixAt(it, lt);
      const sub = processList(it.contents, lt, GM.multiply(m), alpha * opacity);
      entries.push(...sub.entries);
      ops.push(...sub.ops);
    } else if (T.kind === 'path') {
      const g = geomOf(it, lt);
      if (g) entries.push({ subs: g, M: GM });
      else if (T.path) {
        const r = T.path(it, lt);
        entries.push({ subs: [], M: GM, path2d: r.path, bounds: r.bounds });
      }
    } else if (T.kind === 'paint') ops.push({ item: it, T, entries: entries.slice(), M: GM, alpha });
    else if (T.kind === 'operator') {
      if (it.type === 'trim') applyTrim(it, lt, entries);
      else if (it.type === 'roundCorners') applyRound(it, lt, entries);
      else if (it.type === 'offsetPaths') applyOffset(it, lt, entries);
      else if (it.type === 'repeater') ({ entries, ops } = applyRepeater(it, lt, entries, ops, GM));
    }
  }
  return { entries, ops };
}

/** One Path2D of an op's entries in the op's space. */
function opPath(op) {
  const path = new Path2D();
  let inv = null;
  for (const en of op.entries) {
    const same = en.M === op.M;
    const m = same ? null : (inv ||= op.M.inverse()).multiply(en.M);
    for (const sp of en.subs) tracePath(path, sp.p, sp.closed, m);
    if (en.path2d) path.addPath(en.path2d, m || undefined);
  }
  return path;
}

function gradient(ctx, it, lt) {
  const [sx, sy] = v(it, 'start', 'shape.grad.start', lt, [0, 0]);
  const [ex, ey] = v(it, 'end', 'shape.grad.end', lt, [100, 0]);
  const g = v(it, 'gradType', 'shape.grad.type', lt, 'linear') === 'radial'
    ? ctx.createRadialGradient(sx, sy, 0, sx, sy, Math.max(0.001, Math.hypot(ex - sx, ey - sy)))
    : ctx.createLinearGradient(sx, sy, ex, ey);
  g.addColorStop(0, colorToCss(v(it, 'startColor', 'shape.grad.startColor', lt, [1, 1, 1, 1])));
  g.addColorStop(1, colorToCss(v(it, 'endColor', 'shape.grad.endColor', lt, [0, 0, 0, 1])));
  return g;
}

function strokeStyle(ctx, it, lt) {
  ctx.lineCap = v(it, 'lineCap', 'shape.lineCap', lt, 'butt');
  ctx.lineJoin = v(it, 'lineJoin', 'shape.lineJoin', lt, 'miter');
  ctx.miterLimit = v(it, 'miterLimit', 'shape.miterLimit', lt, 4);
  const dash = v(it, 'dash', 'shape.dash', lt, 0);
  if (dash > 0) {
    ctx.setLineDash([dash, Math.max(0, v(it, 'gap', 'shape.gap', lt, dash))]);
    ctx.lineDashOffset = -v(it, 'dashOffset', 'shape.dashOffset', lt, 0);
  }
}

function paintOp(ctx, op, lt) {
  const it = op.item;
  const path = opPath(op);
  const op100 = v(it, 'opacity', 'shape.opacity', lt, 100) / 100;
  switch (it.type) {
    case 'fill':
    case 'gradientFill':
      ctx.fillStyle = it.type === 'fill' ? colorToCss(v(it, 'color', 'shape.color', lt, [1, 0, 0, 1]), op100) : gradient(ctx, it, lt);
      if (it.type === 'gradientFill') ctx.globalAlpha *= op100;
      ctx.fill(path, v(it, 'fillRule', 'shape.fillRule', lt, 'nonzero'));
      return;
    case 'stroke':
    case 'gradientStroke': {
      const w = v(it, 'width', 'shape.strokeWidth', lt, 0);
      if (!(w > 0)) return;
      ctx.strokeStyle = it.type === 'stroke' ? colorToCss(v(it, 'color', 'shape.color', lt, [1, 1, 1, 1]), op100) : gradient(ctx, it, lt);
      if (it.type === 'gradientStroke') ctx.globalAlpha *= op100;
      ctx.lineWidth = w;
      strokeStyle(ctx, it, lt);
      ctx.stroke(path);
      return;
    }
    default:
      // paints of other modules: their own paint(ctx, paths, item, lt)
      op.T.paint?.(ctx, [{ path }], it, lt);
  }
}

shapeHooks.draw = (ctx, contents, lt) => {
  const base = new DOMMatrix();
  const { ops } = processList(contents, lt, base, 1);
  // earlier paints are on top: draw from the last one
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (op.alpha <= 0) continue;
    ctx.save();
    const m = op.M;
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.globalAlpha *= Math.min(1, op.alpha);
    paintOp(ctx, op, lt);
    ctx.restore();
  }
  return true;
};

shapeHooks.bounds = (contents, lt, m = new DOMMatrix()) => {
  const { entries } = processList(contents, lt, new DOMMatrix(), 1);
  let box = null;
  const add = (x, y, M) => {
    const p = M.transformPoint(new DOMPoint(x, y));
    if (!box) box = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    else {
      box.x0 = Math.min(box.x0, p.x);
      box.y0 = Math.min(box.y0, p.y);
      box.x1 = Math.max(box.x1, p.x);
      box.y1 = Math.max(box.y1, p.y);
    }
  };
  for (const en of entries) {
    const M = m.multiply(en.M);
    for (const sp of en.subs) {
      const b = pathBounds(sp.p);
      if (b) for (const [x, y] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]) add(x, y, M);
    }
    if (en.bounds) {
      const b = en.bounds;
      for (const [x, y] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]) add(x, y, M);
    }
  }
  return box ? { x: box.x0, y: box.y0, w: box.x1 - box.x0, h: box.y1 - box.y0 } : null;
};

/** Layer-space bounds of one shape group (for the 선택 도구 on groups). */
export function groupBounds(layer, path, lt) {
  const parts = path.split('.');
  let list = layer.props.contents;
  let M = new DOMMatrix();
  let g = null;
  for (let i = 1; i < parts.length; i++) {
    if (parts[i] === 'contents') continue;
    g = list?.find((x) => x.id === parts[i]);
    if (!g) return null;
    if (i < parts.length - 1) {
      M = M.multiply(groupMatrixAt(g, lt).m);
      list = g.contents;
    }
  }
  if (!g || g.type !== 'group') return null;
  const own = groupMatrixAt(g, lt).m;
  const b = shapeHooks.bounds(g.contents, lt, M.multiply(own));
  return { box: b, parentM: M, group: g };
}

// ---------------------------------------------------------------- timeline nodes (내용)

const pnode = (path, defId) => ({ kind: 'prop', path, name: D[defId].name, def: D[defId] });

function itemNode(it, base) {
  const T = SHAPE_TYPES[it.type];
  const path = `${base}.${it.id}`;
  if (!T) return { kind: 'group', path, name: it.name, children: [] };
  ensureProps(it);
  if (T.kind === 'group') {
    it.transform ||= groupTransform();
    return {
      kind: 'group', path, name: it.name, shapeItem: it,
      children: [
        { kind: 'group', path: `${path}.contents`, name: '내용', addMenu: true, children: (it.contents || []).map((c) => itemNode(c, `${path}.contents`)) },
        { kind: 'group', path: `${path}.transform`, name: `변형: ${it.name}`, children: TRK.map(([k, d]) => pnode(`${path}.transform.${k}`, d)) },
      ],
    };
  }
  let list = (T.props || []).filter(([k]) => it[k]);
  const children = [];
  if (it.type === 'stroke' || it.type === 'gradientStroke') {
    const dashKeys = DASH.map(([k]) => k);
    children.push(...list.filter(([k]) => !dashKeys.includes(k)).map(([k, d]) => pnode(`${path}.${k}`, d)));
    if (it.dash) children.push({ kind: 'group', path: `${path}.dashes`, name: '파선', children: DASH.filter(([k]) => it[k]).map(([k, d]) => pnode(`${path}.${k}`, d)) });
    list = [];
  } else if (it.type === 'repeater') {
    const trKeys = REP_TR.map(([k]) => k);
    children.push(...list.filter(([k]) => !trKeys.includes(k)).map(([k, d]) => pnode(`${path}.${k}`, d)));
    children.push({ kind: 'group', path: `${path}.tr`, name: `변형: ${it.name}`, children: REP_TR.map(([k, d]) => pnode(`${path}.${k}`, d)) });
    list = [];
  }
  children.push(...list.map(([k, d]) => pnode(`${path}.${k}`, d)));
  return { kind: 'group', path, name: it.name, shapeItem: it, children };
}

registerGroup({
  id: 'contents',
  name: '내용',
  order: 20,
  applies: (layer) => layer.type === 'shape',
  nodes: (layer) => [{ kind: 'group', path: 'contents', name: '내용', addMenu: true, children: (layer.props.contents || []).map((it) => itemNode(it, 'contents')) }],
});

export { geomOf, processList };
