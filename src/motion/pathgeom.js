// Bezier paths of masks and shape-layer paths (After Effects' "path" values).
//
// A path value is a flat number array, 6 numbers per vertex: [x, y, inX, inY, outX, outY, ...]
// (tangents relative to the vertex), so keyframes interpolate vertex by vertex with the ordinary
// array interpolation. Whether a path is closed is stored next to the Prop (mask.closed,
// item.closed) and does not animate.

export const STRIDE = 6;
const K = 0.5522847498; // circle by four cubic beziers

export const vertexCount = (p) => Math.floor((p?.length || 0) / STRIDE);

/** Vertex i: { x, y, ix, iy, ox, oy }. */
export function vertex(p, i) {
  const o = i * STRIDE;
  return { x: p[o], y: p[o + 1], ix: p[o + 2], iy: p[o + 3], ox: p[o + 4], oy: p[o + 5] };
}

export function rectPath(x, y, w, h) {
  return [x, y, 0, 0, 0, 0, x + w, y, 0, 0, 0, 0, x + w, y + h, 0, 0, 0, 0, x, y + h, 0, 0, 0, 0];
}

export function ellipsePath(cx, cy, rx, ry) {
  const a = rx * K;
  const b = ry * K;
  return [cx, cy - ry, -a, 0, a, 0, cx + rx, cy, 0, -b, 0, b, cx, cy + ry, a, 0, -a, 0, cx - rx, cy, 0, b, 0, -b];
}

/** Trace a path into a canvas context or Path2D (points through matrix m when given). */
export function tracePath(g, p, closed, m = null) {
  const n = vertexCount(p);
  if (!n) return;
  const P = m ? (x, y) => {
    const q = m.transformPoint(new DOMPoint(x, y));
    return [q.x, q.y];
  } : (x, y) => [x, y];
  const v0 = vertex(p, 0);
  g.moveTo(...P(v0.x, v0.y));
  const seg = (a, b) => {
    const c0 = P(a.x + a.ox, a.y + a.oy);
    const c1 = P(b.x + b.ix, b.y + b.iy);
    const e = P(b.x, b.y);
    if (!a.ox && !a.oy && !b.ix && !b.iy) g.lineTo(e[0], e[1]);
    else g.bezierCurveTo(c0[0], c0[1], c1[0], c1[1], e[0], e[1]);
  };
  for (let i = 1; i < n; i++) seg(vertex(p, i - 1), vertex(p, i));
  if (closed && n > 1) {
    seg(vertex(p, n - 1), v0);
    g.closePath();
  }
}

export function toPath2D(p, closed, m = null) {
  const path = new Path2D();
  tracePath(path, p, closed, m);
  return path;
}

/** Bounding box of the vertices and their handles { x, y, w, h } (null when empty). */
export function pathBounds(p) {
  const n = vertexCount(p);
  if (!n) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = vertex(p, i);
    for (const [x, y] of [[v.x, v.y], [v.x + v.ix, v.y + v.iy], [v.x + v.ox, v.y + v.oy]]) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const bez = (a, b, c, d, s) => {
  const m = 1 - s;
  return m * m * m * a + 3 * m * m * s * b + 3 * m * s * s * c + s * s * s * d;
};

/** Point at parameter u (0..1) of segment i (vertex i → i + 1, wrapping). */
export function segmentPoint(p, i, u) {
  const n = vertexCount(p);
  const a = vertex(p, i);
  const b = vertex(p, (i + 1) % n);
  return [bez(a.x, a.x + a.ox, b.x + b.ix, b.x, u), bez(a.y, a.y + a.oy, b.y + b.iy, b.y, u)];
}

/**
 * The segment nearest to a point given in screen space (m: path → screen): { seg, u, dist }.
 * Sampled, good enough for picking.
 */
export function nearestSegment(p, closed, pt, m) {
  const n = vertexCount(p);
  let best = null;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    for (let k = 1; k < 24; k++) {
      const u = k / 24;
      const [x, y] = segmentPoint(p, i, u);
      const q = m.transformPoint(new DOMPoint(x, y));
      const d = Math.hypot(q.x - pt[0], q.y - pt[1]);
      if (!best || d < best.dist) best = { seg: i, u, dist: d };
    }
  }
  return best;
}

/** Split segment i at u (de Casteljau): a new path with a vertex inserted after vertex i. */
export function splitSegment(p, i, u) {
  const n = vertexCount(p);
  const a = vertex(p, i);
  const j = (i + 1) % n;
  const b = vertex(p, j);
  const lerp2 = (P, Q) => [P[0] + (Q[0] - P[0]) * u, P[1] + (Q[1] - P[1]) * u];
  const p0 = [a.x, a.y];
  const p1 = [a.x + a.ox, a.y + a.oy];
  const p2 = [b.x + b.ix, b.y + b.iy];
  const p3 = [b.x, b.y];
  const q0 = lerp2(p0, p1);
  const q1 = lerp2(p1, p2);
  const q2 = lerp2(p2, p3);
  const r0 = lerp2(q0, q1);
  const r1 = lerp2(q1, q2);
  const s = lerp2(r0, r1);
  const out = p.slice();
  out[i * STRIDE + 4] = q0[0] - a.x;
  out[i * STRIDE + 5] = q0[1] - a.y;
  out[j * STRIDE + 2] = q2[0] - b.x;
  out[j * STRIDE + 3] = q2[1] - b.y;
  out.splice((i + 1) * STRIDE, 0, s[0], s[1], r0[0] - s[0], r0[1] - s[1], r1[0] - s[0], r1[1] - s[1]);
  return out;
}

/** Convert vertex: a corner gets smooth handles, a smooth vertex becomes a corner. */
export function toggleSmooth(p, i, closed) {
  const out = p.slice();
  const o = i * STRIDE;
  if (out[o + 2] || out[o + 3] || out[o + 4] || out[o + 5]) {
    out.fill(0, o + 2, o + 6);
    return out;
  }
  const n = vertexCount(p);
  const prev = vertex(p, closed ? (i - 1 + n) % n : Math.max(0, i - 1));
  const next = vertex(p, closed ? (i + 1) % n : Math.min(n - 1, i + 1));
  const dx = (next.x - prev.x) / 6;
  const dy = (next.y - prev.y) / 6;
  out[o + 2] = -dx;
  out[o + 3] = -dy;
  out[o + 4] = dx;
  out[o + 5] = dy;
  return out;
}

/** Points of a path transformed by a 2D matrix (tangents too). */
export function transformPath(p, m) {
  const out = p.slice();
  for (let i = 0; i < vertexCount(p); i++) {
    const o = i * STRIDE;
    const a = m.transformPoint(new DOMPoint(p[o], p[o + 1]));
    const pi = m.transformPoint(new DOMPoint(p[o] + p[o + 2], p[o + 1] + p[o + 3]));
    const po = m.transformPoint(new DOMPoint(p[o] + p[o + 4], p[o + 1] + p[o + 5]));
    out[o] = a.x;
    out[o + 1] = a.y;
    out[o + 2] = pi.x - a.x;
    out[o + 3] = pi.y - a.y;
    out[o + 4] = po.x - a.x;
    out[o + 5] = po.y - a.y;
  }
  return out;
}
