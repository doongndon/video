// Which editor is on screen: the video editor ("영상"), the photo editor ("사진") or the motion
// editor ("모션", modelled on After Effects). The photo and motion editors are loaded the first time
// they are needed, so the video editor starts as before.

import { loadPref, savePref, toast } from './ui/common.js';

const listeners = new Set();
const MODES = ['video', 'photo', 'motion'];
const TITLES = { video: 'Montage 영상 편집기', photo: 'Montage 사진 편집', motion: 'Montage 모션 (애프터 이펙트 방식)' };
const NAMES = { photo: '사진 편집기', motion: '모션 편집기' };
let photo = null;
let motion = null;

export const appMode = {
  current: 'video',
  /** The photo editor API once loaded (null before). */
  P: null,
  /** The motion editor API once loaded (null before); see src/motion/core.js. */
  M: null,
  on(fn) {
    listeners.add(fn);
  },
  isPhoto() {
    return this.current === 'photo';
  },
  isMotion() {
    return this.current === 'motion';
  },
  isVideo() {
    return this.current === 'video';
  },
  /** The editor API on screen for photo / motion (null in the video editor). */
  editor() {
    return this.current === 'photo' ? this.P : this.current === 'motion' ? this.M : null;
  },
};

/** Loads and builds the photo editor once; resolves with its API. */
export function photoEditor() {
  if (!photo) {
    photo = import('./photo/editor.js').then(({ createPhotoEditor }) => {
      const P = createPhotoEditor(document.getElementById('photo'));
      appMode.P = P;
      return P;
    }).catch((err) => {
      photo = null;
      throw err;
    });
  }
  return photo;
}

/** Loads and builds the motion editor once; resolves with its API. */
export function motionEditor() {
  if (!motion) {
    motion = import('./motion/editor.js').then(({ createMotionEditor }) => {
      const M = createMotionEditor(document.getElementById('motion'));
      appMode.M = M;
      return M;
    }).catch((err) => {
      motion = null;
      throw err;
    });
  }
  return motion;
}

let switchNo = 0;

export async function setMode(mode) {
  if (!MODES.includes(mode)) mode = 'video';
  const my = ++switchNo;
  let E = null;
  if (mode !== 'video') {
    try {
      E = await (mode === 'photo' ? photoEditor() : motionEditor());
    } catch (err) {
      console.error(err);
      // a mix of new and old cached files after an update: fetch them again and reload once
      if (window.montageStaleModule?.(err.message) && await window.montageRefreshCache?.()) {
        toast('새 버전을 불러오는 중입니다…');
        return;
      }
      toast(`${NAMES[mode]}를 불러오지 못했습니다: ${err.message || err}. 잠시 뒤 새로고침(Ctrl+Shift+R)해 보세요.`);
      return;
    }
    // an editor loads once, which takes a moment: a later choice wins
    if (my !== switchNo) return;
  }
  const prev = appMode.current;
  const changed = prev !== mode;
  if (changed && prev === 'motion') appMode.M?.hidden?.();
  appMode.current = mode;
  document.body.classList.toggle('photo-mode', mode === 'photo');
  document.body.classList.toggle('motion-mode', mode === 'motion');
  document.getElementById('photo').hidden = mode !== 'photo';
  const mo = document.getElementById('motion');
  if (mo) mo.hidden = mode !== 'motion';
  savePref('mode', mode);
  document.title = TITLES[mode];
  if (changed) for (const fn of listeners) fn(mode);
  if (E) {
    E.shown();
    await E.restoreSession();
  }
}

/** Opens a canvas in the photo editor (switching to it). */
export async function openInPhoto(canvas, name, sourceMediaId = null) {
  await setMode('photo');
  appMode.P?.openCanvas(canvas, name, sourceMediaId);
}

export function initialMode() {
  const m = /[?&]mode=(video|photo|motion)\b/.exec(location.search);
  if (m) return m[1];
  const saved = loadPref('mode', 'video');
  return MODES.includes(saved) ? saved : 'video';
}
