// Phone layout of the motion editor (body.mobile): the composition on top, its play controls, the
// timeline below and a bottom bar that opens the other panels as sheets. The panels are the same
// as on a computer; this module adds the bar and the sheet handling, styles/motion.css moves things.
// installPhone(M, parts) sets M.phone = { openPanel(id), closeSheet() }.

import { h } from '../../util.js';
import { showMenu } from '../../ui/common.js';
import { icon } from '../../ui/icons.js';
import { C } from '../commands.js';

export function installPhone(M, { left, rightTop, rightBottom, ed }) {
  const phone = () => document.body.classList.contains('mobile');
  let open = null;
  const sheetGroups = [left, rightTop, rightBottom];
  const head = h('div.mo-sheet-head', h('span.mo-sheet-name'), h('button.mo-x', { 'aria-label': '닫기', onclick: () => closeSheet() }, icon('close', 18)));

  function openPanel(id) {
    if (!phone()) return;
    const g = sheetGroups.find((x) => x.has(id));
    if (!g) return;
    if (open && open !== g) open.el.classList.remove('mo-sheet');
    open = g;
    g.show(id);
    g.el.classList.add('mo-sheet');
    g.el.prepend(head);
    head.querySelector('.mo-sheet-name').textContent = g.entries.find((e) => e.id === id)?.title || '';
    ed.classList.add('mo-sheet-open');
    window.dispatchEvent(new Event('resize'));
  }
  function closeSheet() {
    if (open) open.el.classList.remove('mo-sheet');
    open = null;
    head.remove();
    ed.classList.remove('mo-sheet-open');
    window.dispatchEvent(new Event('resize'));
  }

  const addMenu = (b) => {
    const r = b.getBoundingClientRect();
    showMenu([
      { label: '새 컴포지션…', action: () => M.dialogs.newComp() },
      { label: '사진·영상·음악 가져오기…', action: () => M.cmd.importDialog() },
      '-',
      { label: '텍스트', action: () => C.newText() },
      { label: '단색…', action: () => M.dialogs.solid() },
      { label: '사각형 모양', action: () => C.newShape({ kind: 'rect', center: M.comp() ? [M.comp().width / 2, M.comp().height / 2] : null }) },
      { label: '원 모양', action: () => C.newShape({ kind: 'ellipse', center: M.comp() ? [M.comp().width / 2, M.comp().height / 2] : null }) },
      { label: '널 개체', action: () => C.newNull() },
      { label: '조정 레이어', action: () => C.newAdjustment() },
    ], r.left, r.top - 8);
  };
  const tb = (ic, label, fn) => h('button.mo-mtool', { 'aria-label': label, onclick: (e) => fn(e.currentTarget) }, icon(ic, 20), h('span', label));
  const playBtn = tb('play', '재생', () => M.togglePlay());
  const nav = h('nav.mo-mnav', { 'aria-label': '모션 도구' },
    tb('plus', '추가', addMenu),
    tb('folder', '프로젝트', () => openPanel('project')),
    tb('sliders', '효과 컨트롤', () => openPanel('effectControls')),
    tb('text', '문자', () => openPanel('character')),
    tb('sparkle', '효과', () => openPanel('effects')),
    tb('key', 'F9 부드럽게', () => M.menus['애니메이션']().find((x) => x.label === '키프레임 도우미')?.submenu?.[0]?.action()),
    tb('undo', '실행 취소', () => M.undo()),
    playBtn);
  ed.append(nav);
  M.on('play', (on) => playBtn.replaceChildren(icon(on ? 'stop' : 'play', 20), h('span', on ? '정지' : '재생')));
  window.matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 540px)').addEventListener('change', () => { if (!phone()) closeSheet(); });
  M.phone = { openPanel, closeSheet };
}
