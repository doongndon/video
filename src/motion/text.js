// Text layers: the text document (소스 텍스트 value), drawing and measuring.
// Layer space: the origin is the first line's baseline at the paragraph's alignment point (left
// end for 왼쪽 정렬, middle for 가운데, right end for 오른쪽), like After Effects' point text.
//
// TextDoc = { text, font, size, bold, italic, fill ('#rrggbb' | null), stroke ('#rrggbb' | null),
//   strokeWidth, strokeOver (stroke drawn over the fill), justify: 'left' | 'center' | 'right',
//   tracking (1/1000 em), leading (px, 0 = auto 120%), allCaps }
// textHooks.drawLine lets text animators (added later) take over per-character drawing.

import { ensureFont } from '../fonts.js';
import { makeProp } from './props.js';

export const DEFAULT_TEXT = {
  text: '텍스트', font: 'Noto Sans KR', size: 100, bold: false, italic: false,
  fill: '#ffffff', stroke: null, strokeWidth: 0, strokeOver: false, justify: 'left', tracking: 0, leading: 0, allCaps: false,
};

/** Extension points: drawLine(ctx, line, x, y, doc, layer, lt) → true when it drew the line itself. */
export const textHooks = { drawLine: null };

export const textDoc = (doc) => ({ ...DEFAULT_TEXT, ...(doc || {}) });

/** The props a new text layer starts with. */
export function textProps(doc) {
  return { text: { sourceText: makeProp(textDoc(doc)) } };
}

export const fontSpec = (d) => `${d.italic ? 'italic ' : ''}${d.bold ? '700' : '400'} ${d.size}px "${d.font}", "Noto Sans KR", sans-serif`;
const lineHeight = (d) => (d.leading > 0 ? d.leading : d.size * 1.2);
const linesOf = (d) => String(d.allCaps ? d.text.toUpperCase() : d.text).split(/\r?\n/);

let measureCtx = null;
function mctx() {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  return measureCtx;
}

function applyFont(ctx, d) {
  ctx.font = fontSpec(d);
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${(d.tracking / 1000) * d.size}px`;
}

/** Line metrics: [{ text, width, x (left edge), y (baseline) }]. */
function layout(d) {
  const ctx = mctx();
  applyFont(ctx, d);
  const lh = lineHeight(d);
  return linesOf(d).map((text, i) => {
    const width = ctx.measureText(text).width;
    const x = d.justify === 'center' ? -width / 2 : d.justify === 'right' ? -width : 0;
    return { text, width, x, y: i * lh };
  });
}

/** Bounds in layer space { x, y, w, h } (empty text: a small box at the origin). */
export function textBounds(doc) {
  const d = textDoc(doc);
  ensureFont(d.font);
  const lines = layout(d);
  if (!lines.length || lines.every((l) => !l.width)) return { x: 0, y: -d.size * 0.8, w: Math.max(4, d.size * 0.1), h: d.size };
  const ascent = d.size * 0.86;
  const descent = d.size * 0.24;
  const x0 = Math.min(...lines.map((l) => l.x));
  const x1 = Math.max(...lines.map((l) => l.x + l.width));
  const pad = d.stroke && d.strokeWidth ? d.strokeWidth / 2 : 0;
  return { x: x0 - pad, y: -ascent - pad, w: x1 - x0 + pad * 2, h: lines[lines.length - 1].y + ascent + descent + pad * 2 };
}

/** Draw a text document in layer space. */
export function drawText(ctx, doc, layer = null, lt = 0) {
  const d = textDoc(doc);
  ensureFont(d.font);
  applyFont(ctx, d);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  for (const line of layout(d)) {
    if (!line.text) continue;
    if (textHooks.drawLine?.(ctx, line, d, layer, lt)) continue;
    const stroke = () => {
      if (!d.stroke || !(d.strokeWidth > 0)) return;
      ctx.strokeStyle = d.stroke;
      ctx.lineWidth = d.strokeWidth;
      ctx.strokeText(line.text, line.x, line.y);
    };
    if (!d.strokeOver) stroke();
    if (d.fill) {
      ctx.fillStyle = d.fill;
      ctx.fillText(line.text, line.x, line.y);
    }
    if (d.strokeOver) stroke();
  }
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
}
