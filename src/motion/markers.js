// Markers and layer time, as in After Effects:
//   composition markers (in the time ruler) and layer markers (on the layer bars): * on the numeric
//   keypad (or Shift+8) adds one at the current time (on the selected layers, else on the comp),
//   Alt+* adds one and opens 마커 설정, Shift+0..9 sets numbered comp markers and 0..9 jumps to them,
//   J / K also stop at markers; drag to move, double-click (tap on phones) for 마커 설정, Ctrl+click
//   to delete, right-click for a menu.
//   레이어 ▸ 시간: 시간 다시 매핑 사용 (Ctrl+Alt+T), 시간 반전 레이어 (Ctrl+Alt+R), 시간 늘이기…,
//   프레임 고정, 마지막 프레임 고정.
//
// Data: comp.markers / layer.markers = [{ id, t, dur, comment, label, no? }] (t: comp time for comp
// markers, layer time for layer markers so they move and stretch with the layer).
// Time remap: layer.props.timeRemap = Prop of the source time in seconds (render.js sourceTime).
// installMarkers(M) adds M.markers = { add(opts), dialog(marker, layer), remove(marker, layer), times() }.

import { h, uid, clamp, formatTimecode, parseTimecode } from '../util.js';
import { openModal, formRow, toast, showMenu, scrubNumber } from '../ui/common.js';
import { M } from './core.js';
import * as K from './keys.js';
import { LABELS, layerTime, compTime, sourceDuration, clampLayerTimes } from './model.js';
import { registerPropDef, registerGroup, VALUE_TYPES, PROP_DEFS, getProp } from './props.js';
import { sourceTime } from './render.js';
import { timelineHooks } from './ui/timeline.js';
import { shortcutHooks } from './ui/shortcuts.js';
import { valueHooks } from './ui/values.js';
import { mod } from './ui/keynames.js';
import { SHORTCUTS } from './ui/dialogs.js';

const MARKER_LABEL = 2; // 노란색 (After Effects' default marker colour)
const remappable = (l) => l && (l.type === 'precomp' || (l.type === 'footage' && M.item(l.source)?.kind !== 'audio'));

// ---------------------------------------------------------------- 시간 다시 매핑 (a property)

VALUE_TYPES.time = { dims: 1 };
registerPropDef('timeRemap', { name: '시간 다시 매핑', type: 'time', unit: '', step: 0.04, decimals: 3, min: 0 });
registerGroup({
  id: 'timeRemap',
  name: '시간 다시 매핑',
  order: 5,
  applies: (layer) => !!layer.props.timeRemap,
  nodes: () => [{ kind: 'prop', path: 'timeRemap', name: '시간 다시 매핑', def: PROP_DEFS.timeRemap }],
});

/** A source-time value shown as a timecode (drag or type it like other values). */
valueHooks.time = (MM, layer, { path, def }, live) => {
  const fps = () => M.comp()?.fps || 30;
  const read = () => K.currentValue(layer, path) ?? 0;
  let txn = null;
  const n = scrubNumber({ value: read(), step: 1 / fps(), min: def.min, decimals: 3,
    format: (v) => formatTimecode(v, fps()),
    parse: (s) => parseTimecode(String(s), fps()) ?? parseFloat(s),
    onStart: () => { if (!txn) txn = M.begin('시간 다시 매핑'); },
    onChange: (v) => live(Math.round(v * fps()) / fps()),
    onCommit: () => { txn?.end(); txn = null; } });
  return { el: h('span.mo-val', n), update: () => n.update(read()) };
};

// ---------------------------------------------------------------- marker data

const markersOf = (owner) => (owner.markers ||= []);
const newMarker = (t, opts = {}) => ({ id: uid('mk'), t, dur: 0, comment: '', label: MARKER_LABEL, ...opts });
/** Comp time of a marker (layer markers are kept in layer time). */
const markerTime = (m, layer) => (layer ? compTime(layer, m.t) : m.t);

/** Every marker of the open comp: [{ m, layer|null, t (comp time) }]. */
function allMarkers(c = M.comp()) {
  if (!c) return [];
  const out = (c.markers || []).map((m) => ({ m, layer: null, t: m.t }));
  for (const l of c.layers) for (const m of l.markers || []) out.push({ m, layer: l, t: compTime(l, m.t) });
  return out;
}

/** * : a marker at the current time on the selected layers, or on the comp when none is selected. */
function addMarker({ dialog = false, no = null, comp: onComp = false } = {}) {
  const c = M.comp();
  if (!c) return;
  const t = M.time();
  const layers = onComp || no != null ? [] : M.selectedLayers();
  let made = null;
  M.edit(layers.length ? '레이어 마커 추가' : '컴포지션 마커 추가', () => {
    if (layers.length) {
      for (const l of layers) {
        const lt = layerTime(l, t);
        const list = markersOf(l);
        if (list.some((m) => Math.abs(m.t - lt) < 0.5 / c.fps)) continue;
        made = { m: newMarker(lt), layer: l };
        list.push(made.m);
        list.sort((a, b) => a.t - b.t);
      }
    } else {
      const list = markersOf(c);
      if (no != null) {
        // Shift+0..9: the numbered marker moves here
        const old = list.find((m) => m.no === no);
        if (old) list.splice(list.indexOf(old), 1);
      } else if (list.some((m) => Math.abs(m.t - t) < 0.5 / c.fps)) return;
      made = { m: newMarker(t, no != null ? { no, comment: String(no) } : {}), layer: null };
      list.push(made.m);
      list.sort((a, b) => a.t - b.t);
    }
  });
  if (!made) toast('이 시간에는 이미 마커가 있습니다');
  else if (dialog) markerDialog(made.m, made.layer);
}

function removeMarker(m, layer) {
  const c = M.comp();
  M.edit('마커 삭제', () => {
    const list = layer ? layer.markers : c.markers;
    const i = list?.indexOf(m) ?? -1;
    if (i >= 0) list.splice(i, 1);
  });
}

function removeAll(layer) {
  const c = M.comp();
  M.edit('모든 마커 삭제', () => {
    if (layer) layer.markers = [];
    else c.markers = [];
  });
}

/** 마커 설정: time, duration, comment and label colour (Delete removes it). */
function markerDialog(m, layer) {
  const c = M.comp();
  if (!c) return;
  const time = h('input', { type: 'text', value: formatTimecode(markerTime(m, layer), c.fps) });
  const dur = h('input', { type: 'text', value: formatTimecode(m.dur || 0, c.fps) });
  const comment = h('input', { type: 'text', value: m.comment || '', placeholder: '예: 제목 등장' });
  const label = h('select', LABELS.map(([n], i) => h('option', { value: i, selected: (m.label ?? MARKER_LABEL) === i }, n)));
  openModal({
    title: layer ? `마커 설정 (레이어: ${layer.name})` : '마커 설정 (컴포지션)',
    body: h('div.mo-form', formRow('시간', time), formRow('지속 시간', dur), formRow('코멘트', comment), formRow('레이블', label)),
    buttons: [
      { label: '삭제', action: () => removeMarker(m, layer) },
      { label: '취소' },
      { label: '확인', primary: true, action: () => {
        const t = parseTimecode(time.value, c.fps);
        const d = parseTimecode(dur.value, c.fps);
        M.edit('마커 설정', () => {
          if (t != null) m.t = layer ? layerTime(layer, clamp(t, 0, c.duration)) : clamp(t, 0, c.duration);
          m.dur = Math.max(0, d ?? 0);
          m.comment = comment.value;
          m.label = +label.value;
          const list = layer ? layer.markers : c.markers;
          list.sort((a, b) => a.t - b.t);
        });
      } },
    ],
  });
  setTimeout(() => comment.focus(), 50);
}

function markerMenu(m, layer, x, y) {
  showMenu([
    { label: '마커 설정…', action: () => markerDialog(m, layer) },
    { label: '이 마커 삭제', key: `${mod}클릭`, action: () => removeMarker(m, layer) },
    { label: layer ? '이 레이어의 모든 마커 삭제' : '모든 컴포지션 마커 삭제', action: () => removeAll(layer) },
  ], x, y);
}

// ---------------------------------------------------------------- drawing and dragging in the timeline

/** One marker element: a small tab with its comment; drag to move it. */
function markerEl(m, layer, getApi, onClick) {
  const col = LABELS[m.label ?? MARKER_LABEL]?.[1] || '#e4d84c';
  const el = h(`div.mo-mk${layer ? '.layer' : ''}`, { style: { '--mk': col }, title: `${m.comment ? `${m.comment} · ` : ''}${formatTimecode(markerTime(m, layer), M.fps())}` },
    m.dur > 0 ? h('i.mo-mk-dur') : null, h('b'), m.comment ? h('span', m.comment) : null);
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      removeMarker(m, layer);
      return;
    }
    const api = getApi();
    const x0 = e.clientX;
    const t0 = m.t;
    const fps = M.fps();
    let txn = null;
    const move = (ev) => {
      if (!txn && Math.abs(ev.clientX - x0) < 4) return;
      txn ||= M.begin('마커 이동');
      const v = api.view();
      const dt = ((ev.clientX - x0) / v.width) * (v.end - v.start) / (layer?.stretch || 1);
      m.t = Math.round((t0 + dt) * fps) / fps;
      M.changed('marker');
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (txn) {
        (layer ? layer.markers : M.comp().markers)?.sort((a, b) => a.t - b.t);
        txn.end();
      } else if (ev.type === 'pointerup') onClick(e);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  el.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    markerDialog(m, layer);
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    markerMenu(m, layer, e.clientX, e.clientY);
  });
  return el;
}

const sigOf = (list, extra) => `${list.map((m) => `${m.id}:${m.t}:${m.dur}:${m.label}:${m.comment}`).join(',')}|${extra}`;

function installTimeline() {
  const api = () => M.timeline.api;
  // a tap on a marker (touch) opens 마커 설정; a click just moves the time indicator there
  const click = (m, layer) => (e) => {
    if (e.pointerType === 'touch') markerDialog(m, layer);
    else M.setTime(markerTime(m, layer));
  };
  let box = null;
  let sig = '';
  timelineHooks.paint.push((tl) => {
    const c = M.comp();
    const ruler = M.timeline.querySelector('.mo-ruler-box');
    if (!ruler) return;
    if (!box || !box.isConnected) {
      box = h('div.mo-mks');
      ruler.append(box);
      sig = '';
    }
    const v = tl.view();
    const list = c?.markers || [];
    const s = sigOf(list, `${c?.id}|${v.start}|${v.end}|${v.width}`);
    if (s === sig) return;
    sig = s;
    box.replaceChildren(...list.map((m) => {
      const el = markerEl(m, null, api, click(m, null));
      el.style.left = `${tl.tx(m.t)}px`;
      if (m.dur > 0) el.style.setProperty('--mk-w', `${tl.tx(m.t + m.dur) - tl.tx(m.t)}px`);
      return el;
    }));
  });
  timelineHooks.bar.push((bar, layer, tx) => {
    const row = bar.parentElement;
    if (!row) return;
    const list = layer.markers || [];
    const s = sigOf(list, `${tx(0)}|${tx(1)}|${layer.startTime}|${layer.stretch}|${layer.inPoint}|${layer.outPoint}|${!!layer.props.timeRemap}`);
    if (bar.dataset.mks === s) return;
    bar.dataset.mks = s;
    // what the layer's time is (After Effects' 인 / 아웃 / 지속 시간 / 늘이기 columns), on hover
    bar.title = layerTimeText(layer);
    let lbox = row.querySelector(':scope > .mo-mks');
    if (!list.length) {
      lbox?.remove();
      return;
    }
    if (!lbox) {
      lbox = h('div.mo-mks');
      row.append(lbox);
    }
    lbox.replaceChildren(...list.map((m) => {
      const el = markerEl(m, layer, api, click(m, layer));
      el.style.left = `${tx(compTime(layer, m.t))}px`;
      if (m.dur > 0) el.style.setProperty('--mk-w', `${tx(compTime(layer, m.t + m.dur)) - tx(compTime(layer, m.t))}px`);
      return el;
    }));
  });
}

function layerTimeText(l) {
  const fps = M.fps();
  const tc = (t) => formatTimecode(t, fps);
  const parts = [`인 ${tc(l.inPoint)}`, `아웃 ${tc(l.outPoint)}`, `지속 시간 ${tc(l.outPoint - l.inPoint)}`];
  if ((l.stretch || 1) !== 1) parts.push(`늘이기 ${Math.round((l.stretch || 1) * 1000) / 10}%`);
  if (l.props.timeRemap) parts.push('시간 다시 매핑');
  return parts.join(' · ');
}

// ---------------------------------------------------------------- layer time commands

/** 시간 다시 매핑 사용 (Ctrl+Alt+T): on with keyframes at the in and out points, or off again. */
function toggleTimeRemap() {
  const ls = M.selectedLayers().filter(remappable);
  if (!ls.length) {
    toast('푸티지(영상) 레이어나 프리컴포지션 레이어를 선택하세요');
    return;
  }
  const on = !ls[0].props.timeRemap;
  const c = M.comp();
  M.edit(on ? '시간 다시 매핑 사용' : '시간 다시 매핑 끄기', () => {
    for (const l of ls) {
      if (!on) {
        delete l.props.timeRemap;
        clampLayerTimes(M.project, l, c.fps);
        continue;
      }
      if (l.props.timeRemap) continue;
      const a = layerTime(l, l.inPoint);
      const b = layerTime(l, l.outPoint - 1 / c.fps);
      const def = PROP_DEFS.timeRemap;
      l.props.timeRemap = { value: a, keys: [K.newKey(a, a, def), K.newKey(b, b, def)] };
    }
  });
  if (on) {
    for (const l of ls) M.ui.reveal[l.id] = ['timeRemap'];
    M.emit('expand');
    toast('시간 다시 매핑: 키프레임 값을 바꾸면 그 시점에 보이는 원본 프레임이 바뀝니다. 레이어 끝을 끌어 길이를 늘일 수 있습니다.');
  }
}

/** 프레임 고정 / 마지막 프레임 고정: time remap holding one source frame. */
function freezeFrame(last = false) {
  const ls = M.selectedLayers().filter(remappable);
  if (!ls.length) {
    toast('푸티지(영상) 레이어나 프리컴포지션 레이어를 선택하세요');
    return;
  }
  const c = M.comp();
  M.edit(last ? '마지막 프레임 고정' : '프레임 고정', () => {
    for (const l of ls) {
      const def = PROP_DEFS.timeRemap;
      if (last) {
        // play to the out point, then hold its last frame until the end of the comp
        const endLt = layerTime(l, l.outPoint - 1 / c.fps);
        const v = sourceTime(l, endLt);
        const k0 = K.newKey(layerTime(l, l.inPoint), sourceTime(l, layerTime(l, l.inPoint)), def);
        const k1 = K.newKey(endLt, v, def);
        k1.o = { ...k1.o, type: 'hold' };
        l.props.timeRemap = { value: v, keys: [k0, k1] };
        l.outPoint = c.duration;
      } else {
        const lt = K.snapLT(l, K.nowFor(l));
        const v = sourceTime(l, lt);
        const k = K.newKey(lt, v, def);
        k.i = { ...k.i, type: 'hold' };
        k.o = { ...k.o, type: 'hold' };
        l.props.timeRemap = { value: v, keys: [k] };
      }
    }
  });
  for (const l of ls) M.ui.reveal[l.id] = ['timeRemap'];
  M.emit('expand');
}

/** 시간 반전 레이어 (Ctrl+Alt+R): the layer plays backwards (through 시간 다시 매핑). */
function reverseLayer() {
  const ls = M.selectedLayers().filter(remappable);
  if (!ls.length) {
    toast('푸티지(영상) 레이어나 프리컴포지션 레이어를 선택하세요');
    return;
  }
  const c = M.comp();
  M.edit('시간 반전 레이어', () => {
    for (const l of ls) {
      const def = PROP_DEFS.timeRemap;
      const a = layerTime(l, l.inPoint);
      const b = layerTime(l, l.outPoint - 1 / c.fps);
      const va = sourceTime(l, a);
      const vb = sourceTime(l, b);
      l.props.timeRemap = { value: vb, keys: [K.newKey(a, vb, def), K.newKey(b, va, def)] };
    }
  });
  for (const l of ls) M.ui.reveal[l.id] = ['timeRemap'];
  M.emit('expand');
}

/** 시간 늘이기: a new speed (늘이기 비율) or length, keeping the in point, the current frame or the out point in place. */
function stretchDialog() {
  const ls = M.selectedLayers();
  const c = M.comp();
  if (!ls.length || !c) {
    toast('레이어를 먼저 선택하세요');
    return;
  }
  const l0 = ls[0];
  const s0 = l0.stretch || 1;
  const len0 = l0.outPoint - l0.inPoint;
  const srcDur = sourceDuration(M.project, l0);
  const pct = h('input', { type: 'number', value: Math.round(s0 * 1000) / 10, min: 1, max: 10000, step: 1 });
  const dur = h('input', { type: 'text', value: formatTimecode(len0, c.fps) });
  pct.addEventListener('input', () => { dur.value = formatTimecode(len0 * (+pct.value / 100) / s0, c.fps); });
  dur.addEventListener('change', () => {
    const d = parseTimecode(dur.value, c.fps);
    if (d > 0) pct.value = String(Math.round((d / len0) * s0 * 1000) / 10);
  });
  const hold = h('div.mo-radios', [['in', '레이어 인 포인트'], ['now', '현재 프레임'], ['out', '레이어 아웃 포인트']].map(([v, l], i) =>
    h('label.mo-check', h('input', { type: 'radio', name: 'mo-hold', value: v, checked: !i }), ` ${l}`)));
  openModal({
    title: '시간 늘이기',
    body: h('div.mo-form',
      formRow('원래 지속 시간', h('span', Number.isFinite(srcDur) ? formatTimecode(srcDur, c.fps) : formatTimecode(len0 / s0, c.fps))),
      formRow('늘이기 비율', pct, ' %'),
      formRow('새 지속 시간', dur),
      formRow('위치 고정', hold),
      h('p.mo-hint', '200%는 두 배로 느려지고(길어지고), 50%는 두 배로 빨라집니다. 키프레임과 레이어 마커도 함께 늘어납니다.')),
    buttons: [{ label: '취소' }, { label: '확인', primary: true, action: () => {
      const s = +pct.value / 100;
      if (!(s > 0)) {
        toast('늘이기 비율을 확인하세요');
        return false;
      }
      const how = hold.querySelector('input:checked')?.value || 'in';
      M.edit('시간 늘이기', () => {
        for (const l of ls) {
          const old = l.stretch || 1;
          const pivot = how === 'now' ? M.time() : how === 'out' ? l.outPoint : l.inPoint;
          const lt = layerTime(l, pivot);
          const k = s / old;
          l.inPoint = pivot + (l.inPoint - pivot) * k;
          l.outPoint = pivot + (l.outPoint - pivot) * k;
          l.stretch = s;
          l.startTime = pivot - lt * s;
          clampLayerTimes(M.project, l, c.fps);
        }
      });
      return true;
    } }],
  });
}

// ---------------------------------------------------------------- menus and keys

/** Previous / next stop for J / K: keyframes and markers (of the selected layers, or all). */
function neighbourTime(dir) {
  const now = M.time();
  const eps = 0.5 / M.fps();
  const sel = M.selectedLayers();
  const times = allMarkers().filter((x) => !x.layer || !sel.length || sel.includes(x.layer)).map((x) => x.t);
  const k = K.neighbourKeyTime(dir);
  if (k != null) times.push(k);
  const cand = dir < 0 ? times.filter((t) => t < now - eps) : times.filter((t) => t > now + eps);
  if (!cand.length) return null;
  return dir < 0 ? Math.max(...cand) : Math.min(...cand);
}

function installMenus() {
  const noLayer = () => !M.selectedLayers().some(remappable);
  M.extendMenu('레이어', (items) => {
    const timeItems = [
      '-',
      { label: '시간 다시 매핑 사용', key: `${mod}Alt+T`, checked: !!M.selectedLayers()[0]?.props.timeRemap, disabled: noLayer(), action: toggleTimeRemap },
      { label: '시간 반전 레이어', key: `${mod}Alt+R`, disabled: noLayer(), action: reverseLayer },
      { label: '시간 늘이기…', action: stretchDialog },
      { label: '프레임 고정', disabled: noLayer(), action: () => freezeFrame(false) },
      { label: '마지막 프레임 고정', disabled: noLayer(), action: () => freezeFrame(true) },
    ];
    const markerItems = { label: '마커', disabled: !M.comp(), submenu: [
      { label: '마커 추가', key: '*', action: () => addMarker() },
      { label: '마커 추가 및 설정…', key: 'Alt+*', action: () => addMarker({ dialog: true }) },
      { label: '컴포지션 마커 추가', key: 'Shift+0~9', action: () => addMarker({ comp: true }) },
      '-',
      { label: '모든 레이어 마커 삭제', disabled: !M.selectedLayers().some((l) => l.markers?.length), action: () => M.edit('모든 마커 삭제', () => { for (const l of M.selectedLayers()) l.markers = []; }) },
      { label: '모든 컴포지션 마커 삭제', disabled: !M.comp()?.markers?.length, action: () => removeAll(null) },
    ] };
    const out = items.map((it) => (it?.label === '시간' && Array.isArray(it.submenu) ? { ...it, submenu: [...it.submenu, ...timeItems] } : it));
    const at = out.findIndex((it) => it?.label === '시간');
    out.splice(at < 0 ? out.length : at + 1, 0, markerItems);
    return out;
  });
}

function installKeys() {
  shortcutHooks.push((e, combo) => {
    const c = M.comp();
    if (!c) return false;
    const star = e.code === 'NumpadMultiply' || (e.key === '*' && !e.ctrlKey && !e.metaKey);
    if (star) {
      addMarker({ dialog: e.altKey });
      return true;
    }
    if (/^Shift\+Digit\d$/.test(combo)) {
      addMarker({ no: +combo.slice(-1) });
      return true;
    }
    if (/^Digit\d$/.test(combo)) {
      const m = (c.markers || []).find((x) => x.no === +combo.slice(-1));
      if (m) M.setTime(m.t);
      return !!m;
    }
    if (combo === 'KeyJ' || combo === 'KeyK') {
      const t = neighbourTime(combo === 'KeyJ' ? -1 : 1);
      if (t != null) M.setTime(t);
      return true;
    }
    if (combo === 'Ctrl+Alt+KeyT') { toggleTimeRemap(); return true; }
    if (combo === 'Ctrl+Alt+KeyR') { reverseLayer(); return true; }
    return false;
  });
}

export function installMarkers(MM = M) {
  SHORTCUTS.push(['마커와 시간', [['* (숫자 키패드) · Shift+8', '마커 추가 (레이어를 고르면 레이어 마커)'], ['Alt+*', '마커 추가 후 마커 설정'], ['Shift+0~9  /  0~9', '번호 붙은 컴포지션 마커 / 그 마커로 이동'], ['J / K', '이전 / 다음 키프레임·마커로 이동'], [`${mod}Alt+T`, '시간 다시 매핑 사용'], [`${mod}Alt+R`, '시간 반전 레이어']]]);
  installTimeline();
  installMenus();
  installKeys();
  MM.markers = { add: addMarker, neighbour: neighbourTime, dialog: markerDialog, remove: removeMarker, all: allMarkers, timeRemap: toggleTimeRemap, freeze: freezeFrame, stretch: stretchDialog, reverse: reverseLayer };
}
