// The interface of track mattes, 3D layers and cameras, motion blur and the effect menus:
// the 트랙 매트 timeline column, 레이어 ▸ 새로 만들기 ▸ 카메라 (Ctrl+Alt+Shift+C), the 3D switch, the
// 3D handles in the 컴포지션 panel, 효과 ▸ last effect (Ctrl+Alt+Shift+E), E (show effects) and R
// (3D rotations), as in After Effects.

import { h } from '../../util.js';
import { toast, openModal, formRow } from '../../ui/common.js';
import { M } from '../core.js';
import { C } from '../commands.js';
import { newLayer, nextName } from '../model.js';
import { makeProp } from '../props.js';
import { EFFECTS } from '../effects.js';
import { matteCell, matteMenu } from '../mattes.js';
import { ensure3D, screenMatrix, defaultZoom } from '../layer3d.js';
import { timelineHooks } from './timeline.js';
import { viewerHooks } from './viewer.js';
import { shortcutHooks } from './shortcuts.js';
import { applyToSelected } from './side.js';
import { mod } from './keynames.js';
import { SHORTCUTS } from './dialogs.js';

timelineHooks.layerCells.push({ head: () => h('span.c-matte', '트랙 매트'), cell: (layer) => matteCell(M, layer) });
viewerHooks.layerMatrix = (c, l, t) => screenMatrix(c, l, t, M.project);

// ---------------------------------------------------------------- cameras

const LENSES = [15, 20, 24, 28, 35, 50, 80, 135, 200];

/** 레이어 ▸ 새로 만들기 ▸ 카메라: a two-node camera looking at the middle of the comp. */
C.newCamera = ({ name = null, zoom = null } = {}) => {
  const c = M.comp();
  if (!c) {
    toast('먼저 컴포지션을 만드세요 (Ctrl+N)');
    return null;
  }
  const z = zoom || defaultZoom(c);
  let layer;
  M.edit('새 카메라', () => {
    layer = newLayer(M.project, c, { type: 'camera', name: name || nextName('카메라', c.layers.map((l) => l.name)), label: 4, inPoint: 0, outPoint: c.duration });
    const tr = layer.props.transform;
    tr.anchor = makeProp([c.width / 2, c.height / 2, 0]);
    tr.position = makeProp([c.width / 2, c.height / 2, -z]);
    tr.orientation = makeProp([0, 0, 0]);
    tr.rotationX = makeProp(0);
    tr.rotationY = makeProp(0);
    layer.props.camera = { zoom: makeProp(z) };
    layer.threeD = true;
    c.layers.unshift(layer);
    M.ui.sel.layers = [layer.id];
    M.ui.sel.keys.clear();
  });
  M.emit('selection');
  return layer;
};

function cameraDialog() {
  const c = M.comp();
  if (!c) {
    toast('먼저 컴포지션을 만드세요 (Ctrl+N)');
    return;
  }
  const name = h('input', { type: 'text', value: nextName('카메라', c.layers.map((l) => l.name)) });
  const preset = h('select', LENSES.map((mm) => h('option', { value: mm, selected: mm === 50 }, `${mm}mm`)));
  const zoom = h('input', { type: 'number', min: 1, step: 1, value: Math.round(defaultZoom(c) * 10) / 10 });
  preset.addEventListener('change', () => { zoom.value = String(Math.round(((c.width * +preset.value) / 36) * 10) / 10); });
  openModal({
    title: '카메라 설정',
    body: h('div.mo-form', formRow('이름', name), formRow('사전 설정', preset), formRow('줌', zoom, ' 픽셀'),
      h('p.mo-hint', '카메라는 관심 영역(컴포지션 가운데)을 바라봅니다. 3D 레이어(입체 상자 스위치)만 카메라에 따라 움직입니다.')),
    buttons: [{ label: '취소' }, { label: '확인', primary: true, action: () => { C.newCamera({ name: name.value.trim() || null, zoom: Math.max(1, +zoom.value || 0) || null }); } }],
  });
}

// the 3D switch adds the Z values and rotations (After Effects keeps them when it is turned off)
const setSwitch = C.setSwitch;
C.setSwitch = (ids, key, value) => {
  if (key !== 'threeD') return setSwitch(ids, key, value);
  M.edit('3D 레이어 스위치', () => {
    for (const id of ids) {
      const l = M.layer(id);
      if (!l || l.type === 'camera') continue;
      l.threeD = value;
      if (value) ensure3D(l);
    }
  });
  return undefined;
};

// ---------------------------------------------------------------- effects

let lastEffect = null;
M.on('change', (why) => {
  if (typeof why !== 'string' || !why.startsWith('효과: ')) return;
  const name = why.slice(4);
  const def = Object.values(EFFECTS).find((e) => e.name === name);
  if (def) lastEffect = def.id;
});

function applyLast() {
  if (!lastEffect) {
    toast('최근에 적용한 효과가 없습니다');
    return;
  }
  applyToSelected(lastEffect);
}

/** E: show the 효과 group of the selected layers (layers with effects when none is selected). */
function showEffects() {
  const c = M.comp();
  if (!c) return;
  const sel = M.selectedLayers();
  const layers = (sel.length ? sel : c.layers).filter((l) => l.props.effects?.length);
  for (const l of layers) {
    delete M.ui.reveal[l.id];
    M.ui.expanded.add(l.id);
    M.ui.expanded.add(`${l.id}|effects`);
    M.ui.expanded.delete(`${l.id}|transform`);
    M.ui.expanded.delete(`${l.id}|masks`);
  }
  M.emit('expand');
}

/** R on 3D layers: 방향 and X / Y / Z 회전. */
function showRotation(add) {
  const c = M.comp();
  if (!c) return false;
  const layers = M.selectedLayers().length ? M.selectedLayers() : c.layers;
  if (!layers.some((l) => l.threeD || l.type === 'camera')) return false;
  for (const l of layers) {
    const list = l.threeD || l.type === 'camera' ? ['transform.orientation', 'transform.rotationX', 'transform.rotationY', 'transform.rotation'] : ['transform.rotation'];
    const cur = add ? M.ui.reveal[l.id] || [] : [];
    M.ui.reveal[l.id] = [...new Set([...cur, ...list])];
    M.ui.expanded.delete(l.id);
  }
  M.emit('expand');
  return true;
}

export function installCompositing() {
  if (!SHORTCUTS.some(([g]) => g === '마스크 · 효과 · 3D')) {
    SHORTCUTS.push(['마스크 · 효과 · 3D', [['G', '펜 도구 (선택한 레이어: 마스크)'], ['M / MM', '마스크 패스 / 마스크 속성 모두'], ['F', '마스크 페더'], [`${mod}Shift+N`, '새 마스크'], [`${mod}Shift+I`, '마스크 반전'],
      ['E', '효과만 보기'], ['F3', '효과 컨트롤'], [`${mod}Alt+Shift+E`, '마지막 효과 다시 적용'], [`${mod}Shift+E`, '효과 모두 제거'], ['R', '3D 레이어: 방향과 X / Y / Z 회전'], [`${mod}Alt+Shift+C`, '새 카메라']]]);
  }
  M.extendMenu('레이어', (items) => items.map((it) => {
    if (!it || typeof it !== 'object') return it;
    if (it.label === '새로 만들기' && Array.isArray(it.submenu)) {
      return { ...it, submenu: it.submenu.map((s) => (s?.label?.startsWith('조명') ? { label: '카메라…', key: `${mod}Alt+Shift+C`, action: cameraDialog } : s)) };
    }
    if (it.label?.startsWith('트랙 매트')) return { label: '트랙 매트', disabled: !M.selectedLayers().length, submenu: () => matteMenu(M) };
    if (it.label === '스위치' && Array.isArray(it.submenu)) {
      return { ...it, submenu: it.submenu.map((s) => (s?.label?.startsWith('3D 레이어') ? { ...s, label: '3D 레이어' } : s)) };
    }
    return it;
  }));
  M.extendMenu('효과', (items) => {
    const out = items.filter((it) => !(it && typeof it === 'object' && it.label?.startsWith('더 많은 효과')));
    const last = lastEffect && EFFECTS[lastEffect];
    out.splice(1, 0, { label: last ? `${last.name} (마지막 효과)` : '마지막 효과', key: `${mod}Alt+Shift+E`, disabled: !last || !M.selectedLayers().length, action: applyLast });
    while (out.length && out.at(-1) === '-') out.pop();
    return out;
  });
  shortcutHooks.push((e, combo) => {
    switch (combo) {
      case 'KeyE': showEffects(); return true;
      case 'Ctrl+Alt+Shift+KeyE': applyLast(); return true;
      case 'Ctrl+Alt+Shift+KeyC': cameraDialog(); return true;
      case 'KeyR': return showRotation(false);
      case 'Shift+KeyR': return showRotation(true);
      default: return false;
    }
  });
}
