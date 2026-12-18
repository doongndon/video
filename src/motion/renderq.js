// 렌더링 대기열 (Ctrl+M): render a composition's work area to MP4 (H.264), WebM (VP9) or a PNG
// sequence, encoded with WebCodecs through mediabunny (the encoder the video editor's export uses).
//
// renderToFile(M, comp, { format, scale, start, end, audio, onProgress(f, label), token }) → { blob, ext, info }
// mixAudio(M, comp, start, end) → AudioBuffer | null      the comp's sound (nested comps too)
// saveFramePng(M, comp, t) → Blob                          컴포지션 ▸ 프레임을 다른 이름으로 저장
// openRenderQueue(M, compId)                               the dialog (queue kept per session)
// OUTPUT_MODULES                                           the formats offered

import * as MB from '../../vendor/mediabunny/mediabunny.min.mjs';
import { h, downloadBlob, formatTimecode, uid } from '../util.js';
import { openModal, toast } from '../ui/common.js';
import { renderComp } from './render.js';
import { layerTime } from './model.js';
import { loadFontFor } from '../fonts.js';

export const OUTPUT_MODULES = {
  h264: { label: 'H.264 (MP4) · 가장 널리 재생됨', ext: 'mp4', container: 'mp4', video: 'avc', audio: ['aac', 'opus'] },
  vp9: { label: 'WebM (VP9)', ext: 'webm', container: 'webm', video: 'vp9', audio: ['opus'] },
  png: { label: 'PNG 시퀀스 (ZIP, 투명 배경 가능)', ext: 'zip', seq: true },
};

const yieldToPage = () => new Promise((r) => setTimeout(r, 0));
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Wait for the fonts of every text layer (nested comps too). */
async function preloadFonts(M, comp, seen = new Set()) {
  if (seen.has(comp.id)) return;
  seen.add(comp.id);
  for (const l of comp.layers) {
    if (l.type === 'text') {
      const p = l.props.text?.sourceText;
      for (const d of [p?.value, ...(p?.keys || []).map((k) => k.v)]) if (d?.font) await loadFontFor(d.font, d.text, { bold: d.bold, italic: d.italic });
    }
    const src = M.project.items[l.source];
    if (src?.type === 'comp') await preloadFonts(M, src, seen);
  }
}

// ---------------------------------------------------------------- audio

const decoded = new Map();
async function decodeItem(M, item) {
  if (decoded.has(item.fileKey)) return decoded.get(item.fileKey);
  const blob = M.footage.blob(item.fileKey);
  if (!blob) return null;
  const p = (async () => {
    try {
      const ac = new OfflineAudioContext(2, 1, 48000);
      return await ac.decodeAudioData(await blob.arrayBuffer());
    } catch {
      return null;
    }
  })();
  decoded.set(item.fileKey, p);
  return p;
}

/** Pieces of sound: { item, at (seconds into the output), offset (source seconds), dur }. */
function audioPieces(M, comp, from, to, base, audible, out) {
  const anySolo = comp.layers.some((l) => l.solo);
  for (const l of comp.layers) {
    if (!audible || l.audio === false || (anySolo && !l.solo)) continue;
    const src = M.project.items[l.source];
    if (!src) continue;
    const a = Math.max(from, l.inPoint);
    const b = Math.min(to, l.outPoint);
    if (b <= a) continue;
    if (src.type === 'footage' && src.hasAudio && (src.kind === 'video' || src.kind === 'audio')) {
      out.push({ item: src, at: base + (a - from), offset: layerTime(l, a), dur: b - a });
    } else if (src.type === 'comp') {
      audioPieces(M, src, layerTime(l, a), layerTime(l, b), base + (a - from), true, out);
    }
  }
  return out;
}

export async function mixAudio(M, comp, start, end) {
  const pieces = audioPieces(M, comp, start, end, 0, true, []);
  if (!pieces.length) return null;
  const sr = 48000;
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil((end - start) * sr)), sr);
  let any = false;
  for (const p of pieces) {
    const buf = await decodeItem(M, p.item);
    if (!buf) continue;
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.connect(ctx.destination);
    if (p.offset < buf.duration) {
      s.start(p.at, Math.max(0, p.offset), p.dur);
      any = true;
    }
  }
  return any ? ctx.startRendering() : null;
}

function sliceBuffer(buf, s0, s1) {
  const out = new AudioBuffer({ length: Math.max(1, s1 - s0), numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
  for (let c = 0; c < buf.numberOfChannels; c++) out.getChannelData(c).set(buf.getChannelData(c).subarray(s0, s1));
  return out;
}

// ---------------------------------------------------------------- frames

/** Draw one frame for output: footage seeked exactly first. */
async function drawFrame(M, ctx, comp, t, scale, background) {
  const env = { project: M.project, footage: M.footage, scale, background };
  // a first pass asks the footage for the right frames, then waits for them
  renderComp(ctx, comp, t, env);
  await M.footage.settle();
  renderComp(ctx, comp, t, env);
}

export async function saveFramePng(M, comp, t) {
  await preloadFonts(M, comp);
  const c = document.createElement('canvas');
  c.width = comp.width;
  c.height = comp.height;
  await drawFrame(M, c.getContext('2d'), comp, t, 1, true);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

// ---------------------------------------------------------------- encoding

export async function renderToFile(M, comp, opts) {
  const fmt = OUTPUT_MODULES[opts.format] || OUTPUT_MODULES.h264;
  const start = opts.start ?? comp.workArea.start;
  const end = opts.end ?? comp.workArea.end;
  const fps = comp.fps;
  const total = Math.max(1, Math.round((end - start) * fps));
  const scale = opts.scale || 1;
  const W = even(comp.width * scale);
  const H = even(comp.height * scale);
  const token = opts.token || {};
  const progress = opts.onProgress || (() => {});
  const stop = () => {
    if (token.cancelled) throw new Error('렌더링을 중지했습니다');
  };
  M.stop?.();
  await preloadFonts(M, comp);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: !!fmt.seq });
  const k = W / comp.width;

  if (fmt.seq) {
    const { ZipWriter } = await import('../export.js');
    const zip = new ZipWriter();
    const digits = Math.max(4, String(total).length);
    const base = comp.name.replace(/[\\/:*?"<>|]+/g, '_');
    for (let i = 0; i < total; i++) {
      stop();
      await drawFrame(M, ctx, comp, start + i / fps, k, opts.alpha ? false : true);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      await zip.add(`${base}_${String(i).padStart(digits, '0')}.png`, blob);
      progress((i + 1) / total, `프레임 ${i + 1} / ${total}`);
    }
    return { blob: zip.finish(), ext: 'zip', info: `${W}×${H} · PNG ${total}장` };
  }

  let video = fmt.video;
  let container = fmt.container;
  if (!(await MB.canEncodeVideo(video, { width: W, height: H }).catch(() => false))) {
    const alt = video === 'avc' ? 'vp9' : 'avc';
    if (!(await MB.canEncodeVideo(alt, { width: W, height: H }).catch(() => false))) throw new Error('이 브라우저는 영상을 만들 수 없습니다. 최신 Chrome이나 Edge를 사용하세요.');
    video = alt;
    container = alt === 'vp9' ? 'webm' : 'mp4';
  }
  let mix = null;
  let audioCodec = null;
  if (opts.audio !== false) {
    progress(0, '오디오 믹싱 중');
    mix = await mixAudio(M, comp, start, end);
    if (mix) {
      for (const c of container === 'webm' ? ['opus'] : ['aac', 'opus']) {
        if (await MB.canEncodeAudio(c, { numberOfChannels: 2, sampleRate: 48000 }).catch(() => false)) {
          audioCodec = c;
          break;
        }
      }
    }
  }
  const output = new MB.Output({
    format: container === 'mp4' ? new MB.Mp4OutputFormat({ fastStart: 'in-memory' }) : new MB.WebMOutputFormat(),
    target: new MB.BufferTarget(),
  });
  const quality = new MB.Quality(opts.quality || 'high');
  const src = new MB.CanvasSource(canvas, { codec: video, bitrate: quality, keyFrameInterval: 2 });
  output.addVideoTrack(src, { frameRate: fps });
  let asrc = null;
  if (audioCodec && mix) {
    asrc = new MB.AudioBufferSource({ codec: audioCodec, bitrate: quality });
    output.addAudioTrack(asrc);
  }
  await output.start();
  let apos = 0;
  try {
    for (let i = 0; i < total; i++) {
      stop();
      await drawFrame(M, ctx, comp, start + i / fps, k, true);
      await src.add(i / fps, 1 / fps);
      if (asrc) {
        const want = Math.min(mix.length, Math.ceil(((i + 1) / fps + 1) * mix.sampleRate));
        if (want > apos) {
          await asrc.add(sliceBuffer(mix, apos, want));
          apos = want;
        }
      }
      progress((i + 1) / total, `프레임 ${i + 1} / ${total}`);
      if (i % 4 === 0) await yieldToPage();
    }
    if (asrc && apos < mix.length) await asrc.add(sliceBuffer(mix, apos, mix.length));
    progress(1, '파일 마무리 중');
    await output.finalize();
  } catch (err) {
    try { await output.cancel(); } catch { /* ignore */ }
    throw err;
  }
  const blob = new Blob([output.target.buffer], { type: container === 'mp4' ? 'video/mp4' : 'video/webm' });
  const ext = container === 'mp4' ? 'mp4' : 'webm';
  return { blob, ext, info: `${W}×${H} · ${fps} fps · ${video.toUpperCase()}${audioCodec ? ` + ${audioCodec.toUpperCase()}` : ''}` };
}

// ---------------------------------------------------------------- the dialog

const queue = [];

/** Add a comp to the render queue (the queue lives until the page is closed). */
export function addToQueue(M, compId) {
  const c = M.item(compId);
  if (!c) return null;
  const q = { id: uid('rq'), compId, format: 'h264', scale: 1, name: c.name, status: '대기 중', render: true, sendToVideo: false };
  queue.push(q);
  return q;
}

export function openRenderQueue(M, compId = null) {
  if (compId) addToQueue(M, compId);
  const list = h('div.mo-rq-list');
  let busy = null;
  const paint = () => {
    list.replaceChildren();
    if (!queue.length) list.append(h('p.mo-empty', '대기열이 비어 있습니다. 컴포지션 ▸ 렌더링 대기열에 추가 (Ctrl+M)로 넣으세요.'));
    queue.forEach((q, i) => {
      const c = M.item(q.compId);
      if (!c) return;
      const fmt = h('select', { onchange: () => { q.format = fmt.value; } }, Object.entries(OUTPUT_MODULES).map(([id, m]) => h('option', { value: id, selected: q.format === id }, m.label)));
      const res = h('select', { onchange: () => { q.scale = +res.value; } }, [[1, '최상 (전체 해상도)'], [0.5, '초안 (절반)']].map(([v, l]) => h('option', { value: v, selected: q.scale === v }, l)));
      const name = h('input', { type: 'text', value: q.name, oninput: () => { q.name = name.value; } });
      const send = h('input', { type: 'checkbox', checked: q.sendToVideo, onchange: () => { q.sendToVideo = send.checked; } });
      const on = h('input', { type: 'checkbox', checked: q.render, title: '렌더링', onchange: () => { q.render = on.checked; } });
      const bar = h('div.mo-rq-bar', h('i', { style: { width: `${Math.round((q.progress || 0) * 100)}%` } }));
      list.append(h('div.mo-rq-item',
        h('div.mo-rq-head', on, h('b', `${i + 1}. ${c.name}`), h('span.mo-rq-status', q.status),
          h('button.icon', { title: '대기열에서 빼기', disabled: !!busy, onclick: () => { queue.splice(queue.indexOf(q), 1); paint(); } }, '×')),
        h('div.mo-rq-grid',
          h('label', '렌더링 설정'), res,
          h('label', '출력 모듈'), fmt,
          h('label', '출력 파일 이름'), name,
          h('label', '범위'), h('span', `작업 영역 ${formatTimecode(c.workArea.start, c.fps)} – ${formatTimecode(c.workArea.end, c.fps)}`),
          h('label', ''), h('label.mo-check', send, ' 끝나면 영상 편집 프로젝트에도 넣기')),
        bar));
    });
  };
  paint();
  const run = async () => {
    if (busy) return false;
    const todo = queue.filter((q) => q.render && M.item(q.compId) && q.status !== '완료');
    if (!todo.length) {
      toast('렌더링할 항목이 없습니다');
      return false;
    }
    busy = { cancelled: false };
    paint();
    for (const q of todo) {
      if (busy.cancelled) break;
      const c = M.item(q.compId);
      q.status = '렌더링 중';
      q.progress = 0;
      paint();
      try {
        const r = await renderToFile(M, c, { format: q.format, scale: q.scale, token: busy, onProgress: (f, label) => {
          q.progress = f;
          q.status = label;
          const item = list.children[queue.indexOf(q)];
          item?.querySelector('.mo-rq-bar i')?.style.setProperty('width', `${Math.round(f * 100)}%`);
          const st = item?.querySelector('.mo-rq-status');
          if (st) st.textContent = label;
        } });
        const file = `${(q.name || c.name).replace(/[\\/:*?"<>|]+/g, '_')}.${r.ext}`;
        q.status = '완료';
        q.progress = 1;
        await downloadBlob(r.blob, file);
        if (q.sendToVideo && r.ext !== 'zip') await sendToVideo(r.blob, file);
        toast(`렌더링 완료: ${file} (${r.info})`);
      } catch (err) {
        q.status = busy.cancelled ? '중지됨' : `실패: ${err.message || err}`;
        console.error(err);
      }
      paint();
    }
    busy = null;
    paint();
    return false;
  };
  const dlg = openModal({
    title: '렌더링 대기열',
    width: 'min(640px, 96vw)',
    body: h('div.mo-rq', list, h('p.mo-hint', '작업 영역(타임라인 위쪽 회색 막대) 구간만 렌더링됩니다. 범위는 B / N 키로 정합니다.')),
    buttons: [
      { label: '중지', action: () => { if (busy) busy.cancelled = true; return false; } },
      { label: '닫기', action: () => { if (busy) { toast('렌더링 중에는 닫을 수 없습니다. 먼저 중지하세요.'); return false; } return true; } },
      { label: '렌더링', primary: true, action: run },
    ],
  });
  return dlg;
}

/** Put a rendered file into the video editor's project (영상 편집기로 보내기). */
export async function sendToVideo(blob, name) {
  const { importFiles } = await import('../media.js');
  await importFiles([new File([blob], name, { type: blob.type })]);
  toast(`영상 편집 프로젝트의 미디어에 ${name}을(를) 넣었습니다`);
}

