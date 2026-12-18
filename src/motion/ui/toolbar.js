// The 도구 bar along the top (After Effects' tools panel), with the shape tools' 칠 / 선 options.
// TOOLS can be extended by later modules (pen, puppet…): push [id, icon, label, key].

import { h } from '../../util.js';
import { icon } from '../../ui/icons.js';
import { M } from '../core.js';
import { mod } from './keynames.js';

export const TOOLS = [
  ['select', 'select', '선택 도구', 'V'],
  ['hand', 'hand', '손 도구', 'H'],
  ['zoom', 'zoom', '확대/축소 도구', 'Z'],
  ['rotate', 'aeRotate', '회전 도구', 'W'],
  ['anchor', 'panBehind', '앵커 포인트 도구 (뒤로 팬)', 'Y'],
  ['shape', 'rectShape', '사각형 / 타원 도구', 'Q'],
  ['text', 'text', '문자 도구', `${mod}T`],
];

export function createToolbar() {
  const btns = new Map();
  const tools = h('div.mo-tools', { role: 'toolbar', 'aria-label': '도구' });
  const fill = h('input', { type: 'color', value: M.ui.shapeFill, title: '칠 색상', 'aria-label': '칠 색상', oninput: () => { M.ui.shapeFill = fill.value; } });
  const useFill = h('input', { type: 'checkbox', checked: !!M.ui.shapeFill, title: '칠 사용', onchange: () => { M.ui.shapeFill = useFill.checked ? fill.value : null; } });
  const stroke = h('input', { type: 'color', value: M.ui.shapeStroke, title: '선 색상', 'aria-label': '선 색상', oninput: () => { M.ui.shapeStroke = stroke.value; } });
  const strokeW = h('input.scrubbable', { type: 'number', min: 0, max: 200, step: 1, value: M.ui.shapeStrokeWidth, title: '선 폭 (0: 선 없음)', 'aria-label': '선 폭', onchange: () => { M.ui.shapeStrokeWidth = Math.max(0, +strokeW.value || 0); } });
  strokeW.addEventListener('keydown', (e) => e.stopPropagation());
  const kind = h('select', { 'aria-label': '모양', onchange: () => { M.ui.shapeKind = kind.value; paint(); } }, h('option', { value: 'rect' }, '사각형'), h('option', { value: 'ellipse' }, '타원'));
  const shapeOpts = h('div.mo-topts', kind, h('label', useFill, ' 칠 ', fill), h('label', ' 선 ', stroke, strokeW, ' px'));
  const hint = h('span.mo-thint');
  const bar = h('div.mo-toolbar', tools, h('span.mo-tsep'), shapeOpts, hint);
  const HINTS = {
    select: '레이어를 눌러 선택, 끌어서 이동 · 모서리 핸들: 크기 (Shift: 비율 유지) · 두 번 누르기: 글자 고치기 / 프리컴포지션 열기',
    hand: '끌어서 컴포지션 화면을 옮깁니다',
    zoom: '누르면 확대, Alt+누르면 축소 · 마우스 휠로도 확대/축소',
    rotate: '선택한 레이어를 앵커 포인트를 중심으로 돌립니다 (Shift: 45°씩)',
    anchor: '앵커 포인트(⊕)를 끌어 옮깁니다. 그림은 제자리에 있습니다',
    shape: '컴포지션에서 끌어 모양을 그립니다 (Shift: 정사각형·정원). 모양 레이어를 선택해 두면 그 안에 더하고, 다른 레이어를 선택해 두면 마스크를 그립니다',
    text: '컴포지션을 눌러 새 글자를 입력합니다 · 글자를 누르면 고칩니다',
    pen: '눌러서 점 추가, 끌어서 곡선 · 첫 점을 누르면 닫힙니다 (Enter: 끝내기) · 레이어를 선택해 두면 마스크, 아니면 모양 패스 · Alt+점: 꼭짓점 변환',
  };
  function paint() {
    for (const [id, b] of btns) {
      b.classList.toggle('on', M.ui.tool === id);
      b.setAttribute('aria-pressed', String(M.ui.tool === id));
    }
    const sb = btns.get('shape');
    if (sb) sb.replaceChildren(icon(M.ui.shapeKind === 'ellipse' ? 'ellipseTool' : 'rectShape', 17));
    kind.value = M.ui.shapeKind;
    shapeOpts.hidden = M.ui.tool !== 'shape' && M.ui.tool !== 'pen';
    kind.hidden = M.ui.tool === 'pen';
    hint.textContent = HINTS[M.ui.tool] || '';
  }
  function build() {
    tools.replaceChildren();
    btns.clear();
    for (const [id, ic, label, key] of TOOLS) {
      const b = h('button.mo-tool', { title: `${label} (${key})`, 'aria-label': label, onclick: () => M.setTool(id) }, icon(ic, 17));
      btns.set(id, b);
      tools.append(b);
    }
    paint();
  }
  M.on('tool', paint);
  build();
  bar.api = { build, paint };
  return bar;
}
