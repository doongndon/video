// Project, composition and layer commands of the motion editor (menus, shortcuts and panels call
// these). Each one is a single undo step. Exported as `C` and as M.cmd.
//
// Items:   importFiles(files), newComp(settings), compSettings(comp, settings), compFromItems(ids),
//          newSolidItem(…), deleteItems(ids), renameItem(id, name), addItemsToComp(ids, {time, index})
// Layers:  newSolid(opts), newNull(), newAdjustment(), newText(opts), newShape(opts),
//          deleteLayers(ids), duplicateLayers(ids), splitLayers(ids), precompose(ids, opts),
//          moveInTo / moveOutTo (time indicator, [ ]), trimIn / trimOut (Alt+[ ]), arrange(ids, how),
//          moveLayersTo(ids, index), setParent(layer, parentId), centerAnchor(ids), fitToComp(ids),
//          resetTransform(ids), renameLayer(id, name), setSwitch(ids, key, value), setBlend(ids, mode)
// Time:    setWorkArea(start, end), trimCompToWorkArea()

import { clamp } from '../util.js';
import { toast } from '../ui/common.js';
import { M } from './core.js';
import {
  addItem, newComp as makeComp, newSolidItem as makeSolid, newFootageItem, newLayer, nextName, layerById,
  clampLayerTimes, cloneLayer, descendants, compUses,
} from './model.js';
import { probeFile } from './footage.js';
import { textProps } from './text.js';
import { newShapeGroup, hexToColor } from './shapes.js';
import { getProp, TRANSFORM_KEYS } from './props.js';
import { layerMatrix, parentMatrix, decompose } from './eval.js';
import { setValue, nowFor } from './keys.js';
import { layerContentBounds } from './render.js';

const C = {};
export { C };

const comp = () => M.comp();
const needComp = () => {
  const c = comp();
  if (!c) toast('먼저 컴포지션을 만드세요 (컴포지션 ▸ 새 컴포지션, Ctrl+N)');
  return c;
};
const usedNames = (c) => c.layers.map((l) => l.name);

/** Where a new layer goes: above the topmost selected layer, else at the top. */
function insertIndex(c) {
  const idx = M.selectedLayers(c).map((l) => c.layers.indexOf(l)).filter((i) => i >= 0);
  return idx.length ? Math.min(...idx) : 0;
}

function placeLayer(c, layer, index = insertIndex(c)) {
  c.layers.splice(index, 0, layer);
  M.ui.sel.layers = [layer.id];
  M.ui.sel.keys.clear();
  M.emit('selection');
  return layer;
}

// ---------------------------------------------------------------- items

/** 파일 ▸ 가져오기 ▸ 파일… : footage items in the 프로젝트 panel (the files are kept in this browser). */
C.importFiles = async (files) => {
  const added = [];
  for (const f of files) {
    try {
      const info = await probeFile(f);
      const item = newFootageItem({ name: f.name, kind: info.kind, width: info.width, height: info.height, duration: info.duration, fps: info.fps, hasAudio: info.hasAudio, mime: f.type });
      M.footage.setBlob(item.fileKey, f);
      await M.persist?.putFile(item.fileKey, f);
      added.push(item);
    } catch (err) {
      toast(`${f.name}: 가져오지 못했습니다 (${err.message || err})`);
    }
  }
  if (!added.length) return [];
  M.edit(added.length === 1 ? `가져오기: ${added[0].name}` : `가져오기: 파일 ${added.length}개`, () => {
    for (const it of added) addItem(M.project, it);
  });
  M.ui.sel.items = new Set(added.map((x) => x.id));
  M.emit('items');
  toast(comp() ? '가져왔습니다. 프로젝트 패널에서 타임라인으로 끌어다 놓거나 Ctrl+/로 컴포지션에 넣으세요.' : '가져왔습니다. 파일을 컴포지션 만들기 단추로 끌거나 선택 항목에서 새 컴포지션을 만드세요.');
  return added;
};

/** 컴포지션 ▸ 새 컴포지션 (Ctrl+N). settings: { name, width, height, fps, duration, bgColor }. */
C.newComp = (settings = {}) => {
  const names = Object.values(M.project.items).map((x) => x.name);
  const c = makeComp({ name: settings.name || nextName('컴포지션', names), ...settings });
  M.edit('새 컴포지션', () => addItem(M.project, c));
  M.emit('items');
  M.openComp(c.id);
  return c;
};

/** 컴포지션 설정 (Ctrl+K). Shortening a comp keeps layers; the work area is kept inside it. */
C.compSettings = (c, s) => {
  M.edit('컴포지션 설정', () => {
    // a work area over the whole comp follows a new length (After Effects)
    const whole = c.workArea.start < 1e-6 && Math.abs(c.workArea.end - c.duration) < 1e-6;
    Object.assign(c, s);
    if (whole) c.workArea = { start: 0, end: c.duration };
    c.workArea.end = Math.min(c.workArea.end, c.duration);
    c.workArea.start = Math.min(c.workArea.start, Math.max(0, c.workArea.end - 1 / c.fps));
    if (!(c.workArea.end > c.workArea.start)) c.workArea = { start: 0, end: c.duration };
  });
  M.setTime(M.time());
  M.emit('items');
};

/** 선택 항목에서 새 컴포지션: a comp the size and length of the (first) footage, holding it. */
C.compFromItems = (ids) => {
  const items = ids.map((id) => M.item(id)).filter((it) => it && it.type !== 'folder');
  if (!items.length) return null;
  const first = items[0];
  const w = first.width || 1920;
  const h = first.height || 1080;
  const dur = first.type === 'comp' ? first.duration : first.duration > 0 ? first.duration : 5;
  const c = makeComp({ name: first.name.replace(/\.[^.]+$/, ''), width: w, height: h, fps: first.type === 'comp' ? first.fps : (first.kind === 'video' && first.fps) || 30, duration: dur });
  M.edit('새 컴포지션', () => {
    addItem(M.project, c);
    for (let i = items.length - 1; i >= 0; i--) c.layers.unshift(layerForItem(c, items[i], 0));
  });
  M.emit('items');
  M.openComp(c.id);
  return c;
};

C.renameItem = (id, name) => {
  const it = M.item(id);
  if (!it || !name.trim()) return;
  M.edit('이름 바꾸기', () => { it.name = name.trim(); });
  M.emit('items');
};

/** Delete project items; layers using them go too (After Effects asks first, the menu does). */
C.deleteItems = (ids) => {
  const gone = new Set(ids);
  M.edit('항목 삭제', () => {
    for (const id of ids) delete M.project.items[id];
    M.project.order = M.project.order.filter((id) => !gone.has(id));
    for (const it of Object.values(M.project.items)) {
      if (it.type !== 'comp') continue;
      it.layers = it.layers.filter((l) => !gone.has(l.source));
      for (const l of it.layers) if (l.parent && !layerById(it, l.parent)) l.parent = null;
    }
  });
  M.pruneSelection();
  M.emit('items');
  M.emit('comp', M.ui.compId);
};

/** How many layers in all comps use an item. */
C.itemUses = (id) => Object.values(M.project.items).filter((x) => x.type === 'comp').reduce((n, c) => n + c.layers.filter((l) => l.source === id).length, 0);

/** A layer showing a project item, starting at comp time `time`. */
function layerForItem(c, item, time = 0) {
  const name = item.name;
  if (item.type === 'solid') return newLayer(M.project, c, { type: 'solid', name, source: item.id, inPoint: time, startTime: time, outPoint: c.duration });
  if (item.type === 'comp') {
    return newLayer(M.project, c, { type: 'precomp', name, source: item.id, inPoint: time, startTime: time, outPoint: Math.min(c.duration, time + item.duration), audio: true, labelKind: 'precomp' });
  }
  const timed = item.kind === 'video' || item.kind === 'audio';
  const out = timed && item.duration > 0 ? time + item.duration : c.duration;
  const l = newLayer(M.project, c, { type: 'footage', name, source: item.id, inPoint: time, startTime: time, outPoint: Math.max(time + 1 / c.fps, out), audio: item.hasAudio, labelKind: item.kind });
  return l;
}

/** Put project items into the comp as layers (Ctrl+/, or dropped on the timeline / viewer). */
C.addItemsToComp = (ids, { time = 0, index = null, position = null } = {}) => {
  const c = needComp();
  if (!c) return [];
  const items = ids.map((id) => M.item(id)).filter((it) => it && it.type !== 'folder');
  const ok = items.filter((it) => it.type !== 'comp' || !compUses(M.project, it, c));
  if (ok.length < items.length) toast('컴포지션을 자기 안에 넣을 수는 없습니다');
  if (!ok.length) return [];
  const made = [];
  M.edit(ok.length === 1 ? `레이어 추가: ${ok[0].name}` : `레이어 ${ok.length}개 추가`, () => {
    let at = index ?? insertIndex(c);
    for (const it of ok) {
      const l = layerForItem(c, it, time);
      if (position) l.props.transform.position.value = position.slice();
      c.layers.splice(at++, 0, l);
      made.push(l);
    }
  });
  M.ui.sel.layers = made.map((l) => l.id);
  M.ui.sel.keys.clear();
  M.emit('selection');
  return made;
};

// ---------------------------------------------------------------- new layers

/** 레이어 ▸ 새로 만들기 ▸ 단색 (Ctrl+Y): a solid item in the project and its layer. */
C.newSolid = ({ name, width, height, color = '#3a3a8c', adjustment = false } = {}) => {
  const c = needComp();
  if (!c) return null;
  const solidNames = Object.values(M.project.items).filter((x) => x.type === 'solid').map((x) => x.name);
  const base = adjustment ? '조정 레이어' : `${colorName(color)} 단색`;
  const item = makeSolid({ name: name || nextName(base, solidNames), width: width || c.width, height: height || c.height, color });
  let layer;
  M.edit(adjustment ? '새 조정 레이어' : '새 단색', () => {
    addItem(M.project, item);
    layer = newLayer(M.project, c, { type: 'solid', name: item.name, source: item.id, inPoint: 0, outPoint: c.duration, adjustment, labelKind: adjustment ? 'adjustment' : 'solid' });
    placeLayer(c, layer);
  });
  M.emit('items');
  return layer;
};

/** 조정 레이어 (Ctrl+Alt+Y): a white comp-size solid with the adjustment switch on. */
C.newAdjustment = () => C.newSolid({ color: '#ffffff', adjustment: true });

/** 널 개체 (Ctrl+Alt+Shift+Y): an invisible 100×100 layer to parent others to. */
C.newNull = () => {
  const c = needComp();
  if (!c) return null;
  let layer;
  M.edit('새 널 개체', () => {
    layer = newLayer(M.project, c, { type: 'null', name: nextName('널', usedNames(c)), inPoint: 0, outPoint: c.duration, labelKind: 'null' });
    placeLayer(c, layer);
  });
  return layer;
};

/** 텍스트 (Ctrl+Alt+Shift+T): a text layer in the middle of the comp (or at `position`). */
C.newText = ({ text = '텍스트', position = null, doc = {} } = {}) => {
  const c = needComp();
  if (!c) return null;
  let layer;
  M.edit('새 텍스트 레이어', () => {
    const size = Math.round(Math.max(24, Math.min(c.width, c.height) / 10));
    layer = newLayer(M.project, c, { type: 'text', name: text.split('\n')[0].slice(0, 40) || '텍스트', inPoint: 0, outPoint: c.duration }, textProps({ text, size, justify: 'center', ...doc }));
    if (position) layer.props.transform.position.value = position.slice();
    layer.autoName = true;
    placeLayer(c, layer);
  });
  return layer;
};

/** A shape layer, empty or with a first rectangle / ellipse group. */
C.newShape = ({ kind = null, size = [300, 300], center = null } = {}) => {
  const c = needComp();
  if (!c) return null;
  let layer;
  M.edit(kind ? `${kind === 'rect' ? '사각형' : '타원'} 그리기` : '새 모양 레이어', () => {
    layer = newLayer(M.project, c, { type: 'shape', name: nextName('모양 레이어', usedNames(c)), inPoint: 0, outPoint: c.duration }, { contents: [] });
    if (kind) layer.props.contents.push(newShapeGroup(kind, [], shapeStyle({ size, position: center ? [center[0] - c.width / 2, center[1] - c.height / 2] : [0, 0] })));
    placeLayer(c, layer);
  });
  return layer;
};

/** Add a rectangle / ellipse group to an existing shape layer (the shape tools with a shape layer selected). */
C.addShapeTo = (layer, kind, { size, center }) => {
  M.edit(`${kind === 'rect' ? '사각형' : '타원'} 그리기`, () => {
    // the drawn spot in the layer's own space
    const inv = layerMatrix(comp(), layer, M.time()).inverse();
    const p = inv.transformPoint(new DOMPoint(center[0], center[1]));
    const s = decompose(layerMatrix(comp(), layer, M.time()));
    layer.props.contents.unshift(newShapeGroup(kind, layer.props.contents, shapeStyle({ size: [size[0] / (s.scaleX || 1), size[1] / (s.scaleY || 1)], position: [p.x, p.y] })));
  });
};

const shapeStyle = (o) => ({
  ...o,
  fill: M.ui.shapeFill ? hexToColor(M.ui.shapeFill) : null,
  stroke: M.ui.shapeStrokeWidth > 0 && M.ui.shapeStroke ? hexToColor(M.ui.shapeStroke) : null,
  strokeWidth: M.ui.shapeStrokeWidth,
});

function colorName(hex) {
  const [r, g, b] = hexToColor(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 0.12) return max > 0.85 ? '흰색' : max < 0.15 ? '검정' : '회색';
  if (r >= g && r >= b) return g > 0.6 ? '노란색' : b > 0.5 ? '분홍' : '빨간색';
  if (g >= r && g >= b) return b > 0.6 ? '청록' : '녹색';
  return r > 0.5 ? '보라' : '파란색';
}

// ---------------------------------------------------------------- layer edits

C.deleteLayers = (ids = M.ui.sel.layers) => {
  const c = comp();
  if (!c || !ids.length) return;
  const gone = new Set(ids);
  M.edit(ids.length === 1 ? '레이어 삭제' : `레이어 ${ids.length}개 삭제`, () => {
    c.layers = c.layers.filter((l) => !gone.has(l.id));
    for (const l of c.layers) {
      if (gone.has(l.parent)) l.parent = null;
      if (l.matte && gone.has(l.matte.layer)) l.matte = null;
    }
  });
  M.ui.sel.layers = [];
  M.ui.sel.keys.clear();
  M.emit('selection');
};

/** 편집 ▸ 복제 (Ctrl+D): each copy goes right above its original and gets selected. */
C.duplicateLayers = (ids = M.ui.sel.layers) => {
  const c = comp();
  if (!c || !ids.length) return;
  const made = [];
  M.edit('복제', () => {
    for (const id of ids) {
      const l = layerById(c, id);
      if (!l) continue;
      const copy = cloneLayer(l);
      c.layers.splice(c.layers.indexOf(l), 0, copy);
      made.push(copy.id);
    }
  });
  M.selectLayers(made);
};

/** 편집 ▸ 레이어 분할 (Ctrl+Shift+D): at the time indicator; the later part goes above. */
C.splitLayers = (ids = M.ui.sel.layers) => {
  const c = comp();
  if (!c) return;
  const t = M.time();
  const list = (ids.length ? ids : c.layers.map((l) => l.id)).map((id) => layerById(c, id)).filter((l) => l && t > l.inPoint + 1e-6 && t < l.outPoint - 1e-6);
  if (!list.length) {
    toast('시간 표시기가 레이어 안에 있을 때 분할할 수 있습니다');
    return;
  }
  const made = [];
  M.edit('레이어 분할', () => {
    for (const l of list) {
      const copy = cloneLayer(l);
      l.outPoint = t;
      copy.inPoint = t;
      c.layers.splice(c.layers.indexOf(l), 0, copy);
      made.push(copy.id);
    }
  });
  M.selectLayers(made);
};

/** 프리컴포즈 (Ctrl+Shift+C): move the layers into a new comp and put that comp in their place. */
C.precompose = (ids = M.ui.sel.layers, { name } = {}) => {
  const c = comp();
  if (!c || !ids.length) return null;
  const moving = c.layers.filter((l) => ids.includes(l.id));
  const names = Object.values(M.project.items).map((x) => x.name);
  const nc = makeComp({ name: name || nextName('사전 구성', names), width: c.width, height: c.height, fps: c.fps, duration: c.duration, bgColor: c.bgColor });
  let pl;
  M.edit('프리컴포즈', () => {
    const at = Math.min(...moving.map((l) => c.layers.indexOf(l)));
    const set = new Set(ids);
    nc.layers = moving;
    for (const l of moving) if (l.parent && !set.has(l.parent)) l.parent = null;
    c.layers = c.layers.filter((l) => !set.has(l.id));
    for (const l of c.layers) if (set.has(l.parent)) l.parent = null;
    addItem(M.project, nc);
    pl = newLayer(M.project, c, { type: 'precomp', name: nc.name, source: nc.id, inPoint: 0, outPoint: c.duration, audio: true, labelKind: 'precomp' });
    c.layers.splice(at, 0, pl);
  });
  M.emit('items');
  M.selectLayers([pl.id]);
  return nc;
};

/** [ / ]: slide the layer so its in (or out) point lands on the time indicator. */
C.moveInTo = (which = 'in') => {
  const c = comp();
  const sel = M.selectedLayers();
  if (!c || !sel.length) return;
  const t = M.time();
  M.edit(which === 'in' ? '인 포인트를 시간 표시기로 이동' : '아웃 포인트를 시간 표시기로 이동', () => {
    for (const l of sel) {
      const d = t - (which === 'in' ? l.inPoint : l.outPoint);
      l.inPoint += d;
      l.outPoint += d;
      l.startTime += d;
    }
  });
};

/** Alt+[ / Alt+]: trim the in (or out) point to the time indicator. */
C.trimTo = (which = 'in') => {
  const c = comp();
  const sel = M.selectedLayers();
  if (!c || !sel.length) return;
  const t = M.time();
  M.edit(which === 'in' ? '인 포인트 자르기' : '아웃 포인트 자르기', () => {
    for (const l of sel) {
      if (which === 'in') l.inPoint = Math.min(t, l.outPoint - 1 / c.fps);
      else l.outPoint = Math.max(t + 1 / c.fps, l.inPoint + 1 / c.fps);
      clampLayerTimes(M.project, l, c.fps);
    }
  });
};

/** 레이어 ▸ 정렬: 'front' (Ctrl+Shift+]), 'forward' (Ctrl+]), 'backward' (Ctrl+[), 'back' (Ctrl+Shift+[). */
C.arrange = (how, ids = M.ui.sel.layers) => {
  const c = comp();
  if (!c || !ids.length) return;
  const set = new Set(ids);
  const label = { front: '레이어를 맨 앞으로 가져오기', forward: '레이어를 앞으로 가져오기', backward: '레이어를 뒤로 보내기', back: '레이어를 맨 뒤로 보내기' }[how];
  M.edit(label, () => {
    const L = c.layers;
    if (how === 'front' || how === 'back') {
      const sel = L.filter((l) => set.has(l.id));
      const rest = L.filter((l) => !set.has(l.id));
      c.layers = how === 'front' ? [...sel, ...rest] : [...rest, ...sel];
    } else if (how === 'forward') {
      for (let i = 1; i < L.length; i++) if (set.has(L[i].id) && !set.has(L[i - 1].id)) [L[i - 1], L[i]] = [L[i], L[i - 1]];
    } else {
      for (let i = L.length - 2; i >= 0; i--) if (set.has(L[i].id) && !set.has(L[i + 1].id)) [L[i + 1], L[i]] = [L[i], L[i + 1]];
    }
  });
};

/** Move layers to a list position (timeline drag); index counts in the list without them. */
C.moveLayersTo = (ids, index) => {
  const c = comp();
  if (!c) return;
  const set = new Set(ids);
  M.edit('레이어 순서 바꾸기', () => {
    const sel = c.layers.filter((l) => set.has(l.id));
    const rest = c.layers.filter((l) => !set.has(l.id));
    rest.splice(clamp(index, 0, rest.length), 0, ...sel);
    c.layers = rest;
  });
};

/**
 * 상위 및 링크: parent a layer, keeping where it is on screen (After Effects does this unless Alt
 * is held): its 변형 values (and keyframes) are re-expressed in the new parent's space.
 */
C.setParent = (layer, parentId, { keep = true } = {}) => {
  const c = comp();
  if (!c || layer.parent === parentId) return;
  if (parentId && (parentId === layer.id || descendants(c, layer.id).has(parentId))) {
    toast('자기 자신이나 자기 하위 레이어를 상위로 정할 수는 없습니다');
    return;
  }
  M.edit(parentId ? '상위 지정' : '상위 해제', () => {
    if (keep) {
      const t = M.time();
      const before = parentMatrix(c, layer, t);
      layer.parent = parentId || null;
      const after = parentMatrix(c, layer, t);
      // what maps old-parent space into new-parent space
      const map = after.inverse().multiply(before);
      const d = decompose(map);
      const tr = layer.props.transform;
      const mapPos = (v) => {
        const p = map.transformPoint(new DOMPoint(v[0], v[1]));
        return [p.x, p.y];
      };
      forValues(tr.position, mapPos);
      forValues(tr.rotation, (v) => v + d.rotation);
      forValues(tr.scale, (v) => [v[0] * d.scaleX, v[1] * d.scaleY]);
    } else layer.parent = parentId || null;
  });
};

/** Apply fn to a prop's static value and every keyframe value. */
function forValues(prop, fn) {
  if (prop.keys?.length) for (const k of prop.keys) k.v = fn(k.v);
  else prop.value = fn(prop.value);
}

/** 앵커 포인트를 레이어 내용 가운데에 배치 (Ctrl+Alt+Home), keeping the layer where it is. */
C.centerAnchor = (ids = M.ui.sel.layers) => {
  const c = comp();
  if (!c) return;
  M.edit('앵커 포인트를 가운데로', () => {
    for (const id of ids) {
      const l = layerById(c, id);
      if (!l) continue;
      const b = layerContentBounds(M.project, l, nowFor(l));
      if (!b) continue;
      moveAnchorTo(c, l, [b.x + b.w / 2, b.y + b.h / 2]);
    }
  });
};

/** Put the anchor at a layer-space point without moving the picture (the 앵커 포인트 도구 too). */
export function moveAnchorTo(c, l, anchor) {
  const t = M.time();
  const local = layerMatrix(c, l, t);
  const world = local.transformPoint(new DOMPoint(anchor[0], anchor[1]));
  const inParent = parentMatrix(c, l, t).inverse().transformPoint(world);
  setValue(l, 'transform.anchor', anchor);
  setValue(l, 'transform.position', [inParent.x, inParent.y]);
}

/** 레이어를 컴포지션에 맞추기 (Ctrl+Alt+F): scale and centre to fill the comp exactly. */
C.fitToComp = (ids = M.ui.sel.layers, how = 'both') => {
  const c = comp();
  if (!c) return;
  M.edit('컴포지션에 맞추기', () => {
    for (const id of ids) {
      const l = layerById(c, id);
      const b = l && layerContentBounds(M.project, l, nowFor(l));
      if (!b || !b.w || !b.h) continue;
      const sx = (c.width / b.w) * 100;
      const sy = (c.height / b.h) * 100;
      const s = how === 'width' ? [sx, sx] : how === 'height' ? [sy, sy] : [sx, sy];
      setValue(l, 'transform.anchor', [b.x + b.w / 2, b.y + b.h / 2]);
      setValue(l, 'transform.scale', s);
      setValue(l, 'transform.rotation', 0);
      l.parent = null;
      setValue(l, 'transform.position', [c.width / 2, c.height / 2]);
    }
  });
};

/** 변형 ▸ 재설정: the 변형 values a new layer starts with (keyframes removed). */
C.resetTransform = (ids = M.ui.sel.layers) => {
  const c = comp();
  if (!c) return;
  M.edit('변형 재설정', () => {
    for (const id of ids) {
      const l = layerById(c, id);
      if (!l) continue;
      const fresh = newLayer(M.project, c, { type: l.type, source: l.source });
      for (const k of TRANSFORM_KEYS) l.props.transform[k] = fresh.props.transform[k];
    }
  });
};

C.renameLayer = (id, name) => {
  const l = M.layer(id);
  if (!l || !name.trim()) return;
  M.edit('레이어 이름 바꾸기', () => {
    l.name = name.trim();
    l.autoName = false;
  });
};

/** A switch of several layers: 'enabled', 'audio', 'solo', 'locked', 'shy', 'motionBlur', 'threeD', 'adjustment', 'fx'. */
C.setSwitch = (ids, key, value) => {
  const names = { enabled: '비디오', audio: '오디오', solo: '솔로', locked: '잠금', shy: '숨기기', motionBlur: '모션 블러', threeD: '3D 레이어', adjustment: '조정 레이어', fx: '효과' };
  M.edit(`${names[key] || key} 스위치`, () => {
    for (const id of ids) {
      const l = M.layer(id);
      if (l) l[key] = value;
    }
  });
};

C.setBlend = (ids, mode) => {
  M.edit('혼합 모드', () => {
    for (const id of ids) {
      const l = M.layer(id);
      if (l) l.blend = mode;
    }
  });
};

C.setLabel = (ids, label) => {
  M.edit('레이블', () => {
    for (const id of ids) {
      const l = M.layer(id);
      if (l) l.label = label;
    }
  });
};

// ---------------------------------------------------------------- time

/** B / N: the work area's start / end at the time indicator. */
C.setWorkArea = (start, end) => {
  const c = comp();
  if (!c) return;
  const fps = c.fps;
  M.edit('작업 영역', () => {
    let s = clamp(start ?? c.workArea.start, 0, c.duration);
    let e = clamp(end ?? c.workArea.end, 0, c.duration);
    if (e - s < 1 / fps) {
      if (start != null) e = Math.min(c.duration, s + 1 / fps);
      else s = Math.max(0, e - 1 / fps);
    }
    c.workArea = { start: Math.round(s * fps) / fps, end: Math.round(e * fps) / fps };
  });
};

/** 컴포지션 ▸ 컴포지션을 작업 영역으로 자르기. */
C.trimCompToWorkArea = () => {
  const c = comp();
  if (!c) return;
  const { start, end } = c.workArea;
  M.edit('컴포지션을 작업 영역으로 자르기', () => {
    for (const l of c.layers) {
      l.startTime -= start;
      l.inPoint = Math.max(0, l.inPoint - start);
      l.outPoint = Math.min(end - start, l.outPoint - start);
    }
    c.layers = c.layers.filter((l) => l.outPoint > l.inPoint);
    c.duration = end - start;
    c.workArea = { start: 0, end: c.duration };
  });
  M.setTime(M.time() - start);
};

// ---------------------------------------------------------------- property helpers for the UI

/** Set a property of several layers to a value (one undo step), e.g. typed into the timeline. */
C.setProp = (layers, path, value, label) => {
  M.edit(label || '값 바꾸기', () => {
    for (const l of layers) if (getProp(l, path)) setValue(l, path, value);
  });
};

