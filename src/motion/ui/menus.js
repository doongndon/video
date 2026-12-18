// The motion editor's menu bar (After Effects' order): 파일 편집 컴포지션 레이어 효과 애니메이션 보기
// 창 도움말. buildMenus() → { [name]: () => items } for the shared menu bar (menubarApi.menus).
// Later modules add items through M.extendMenu(name, (items) => items).

import { inInstalledApp, formatTimecode } from '../../util.js';
import { toast, confirmDialog } from '../../ui/common.js';
import { M } from '../core.js';
import { C } from '../commands.js';
import * as K from '../keys.js';
import { BLEND_MODES, BLEND_GROUPS, LABELS, cloneLayer, newProject, compTime, layerTime } from '../model.js';
import { EFFECTS, EFFECT_CATEGORIES } from '../effects.js';
import { applyToSelected } from './side.js';
import { keyframeMenu } from './keymenu.js';
import { mod } from './keynames.js';
import { openRenderQueue, renderToFile, sendToVideo } from '../renderq.js';
import { allPropNodes, getProp, isAnimated } from '../props.js';

const extenders = [];

const noComp = () => !M.comp();
const noSel = () => !M.selectedLayers().length;

// ---------------------------------------------------------------- copy / paste

/** 편집 ▸ 복사: selected keyframes (by property), else the selected layers. */
export function copySelection() {
  const keys = K.resolveKeys();
  if (keys.length) {
    const t0 = Math.min(...keys.map((r) => compTime(r.layer, r.key.t)));
    const byPath = {};
    for (const r of keys) (byPath[r.path] ||= []).push({ ...JSON.parse(JSON.stringify(r.key)), ct: compTime(r.layer, r.key.t) - t0 });
    M.clipboard = { kind: 'keys', byPath };
    toast(`키프레임 ${keys.length}개를 복사했습니다`);
    return;
  }
  const layers = M.selectedLayers();
  if (!layers.length) return;
  M.clipboard = { kind: 'layers', layers: layers.map((l) => JSON.parse(JSON.stringify(l))) };
  toast(`레이어 ${layers.length}개를 복사했습니다`);
}

/** 편집 ▸ 붙여넣기: keyframes at the time indicator on the selected layers, or the copied layers. */
export function paste() {
  const cb = M.clipboard;
  const c = M.comp();
  if (!cb || !c) return;
  if (cb.kind === 'keys') {
    const targets = M.selectedLayers();
    if (!targets.length) {
      toast('키프레임을 붙여 넣을 레이어를 선택하세요');
      return;
    }
    M.edit('키프레임 붙여넣기', () => {
      for (const l of targets) {
        for (const [path, keys] of Object.entries(cb.byPath)) {
          const p = getProp(l, path);
          if (!p) continue;
          p.keys ||= [];
          for (const k of keys) {
            const t = layerTime(l, M.time() + k.ct);
            p.keys = p.keys.filter((x) => Math.abs(x.t - t) > 0.5 / c.fps);
            const nk = { ...k, id: `kf_${Math.random().toString(36).slice(2, 10)}`, t };
            delete nk.ct;
            p.keys.push(nk);
          }
          p.keys.sort((a, b) => a.t - b.t);
        }
      }
    });
    return;
  }
  const made = [];
  M.edit('붙여넣기', () => {
    const at = M.selectedLayers().length ? Math.min(...M.selectedLayers().map((l) => c.layers.indexOf(l))) : 0;
    const items = cb.layers.filter((l) => !l.source || M.project.items[l.source]).map((l) => cloneLayer(l));
    for (const l of items) l.parent = null;
    c.layers.splice(at, 0, ...items);
    made.push(...items.map((l) => l.id));
  });
  M.selectLayers(made);
}

// ---------------------------------------------------------------- views of properties

/** P / S / R / T / A (and Shift to add), U (animated), UU (modified): props shown alone. */
export function reveal(paths, { add = false, animatedOnly = false } = {}) {
  const c = M.comp();
  if (!c) return;
  const layers = M.selectedLayers().length ? M.selectedLayers() : c.layers;
  for (const l of layers) {
    let list;
    if (animatedOnly) list = allPropNodes(l).map((n) => n.path).filter((p) => isAnimated(getProp(l, p)));
    else list = paths;
    const cur = add ? M.ui.reveal[l.id] || [] : [];
    const next = add ? (cur.some((p) => list.includes(p)) && list.every((p) => cur.includes(p)) ? cur.filter((p) => !list.includes(p)) : [...new Set([...cur, ...list])]) : list;
    if (next.length) M.ui.reveal[l.id] = next;
    else delete M.ui.reveal[l.id];
    M.ui.expanded.delete(l.id);
  }
  M.emit('expand');
}

/** Close every twirled layer (Ctrl+` in After Effects is the panel; here: 모든 속성 닫기). */
export function collapseAll() {
  M.ui.reveal = {};
  M.ui.expanded.clear();
  M.emit('expand');
}

// ---------------------------------------------------------------- the menus

function blendItems() {
  const ids = M.ui.sel.layers;
  const cur = M.selectedLayers()[0]?.blend || 'normal';
  const out = [];
  BLEND_GROUPS.forEach((g, i) => {
    if (i) out.push('-');
    for (const k of g) out.push({ label: BLEND_MODES[k][0], checked: cur === k, action: () => C.setBlend(ids, k) });
  });
  return out;
}

/** Shift+= / Shift+-: the next / previous blend mode of the selected layers. */
export function stepBlend(dir) {
  const order = BLEND_GROUPS.flat();
  const ls = M.selectedLayers();
  if (!ls.length) return;
  const i = order.indexOf(ls[0].blend || 'normal');
  C.setBlend(ls.map((l) => l.id), order[(i + dir + order.length) % order.length]);
}

function effectItems() {
  const items = [
    { label: '효과 컨트롤', key: 'F3', action: () => M.showPanel('effectControls') },
    { label: '모두 제거', key: `${mod}Shift+E`, disabled: !M.selectedLayers().some((l) => l.props.effects?.length), action: () => M.edit('효과 모두 제거', () => { for (const l of M.selectedLayers()) delete l.props.effects; }) },
    '-',
  ];
  for (const cat of EFFECT_CATEGORIES) {
    const list = Object.values(EFFECTS).filter((e) => e.category === cat);
    if (!list.length) continue;
    items.push({ label: cat, submenu: list.map((e) => ({ label: e.name, disabled: noSel(), action: () => applyToSelected(e.id) })) });
  }
  items.push('-', { label: '더 많은 효과는 다음 업데이트에서 추가됩니다', disabled: true });
  return items;
}

async function sendCompToVideo() {
  const c = M.comp();
  if (!c) return;
  toast(`${c.name}을(를) 렌더링하는 중… (작업 영역 ${formatTimecode(c.workArea.end - c.workArea.start, c.fps)})`);
  try {
    const r = await renderToFile(M, c, { format: 'h264' });
    await sendToVideo(r.blob, `${c.name}.${r.ext}`);
  } catch (err) {
    toast(`보내지 못했습니다: ${err.message || err}`);
  }
}

async function newProjectCmd() {
  if (Object.keys(M.project.items).length && !(await confirmDialog('새 프로젝트', '지금 프로젝트를 닫고 빈 프로젝트를 엽니다. (실행 취소로 되돌릴 수 있습니다)'))) return;
  M.edit('새 프로젝트', () => { M.project = newProject(); });
  M.ui.openComps = [];
  M.ui.compId = null;
  M.emit('comp', null);
  M.emit('items');
}

export function buildMenus() {
  const hist = M.hist;
  const keysSel = () => K.resolveKeys().length > 0;
  const menus = {
    '파일': () => [
      { label: '새로 만들기', submenu: [
        { label: '새 프로젝트', key: `${mod}Alt+N`, action: newProjectCmd },
        { label: '새 컴포지션…', key: `${mod}N`, action: () => M.dialogs.newComp() },
      ] },
      { label: '샘플 프로젝트 열기', action: () => M.sample() },
      '-',
      { label: '가져오기', submenu: [{ label: '파일…', key: `${mod}I`, action: () => M.cmd.importDialog() }] },
      '-',
      { label: '내보내기', submenu: [
        { label: '렌더링 대기열에 추가', key: `${mod}M`, disabled: noComp(), action: () => openRenderQueue(M, M.ui.compId) },
        { label: '렌더링 대기열 열기…', action: () => openRenderQueue(M) },
      ] },
      { label: '영상 편집기로 보내기 (MP4로 렌더링해 미디어에 넣기)', disabled: noComp(), action: sendCompToVideo },
      '-',
      { label: '저장: 이 브라우저에 자동 저장됩니다', disabled: true },
    ],
    '편집': () => [
      { label: `실행 취소${hist.canUndo() ? `: ${hist.undoLabel()}` : ''}`, key: `${mod}Z`, disabled: !hist.canUndo(), action: () => M.undo() },
      { label: `다시 실행${hist.canRedo() ? `: ${hist.redoLabel()}` : ''}`, key: `${mod}Shift+Z`, disabled: !hist.canRedo(), action: () => M.redo() },
      '-',
      { label: '잘라내기', key: `${mod}X`, disabled: noSel() && !keysSel(), action: () => { copySelection(); M.deleteSelection(); } },
      { label: '복사', key: `${mod}C`, disabled: noSel() && !keysSel(), action: copySelection },
      { label: '붙여넣기', key: `${mod}V`, disabled: !M.clipboard || noComp(), action: paste },
      { label: '지우기', key: 'Delete', disabled: noSel() && !keysSel(), action: () => M.deleteSelection() },
      '-',
      { label: '복제', key: `${mod}D`, disabled: noSel(), action: () => C.duplicateLayers() },
      { label: '레이어 분할', key: `${mod}Shift+D`, disabled: noComp(), action: () => C.splitLayers() },
      '-',
      { label: '모두 선택', key: `${mod}A`, disabled: noComp(), action: () => M.selectLayers(M.comp().layers.map((l) => l.id)) },
      { label: '모두 선택 해제', key: `${mod}Shift+A`, action: () => M.clearSelection() },
    ],
    '컴포지션': () => [
      { label: '새 컴포지션…', key: `${mod}N`, action: () => M.dialogs.newComp() },
      { label: '컴포지션 설정…', key: `${mod}K`, disabled: noComp(), action: () => M.dialogs.compSettings() },
      '-',
      { label: '컴포지션을 작업 영역으로 자르기', disabled: noComp(), action: () => C.trimCompToWorkArea() },
      '-',
      { label: '렌더링 대기열에 추가', key: `${mod}M`, disabled: noComp(), action: () => openRenderQueue(M, M.ui.compId) },
      { label: '프레임을 다른 이름으로 저장', disabled: noComp(), submenu: [{ label: '파일 (PNG)…', key: `${mod}Alt+S`, action: () => M.saveFrame() }] },
      '-',
      { label: '미리 보기', submenu: [{ label: M.ui.playing ? '정지' : '재생', key: 'Space', disabled: noComp(), action: () => M.togglePlay() }] },
    ],
    '레이어': () => [
      { label: '새로 만들기', disabled: noComp(), submenu: [
        { label: '텍스트', key: `${mod}Alt+Shift+T`, action: () => C.newText() },
        { label: '단색…', key: `${mod}Y`, action: () => M.dialogs.solid() },
        { label: '널 개체', key: `${mod}Alt+Shift+Y`, action: () => C.newNull() },
        { label: '모양 레이어', action: () => C.newShape() },
        { label: '조정 레이어', key: `${mod}Alt+Y`, action: () => C.newAdjustment() },
        '-',
        { label: '조명 · 카메라 (다음 업데이트)', disabled: true },
      ] },
      { label: '레이어 설정…', key: `${mod}Shift+Y`, disabled: noSel(), action: () => M.dialogs.layerSettings() },
      '-',
      { label: '변형', disabled: noSel(), submenu: [
        { label: '재설정', action: () => C.resetTransform() },
        { label: '앵커 포인트를 레이어 내용 가운데에 배치', key: `${mod}Alt+Home`, action: () => C.centerAnchor() },
        { label: '레이어를 컴포지션에 맞추기', key: `${mod}Alt+F`, action: () => C.fitToComp() },
        { label: '가로에 맞게 컴포지션에 맞추기', key: `${mod}Alt+Shift+H`, action: () => C.fitToComp(undefined, 'width') },
        { label: '세로에 맞게 컴포지션에 맞추기', key: `${mod}Alt+Shift+G`, action: () => C.fitToComp(undefined, 'height') },
      ] },
      { label: '시간', disabled: noSel(), submenu: [
        { label: '인 포인트를 시간 표시기로 이동', key: '[', action: () => C.moveInTo('in') },
        { label: '아웃 포인트를 시간 표시기로 이동', key: ']', action: () => C.moveInTo('out') },
        { label: '인 포인트 자르기', key: 'Alt+[', action: () => C.trimTo('in') },
        { label: '아웃 포인트 자르기', key: 'Alt+]', action: () => C.trimTo('out') },
      ] },
      '-',
      { label: '스위치', disabled: noSel(), submenu: [
        ...[['shy', '숨기기'], ['locked', '잠금'], ['motionBlur', '모션 블러'], ['adjustment', '조정 레이어'], ['threeD', '3D 레이어 (다음 업데이트에서 입체로)']].map(([k, l]) => ({
          label: l, checked: !!M.selectedLayers()[0]?.[k], action: () => C.setSwitch(M.ui.sel.layers, k, !M.selectedLayers()[0]?.[k]),
        })),
      ] },
      { label: '혼합 모드', disabled: noSel(), submenu: blendItems },
      { label: '다음 혼합 모드', key: 'Shift+=', disabled: noSel(), action: () => stepBlend(1) },
      { label: '이전 혼합 모드', key: 'Shift+-', disabled: noSel(), action: () => stepBlend(-1) },
      { label: '트랙 매트 (다음 업데이트)', disabled: true },
      '-',
      { label: '정렬', disabled: noSel(), submenu: [
        { label: '레이어를 맨 앞으로 가져오기', key: `${mod}Shift+]`, action: () => C.arrange('front') },
        { label: '레이어를 앞으로 가져오기', key: `${mod}]`, action: () => C.arrange('forward') },
        { label: '레이어를 뒤로 보내기', key: `${mod}[`, action: () => C.arrange('backward') },
        { label: '레이어를 맨 뒤로 보내기', key: `${mod}Shift+[`, action: () => C.arrange('back') },
      ] },
      { label: '레이블', disabled: noSel(), submenu: LABELS.map(([n, col], i) => ({ label: n, swatch: col, action: () => C.setLabel(M.ui.sel.layers, i) })) },
      '-',
      { label: '프리컴포즈…', key: `${mod}Shift+C`, disabled: noSel(), action: () => M.dialogs.precompose() },
    ],
    '효과': effectItems,
    '애니메이션': () => [
      ...keyframeMenu(),
      '-',
      { label: '키프레임 추가', disabled: noSel(), submenu: [['transform.position', '위치', 'P'], ['transform.scale', '비율', 'S'], ['transform.rotation', '회전', 'R'], ['transform.opacity', '불투명도', 'T'], ['transform.anchor', '앵커 포인트', 'A']].map(([p, l, k]) => ({
        label: l, key: `Alt+Shift+${k}`, action: () => M.addKeys(p),
      })) },
      { label: '모든 키프레임 선택', key: `${mod}Alt+A`, disabled: noSel(), action: () => M.selectAllKeys() },
      '-',
      { label: '애니메이션된 속성 표시', key: 'U', disabled: noComp(), action: () => reveal(null, { animatedOnly: true }) },
      { label: '모든 속성 닫기', disabled: noComp(), action: collapseAll },
      ...(M.extraAnimationItems ? M.extraAnimationItems() : []),
    ],
    '보기': () => [
      { label: '확대', key: '.', disabled: noComp(), action: () => M.viewer.api.zoomStep(1) },
      { label: '축소', key: ',', disabled: noComp(), action: () => M.viewer.api.zoomStep(-1) },
      { label: '화면에 맞추기', key: 'Shift+/', disabled: noComp(), action: () => M.viewer.api.fit() },
      { label: '100%', key: '/', disabled: noComp(), action: () => M.viewer.api.zoomTo(1) },
      '-',
      { label: '해상도', submenu: [['auto', '자동'], [1, '전체'], [0.5, '절반'], [1 / 3, '3분의 1'], [0.25, '4분의 1']].map(([v, l]) => ({ label: l, checked: M.viewer.api.resolution === v, key: v === 1 ? `${mod}J` : v === 0.5 ? `${mod}Shift+J` : null, action: () => M.viewer.api.setResolution(v) })) },
      { label: '투명 격자', checked: M.viewer.api.grid, action: () => M.viewer.api.toggleGrid() },
      '-',
      { label: '타임라인 확대', key: '=', disabled: noComp(), action: () => M.timeline.api.zoomBy(1) },
      { label: '타임라인 축소', key: '-', disabled: noComp(), action: () => M.timeline.api.zoomBy(-1) },
      { label: '타임라인 전체 보기', disabled: noComp(), action: () => M.timeline.api.fit() },
    ],
    '창': () => [
      { label: '프로젝트', key: `${mod}0`, action: () => M.showPanel('project') },
      { label: '효과 컨트롤', key: 'F3', action: () => M.showPanel('effectControls') },
      { label: '정보', key: `${mod}2`, action: () => M.showPanel('info') },
      { label: '미리 보기', key: `${mod}3`, action: () => M.showPanel('preview') },
      { label: '효과 및 사전 설정', key: `${mod}5`, action: () => M.showPanel('effects') },
      { label: '문자', key: `${mod}6`, action: () => M.showPanel('character') },
      '-',
      { label: '작업 영역 재설정 (패널 크기)', action: () => M.resetLayout() },
    ],
    '도움말': () => [
      { label: '바로 가기 키 (단축키)…', key: 'F1', action: () => M.dialogs.shortcuts() },
      { label: '시작 가이드', action: () => M.dialogs.guide() },
      { label: '설명서 (모든 기능)', action: () => import('../../docs/viewer.js').then((m) => m.openDocs('m-start')) },
      { label: '샘플 프로젝트 열기', action: () => M.sample() },
      '-',
      { label: 'Montage 웹사이트 (새 탭)', action: () => window.open('index.html', '_blank', 'noopener') },
      ...(inInstalledApp() ? [] : [{ label: '앱 받기 (Windows · 안드로이드, 새 탭)', action: () => window.open('index.html#download', '_blank', 'noopener') }]),
    ],
  };
  const out = {};
  for (const [name, fn] of Object.entries(menus)) {
    out[name] = () => extenders.filter((x) => x.name === name).reduce((items, x) => x.fn(items) || items, fn());
  }
  return out;
}

/** Let a module change a menu: fn(items) returns the new list. */
export function extendMenu(name, fn) {
  extenders.push({ name, fn });
}

