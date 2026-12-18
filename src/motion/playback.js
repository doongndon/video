// Preview playback (미리 보기, Space): plays the work area in real time from the time indicator,
// dropping frames rather than slowing down, looping like After Effects; video and sound footage
// play through their media elements in step with it.
//
// installPlayback(M) adds M.play(), M.stop(), M.togglePlay(); M.ui.playing; event 'play'.

import { footageAt } from './render.js';

export function installPlayback(M) {
  let raf = 0;
  let wall0 = 0;
  let t0 = 0;
  let lastSync = 0;

  const range = (c) => {
    const s = Math.max(0, c.workArea?.start ?? 0);
    const e = Math.min(c.duration, c.workArea?.end ?? c.duration);
    return e - s >= 1 / c.fps ? [s, e] : [0, c.duration];
  };

  const sync = (c, t, playing) => {
    M.footage.sync(footageAt(M.project, c, t), playing);
  };

  function tick(now) {
    raf = 0;
    const c = M.comp();
    if (!M.ui.playing || !c) return;
    const [s, e] = range(c);
    let t = t0 + (now - wall0) / 1000;
    if (t >= e - 1e-6) {
      if (!M.ui.loop) {
        M.setTime(e - 1 / c.fps);
        M.stop();
        return;
      }
      t0 = s;
      wall0 = now;
      t = s;
      M.footage.pauseAll();
    }
    M.setTime(t);
    if (now - lastSync > 100) {
      lastSync = now;
      sync(c, M.time(), true);
    }
    raf = requestAnimationFrame(tick);
  }

  M.play = () => {
    const c = M.comp();
    if (!c || M.ui.playing) return;
    const [s, e] = range(c);
    let t = M.time();
    if (t < s || t >= e - 1 / c.fps) t = s;
    M.setTime(t);
    t0 = M.time();
    wall0 = performance.now();
    lastSync = 0;
    M.ui.playing = true;
    sync(c, t0, true);
    M.emit('play', true);
    raf = requestAnimationFrame(tick);
  };

  M.stop = () => {
    if (!M.ui.playing) return;
    M.ui.playing = false;
    cancelAnimationFrame(raf);
    raf = 0;
    M.footage.pauseAll();
    M.emit('play', false);
    M.requestRender();
  };

  M.togglePlay = () => (M.ui.playing ? M.stop() : M.play());
}
