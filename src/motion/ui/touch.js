// Touch screens and the phone layout of the motion editor.
//   Composition panel: two fingers pinch to zoom and move to pan (what the first finger began, such
//   as moving a layer, is undone).
//   Timeline: two fingers pinch the time scale and move it sideways; one finger on an empty part of
//   the graph moves the time indicator (sideways) or scrolls the layers (up and down); a long press on
//   a layer opens its menu. Drags elsewhere only follow their own finger.
//   Phone (body.mobile): play controls under the picture, a narrow / wide layer column, the 속성
//   sheet (the selected layer's properties: values, stopwatches, keyframe buttons) and the bottom
//   bar's 레이어 / 속성 / 키프레임 / F9 / 마커 buttons.
// installTouch(M, { viewer, timeline, ed }).

import { h, clamp } from '../../util.js';
import { showMenu, toast, loadPref, savePref } from '../../ui/common.js';
import { icon } from '../../ui/icons.js';
import { mobileApi } from '../../ui/mobile.js';
import { propTree, getProp, isAnimated } from '../props.js';
import { descendants, layerNo } from '../model.js';
import { C } from '../commands.js';
import * as K from '../keys.js';
import { valueEditor } from './values.js';
import { keyframeMenu } from './keymenu.js';

const isPhone = () => document.body.classList.contains('mobile');
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * Two-finger gestures on an element whose one-finger drags listen on the window: the second finger
 * cancels the first finger's drag (and undoes what it changed), then onPinch(scale, dx, dy, at)
 * runs on every move. onOne(e) may take a lone finger (returns a handler { move(e), up(e) }).
 */
function twoFingers(M, el, { onPinch, onOne = null, onEnd = null }) {
  const touches = new Map();
  let pinch = null;
  let one = null;
  let snap = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 1) {
      snap = { json: M.json(), undo: M.hist.undoStack.length, id: e.pointerId };
      one = onOne?.(e) || null;
      if (one) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
      return;
    }
    e.stopImmediatePropagation();
    e.preventDefault();
    if (touches.size > 2 || pinch) return;
    one = null;
    // end the first finger's drag (its listeners are on the window) and take back what it did
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: snap.id, pointerType: 'touch', isPrimary: true }));
    if (M.hist.undoStack.length > snap.undo) {
      M.undo();
      M.hist.redoStack.pop();
      M.emit('history');
    } else if (M.json() !== snap.json) {
      M.setJson(snap.json);
      M.changed('cancel');
    }
    const [a, b] = [...touches.values()];
    pinch = { d: dist(a, b) || 1, m: mid(a, b) };
  }, true);
  const move = (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (one) {
      e.stopImmediatePropagation();
      one.move(e);
      return;
    }
    if (!pinch) return;
    e.stopImmediatePropagation();
    if (touches.size < 2) return;
    const [a, b] = [...touches.values()];
    const d = dist(a, b) || 1;
    const m = mid(a, b);
    onPinch(d / pinch.d, m.x - pinch.m.x, m.y - pinch.m.y, pinch.m);
    pinch = { d, m };
  };
  const up = (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.delete(e.pointerId);
    if (one) {
      e.stopImmediatePropagation();
      one.up(e);
      one = null;
      return;
    }
    if (!pinch) return;
    e.stopImmediatePropagation();
    if (!touches.size) {
      pinch = null;
      onEnd?.();
    }
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', (e) => { if (e.isTrusted) up(e); }, true);
}

// ---------------------------------------------------------------- the 속성 sheet

function createPropSheet(M) {
  const body = h('div.mo-props');
  const el = h('section.mo-group.mo-psheet', h('div.mo-gbodies', h('div.mo-gbody', body)));
  let sig = '';
  let editors = [];
  const keyBtns = [];

  const row = (layer, node, depth) => {
    const path = node.path;
    const prop = getProp(layer, path);
    const anim = isAnimated(prop);
    const ed = valueEditor(layer, path, node.def);
    editors.push(ed);
    const watch = h(`button.mo-watch${anim ? '.on' : ''}`, { 'aria-label': '스톱워치', title: '스톱워치 (켜면 지금 시간에 키프레임이 생깁니다)',
      onclick: () => { if (!layer.locked) M.edit(anim ? '스톱워치 끄기' : '스톱워치 켜기', () => K.toggleStopwatch(layer, path)); } }, icon('stopwatch', 18));
    const go = (dir) => {
      const now = M.time();
      const eps = 0.5 / M.fps();
      const times = (getProp(layer, path)?.keys || []).map((k) => layer.startTime + k.t * (layer.stretch || 1));
      const t = dir < 0 ? [...times].reverse().find((x) => x < now - eps) : times.find((x) => x > now + eps);
      if (t != null) M.setTime(t);
    };
    const add = h('button.mo-pkey', { 'aria-label': '키프레임 추가/제거', title: '지금 시간에 키프레임 추가 또는 제거', onclick: () => { if (!layer.locked) M.edit('키프레임 추가/제거', () => K.toggleKeyNow(layer, path)); } }, icon('diamond', 16));
    keyBtns.push({ btn: add, layer, path });
    return h('div.mo-prow2', { style: { paddingLeft: `${8 + depth * 12}px` } },
      watch, h('span.mo-pname2', node.name), ed.el,
      h('span.mo-pnav', anim ? h('button', { 'aria-label': '이전 키프레임', onclick: () => go(-1) }, icon('kfPrev', 16)) : null, add,
        anim ? h('button', { 'aria-label': '다음 키프레임', onclick: () => go(1) }, icon('kfNext', 16)) : null));
  };

  const paint = () => {
    const l = M.selectedLayers()[0];
    const nodes = l ? propTree(l) : [];
    const flat = [];
    const walk = (list) => list.forEach((n) => { flat.push(`${n.path}:${n.kind === 'prop' ? (isAnimated(getProp(l, n.path)) ? 'a' : 's') : 'g'}`); if (n.children) walk(n.children); });
    walk(nodes);
    const s = `${l?.id}|${M.ui.compId}|${flat.join(',')}`;
    if (s === sig) {
      for (const e of editors) e.update();
      for (const k of keyBtns) k.btn.classList.toggle('on', !!K.keyAt(getProp(k.layer, k.path), K.nowFor(k.layer)));
      return;
    }
    sig = s;
    editors = [];
    keyBtns.length = 0;
    if (!l) {
      body.replaceChildren(h('p.mo-empty', '레이어를 고르면 그 레이어의 속성(위치, 비율, 회전, 불투명도…)이 여기 나옵니다. 타임라인이나 화면에서 레이어를 누르세요.'));
      return;
    }
    const out = [h('div.mo-fxc-head', `${l.name}`)];
    const rec = (list, depth) => {
      for (const n of list) {
        if (n.kind === 'prop') out.push(row(l, n, depth));
        else {
          out.push(h('div.mo-pgroup', { style: { paddingLeft: `${8 + depth * 12}px` } }, n.name));
          rec(n.children || [], depth + 1);
        }
      }
    };
    rec(nodes, 0);
    out.push(h('div.mo-pactions',
      h('button.small', { onclick: () => M.edit('천천히 들어오고 나가기', () => K.easeKeys(K.resolveKeys(), 'both')) }, icon('ease', 14), ' 이징 (F9)'),
      h('button.small', { onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); showMenu(keyframeMenu(), r.left, r.top); } }, '키프레임 메뉴'),
      h('button.small', { onclick: () => M.deleteSelection() }, icon('trash', 14), ' 선택 삭제')),
      h('p.mo-hint', '파란 숫자를 옆으로 끌면 값이 바뀌고, 누르면 직접 입력합니다. 스톱워치를 켠 속성은 값을 바꿀 때마다 지금 시간에 키프레임이 생깁니다.'));
    body.replaceChildren(...out);
    paint();
  };
  let raf = 0;
  const later = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (el.classList.contains('mo-sheet')) paint();
    });
  };
  for (const ev of ['selection', 'change', 'time', 'comp', 'expand']) M.on(ev, later);
  return { el, has: (id) => id === 'props', show: () => { sig = ''; paint(); }, entries: [{ id: 'props', title: '속성' }] };
}

// ---------------------------------------------------------------- install

export function installTouch(M, { viewer, timeline, ed }) {
  // ---- composition: pinch and pan
  const stage = viewer.querySelector('.mo-stage');
  twoFingers(M, stage, {
    onPinch: (k, dx, dy, at) => {
      const r = stage.getBoundingClientRect();
      viewer.api.zoomAt(clamp(viewer.api.zoom * k, 0.01, 16), at.x - r.left, at.y - r.top);
      viewer.api.panBy(dx, dy);
    },
  });

  // ---- timeline: pinch the time scale; one finger on the empty graph scrubs or scrolls
  const tbody = timeline.querySelector('.mo-tl-body');
  const rows = timeline.querySelector('.mo-rows');
  const rulerLeft = () => timeline.querySelector('.mo-ruler-box').getBoundingClientRect().left;
  const tapi = () => timeline.api;
  twoFingers(M, tbody, {
    onPinch: (k, dx, dy, at) => {
      const v = tapi().view();
      const span = v.end - v.start;
      const x = at.x - rulerLeft();
      const tAt = v.start + (x / v.width) * span;
      const ns = span / k;
      const start = tAt - (x / v.width) * ns - (dx / v.width) * ns;
      tapi().setView(start, start + ns);
      rows.scrollTop -= dy;
    },
    onOne: (e) => {
      if (!e.target.closest('.mo-row-r') || e.target.closest('.mo-bar, .mo-key, .mo-mk, button')) return null;
      M.stop?.();
      const x0 = e.clientX;
      const y0 = e.clientY;
      const top0 = rows.scrollTop;
      let mode = null;
      const timeAt = (ev) => tapi().xt(clamp(ev.clientX - rulerLeft(), 0, tapi().view().width));
      return {
        move(ev) {
          if (!mode && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) mode = Math.abs(ev.clientX - x0) >= Math.abs(ev.clientY - y0) ? 'time' : 'scroll';
          if (mode === 'time') M.setTime(timeAt(ev));
          else if (mode === 'scroll') rows.scrollTop = top0 - (ev.clientY - y0);
        },
        up(ev) {
          if (mode || ev.type !== 'pointerup') return;
          // a tap: the time indicator goes there and the keyframe selection is cleared
          M.ui.sel.keys.clear();
          M.emit('selection');
          M.setTime(timeAt(ev));
        },
      };
    },
  });

  // long press on a layer: its menu (as on a computer's right click)
  let press = null;
  tbody.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    const r = e.target.closest('.mo-row.layer');
    clearTimeout(press?.timer);
    if (!r || e.target.closest('button, select, input, .mo-key, .mo-mk')) {
      press = null;
      return;
    }
    const x0 = e.clientX;
    const y0 = e.clientY;
    const json = M.json();
    press = { x0, y0, timer: setTimeout(() => {
      if (!press || M.json() !== json) return;
      press = null;
      if (!M.ui.sel.layers.includes(r.dataset.layer)) M.selectLayers([r.dataset.layer]);
      navigator.vibrate?.(15);
      menu(M.layerContextMenu(), '레이어', x0, y0);
    }, 550) };
  });
  window.addEventListener('pointermove', (e) => {
    if (press && Math.hypot(e.clientX - press.x0, e.clientY - press.y0) > 10) {
      clearTimeout(press.timer);
      press = null;
    }
  }, true);
  window.addEventListener('pointerup', () => { clearTimeout(press?.timer); press = null; }, true);

  /** A menu: a list sheet on phones (big rows), else the pop-up menu. */
  function menu(items, title, x, y) {
    if (isPhone() && mobileApi.listSheet) mobileApi.listSheet(title, items);
    else showMenu(items, x, y);
  }

  // ---- phone: play controls under the picture
  const vbar = viewer.querySelector('.mo-vbar');
  const playBtn = vbar.querySelector('.mo-vbtn[aria-label="재생"]');
  const kfBtn = (ic, label, fn) => h('button.mo-vbtn.mo-ponly', { 'aria-label': label, title: label, onclick: fn }, icon(ic, 18));
  const step = (n) => () => M.setTime(M.time() + n / M.fps());
  const goNext = (dir) => {
    const t = M.markers?.neighbour(dir) ?? K.neighbourKeyTime(dir);
    if (t != null) M.setTime(t);
  };
  const before = [
    kfBtn('goStart', '처음으로 (Home)', () => M.setTime(0)),
    kfBtn('kfPrev', '이전 키프레임·마커 (J)', () => goNext(-1)),
    kfBtn('stepBack', '이전 프레임 (Page Up)', step(-1)),
  ];
  const after = [
    kfBtn('stepForward', '다음 프레임 (Page Down)', step(1)),
    kfBtn('kfNext', '다음 키프레임·마커 (K)', () => goNext(1)),
  ];
  if (playBtn) {
    playBtn.before(...before);
    playBtn.after(...after);
  }

  // ---- phone: narrow / wide layer column (the property values show in the wide one)
  const colBtn = h('button.mo-sw-master.mo-colbtn', { 'aria-label': '레이어 열 넓히기', title: '레이어 열 넓히기 / 좁히기 (넓으면 속성 값이 보입니다)' }, icon('dblChevR', 15));
  const setWide = (on) => {
    timeline.classList.toggle('mo-wide', on);
    colBtn.replaceChildren(icon(on ? 'dblChevL' : 'dblChevR', 15));
    colBtn.setAttribute('aria-label', on ? '레이어 열 좁히기' : '레이어 열 넓히기');
    savePref('motion.phoneWide', on);
    window.dispatchEvent(new Event('resize'));
  };
  colBtn.addEventListener('click', () => setWide(!timeline.classList.contains('mo-wide')));
  timeline.querySelector('.mo-tl-time')?.append(colBtn);
  setWide(!!loadPref('motion.phoneWide', false));

  // ---- the work area without B / N keys (phones): 컴포지션 menu
  M.extendMenu('컴포지션', (items) => {
    const c = M.comp();
    const at = items.findIndex((it) => it?.label === '컴포지션을 작업 영역으로 자르기');
    const add = [
      { label: '작업 영역 시작을 현재 시간으로', key: 'B', disabled: !c, action: () => C.setWorkArea(M.time(), null) },
      { label: '작업 영역 끝을 현재 시간으로', key: 'N', disabled: !c, action: () => C.setWorkArea(null, M.time() + 1 / M.fps()) },
    ];
    return at < 0 ? [...items, ...add] : [...items.slice(0, at), ...add, ...items.slice(at)];
  });

  // ---- 상위 및 링크 in the layer menu (the column is hidden on phones; handy on a computer too)
  const layerMenu = M.layerContextMenu;
  M.layerContextMenu = () => {
    const items = layerMenu();
    const c = M.comp();
    const l = M.selectedLayers()[0];
    if (!c || !l) return items;
    const sel = M.selectedLayers();
    const bad = new Set(sel.flatMap((x) => [x.id, ...descendants(c, x.id)]));
    const set = (id) => { for (const x of sel) C.setParent(x, id); };
    return [...items, '-', { label: '상위 및 링크', submenu: [
      { label: '없음', checked: !l.parent, action: () => set(null) },
      ...c.layers.filter((x) => !bad.has(x.id)).map((x) => ({ label: `${layerNo(c, x)}. ${x.name}`, checked: l.parent === x.id, action: () => set(x.id) })),
    ] }];
  };

  // ---- phone: the 속성 sheet and the bottom bar's editing buttons
  const props = createPropSheet(M);
  ed.append(props.el);
  M.phone?.addSheet(props);
  const P = M.phone;
  if (P?.nav) {
    const tb = P.button;
    const keyMenu = (b) => {
      if (!M.selectedLayers().length) {
        toast('먼저 타임라인이나 화면에서 레이어를 누르세요');
        return;
      }
      const r = b.getBoundingClientRect();
      menu([
        ...[['transform.position', '위치', 'P'], ['transform.scale', '비율', 'S'], ['transform.rotation', '회전', 'R'], ['transform.opacity', '불투명도', 'T'], ['transform.anchor', '앵커 포인트', 'A']]
          .map(([p, l, k]) => ({ label: `${l} 키프레임 추가`, key: `Alt+Shift+${k}`, action: () => M.addKeys(p) })),
        '-',
        { label: '애니메이션된 속성만 보기', key: 'U', action: () => M.reveal(null, { animatedOnly: true }) },
        { label: '선택한 레이어의 모든 키프레임 선택', key: 'Ctrl+Alt+A', action: () => M.selectAllKeys() },
        { label: '선택한 키프레임', submenu: keyframeMenu },
      ], '키프레임 추가', r.left, r.top - 8);
    };
    const btns = [
      tb('newLayer', '레이어', (b) => {
        if (!M.selectedLayers().length) {
          toast('먼저 타임라인이나 화면에서 레이어를 누르세요');
          return;
        }
        const r = b.getBoundingClientRect();
        menu(M.layerContextMenu(), '레이어', r.left, r.top - 8);
      }),
      tb('sliders', '속성', () => P.openPanel('props')),
      tb('diamond', '키프레임 +', keyMenu),
      tb('ease', '이징 F9', () => {
        const keys = K.resolveKeys();
        if (!keys.length) {
          toast('타임라인에서 키프레임(◆)을 눌러 고른 뒤 누르세요. 속성 이름을 누르면 그 속성의 키프레임이 모두 골라집니다.');
          return;
        }
        M.edit('천천히 들어오고 나가기', () => K.easeKeys(keys, 'both'));
        toast(`키프레임 ${keys.length}개를 천천히 들어오고 나가기로 바꿨습니다`);
      }),
      tb('marker', '마커', () => M.markers?.add()),
    ];
    // after 레이어 추가: 레이어, 속성, 키프레임 +, 이징 F9, 마커, then 프로젝트, 효과 컨트롤…
    P.nav.firstElementChild.after(...btns);
    P.nav.append(tb('more', '메뉴', () => document.querySelector('.m-top button[aria-label="메뉴"]')?.click()));
  }
}
