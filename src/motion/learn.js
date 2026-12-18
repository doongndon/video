// 창 ▸ 학습 and 도움말 ▸ 실습 튜토리얼 of the motion editor: After Effects lessons (lessons.js) in
// the 학습 panel, like the video editor's (src/learn/pr-learn.js, whose .prl styles it shares).
// '연습 컴포지션 열기' builds the lesson's practice comp (one undo step); each step card says what to
// do with the AE menu path and shortcut, '보여 주기' opens the menu or points at the control, and a
// step completes by itself when the project shows it is done ('다음' otherwise). Progress stays in
// this browser (prefs). A small coach bar keeps the current step in view while the panel is hidden.
// createMotionLearn() → the panel element (el.learn = { open, setStep, practice, state } for tests).

import { h } from '../util.js';
import { toast, showMenu, loadPref, savePref } from '../ui/common.js';
import { icon } from '../ui/icons.js';
import { appMode } from '../mode.js';
import { M } from './core.js';
import { C } from './commands.js';
import { LESSONS, LESSON_GROUPS } from './lessons.js';

const isPhone = () => document.body.classList.contains('mobile');
const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
const pathText = (path) => path.join(' ▸ ');
const labels = () => M.hist.undoStack.map((e) => e.label || '');
const count = (list, re) => list.filter((x) => re.test(x)).length;

/** Lessons whose feature exists in this build. */
const available = () => LESSONS.filter((L) => !L.needs || (() => { try { return L.needs(M); } catch { return false; } })());

export function createMotionLearn() {
  const el = h('div.prl', { role: 'region', 'aria-label': '학습' });
  let cur = loadPref('motion.learn.cur', null);
  if (cur && !LESSONS.find((l) => l.id === cur.id)) cur = null;
  const prog = loadPref('motion.learn.prog', {});
  let base = null;
  const lesson = () => (cur ? LESSONS.find((l) => l.id === cur.id) : null);

  // ---------------------------------------------------------------- state checks
  const toasts = [];
  const toolsSeen = new Set();
  M.on('tool', (id) => toolsSeen.add(id));
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) if (n.classList?.contains('toast')) toasts.push(n.textContent || '');
    if (toasts.length > 30) toasts.splice(0, toasts.length - 30);
  }).observe(document.body, { childList: true });
  const comps = () => Object.values(M.project.items).filter((x) => x.type === 'comp').length;
  const snapshot = () => {
    toasts.length = 0;
    toolsSeen.clear();
    const c = M.comp();
    return { compId: M.ui.compId, comps: comps(), ids: c ? c.layers.map((l) => l.id) : [], labels: labels(), markers: c?.markers?.length || 0, wa: c ? [c.workArea.start, c.workArea.end] : [0, 0] };
  };
  const ctx = () => {
    const c = M.comp();
    return {
      M, comp: c, base, sel: M.selectedLayers(), playing: !!M.ui.playing, tool: M.ui.tool, comps,
      layers: (type) => (c ? c.layers.filter((l) => l.type === type) : []),
      layer: (name) => c?.layers.find((l) => l.name === name) || null,
      keys: (l, path) => (l ? path.split('.').reduce((o, s) => o?.[s], l.props)?.keys || [] : []),
      reveal: (l) => (l ? M.ui.reveal[l.id] || [] : []),
      expanded: (l) => !!l && M.ui.expanded.has(l.id),
      usedTool: (id) => M.ui.tool === id || toolsSeen.has(id),
      did: (re) => count(labels(), re) > count(base.labels, re),
      modal: (re) => [...document.querySelectorAll('.modal')].some((m) => visible(m) && re.test(m.querySelector('.modal-title, h2, header, .title')?.textContent || m.getAttribute('aria-label') || '')),
      toast: (re) => toasts.some((x) => re.test(x)),
    };
  };

  // ---------------------------------------------------------------- progress
  const save = () => {
    savePref('motion.learn.cur', cur);
    savePref('motion.learn.prog', prog);
  };
  const setStep = (i) => {
    const L = lesson();
    if (!L) return;
    cur = { id: L.id, step: Math.max(0, Math.min(L.steps.length, i)) };
    prog[L.id] = Math.max(prog[L.id] || 0, cur.step);
    base = snapshot();
    save();
    render();
  };
  const open = (id) => {
    cur = { id, step: 0 };
    base = snapshot();
    save();
    render();
  };
  const close = () => {
    cur = null;
    save();
    clearPointer();
    render();
  };
  const advance = (auto) => {
    const L = lesson();
    if (!L || cur.step >= L.steps.length) return;
    const was = cur.step;
    setStep(cur.step + 1);
    if (auto) {
      el.querySelector(`.prl-step[data-i="${was}"]`)?.classList.add('flash');
      if (cur.step >= L.steps.length) toast(`'${L.title}' 실습을 마쳤습니다`);
    }
    clearPointer();
  };

  /** The lesson's practice comp (all of it one undo step). */
  function practice(id) {
    const L = LESSONS.find((l) => l.id === id);
    if (!L) return;
    const mark = M.hist.undoStack.length;
    const fill = M.ui.shapeFill;
    const api = {
      comp: (name) => C.newComp({ name, width: 1920, height: 1080, fps: 30, duration: 5 }),
      // a solid goes to the bottom (a background) unless bottom is false
      solid: (name, color, bottom = true) => {
        M.clearSelection();
        const l = C.newSolid({ name, color });
        if (bottom) M.edit('배경', () => { const c = M.comp(); c.layers.push(c.layers.splice(c.layers.indexOf(l), 1)[0]); });
        return l;
      },
      // a filled shape (color null + strokeWidth: an outline only)
      shape: (kind, name, center, size, color = '#e8413c', strokeWidth = 0) => {
        const s0 = { stroke: M.ui.shapeStroke, width: M.ui.shapeStrokeWidth };
        M.ui.shapeFill = color;
        M.ui.shapeStrokeWidth = strokeWidth;
        if (strokeWidth) M.ui.shapeStroke = '#ffffff';
        M.clearSelection();
        const l = C.newShape({ kind, center, size });
        M.ui.shapeFill = fill;
        M.ui.shapeStroke = s0.stroke;
        M.ui.shapeStrokeWidth = s0.width;
        if (l) C.renameLayer(l.id, name);
        return l;
      },
      text: (text, position) => C.newText({ text, position }),
      time: (t) => M.setTime(t),
    };
    try {
      if (L.setup) L.setup(api);
      else if (!M.comp()) api.comp(`연습: ${L.title}`);
    } finally {
      M.ui.shapeFill = fill;
    }
    // one undo step for the whole setup
    const st = M.hist.undoStack;
    if (st.length > mark + 1) st.splice(mark, st.length - mark, { label: `연습 컴포지션 열기: ${L.title}`, json: st[mark].json });
    M.emit('history');
    M.clearSelection();
    M.viewer?.api.fit();
    cur = { id, step: 0 };
    base = snapshot();
    save();
    render();
    toast(`'${M.comp()?.name}' 컴포지션을 열었습니다`);
  }

  // the step completes by itself when the project state matches
  let timer = null;
  const tick = () => {
    if (document.hidden || !appMode.isMotion()) return syncCoach();
    const L = lesson();
    if (!L || cur.step >= L.steps.length) return syncCoach();
    const st = L.steps[cur.step];
    if (!base) base = snapshot();
    let ok = false;
    try {
      ok = !!st.done?.(ctx());
    } catch { /* a check that needs a comp or a layer */ }
    if (ok) advance(true);
    syncCoach();
  };
  const run = () => {
    clearInterval(timer);
    timer = setInterval(tick, 500);
  };

  // ---------------------------------------------------------------- pointing at the real UI
  let pointer = null;
  function clearPointer() {
    if (!pointer) return;
    cancelAnimationFrame(pointer.raf);
    clearTimeout(pointer.timer);
    pointer.ring.remove();
    pointer.tip.remove();
    document.removeEventListener('pointerdown', pointer.off, true);
    pointer = null;
  }
  function pointAt(target, text) {
    clearPointer();
    if (!target) return toast(text);
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    const ring = h('div.prl-ring');
    const tip = h('div.prl-tip', { role: 'status' }, h('span', text));
    document.body.append(ring, tip);
    const place = () => {
      if (!target.isConnected) return clearPointer();
      const r = target.getBoundingClientRect();
      Object.assign(ring.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
      const tw = tip.offsetWidth;
      const th = tip.offsetHeight;
      let x = r.right + 12;
      let y = r.top;
      if (x + tw > innerWidth - 8) {
        x = Math.max(8, Math.min(innerWidth - tw - 8, r.left));
        y = r.bottom + 10;
        if (y + th > innerHeight - 8) y = Math.max(8, r.top - th - 10);
      }
      Object.assign(tip.style, { left: `${x}px`, top: `${Math.max(8, Math.min(innerHeight - th - 8, y))}px` });
      if (pointer) pointer.raf = requestAnimationFrame(place);
    };
    const off = (e) => {
      if (!tip.contains(e.target)) setTimeout(clearPointer, 0);
    };
    pointer = { ring, tip, off, raf: 0, timer: setTimeout(clearPointer, 9000) };
    place();
    document.addEventListener('pointerdown', off, true);
  }

  const find = (sel, text) => [...document.querySelectorAll(sel)].filter(visible)
    .find((x) => !text || x.textContent.trim().includes(text)) || null;

  /** Opens the real menu and points at the item (a pop-up menu on phones, where the bar is hidden). */
  async function showMenuPath(path) {
    const [name, ...rest] = path;
    const menus = M.menus || {};
    if (!menus[name]) return toast(pathText(path));
    const btn = [...document.querySelectorAll('.menu-btn')].find((b) => b.dataset.menu === name);
    if (visible(btn) && btn.open) btn.open();
    else showMenu(menus[name], 8, 56);
    await frame();
    let row = null;
    for (let i = 0; i < rest.length; i++) {
      const all = document.querySelectorAll('.menu');
      const menu = all[all.length - 1];
      const hit = [...(menu?.querySelectorAll(':scope > .item') || [])].find((r) => r.querySelector('.label')?.textContent.startsWith(rest[i])) || null;
      if (!hit) break;
      row = hit;
      if (i < rest.length - 1) {
        // a greyed-out submenu does not open: point at it
        if (row.classList.contains('disabled')) break;
        if (row.open) row.open(false);
        else row.dispatchEvent(new PointerEvent('pointerenter'));
        await frame();
        await frame();
      }
    }
    const off = row?.classList.contains('disabled') ? ' (지금은 흐리게 보입니다: 먼저 레이어나 키프레임을 선택하세요)' : '';
    pointAt(row || btn, `${pathText(path)}${off}`);
  }

  async function show(st) {
    if (isPhone()) M.phone?.closeSheet();
    await frame();
    const sh = (isPhone() && st.show?.phone) || st.show;
    if (sh?.sel) {
      const target = find(sh.sel, sh.text);
      if (target) return pointAt(target, st.key ? `${st.t} (${st.key})` : st.t);
    }
    if (st.path) return showMenuPath(st.path);
    toast(st.key ? `${st.t}: ${st.key}` : st.t);
  }

  // ---------------------------------------------------------------- the coach (while the panel is out of sight)
  const coachText = h('span');
  const coach = h('div.prl-coach.mo-coach', { hidden: true, role: 'status' },
    icon('book', 16), coachText,
    h('button.small', { onclick: () => { const L = lesson(); if (L?.steps[cur.step]) show(L.steps[cur.step]); } }, '보여 주기'),
    h('button.small', { onclick: () => advance(false) }, '다음'),
    h('button.small', { title: '학습 패널 열기', 'aria-label': '학습 패널 열기', onclick: () => M.showPanel('learn') }, icon('chevRight', 14)),
    h('button.small', { title: '실습 그만하기', 'aria-label': '실습 그만하기', onclick: close }, icon('close', 14)));
  document.body.append(coach);
  function syncCoach() {
    const L = lesson();
    const on = !!L && cur.step < L.steps.length && appMode.isMotion() && !visible(el) && !document.querySelector('.modal-backdrop, .m-menu-backdrop');
    coach.hidden = !on;
    if (!on) return;
    coachText.textContent = `${cur.step + 1}/${L.steps.length} · ${L.steps[cur.step].t}`;
    if (isPhone()) Object.assign(coach.style, { left: '50%', top: '' });
    else {
      const r = M.timeline?.querySelector('.mo-tl-tabs')?.getBoundingClientRect();
      Object.assign(coach.style, r?.width ? { top: `${Math.round(r.top - 2)}px`, left: `${Math.round(r.left + r.width * 0.6)}px` } : { top: '60px', left: '50%' });
    }
  }

  // ---------------------------------------------------------------- the panel
  const listView = () => {
    const out = [
      h('div.prl-head', icon('book', 16), h('b', '학습')),
      h('div.prl-dim', '애프터 이펙트 강의처럼 같은 메뉴, 도구, 단축키로 따라 하는 실습입니다. 맞게 하면 저절로 다음 단계로 넘어갑니다.'),
      h('div.prl-card', h('b', '강의 예제 파일로 연습'), h('div.prl-dim', '강의 예제 파일(사진, 영상, 음악)은 파일 ▸ 가져오기 ▸ 파일(Ctrl+I)로 가져오고, 아래 실습의 단계를 그대로 따라 하세요. 연습 컴포지션은 단추 하나로 만들어집니다.')),
    ];
    const list = available();
    for (const g of LESSON_GROUPS) {
      const ls = list.filter((x) => x.group === g);
      if (!ls.length) continue;
      out.push(h('div.prl-group', g));
      for (const L of ls) {
        const n = prog[L.id] || 0;
        const done = n >= L.steps.length;
        out.push(h('button.prl-item', { onclick: () => open(L.id), title: L.intro },
          h('span', L.title),
          done ? h('span.ok', { 'aria-label': '마침' }, icon('check', 14)) : h('span.prl-faint', n ? `${n}/${L.steps.length}` : `${L.steps.length}단계 · ${L.min}분`)));
      }
    }
    return out;
  };

  const stepView = (st, i) => {
    const state = i < cur.step ? 'done' : i === cur.step ? 'cur' : '';
    const card = h(`div.prl-step${state ? `.${state}` : ''}`, { 'data-i': i });
    card.append(h('button.prl-st', { onclick: () => setStep(i), title: '이 단계로 가기' },
      h('span.prl-num', state === 'done' ? icon('check', 12) : String(i + 1)), h('b', st.t)));
    if (state !== 'cur') return card;
    card.append(h('div', st.d));
    if (st.why) card.append(h('div.prl-why', `왜? ${st.why}`));
    if (st.path || st.key) card.append(h('div.prl-path', st.path ? h('span.prl-chip', pathText(st.path)) : null, st.key ? h('span.prl-chip.prl-key', st.key) : null));
    card.append(h('div.prl-row',
      st.show || st.path ? h('button.small.primary', { onclick: () => show(st) }, '보여 주기') : null,
      h('button.small', { onclick: () => advance(false) }, st.done ? '건너뛰기' : '다음'),
      i > 0 ? h('button.small', { onclick: () => setStep(i - 1) }, '이전') : null));
    if (st.done) card.append(h('div.prl-auto', icon('sparkle', 12), '맞게 하면 저절로 넘어갑니다'));
    return card;
  };

  const lessonView = (L) => {
    const n = Math.min(cur.step, L.steps.length);
    const list = available();
    const next = list[list.indexOf(L) + 1];
    const out = [
      h('div.prl-head',
        h('button.small', { title: '실습 목록', 'aria-label': '실습 목록', onclick: close }, icon('chevLeft', 14)),
        h('b', L.title), h('span.prl-faint', `${L.group} · ${L.min}분`)),
      h('div.prl-dim', L.intro),
      L.setup ? h('div.prl-row', h('button.small.primary', { onclick: () => practice(L.id) }, icon('comp', 13), ' 연습 컴포지션 열기')) : null,
      h('div.prl-faint', L.setup ? '연습용 컴포지션을 새로 만들어 엽니다 (실행 취소 한 번으로 되돌릴 수 있습니다). 강의 예제 파일로 따라 해도 됩니다.' : '지금 열린 컴포지션으로 따라 하세요.'),
      h('div.prl-bar', { 'aria-hidden': 'true' }, h('i', { style: { width: `${(n / L.steps.length) * 100}%` } })),
      ...L.steps.map((st, i) => stepView(st, i)),
    ];
    if (n >= L.steps.length) {
      out.push(h('div.prl-card.prl-done-card',
        h('span.ok', icon('check', 22)), h('b', '잘했습니다! 실습을 마쳤습니다.'),
        h('div.prl-dim', '같은 방법을 강의 예제 파일이나 내 작업에도 해 보세요.'),
        h('div.prl-row',
          h('button.small', { onclick: () => setStep(0) }, '처음부터 다시'),
          next ? h('button.small.primary', { onclick: () => open(next.id) }, `다음: ${next.title}`) : null)));
    }
    return out;
  };

  function render() {
    const L = lesson();
    el.replaceChildren(...(L ? lessonView(L) : listView()).filter(Boolean));
    if (L) {
      const c = el.querySelector('.prl-step.cur');
      if (c) requestAnimationFrame(() => c.scrollIntoView({ block: 'nearest' }));
      run();
    } else clearInterval(timer);
    syncCoach();
  }

  appMode.on?.(() => syncCoach());
  window.addEventListener('resize', () => syncCoach());
  render();
  el.learn = { open, setStep, practice, show, state: () => ({ cur }) };
  return el;
}

/** 창 ▸ 학습 and 도움말 ▸ 실습 튜토리얼 (학습 패널). */
export function installLearnMenus() {
  M.extendMenu('창', (items) => {
    const at = items.findIndex((it) => it === '-');
    const add = { label: '학습', action: () => M.showPanel('learn') };
    return at < 0 ? [...items, add] : [...items.slice(0, at), add, ...items.slice(at)];
  });
  M.extendMenu('도움말', (items) => {
    const at = items.findIndex((it) => typeof it?.label === 'string' && it.label.startsWith('시작 가이드'));
    const add = { label: '실습 튜토리얼 (학습 패널)', action: () => M.showPanel('learn') };
    return at < 0 ? [...items, add] : [...items.slice(0, at + 1), add, ...items.slice(at + 1)];
  });
}
