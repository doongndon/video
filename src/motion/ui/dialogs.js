// Dialogs of the motion editor: 컴포지션 설정, 단색 설정, 레이어 이름, 프리컴포즈, 키프레임 보간,
// 키프레임 속도, the 시작 가이드 and the shortcut list. Installed as M.dialogs.

import { h, formatTimecode, parseTimecode } from '../../util.js';
import { openModal, formRow, toast } from '../../ui/common.js';
import { pickFiles } from '../../ui/project-panel.js';
import { M } from '../core.js';
import { C } from '../commands.js';
import { COMP_PRESETS, FPS_CHOICES, nextName } from '../model.js';
import * as K from '../keys.js';
import { isHoldType } from '../props.js';
import { mod } from './keynames.js';

const num = (value, attrs = {}) => h('input', { type: 'number', value, ...attrs });

/** 컴포지션 설정 (new: Ctrl+N, existing: Ctrl+K). */
function compDialog(comp = null) {
  const fresh = !comp;
  const base = comp || { name: nextName('컴포지션', Object.values(M.project.items).map((x) => x.name)), width: 1920, height: 1080, fps: 30, duration: 10, bgColor: '#000000' };
  const name = h('input', { type: 'text', value: base.name });
  const preset = h('select', h('option', { value: '' }, '사용자 정의'), COMP_PRESETS.map((p) => h('option', { value: p.id }, p.name)));
  const w = num(base.width, { min: 4, max: 8192, step: 1 });
  const hh = num(base.height, { min: 4, max: 8192, step: 1 });
  const lock = h('input', { type: 'checkbox', checked: true });
  const fps = h('select', FPS_CHOICES.map((f) => h('option', { value: f, selected: Math.abs(f - base.fps) < 0.001 }, `${f}`)));
  const dur = h('input', { type: 'text', value: formatTimecode(base.duration, base.fps), title: '시:분:초:프레임' });
  const bg = h('input', { type: 'color', value: base.bgColor || '#000000' });
  // 고급: motion blur shutter (After Effects' 셔터 각도 / 셔터 위상)
  const shutter = num(base.shutterAngle ?? 180, { min: 0, max: 720, step: 1 });
  const phase = num(base.shutterPhase ?? -(base.shutterAngle ?? 180) / 2, { min: -360, max: 360, step: 1 });
  const matchPreset = () => {
    const p = COMP_PRESETS.find((x) => x.width === +w.value && x.height === +hh.value && Math.abs(x.fps - +fps.value) < 0.001);
    preset.value = p ? p.id : '';
  };
  matchPreset();
  preset.addEventListener('change', () => {
    const p = COMP_PRESETS.find((x) => x.id === preset.value);
    if (!p) return;
    w.value = p.width;
    hh.value = p.height;
    fps.value = String(p.fps);
  });
  let ratio = base.width / base.height;
  w.addEventListener('input', () => { if (lock.checked) hh.value = String(Math.round(+w.value / ratio)); matchPreset(); });
  hh.addEventListener('input', () => { if (lock.checked) w.value = String(Math.round(+hh.value * ratio)); matchPreset(); });
  lock.addEventListener('change', () => { ratio = +w.value / +hh.value; });
  fps.addEventListener('change', matchPreset);
  const body = h('div.mo-form',
    formRow('컴포지션 이름', name),
    formRow('사전 설정', preset),
    formRow('너비 / 높이', w, '×', hh, h('label.mo-check', lock, ' 가로세로 비율 고정')),
    formRow('프레임 속도', fps, ' 초당 프레임'),
    formRow('지속 시간', dur, h('small', ' 시:분:초:프레임 (예: 0:00:10:00 = 10초)')),
    formRow('배경색', bg),
    formRow('셔터 각도', shutter, '° ', h('small', '모션 블러의 길이 (180° = 프레임의 절반)')),
    formRow('셔터 위상', phase, '°'));
  openModal({
    title: fresh ? '컴포지션 설정 (새 컴포지션)' : '컴포지션 설정',
    body,
    buttons: [{ label: '취소' }, { label: '확인', primary: true, action: () => {
      const f = +fps.value;
      const d = parseTimecode(dur.value, f) ?? parseFloat(dur.value);
      if (!(d > 0)) {
        toast('지속 시간을 확인하세요 (예: 0:00:05:00)');
        return false;
      }
      const s = { name: name.value.trim() || base.name, width: Math.max(4, Math.round(+w.value)), height: Math.max(4, Math.round(+hh.value)), fps: f, duration: Math.round(d * f) / f, bgColor: bg.value, shutterAngle: Math.max(0, Math.min(720, +shutter.value || 0)), shutterPhase: Math.max(-360, Math.min(360, +phase.value || 0)) };
      if (fresh) C.newComp(s);
      else C.compSettings(comp, s);
      return true;
    } }],
  });
}

/** 단색 설정 (new solid: Ctrl+Y; an existing solid item: its colour and size). */
function solidDialog(item = null) {
  const c = M.comp();
  if (!item && !c) {
    toast('먼저 컴포지션을 만드세요 (Ctrl+N)');
    return;
  }
  const name = h('input', { type: 'text', value: item?.name || '' , placeholder: '비우면 색상 이름으로 정합니다' });
  const w = num(item?.width || c.width, { min: 1, max: 8192 });
  const hh = num(item?.height || c.height, { min: 1, max: 8192 });
  const color = h('input', { type: 'color', value: item?.color || '#3a3a8c' });
  const compSize = h('button', { onclick: () => { w.value = c?.width || w.value; hh.value = c?.height || hh.value; } }, '컴포지션 크기로 만들기');
  openModal({
    title: item ? '단색 설정' : '단색 설정 (새 단색)',
    body: h('div.mo-form', formRow('이름', name), formRow('크기', w, '×', hh, c ? compSize : null), formRow('색상', color)),
    buttons: [{ label: '취소' }, { label: '확인', primary: true, action: () => {
      if (item) {
        M.edit('단색 설정', () => {
          item.name = name.value.trim() || item.name;
          item.width = Math.max(1, Math.round(+w.value));
          item.height = Math.max(1, Math.round(+hh.value));
          item.color = color.value;
        });
        M.emit('items');
      } else C.newSolid({ name: name.value.trim() || null, width: Math.round(+w.value), height: Math.round(+hh.value), color: color.value });
    } }],
  });
}

/** 레이어 설정 (Ctrl+Shift+Y): the layer's name (and a solid's colour). */
function layerSettings() {
  const l = M.selectedLayers()[0];
  if (!l) return;
  const src = M.item(l.source);
  if (src?.type === 'solid') {
    solidDialog(src);
    return;
  }
  const name = h('input', { type: 'text', value: l.name });
  openModal({ title: '레이어 설정', body: h('div.mo-form', formRow('이름', name)), buttons: [{ label: '취소' }, { label: '확인', primary: true, action: () => C.renameLayer(l.id, name.value) }] });
}

/** 프리컴포즈 (Ctrl+Shift+C). */
function precomposeDialog() {
  const ids = M.ui.sel.layers;
  if (!ids.length) {
    toast('프리컴포즈할 레이어를 선택하세요');
    return;
  }
  const name = h('input', { type: 'text', value: nextName('사전 구성', Object.values(M.project.items).map((x) => x.name)) });
  openModal({
    title: '프리컴포즈',
    body: h('div.mo-form', formRow('새 컴포지션 이름', name), h('label.mo-check', h('input', { type: 'radio', checked: true, disabled: true }), ' 모든 특성을 새 컴포지션으로 이동'),
      h('p.mo-hint', '선택한 레이어가 새 컴포지션 안으로 들어가고, 이 자리에는 그 컴포지션이 레이어 하나로 남습니다. 레이어를 두 번 누르면 안으로 들어갑니다.')),
    buttons: [{ label: '취소' }, { label: '확인', primary: true, action: () => { C.precompose(ids, { name: name.value.trim() }); } }],
  });
}

/** 키프레임 보간 (Ctrl+Alt+K). */
function interpolationDialog() {
  const list = K.resolveKeys();
  if (!list.length) {
    toast('키프레임을 먼저 선택하세요');
    return;
  }
  const temporal = h('select', [['', '현재 설정'], ['linear', '선형'], ['bezier', '베지어'], ['auto', '자동 베지어'], ['hold', '정지']].map(([v, l]) => h('option', { value: v }, l)));
  const spatial = h('select', [['', '현재 설정'], ['auto', '자동 베지어'], ['linear', '선형']].map(([v, l]) => h('option', { value: v }, l)));
  const hasSpatial = list.some((r) => r.def?.spatial);
  openModal({
    title: '키프레임 보간',
    body: h('div.mo-form', formRow('시간 보간', temporal), hasSpatial ? formRow('공간 보간', spatial) : null,
      h('p.mo-hint', '선형: 같은 빠르기 · 베지어: 속도를 부드럽게 바꿈 · 자동 베지어: 앞뒤 키프레임에 맞춰 자동으로 부드럽게 · 정지: 다음 키프레임까지 값이 멈춤')),
    buttons: [{ label: '취소' }, { label: '확인', primary: true, action: () => M.edit('키프레임 보간', () => {
      const cur = K.resolveKeys();
      if (temporal.value) K.setInterpolation(cur, temporal.value);
      if (hasSpatial && spatial.value) K.setSpatial(cur, spatial.value);
    }) }],
  });
}

/** 키프레임 속도 (Ctrl+Shift+K): incoming / outgoing speed and influence of the selected keyframes. */
function velocityDialog() {
  const list = K.resolveKeys().filter((r) => !isHoldType(r.def));
  if (!list.length) {
    toast('키프레임을 먼저 선택하세요');
    return;
  }
  const k = list[0].key;
  const unit = list[0].def?.spatial ? '픽셀/초' : `${list[0].def?.unit || '단위'}/초`;
  const sp = (e) => (Array.isArray(e?.speed) ? e.speed[0] : e?.speed) ?? 0;
  const inS = num(+sp(k.i).toFixed(2), { step: 1 });
  const inI = num(+(k.i?.influence ?? 33.33).toFixed(2), { min: 0.1, max: 100, step: 1 });
  const outS = num(+sp(k.o).toFixed(2), { step: 1 });
  const outI = num(+(k.o?.influence ?? 33.33).toFixed(2), { min: 0.1, max: 100, step: 1 });
  openModal({
    title: `키프레임 속도: ${list[0].def?.name || ''}`,
    body: h('div.mo-form',
      h('b', '들어오는 속도'), formRow(`속도 (${unit})`, inS), formRow('영향 (%)', inI),
      h('b', '나가는 속도'), formRow(`속도 (${unit})`, outS), formRow('영향 (%)', outI),
      h('p.mo-hint', '속도 0, 영향 33.33%가 천천히 들어오고 나가기(F9)입니다. 영향이 클수록 더 오래 천천히 움직입니다.')),
    buttons: [{ label: '취소' }, { label: '확인', primary: true, action: () => M.edit('키프레임 속도', () => {
      for (const r of K.resolveKeys().filter((x) => !isHoldType(x.def))) {
        const dims = Array.isArray(r.key.v) && !r.def?.spatial ? r.key.v.length : 0;
        const val = (n) => (dims ? Array(dims).fill(+n) : +n);
        r.key.i = { type: 'bezier', speed: val(inS.value), influence: Math.min(100, Math.max(0.1, +inI.value)) };
        r.key.o = { type: 'bezier', speed: val(outS.value), influence: Math.min(100, Math.max(0.1, +outI.value)) };
      }
    }) }],
  });
}

async function importDialog() {
  const files = await pickFiles({ accept: 'video/*,audio/*,image/*' });
  if (files.length) return C.importFiles(files);
  return [];
}

/** Pick footage, then make a comp from it (빈 화면의 푸티지에서 컴포지션). */
async function compFromFootage() {
  const added = await importDialog();
  if (added?.length) C.compFromItems(added.map((x) => x.id));
}

// ---------------------------------------------------------------- guide and shortcuts

export const SHORTCUTS = [
  ['도구', [['V', '선택 도구'], ['H', '손 도구'], ['Z', '확대/축소 도구 (Alt+클릭: 축소)'], ['W', '회전 도구'], ['Y', '앵커 포인트 도구 (뒤로 팬)'], ['Q', '사각형 / 타원 도구 (누를 때마다 바뀜)'], [`${mod}T`, '문자 도구']]],
  ['컴포지션·레이어', [[`${mod}N`, '새 컴포지션'], [`${mod}K`, '컴포지션 설정'], [`${mod}I`, '가져오기'], [`${mod}Y`, '새 단색'], [`${mod}Alt+Shift+Y`, '새 널 개체'], [`${mod}Alt+Y`, '새 조정 레이어'], [`${mod}Alt+Shift+T`, '새 텍스트 레이어'], [`${mod}D`, '복제'], [`${mod}Shift+D`, '레이어 분할'], [`${mod}Shift+C`, '프리컴포즈'], [`${mod}/`, '선택한 항목을 컴포지션에 추가'], ['Enter', '레이어 이름 바꾸기'], ['Delete', '삭제 (키프레임 → 레이어)'], [`${mod}]  /  ${mod}[`, '앞으로 / 뒤로 보내기'], [`${mod}Alt+Home`, '앵커 포인트를 가운데로'], [`${mod}Alt+F`, '레이어를 컴포지션에 맞추기'], [`${mod}M`, '렌더링 대기열에 추가']]],
  ['시간', [['Space', '재생 / 정지'], ['Home / End', '처음 / 끝'], ['Page Up / Page Down', '한 프레임 앞 / 뒤 (Shift: 10프레임)'], ['I / O', '레이어 인 / 아웃 포인트로 이동'], ['J / K', '이전 / 다음 키프레임으로 이동'], ['[  /  ]', '레이어 시작 / 끝을 시간 표시기로 이동'], ['Alt+[  /  Alt+]', '인 / 아웃 포인트 자르기'], ['B / N', '작업 영역 시작 / 끝'], ['= / -', '타임라인 확대 / 축소']]],
  ['속성과 키프레임', [['P S R T A', '위치 · 비율 · 회전 · 불투명도 · 앵커 포인트만 보기 (Shift: 더 보기)'], ['U', '애니메이션된 속성만 보기 (UU: 수정된 속성)'], ['Alt+Shift+P/S/R/T/A', '그 속성에 키프레임 추가'], ['F9', '천천히 들어오고 나가기'], ['Shift+F9', '천천히 들어오기'], [`${mod}Shift+F9`, '천천히 나가기'], [`${mod}Alt+K`, '키프레임 보간'], [`${mod}Alt+H`, '정지 키프레임 전환'], [`${mod}Alt+A`, '모든 키프레임 선택 (선택 레이어)']]],
  ['보기', [['. / ,', '확대 / 축소'], ['/', '100%'], ['Shift+/', '화면에 맞추기'], [`${mod}J`, '해상도: 전체'], [`${mod}Shift+J`, '해상도: 절반'], [`${mod}Z  /  ${mod}Shift+Z`, '실행 취소 / 다시 실행']]],
];

function shortcutsDialog() {
  openModal({
    title: '모션 편집 단축키 (애프터 이펙트와 같음)',
    width: 'min(720px, 96vw)',
    body: h('div.mo-keys-list', SHORTCUTS.map(([group, rows]) => h('section', h('h4', group), h('table', rows.map(([k, d]) => h('tr', h('td', h('kbd', k)), h('td', d))))))),
  });
}

function guideDialog() {
  const step = (n, title, text) => h('li', h('b', `${n}. ${title}`), h('div', text));
  openModal({
    title: '모션 편집 시작 가이드 (애프터 이펙트 방식)',
    width: 'min(680px, 96vw)',
    body: h('div.mo-guide',
      h('p', '모션은 애프터 이펙트처럼 글자와 그림을 시간에 따라 움직이는 편집기입니다. 강의에서 본 순서대로 따라 해 보세요.'),
      h('ol',
        step(1, '컴포지션 만들기', '컴포지션 ▸ 새 컴포지션 (Ctrl+N). 크기(1920×1080), 프레임 속도, 지속 시간을 정합니다.'),
        step(2, '레이어 넣기', '레이어 ▸ 새로 만들기 ▸ 단색 (Ctrl+Y), 텍스트 (Ctrl+Alt+Shift+T), 또는 파일 ▸ 가져오기 (Ctrl+I) 뒤 프로젝트 패널에서 타임라인으로 끌어 놓습니다.'),
        step(3, '변형 속성 열기', '타임라인에서 레이어 이름 왼쪽 ▶를 눌러 변형을 펼치거나 P(위치) S(비율) R(회전) T(불투명도) A(앵커 포인트)를 누릅니다.'),
        step(4, '키프레임 만들기', '시간 표시기(파란 선)를 시작 위치에 두고 속성 이름 왼쪽 스톱워치를 누릅니다. 시간 표시기를 옮긴 뒤 값을 바꾸면(파란 숫자를 끌거나 컴포지션에서 레이어를 끌면) 키프레임이 저절로 생깁니다.'),
        step(5, '부드럽게', '키프레임(◆)을 끌어 선택하고 F9를 누르면 천천히 들어오고 나가기가 되어 모래시계 모양으로 바뀝니다.'),
        step(6, '미리 보기', 'Space로 재생합니다. 재생 범위는 위쪽 작업 영역 막대(B, N 키)입니다.'),
        step(7, '렌더링', '컴포지션 ▸ 렌더링 대기열에 추가 (Ctrl+M) ▸ 렌더링. MP4 파일로 저장되고, 원하면 영상 편집 프로젝트에도 넣습니다.')),
      h('p.mo-hint', '작업은 이 브라우저에 자동 저장되고, 파일 ▸ 저장 (Ctrl+S)으로 .mmotion 파일을 만들 수 있습니다. 단축키 목록은 도움말 ▸ 바로 가기 키 (F1), 따라 하는 실습은 도움말 ▸ 실습 튜토리얼.')),
    buttons: [{ label: '설명서 열기', action: () => import('../../docs/viewer.js').then((m) => m.openDocs('m-start')) }, { label: '실습 튜토리얼', action: () => M.showPanel('learn') }, { label: '샘플 열기', action: () => M.sample() }, { label: '시작하기', primary: true }],
  });
}

export function installDialogs() {
  M.dialogs = {
    newComp: () => compDialog(null),
    compSettings: (c = M.comp()) => c && compDialog(c),
    solid: (item = null) => solidDialog(item),
    layerSettings,
    precompose: precomposeDialog,
    interpolation: interpolationDialog,
    keyVelocity: velocityDialog,
    compFromFootage,
    shortcuts: shortcutsDialog,
    guide: guideDialog,
  };
  M.cmd.importDialog = importDialog;
}
