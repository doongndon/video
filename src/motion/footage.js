// Footage files of the motion editor: blobs (kept in memory and in IndexedDB by persist.js), the
// pictures and media elements drawn by the renderer, and playback sync of video / audio.
//
// const F = new FootageStore(onReady)       onReady(): a picture or a seek finished (redraw)
// F.setBlob(fileKey, blob) / F.blob(key) / F.has(key) / F.forget(key)
// F.drawable(item, srcTime, key)            CanvasImageSource | null for an image / video item at a
//                                           source time; `key` tells apart layers using one file
// F.settle()                                resolves once every pending seek has landed (export)
// F.sync(entries, playing)                  entries [{ item, key, srcTime, audible }] for playback
// F.pauseAll()
// probeFile(file) → { kind, width, height, duration, fps, hasAudio }

const VIDEO_TOL = 0.02;

export function guessKind(file) {
  const t = file.type || '';
  const n = (file.name || '').toLowerCase();
  if (t.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/.test(n)) return 'image';
  if (t.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|opus|flac)$/.test(n)) return 'audio';
  if (t.startsWith('video/') || /\.(mp4|mov|webm|mkv|m4v)$/.test(n)) return 'video';
  return null;
}

/** Size, length and frame rate of a picture, video or sound file. */
export async function probeFile(file) {
  const kind = guessKind(file);
  if (!kind) throw new Error('지원하지 않는 파일 형식입니다');
  const url = URL.createObjectURL(file);
  try {
    if (kind === 'image') {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { kind, width: img.naturalWidth, height: img.naturalHeight, duration: 0, fps: 0, hasAudio: false };
    }
    const el = document.createElement(kind === 'audio' ? 'audio' : 'video');
    el.preload = 'metadata';
    el.muted = true;
    el.src = url;
    await new Promise((resolve, reject) => {
      el.onloadedmetadata = resolve;
      el.onerror = () => reject(new Error('파일을 읽지 못했습니다 (이 브라우저가 열 수 없는 형식일 수 있습니다)'));
      setTimeout(() => reject(new Error('파일 정보를 읽는 데 너무 오래 걸립니다')), 15000);
    });
    const info = { kind, width: el.videoWidth || 0, height: el.videoHeight || 0, duration: Number.isFinite(el.duration) ? el.duration : 0, fps: 30, hasAudio: kind === 'audio' };
    if (kind === 'video' && !info.width) info.kind = 'audio';
    el.removeAttribute('src');
    el.load();
    if (kind === 'video') {
      try {
        const MB = await import('../../vendor/mediabunny/mediabunny.min.mjs');
        const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
        const at = await input.getPrimaryAudioTrack();
        const vt = await input.getPrimaryVideoTrack();
        info.hasAudio = !!at;
        if (vt) {
          const stats = await vt.computePacketStats(90);
          if (stats.averagePacketRate > 1 && stats.averagePacketRate < 300) info.fps = Math.round(stats.averagePacketRate * 100) / 100;
        }
        if (!info.duration) info.duration = await input.computeDuration();
      } catch {
        info.hasAudio = true;
      }
    }
    return info;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export class FootageStore {
  constructor(onReady = () => {}) {
    this.onReady = onReady;
    this.blobs = new Map(); // fileKey → Blob
    this.urls = new Map(); // fileKey → object URL
    this.images = new Map(); // fileKey → HTMLImageElement
    this.elements = new Map(); // `${fileKey}|${key}` → HTMLMediaElement
    this.waiters = new Set();
  }

  setBlob(fileKey, blob) {
    this.forget(fileKey);
    this.blobs.set(fileKey, blob);
  }

  has(fileKey) {
    return this.blobs.has(fileKey);
  }

  blob(fileKey) {
    return this.blobs.get(fileKey) || null;
  }

  url(fileKey) {
    let u = this.urls.get(fileKey);
    if (!u && this.blobs.has(fileKey)) {
      u = URL.createObjectURL(this.blobs.get(fileKey));
      this.urls.set(fileKey, u);
    }
    return u || null;
  }

  forget(fileKey) {
    const u = this.urls.get(fileKey);
    if (u) URL.revokeObjectURL(u);
    this.urls.delete(fileKey);
    this.images.delete(fileKey);
    for (const [k, el] of this.elements) {
      if (k.startsWith(`${fileKey}|`)) {
        el.pause();
        el.removeAttribute('src');
        this.elements.delete(k);
      }
    }
  }

  image(item) {
    let img = this.images.get(item.fileKey);
    if (!img) {
      const url = this.url(item.fileKey);
      if (!url) return null;
      img = new Image();
      img.decoding = 'async';
      img.onload = () => this.onReady();
      img.src = url;
      this.images.set(item.fileKey, img);
    }
    return img.complete && img.naturalWidth ? img : null;
  }

  element(item, key) {
    const k = `${item.fileKey}|${key}`;
    let el = this.elements.get(k);
    if (!el) {
      const url = this.url(item.fileKey);
      if (!url) return null;
      el = document.createElement(item.kind === 'audio' ? 'audio' : 'video');
      el.preload = 'auto';
      el.muted = true;
      el.playsInline = true;
      el.src = url;
      el.wantTime = 0;
      el.addEventListener('loadeddata', () => this.onReady());
      el.addEventListener('seeked', () => {
        if (!el.playing && Math.abs(el.currentTime - el.wantTime) > VIDEO_TOL) el.currentTime = el.wantTime;
        else {
          this.onReady();
          this.wake();
        }
      });
      this.elements.set(k, el);
    }
    return el;
  }

  /** The picture of an image / video item at a source time (null while it loads). */
  drawable(item, srcTime, key) {
    if (!item || item.type !== 'footage') return null;
    if (item.kind === 'image') return this.image(item);
    if (item.kind !== 'video') return null;
    const el = this.element(item, key);
    if (!el) return null;
    el.used = true;
    if (!el.playing) {
      const dur = item.duration || el.duration || 0;
      const want = Math.max(0, Math.min(srcTime, dur > 0 ? dur - 0.5 / (item.fps || 30) : srcTime));
      el.wantTime = want;
      if (Math.abs(el.currentTime - want) > VIDEO_TOL && !el.seeking && el.readyState >= 1) el.currentTime = want;
    }
    return el.readyState >= 2 ? el : null;
  }

  wake() {
    for (const w of [...this.waiters]) w();
  }

  /** Resolves once every video element in use has loaded and reached its wanted time (max ~4 s). */
  settle(timeout = 4000) {
    const busy = () => [...this.elements.values()].some((el) => el.used && !el.playing && (el.readyState < 2 || el.seeking || Math.abs(el.currentTime - el.wantTime) > VIDEO_TOL));
    return new Promise((resolve) => {
      if (!busy()) {
        resolve();
        return;
      }
      const t0 = performance.now();
      const check = () => {
        if (!busy() || performance.now() - t0 > timeout) {
          this.waiters.delete(check);
          clearInterval(iv);
          resolve();
        }
      };
      const iv = setInterval(check, 50);
      this.waiters.add(check);
    });
  }

  /** Playback: start, keep in step or stop the media elements for the layers playing now. */
  sync(entries, playing) {
    const live = new Set();
    for (const e of entries) {
      if (!e.item || (e.item.kind !== 'video' && e.item.kind !== 'audio')) continue;
      const el = this.element(e.item, e.key);
      if (!el) continue;
      const k = `${e.item.fileKey}|${e.key}`;
      live.add(k);
      el.muted = !e.audible;
      const dur = e.item.duration || el.duration || Infinity;
      if (!playing || e.srcTime < 0 || e.srcTime >= dur) {
        if (el.playing) {
          el.playing = false;
          el.pause();
        }
        continue;
      }
      if (!el.playing) {
        el.playing = true;
        el.currentTime = e.srcTime;
        el.play().catch(() => { el.playing = false; });
      } else if (Math.abs(el.currentTime - e.srcTime) > 0.25) el.currentTime = e.srcTime;
    }
    for (const [k, el] of this.elements) {
      if (!live.has(k) && el.playing) {
        el.playing = false;
        el.pause();
      }
    }
  }

  pauseAll() {
    for (const el of this.elements.values()) {
      if (el.playing) {
        el.playing = false;
        el.pause();
      }
    }
  }
}
