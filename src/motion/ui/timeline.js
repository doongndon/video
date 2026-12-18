// 타임라인 panel: comp tabs, current time, the layer outline with switches, 모드 and 상위 및 링크
// columns, twirled-open property rows (stopwatch, values, keyframe navigator) and the time graph
// (ruler, work area, layer bars, keyframes, the current time indicator).
//
// createTimeline(M) → element; the panel keeps itself up to date from M's events. Rows are rebuilt
// when what is listed changes and refreshed in place otherwise (so a drag survives redraws).
// Extension: valueHooks[type] (values.js) for other value kinds; timelineHooks.groupMenu(node, layer)
// → extra menu items for a group row's 추가 button.

import { h, clamp, formatTimecode, parseTimecode } from '../../util.js';
import { showMenu, toast, inlineEdit } from '../../ui/common.js';
import { icon } from '../../ui/icons.js';
import { M } from '../core.js';
import { C } from '../commands.js';
import { LABELS, BLEND_MODES, BLEND_GROUPS, layerNo, compTime, descendants, clampLayerTimes } from '../model.js';
import { propTree, getProp, isAnimated, defOf, cloneValue } from '../props.js';
import * as K from '../keys.js';
import { SHAPE_TYPES, ADD_MENU, newShapeItem } from '../shapes.js';
import { keyframeMenu } from './keymenu.js';
import { valueEditor, valueHooks } from './values.js';

export const timelineHooks = { propValue: valueHooks, groupMenu: null, paint: [], bar: [], layerCells: [], rows: null, altStopwatch: null };
// rows(list) → list: add rows (rows with build(r) → { el, update } build themselves; expression rows)
// altStopwatch(layer, path, def): Alt+click on a stopwatch (표현식, ui/exprui.js)
// layerCells: [{ head: () => element, cell: (layer) => { el, update() } }] columns after 모드 (트랙 매트)
// paint(api) after the ruler and time indicator are drawn; bar(barEl, layer, tx) after a layer bar is
// placed (markers.js draws composition and layer markers through these)

const LEFT_W = 560;

export function createTimeline() {
  const views = new Map(); // comp id → { start, end }
  const tabs = h('div.mo-tl-tabs');
  const tc = h('button.mo-tc', { title: '현재 시간 (눌러서 입력, 끌어서 바꾸기)' });
  const frameNo = h('span.mo-tc-sub');
  const shyBtn = h('button.mo-sw-master', { title: "'숨기기' 스위치가 설정된 레이어를 타임라인에서 숨기기", 'aria-label': '숨기기 레이어 감추기', onclick: () => { M.ui.hideShy = !M.ui.hideShy; schedule(true); } }, icon('shy', 15));
  const mbBtn = h('button.mo-sw-master', { title: "모션 블러 스위치가 설정된 모든 레이어에 모션 블러 사용", 'aria-label': '모션 블러 사용', onclick: () => { const c = M.comp(); if (c) M.edit('모션 블러 사용', () => { c.motionBlur = c.motionBlur === false; }); } }, icon('motionBlur', 15));
  const ruler = h('canvas.mo-ruler');
  const workBar = h('div.mo-workarea', h('i.wa-l'), h('i.wa-r'));
  const ctiHead = h('div.mo-cti-head');
  const rulerBox = h('div.mo-ruler-box', workBar, ruler, ctiHead);
  const colHead = h('div.mo-colhead',
    h('span.c-av', icon('eye', 13), icon('audio', 13), icon('solo', 13), icon('lock', 13)),
    h('span.c-label', ''),
    h('span.c-no', '#'),
    h('span.c-name', '레이어 이름'),
    h('span.c-sw', icon('shy', 13), icon('fx', 13), icon('motionBlur', 13), icon('adjustLayer', 13), icon('cube', 13)),
    h('span.c-mode', '모드'),
    ...timelineHooks.layerCells.map((c) => c.head()),
    h('span.c-parent', '상위 및 링크'));
  const head = h('div.mo-tl-head',
    h('div.mo-tl-headl', h('div.mo-tl-time', tc, frameNo, h('span.grow'), shyBtn, mbBtn), colHead),
    h('div.mo-tl-headr', rulerBox));
  const rowsEl = h('div.mo-rows');
  const ctiLine = h('div.mo-cti-line');
  const marquee = h('div.mo-marquee', { hidden: true });
  const body = h('div.mo-tl-body', rowsEl, h('div.mo-tl-overlay', ctiLine, marquee));
  const zoom = h('input.mo-tl-zoom', { type: 'range', min: 0, max: 100, step: 1, value: 0, 'aria-label': '타임라인 확대/축소', title: '시간 확대/축소 (= / -)' });
  const foot = h('div.mo-tl-foot', h('span.mo-hint', '레이어를 열려면 ▶ · 속성만 보기: P S R T A U · 키프레임 추가: Alt+Shift+P/S/R/T/A · F9: 천천히 들어오고 나가기'), h('span.grow'), icon('zoomOut', 14), zoom, icon('zoomIn', 14));
  const empty = h('div.mo-tl-empty', h('p', '컴포지션이 열려 있지 않습니다.'), h('button.primary', { onclick: () => M.dialogs.newComp() }, '새 컴포지션 만들기'), h('button', { onclick: () => M.sample() }, '샘플 열기'));
  const el = h('div.mo-timeline', { tabindex: -1 }, tabs, head, body, foot, empty);

  // ---------------------------------------------------------------- time ↔ x
  let trackW = 600;
  const view = () => {
    const c = M.comp();
    if (!c) return { start: 0, end: 10 };
    let v = views.get(c.id);
    if (!v || v.end > c.duration + 1e-6 || v.end - v.start < 1 / c.fps) {
      v = { start: 0, end: c.duration };
      views.set(c.id, v);
    }
    return v;
  };
  const pxPerSec = () => trackW / Math.max(1e-6, view().end - view().start);
  const tx = (t) => (t - view().start) * pxPerSec();
  const xt = (x) => view().start + x / pxPerSec();
  const snapT = (t) => {
    const fps = M.fps();
    return Math.round(t * fps) / fps;
  };

  function setZoomFromSlider() {
    const c = M.comp();
    if (!c) return;
    const f = +zoom.value / 100;
    // 0: whole comp; 100: about 10 frames on screen
    const minSpan = Math.min(c.duration, 10 / c.fps);
    const span = c.duration * Math.pow(minSpan / c.duration, f);
    const v = view();
    const mid = clamp(M.time(), v.start, v.end);
    const rel = (mid - v.start) / Math.max(1e-6, v.end - v.start);
    let start = mid - span * rel;
    start = clamp(start, 0, Math.max(0, c.duration - span));
    views.set(c.id, { start, end: start + span });
    paintTime();
    refresh();
  }
  zoom.addEventListener('input', setZoomFromSlider);
  function zoomBy(dir) {
    zoom.value = String(clamp(+zoom.value + dir * 10, 0, 100));
    setZoomFromSlider();
  }
  function syncZoomSlider() {
    const c = M.comp();
    if (!c) return;
    const v = view();
    const minSpan = Math.min(c.duration, 10 / c.fps);
    const span = v.end - v.start;
    zoom.value = String(minSpan >= c.duration ? 0 : Math.round((Math.log(span / c.duration) / Math.log(minSpan / c.duration)) * 100));
  }
  function pan(dt) {
    const c = M.comp();
    if (!c) return;
    const v = view();
    const span = v.end - v.start;
    const start = clamp(v.start + dt, 0, Math.max(0, c.duration - span));
    views.set(c.id, { start, end: start + span });
    paintTime();
    refresh();
  }

  // ---------------------------------------------------------------- tabs and time display
  function paintTabs() {
    tabs.replaceChildren(...M.ui.openComps.map((id) => {
      const c = M.item(id);
      if (!c) return null;
      return h(`div.mo-tl-tab${id === M.ui.compId ? '.on' : ''}`, { onclick: () => M.openComp(id), title: c.name },
        h('span', c.name),
        h('button.mo-x', { 'aria-label': '닫기', title: '타임라인 닫기', onclick: (e) => { e.stopPropagation(); M.closeComp(id); } }, icon('close', 11)));
    }));
  }
  function paintTime() {
    const c = M.comp();
    if (!c) return;
    const t = M.time();
    tc.textContent = formatTimecode(t, c.fps);
    frameNo.textContent = `${String(Math.round(t * c.fps)).padStart(5, '0')} (${c.fps} fps)`;
    const x = tx(t);
    const inView = x >= -1 && x <= trackW + 1;
    ctiLine.hidden = !inView;
    ctiHead.hidden = !inView;
    ctiLine.style.transform = `translateX(${x}px)`;
    ctiHead.style.transform = `translateX(${x}px)`;
    const wa = c.workArea;
    workBar.style.left = `${Math.max(0, tx(wa.start))}px`;
    workBar.style.width = `${Math.max(2, tx(wa.end) - Math.max(0, tx(wa.start)))}px`;
    drawRuler();
    shyBtn.classList.toggle('on', M.ui.hideShy);
    mbBtn.classList.toggle('on', c.motionBlur !== false);
    for (const fn of timelineHooks.paint) fn(el.api);
  }

  tc.addEventListener('click', () => {
    const c = M.comp();
    if (!c) return;
    const input = h('input.mo-tc-input', { type: 'text', value: formatTimecode(M.time(), c.fps) });
    tc.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (ok) {
        const t = parseTimecode(input.value.replace(/\+/g, ''), c.fps);
        if (t != null) M.setTime(t);
      }
      input.replaceWith(tc);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  });

  // ---------------------------------------------------------------- ruler
  function drawRuler() {
    const c = M.comp();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(trackW));
    const hgt = Math.max(1, ruler.clientHeight || 22);
    if (ruler.width !== Math.round(w * dpr) || ruler.height !== Math.round(hgt * dpr)) {
      ruler.width = Math.round(w * dpr);
      ruler.height = Math.round(hgt * dpr);
    }
    const g = ruler.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, hgt);
    if (!c) return;
    const pps = pxPerSec();
    // a label every ~90 px: in frames when zoomed in, seconds otherwise
    const steps = [1 / c.fps, 2 / c.fps, 5 / c.fps, 10 / c.fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    const step = steps.find((s) => s * pps >= 80) || 600;
    const minor = step / 5;
    g.strokeStyle = '#6a6a6a';
    g.fillStyle = '#a8a8a8';
    g.font = '10px system-ui, sans-serif';
    g.textBaseline = 'top';
    const v = view();
    for (let t = Math.floor(v.start / minor) * minor; t <= v.end + 1e-9; t += minor) {
      const x = Math.round(tx(t)) + 0.5;
      const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      g.beginPath();
      g.moveTo(x, hgt);
      g.lineTo(x, hgt - (major ? 9 : 4));
      g.stroke();
      if (major) {
        // After Effects style: 01:15f inside a second, 02s on whole seconds, 1:30 past a minute
        const fr = Math.round(t * c.fps);
        const sec = Math.floor(fr / Math.round(c.fps));
        const f = fr - sec * Math.round(c.fps);
        const label = step < 1 ? `${String(sec).padStart(2, '0')}:${String(f).padStart(2, '0')}f` : t >= 60 ? `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}` : `${String(Math.round(t)).padStart(2, '0')}s`;
        g.fillText(label, x + 3, 2);
      }
    }
  }

  // scrub the time on the ruler; drag the work area bar and its ends
  rulerBox.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !M.comp()) return;
    e.preventDefault();
    const r = rulerBox.getBoundingClientRect();
    const onWork = e.target.closest('.mo-workarea');
    const c = M.comp();
    if (onWork) {
      const which = e.target.classList.contains('wa-l') ? 'start' : e.target.classList.contains('wa-r') ? 'end' : 'both';
      const t0 = xt(e.clientX - r.left);
      const wa0 = { ...c.workArea };
      const txn = M.begin('작업 영역');
      drag(e, (ev) => {
        const d = snapT(xt(ev.clientX - r.left) - t0);
        if (which === 'start') c.workArea.start = clamp(wa0.start + d, 0, c.workArea.end - 1 / c.fps);
        else if (which === 'end') c.workArea.end = clamp(wa0.end + d, c.workArea.start + 1 / c.fps, c.duration);
        else {
          const len = wa0.end - wa0.start;
          c.workArea.start = clamp(wa0.start + d, 0, c.duration - len);
          c.workArea.end = c.workArea.start + len;
        }
        M.changed('workarea');
      }, () => txn.end());
      return;
    }
    M.stop?.();
    const set = (ev) => M.setTime(xt(clamp(ev.clientX - r.left, 0, trackW)));
    set(e);
    drag(e, set);
  });
  rulerBox.addEventListener('dblclick', (e) => {
    if (!e.target.closest('.mo-workarea')) return;
    const c = M.comp();
    if (c) C.setWorkArea(0, c.duration);
  });

  /** Follow the pointer on the window until it is released. */
  function drag(e, move, up = null) {
    let moved = false;
    const mv = (ev) => {
      moved = true;
      move(ev);
    };
    const fin = (ev) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', fin);
      window.removeEventListener('pointercancel', fin);
      interacting = false;
      up?.(ev, moved);
      schedule();
    };
    interacting = true;
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', fin);
    window.addEventListener('pointercancel', fin);
  }

  // ---------------------------------------------------------------- rows
  let rows = [];
  let rowInfo = [];
  let sig = '';
  let interacting = false;

  /** What the outline lists now: layer rows and, under open layers, group and property rows. */
  function collectRows() {
    const c = M.comp();
    if (!c) return [];
    const out = [];
    for (const layer of c.layers) {
      if (M.ui.hideShy && layer.shy) continue;
      out.push({ kind: 'layer', layer, key: layer.id });
      const reveal = M.ui.reveal[layer.id];
      if (reveal) {
        for (const path of reveal) {
          const node = findNodeIn(propTree(layer), path);
          if (node) out.push({ kind: 'prop', layer, node, depth: 1, key: `${layer.id}|${path}` });
        }
        continue;
      }
      if (!M.ui.expanded.has(layer.id)) continue;
      const rec = (nodes, depth) => {
        for (const node of nodes) {
          const key = `${layer.id}|${node.path}`;
          if (node.kind === 'prop') out.push({ kind: 'prop', layer, node, depth, key });
          else {
            out.push({ kind: 'group', layer, node, depth, key });
            if (M.ui.expanded.has(key)) rec(node.children || [], depth + 1);
          }
        }
      };
      rec(propTree(layer), 1);
    }
    return timelineHooks.rows ? timelineHooks.rows(out) : out;
  }

  const findNodeIn = (nodes, path) => {
    for (const n of nodes) {
      if (n.path === path) return n;
      const hit = n.children && findNodeIn(n.children, path);
      if (hit) return hit;
    }
    return null;
  };

  function rowSig(list) {
    return list.map((r) => {
      if (r.kind === 'prop') {
        const p = getProp(r.layer, r.node.path);
        return `${r.key}:${isAnimated(p) ? 'a' : 's'}:${p?.unlinked ? 'u' : ''}`;
      }
      return r.key;
    }).join(',') + `|${M.ui.compId}|${M.ui.sel.layers.join(',')}`;
  }

  function rebuild() {
    const list = collectRows();
    sig = rowSig(list);
    rowInfo = list;
    rows = list.map((r) => buildRow(r));
    rowsEl.replaceChildren(...rows.map((r) => r.el));
    refresh();
  }

  /** Update positions and values without rebuilding the rows. */
  function refresh() {
    for (const r of rows) r.update();
    paintTime();
  }

  let raf = 0;
  let wantRebuild = false;
  function schedule(full = false) {
    if (full) wantRebuild = true;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const c = M.comp();
      el.classList.toggle('no-comp', !c);
      paintTabs();
      measure();
      const list = collectRows();
      if (!interacting && (wantRebuild || rowSig(list) !== sig)) rebuild();
      else refresh();
      wantRebuild = false;
    });
  }

  function measure() {
    const r = rulerBox.getBoundingClientRect();
    if (r.width > 0) trackW = r.width;
  }

  // ---------------------------------------------------------------- one row
  function buildRow(r) {
    if (r.build) return r.build(r);
    if (r.kind === 'layer') return layerRow(r.layer);
    if (r.kind === 'group') return groupRow(r);
    return propRow(r);
  }

  const selected = (layer) => M.ui.sel.layers.includes(layer.id);

  function clickLayer(layer, e) {
    if (e.ctrlKey || e.metaKey) M.toggleLayer(layer.id);
    else if (e.shiftKey && M.ui.sel.layers.length) {
      const c = M.comp();
      const a = c.layers.findIndex((l) => l.id === M.ui.sel.layers.at(-1));
      const b = c.layers.indexOf(layer);
      const ids = c.layers.slice(Math.min(a, b), Math.max(a, b) + 1).map((l) => l.id);
      M.selectLayers(ids, { add: true });
    } else if (!selected(layer)) M.selectLayers([layer.id]);
  }

  function toggleExpand(key, all = false) {
    if (M.ui.expanded.has(key)) M.ui.expanded.delete(key);
    else M.ui.expanded.add(key);
    // the twirl of a layer clears its P/S/R… view
    const lid = key.split('|')[0];
    if (!key.includes('|')) delete M.ui.reveal[lid];
    if (all && M.ui.expanded.has(key)) {
      const layer = M.layer(lid);
      const rec = (nodes) => nodes.forEach((n) => { if (n.kind === 'group') { M.ui.expanded.add(`${lid}|${n.path}`); rec(n.children || []); } });
      if (layer) rec(propTree(layer));
    }
    M.emit('expand');
    schedule(true);
  }

  function switchBtn(layer, key, ic, title, { show = true } = {}) {
    if (!show) return h('span.mo-sw.blank');
    const b = h('button.mo-sw', { title, 'aria-label': title, 'aria-pressed': 'false' }, icon(ic, 13));
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const ids = selected(layer) ? M.ui.sel.layers : [layer.id];
      C.setSwitch(ids, key, !layer[key]);
    });
    b.update = () => {
      const on = key === 'enabled' || key === 'audio' ? layer[key] !== false : !!layer[key];
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    };
    return b;
  }

  function layerRow(layer) {
    const c = M.comp();
    const src = M.project.items[layer.source];
    const hasAudio = layer.type === 'precomp' || (src?.type === 'footage' && src.hasAudio);
    const isAudioOnly = src?.type === 'footage' && src.kind === 'audio';
    const sw = [
      switchBtn(layer, 'enabled', 'eye', '비디오 (레이어 보이기/숨기기)', { show: !isAudioOnly && layer.type !== 'null' }),
      switchBtn(layer, 'audio', 'audio', '오디오', { show: hasAudio }),
      switchBtn(layer, 'solo', 'solo', '솔로 (이 레이어만 보기)'),
      switchBtn(layer, 'locked', 'lock', '잠금 (선택·수정 막기)'),
    ];
    const twirl = h('button.mo-twirl', { 'aria-label': '속성 펼치기', title: '속성 펼치기 (Ctrl+클릭: 모두 펼치기)', onclick: (e) => { e.stopPropagation(); toggleExpand(layer.id, e.ctrlKey || e.metaKey); } }, icon('twirl', 12));
    const label = h('button.mo-label', { title: '레이블 색상', style: { background: LABELS[layer.label]?.[1] }, onclick: (e) => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      const ids = selected(layer) ? M.ui.sel.layers : [layer.id];
      showMenu(LABELS.map(([n, col], i) => ({ label: n, swatch: col, checked: layer.label === i, action: () => C.setLabel(ids, i) })), r.left, r.bottom);
    } });
    const no = h('span.c-no', String(layerNo(c, layer)));
    const typeIc = { solid: layer.adjustment ? 'adjustLayer' : 'solid', null: 'nullObj', text: 'text', shape: 'rectShape', precomp: 'comp', camera: 'camera', footage: src?.kind === 'audio' ? 'audio' : src?.kind === 'image' ? 'image' : 'film' }[layer.type] || 'solid';
    const nameText = h('span.mo-lname', layer.name);
    const name = h('span.c-name', icon(typeIc, 13), nameText);
    // double-click: a precomp opens (After Effects); other layers are renamed (also Enter)
    name.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (layer.type === 'precomp' && M.item(layer.source)) M.openComp(layer.source);
      else renameLayer(layer, nameText);
    });
    const swb = [
      switchBtn(layer, 'shy', 'shy', '숨기기 (타임라인에서 감추기)'),
      switchBtn(layer, 'fx', 'fx', '효과 켜기/끄기', { show: !!layer.props.effects?.length }),
      switchBtn(layer, 'motionBlur', 'motionBlur', '모션 블러', { show: layer.type !== 'null' && !isAudioOnly }),
      switchBtn(layer, 'adjustment', 'adjustLayer', '조정 레이어', { show: layer.type !== 'null' && !isAudioOnly }),
      switchBtn(layer, 'threeD', 'cube', '3D 레이어', { show: !isAudioOnly }),
    ];
    const mode = h('select.mo-mode', { title: '혼합 모드', 'aria-label': '혼합 모드' });
    for (const [gi, g] of BLEND_GROUPS.entries()) {
      if (gi) mode.append(h('option', { disabled: true }, '──────'));
      for (const k of g) mode.append(h('option', { value: k }, BLEND_MODES[k][0]));
    }
    mode.value = layer.blend || 'normal';
    mode.addEventListener('change', () => {
      mode.blur();
      C.setBlend(selected(layer) ? M.ui.sel.layers : [layer.id], mode.value);
    });
    mode.addEventListener('pointerdown', (e) => e.stopPropagation());
    const parent = h('select.mo-parent', { title: '상위 및 링크', 'aria-label': '상위 레이어' });
    const bad = descendants(c, layer.id);
    parent.append(h('option', { value: '' }, '없음'));
    for (const l of c.layers) if (l !== layer && !bad.has(l.id)) parent.append(h('option', { value: l.id }, `${layerNo(c, l)}. ${l.name}`));
    parent.value = layer.parent || '';
    parent.addEventListener('pointerdown', (e) => e.stopPropagation());
    parent.addEventListener('change', () => {
      parent.blur();
      C.setParent(layer, parent.value || null);
    });
    const cells = timelineHooks.layerCells.map((x) => x.cell(layer));
    const left = h('div.mo-row-l', h('span.c-av', sw), twirl, label, no, name, h('span.c-sw', swb), h('span.c-mode', mode), ...cells.map((x) => x.el), h('span.c-parent', parent));
    const bar = h('div.mo-bar', { style: { '--lc': LABELS[layer.label]?.[1] } }, h('i.mo-bar-l'), h('i.mo-bar-r'));
    const right = h('div.mo-row-r', bar);
    const row = h(`div.mo-row.layer${selected(layer) ? '.sel' : ''}`, { dataset: { layer: layer.id } }, left, right);
    twirl.classList.toggle('open', M.ui.expanded.has(layer.id) || !!M.ui.reveal[layer.id]);
    row.classList.toggle('locked', !!layer.locked);

    left.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, select, input')) return;
      clickLayer(layer, e);
      startReorder(e, layer);
    });
    left.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!selected(layer)) M.selectLayers([layer.id]);
      showMenu(M.layerContextMenu(), e.clientX, e.clientY);
    });
    right.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const part = e.target.closest('.mo-bar-l') ? 'in' : e.target.closest('.mo-bar-r') ? 'out' : e.target.closest('.mo-bar') ? 'move' : null;
      if (!part) {
        M.stop?.();
        M.clearSelection();
        return;
      }
      if (layer.locked) {
        toast('잠긴 레이어입니다 (자물쇠를 풀면 고칠 수 있습니다)');
        return;
      }
      clickLayer(layer, e);
      barDrag(e, layer, part);
    });
    right.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!selected(layer)) M.selectLayers([layer.id]);
      showMenu(M.layerContextMenu(), e.clientX, e.clientY);
    });
    return {
      el: row,
      update() {
        for (const b of [...sw, ...swb, ...cells]) b.update?.();
        nameText.textContent = layer.name;
        label.style.background = LABELS[layer.label]?.[1] || '';
        bar.style.setProperty('--lc', LABELS[layer.label]?.[1] || '#888');
        const x0 = tx(layer.inPoint);
        const x1 = tx(layer.outPoint);
        bar.style.left = `${x0}px`;
        bar.style.width = `${Math.max(2, x1 - x0)}px`;
        for (const fn of timelineHooks.bar) fn(bar, layer, tx);
        if (mode.value !== (layer.blend || 'normal')) mode.value = layer.blend || 'normal';
        if (parent.value !== (layer.parent || '')) parent.value = layer.parent || '';
        row.classList.toggle('dim', !layer.enabled);
      },
    };
  }

  function renameLayer(layer, nameText) {
    inlineEdit(nameText, { width: '150px', onCommit: (v) => C.renameLayer(layer.id, v) });
  }

  /** Drag a layer bar: move it, or trim its in / out point (Shift: snap to the time indicator and keyframes). */
  function barDrag(e, layer, part) {
    const c = M.comp();
    const r = rowsEl.getBoundingClientRect();
    const t0 = xt(e.clientX - r.left - leftWidth());
    const moving = part === 'move' ? M.selectedLayers().filter((l) => !l.locked) : [layer];
    const base = moving.map((l) => ({ l, inPoint: l.inPoint, outPoint: l.outPoint, startTime: l.startTime }));
    const txn = M.begin(part === 'move' ? '레이어 이동' : part === 'in' ? '인 포인트 자르기' : '아웃 포인트 자르기');
    drag(e, (ev) => {
      let d = snapT(xt(ev.clientX - r.left - leftWidth()) - t0);
      if (ev.shiftKey) {
        const b0 = base.find((b) => b.l === layer);
        const want = (part === 'out' ? b0.outPoint : b0.inPoint) + d;
        const snaps = [M.time(), 0, c.duration, ...c.layers.filter((l) => l !== layer).flatMap((l) => [l.inPoint, l.outPoint])];
        const near = snaps.reduce((a, s) => (Math.abs(s - want) < Math.abs(a - want) ? s : a), Infinity);
        if (Math.abs(near - want) * pxPerSec() < 10) d = near - (part === 'out' ? b0.outPoint : b0.inPoint);
      }
      for (const b of base) {
        const l = b.l;
        if (part === 'move') {
          l.inPoint = b.inPoint + d;
          l.outPoint = b.outPoint + d;
          l.startTime = b.startTime + d;
        } else if (part === 'in') {
          l.inPoint = Math.min(b.inPoint + d, l.outPoint - 1 / c.fps);
          clampLayerTimes(M.project, l, c.fps);
        } else {
          l.outPoint = Math.max(b.outPoint + d, l.inPoint + 1 / c.fps);
          clampLayerTimes(M.project, l, c.fps);
        }
      }
      M.changed('bar');
    }, () => txn.end());
  }

  /** Drag layers up or down in the outline to change their order. */
  function startReorder(e, layer) {
    if (layer.locked) return;
    const y0 = e.clientY;
    const line = h('div.mo-drop-line');
    let target = null;
    drag(e, (ev) => {
      if (target == null && Math.abs(ev.clientY - y0) < 6) return;
      const layerRows = [...rowsEl.querySelectorAll('.mo-row.layer')];
      let idx = layerRows.length;
      for (let i = 0; i < layerRows.length; i++) {
        const rr = layerRows[i].getBoundingClientRect();
        if (ev.clientY < rr.top + rr.height / 2) {
          idx = i;
          break;
        }
      }
      target = idx;
      const ref = layerRows[idx] || null;
      const br = rowsEl.getBoundingClientRect();
      const y = ref ? ref.getBoundingClientRect().top : (layerRows.at(-1)?.getBoundingClientRect().bottom ?? br.top);
      line.style.top = `${y - br.top + rowsEl.scrollTop}px`;
      if (!line.isConnected) rowsEl.append(line);
    }, () => {
      line.remove();
      if (target == null) return;
      const c = M.comp();
      const ids = M.ui.sel.layers.includes(layer.id) ? M.ui.sel.layers : [layer.id];
      const shown = [...rowsEl.querySelectorAll('.mo-row.layer')].map((x) => x.dataset.layer);
      const before = shown[target];
      const rest = c.layers.filter((l) => !ids.includes(l.id));
      const index = before && !ids.includes(before) ? rest.findIndex((l) => l.id === before) : before ? rest.findIndex((l) => l.id === before) : rest.length;
      C.moveLayersTo(ids, index < 0 ? rest.length : index);
    });
  }

  const leftWidth = () => rowsEl.querySelector('.mo-row-l')?.offsetWidth || LEFT_W;

  function groupRow(r) {
    const { layer, node, depth, key } = r;
    const twirl = h('button.mo-twirl', { 'aria-label': '펼치기', onclick: (e) => { e.stopPropagation(); toggleExpand(key, e.ctrlKey || e.metaKey); } }, icon('twirl', 12));
    twirl.classList.toggle('open', M.ui.expanded.has(key));
    const add = node.addMenu || node.menu ? h('button.mo-add', { title: node.menuLabel || '추가', onclick: (e) => {
      e.stopPropagation();
      const rr = e.currentTarget.getBoundingClientRect();
      showMenu(groupMenu(layer, node), rr.left, rr.bottom);
    } }, `${node.menuLabel || '추가'}: `, icon('chevDown', 11)) : null;
    const enabled = node.shapeItem ? h('button.mo-sw', { title: '켜기/끄기', onclick: (e) => {
      e.stopPropagation();
      M.edit('모양 켜기/끄기', () => { node.shapeItem.enabled = node.shapeItem.enabled === false; });
    } }, icon('eye', 12)) : null;
    if (enabled) enabled.classList.toggle('on', node.shapeItem.enabled !== false);
    const left = h('div.mo-row-l', h('span.c-av', enabled), h('span.mo-indent', { style: { width: `${depth * 14}px` } }), twirl, h('span.mo-gname', node.name), add, node.extra?.());
    left.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      if (!selected(layer)) M.selectLayers([layer.id]);
    });
    left.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      if (node.shapeItem) inlineEdit(left.querySelector('.mo-gname'), { width: '140px', onCommit: (v) => v.trim() && M.edit('이름 바꾸기', () => { node.shapeItem.name = v.trim(); }) });
    });
    if (node.shapeItem) {
      left.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu([{ label: '삭제', action: () => deleteShapeItem(layer, node) }], e.clientX, e.clientY);
      });
    }
    const right = h('div.mo-row-r');
    right.addEventListener('pointerdown', (e) => trackDown(e));
    return { el: h('div.mo-row.group', { dataset: { layer: layer.id, path: node.path } }, left, right), update() {} };
  }

  function deleteShapeItem(layer, node) {
    M.edit('모양 삭제', () => {
      const parts = node.path.split('.');
      const id = parts.pop();
      const list = parts.reduce((o, s) => (Array.isArray(o) ? o.find((x) => x.id === s) : o?.[s]), layer.props);
      if (Array.isArray(list)) list.splice(list.findIndex((x) => x.id === id), 1);
    });
  }

  function groupMenu(layer, node) {
    const items = [];
    if (node.addMenu) {
      const list = node.path.split('.').reduce((o, s) => (Array.isArray(o) ? o.find((x) => x.id === s) : o?.[s]), layer.props);
      ADD_MENU.forEach((g, gi) => {
        if (gi) items.push('-');
        for (const type of g) {
          const T = SHAPE_TYPES[type];
          items.push({ label: T.addName || T.name, action: () => M.edit(`추가: ${T.name}`, () => {
            const it = newShapeItem(type, list);
            if (type === 'group') it.name = `그룹 ${list.filter((x) => x.type === 'group').length + 1}`;
            // paths and groups go on top, paints and operators at the bottom (they act on what is above)
            if (T.kind === 'paint' || T.kind === 'operator') list.push(it);
            else list.unshift(it);
            M.ui.expanded.add(`${layer.id}|${node.path}`);
          }) });
        }
      });
    }
    if (node.menu) items.push(...node.menu());
    if (timelineHooks.groupMenu) items.push(...(timelineHooks.groupMenu(node, layer) || []));
    return items;
  }

  // ---------------------------------------------------------------- property rows
  function propRow(r) {
    const { layer, node, depth } = r;
    const path = node.path;
    const def = node.def || defOf(layer, path);
    const prop = getProp(layer, path);
    const animated = isAnimated(prop);
    const watch = h(`button.mo-watch${animated ? '.on' : ''}`, { title: '스톱워치: 시간에 따라 바꾸기 (켜면 키프레임이 생깁니다)', 'aria-label': '스톱워치', 'aria-pressed': String(animated) }, icon('stopwatch', 14));
    watch.addEventListener('click', (e) => {
      e.stopPropagation();
      if (layer.locked) return;
      // Alt+click: add or remove an expression (표현식)
      if (e.altKey && timelineHooks.altStopwatch) return timelineHooks.altStopwatch(layer, path, def);
      M.edit(animated ? '스톱워치 끄기' : '스톱워치 켜기', () => K.toggleStopwatch(layer, path));
    });
    const nav = h('span.mo-kfnav',
      h('button', { title: '이전 키프레임으로 이동 (J)', 'aria-label': '이전 키프레임', onclick: (e) => { e.stopPropagation(); goKey(-1); } }, '◀'),
      h('button.kf-add', { title: '현재 시간에 키프레임 추가 또는 제거', 'aria-label': '키프레임 추가/제거', onclick: (e) => { e.stopPropagation(); M.edit('키프레임 추가/제거', () => K.toggleKeyNow(layer, path)); } }, '◆'),
      h('button', { title: '다음 키프레임으로 이동 (K)', 'aria-label': '다음 키프레임', onclick: (e) => { e.stopPropagation(); goKey(1); } }, '▶'));
    nav.hidden = !animated;
    const goKey = (dir) => {
      const now = M.time();
      const times = (prop.keys || []).map((k) => compTime(layer, k.t));
      const eps = 0.5 / M.fps();
      const t = dir < 0 ? [...times].reverse().find((x) => x < now - eps) : times.find((x) => x > now + eps);
      if (t != null) M.setTime(t);
    };
    const value = valueEditor(layer, path, def, prop);
    const left = h('div.mo-row-l', h('span.c-av', nav), h('span.mo-indent', { style: { width: `${depth * 14 + 14}px` } }), watch, h('span.mo-pname', node.name), value.el);
    left.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, input, select, .scrub, .scrub-wrap')) return;
      if (!selected(layer)) M.selectLayers([layer.id]);
      // clicking a property name selects all its keyframes (After Effects)
      if (animated) {
        if (!e.shiftKey) M.ui.sel.keys.clear();
        for (const k of prop.keys) M.ui.sel.keys.add(K.keyRef(layer, path, k));
        M.emit('selection');
      }
    });
    left.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const items = [
        { label: animated ? '스톱워치 끄기 (키프레임 모두 삭제)' : '스톱워치 켜기', action: () => M.edit('스톱워치', () => K.toggleStopwatch(layer, path)) },
        { label: '현재 시간에 키프레임 추가', action: () => M.edit('키프레임 추가', () => K.addKeyNow(layer, path)) },
        { label: '값 재설정', action: () => resetProp(layer, path) },
        ...(M.propMenuExtra ? M.propMenuExtra(layer, path, def) : []),
      ];
      showMenu(items, e.clientX, e.clientY);
    });
    const keysBox = h('div.mo-keys');
    const right = h('div.mo-row-r', keysBox);
    right.addEventListener('pointerdown', (e) => {
      const k = e.target.closest('.mo-key');
      if (k) keyDown(e, layer, path, k.dataset.key);
      else trackDown(e);
    });
    right.addEventListener('contextmenu', (e) => {
      const k = e.target.closest('.mo-key');
      if (!k) return;
      e.preventDefault();
      const ref = `${layer.id}|${path}|${k.dataset.key}`;
      if (!M.ui.sel.keys.has(ref)) {
        M.ui.sel.keys.clear();
        M.ui.sel.keys.add(ref);
        M.emit('selection');
      }
      showMenu(keyframeMenu(), e.clientX, e.clientY);
    });
    let keySig = '';
    const row = h(`div.mo-row.prop${selected(layer) ? '.sel' : ''}${prop?.expr?.enabled && prop.expr.text ? '.has-expr' : ''}`, { dataset: { layer: layer.id, path } }, left, right);
    return {
      el: row,
      update() {
        const p = getProp(layer, path);
        value.update();
        const now = K.nowFor(layer);
        const at = !!(p?.keys && K.keyAt(p, now));
        nav.querySelector('.kf-add').classList.toggle('on', at);
        // keyframes: rebuilt only when they changed
        const ks = (p?.keys || []).map((k) => `${k.id}:${k.t.toFixed(5)}:${k.i?.type}${k.o?.type}:${M.ui.sel.keys.has(K.keyRef(layer, path, k)) ? 1 : 0}`).join(',') + `|${view().start}|${view().end}|${trackW}`;
        if (ks === keySig) return;
        keySig = ks;
        keysBox.replaceChildren(...(p?.keys || []).map((k) => {
          const x = tx(compTime(layer, k.t));
          const sel = M.ui.sel.keys.has(K.keyRef(layer, path, k));
          return h(`span.mo-key.${keyShape(k)}${sel ? '.sel' : ''}`, { dataset: { key: k.id }, style: { left: `${x}px` }, title: `${formatTimecode(compTime(layer, k.t), M.fps())}` });
        }));
      },
    };
  }

  /** The keyframe icon: diamond (linear), hourglass (eased), circle (auto bezier), square (hold). */
  function keyShape(k) {
    const a = k.i?.type || 'linear';
    const b = k.o?.type || 'linear';
    if (b === 'hold') return a === 'hold' ? 'hold' : `in-${a === 'bezier' ? 'ease' : a === 'auto' ? 'auto' : 'lin'}.out-hold`;
    const s = (x) => (x === 'bezier' ? 'ease' : x === 'auto' ? 'auto' : x === 'hold' ? 'hold' : 'lin');
    return `in-${s(a)}.out-${s(b)}`;
  }

  function resetProp(layer, path) {
    const c = M.comp();
    import('../model.js').then(({ defaultTransform, layerSize }) => {
      const key = path.split('.')[1];
      let v;
      if (path.startsWith('transform.')) v = defaultTransform(c, layerSize(M.project, layer))[key];
      if (v === undefined) {
        toast('이 속성은 재설정할 수 없습니다');
        return;
      }
      M.edit('값 재설정', () => {
        const p = getProp(layer, path);
        delete p.keys;
        p.value = cloneValue(v);
      });
    });
  }

  /** Select / drag keyframes (Shift: add to the selection and snap to the time indicator). */
  function keyDown(e, layer, path, keyId) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const ref = `${layer.id}|${path}|${keyId}`;
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (M.ui.sel.keys.has(ref)) M.ui.sel.keys.delete(ref);
      else M.ui.sel.keys.add(ref);
    } else if (!M.ui.sel.keys.has(ref)) {
      M.ui.sel.keys.clear();
      M.ui.sel.keys.add(ref);
    }
    if (!selected(layer)) M.ui.sel.layers = [layer.id];
    M.emit('selection');
    if (layer.locked) return;
    const list = K.resolveKeys().filter((x) => !x.layer.locked);
    const base = K.captureKeyTimes(list);
    const grabbed = list.find((x) => x.key.id === keyId);
    const x0 = e.clientX;
    let txn = null;
    drag(e, (ev) => {
      if (!txn) {
        if (Math.abs(ev.clientX - x0) < 3) return;
        txn = M.begin('키프레임 이동');
      }
      let dt = (ev.clientX - x0) / pxPerSec();
      if (ev.shiftKey && grabbed) {
        const t = compTime(grabbed.layer, base.get(grabbed.key.id)) + dt;
        if (Math.abs(t - M.time()) * pxPerSec() < 10) dt = M.time() - compTime(grabbed.layer, base.get(grabbed.key.id));
      }
      K.moveKeys(list, dt, base);
      M.changed('keys');
    }, () => txn?.end());
  }

  /** An empty spot of the graph: move the time indicator, or drag a box to select keyframes. */
  function trackDown(e) {
    if (e.button !== 0) return;
    const br = body.getBoundingClientRect();
    const lw = leftWidth();
    const x0 = e.clientX;
    const y0 = e.clientY;
    let box = false;
    if (!e.shiftKey) M.ui.sel.keys.clear();
    M.emit('selection');
    drag(e, (ev) => {
      if (!box && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      box = true;
      const x = Math.min(x0, ev.clientX) - br.left - lw;
      const y = Math.min(y0, ev.clientY) - br.top;
      Object.assign(marquee.style, { left: `${x}px`, top: `${y}px`, width: `${Math.abs(ev.clientX - x0)}px`, height: `${Math.abs(ev.clientY - y0)}px` });
      marquee.hidden = false;
    }, (ev) => {
      marquee.hidden = true;
      if (!box) {
        M.stop?.();
        M.setTime(xt(clamp(ev.clientX - br.left - lw, 0, trackW)));
        return;
      }
      const a = { x0: Math.min(x0, ev.clientX), x1: Math.max(x0, ev.clientX), y0: Math.min(y0, ev.clientY), y1: Math.max(y0, ev.clientY) };
      // the keyframes inside the box, found through each row's data
      rows.forEach((rr, i) => {
        const info = rowInfo[i];
        if (info?.kind !== 'prop') return;
        const rb = rr.el.getBoundingClientRect();
        if (rb.bottom < a.y0 || rb.top > a.y1) return;
        const p = getProp(info.layer, info.node.path);
        for (const k of p?.keys || []) {
          const x = br.left + lw + tx(compTime(info.layer, k.t));
          if (x >= a.x0 && x <= a.x1) M.ui.sel.keys.add(K.keyRef(info.layer, info.node.path, k));
        }
      });
      M.emit('selection');
    });
  }

  // ---------------------------------------------------------------- wiring
  body.addEventListener('wheel', (e) => {
    if (e.altKey) {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1 : -1);
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      pan(((e.deltaX || e.deltaY) / Math.max(1, pxPerSec())) * 0.8);
    }
  }, { passive: false });
  rulerBox.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.altKey || e.ctrlKey) zoomBy(e.deltaY < 0 ? 1 : -1);
    else pan(((e.deltaX || e.deltaY) / Math.max(1, pxPerSec())) * 0.8);
  }, { passive: false });
  el.addEventListener('pointerdown', () => { M.ui.focus = 'timeline'; }, true);

  // follow the time indicator while playing (page by page, like After Effects)
  M.on('time', () => {
    const c = M.comp();
    if (c) {
      const v = view();
      const t = M.time();
      if ((t > v.end || t < v.start) && v.end - v.start < c.duration) {
        const span = v.end - v.start;
        const start = clamp(t, 0, Math.max(0, c.duration - span));
        views.set(c.id, { start, end: start + span });
        refresh();
      }
    }
    for (const r of rows) r.update();
    paintTime();
  });
  M.on('change', () => schedule());
  M.on('selection', () => schedule(true));
  M.on('expand', () => schedule(true));
  M.on('comp', () => {
    syncZoomSlider();
    schedule(true);
  });
  M.on('items', () => schedule(true));
  new ResizeObserver(() => {
    measure();
    schedule();
  }).observe(rulerBox);

  /** Enter: rename the selected layer in place. */
  function renameSelected() {
    const id = M.ui.sel.layers.at(-1);
    const row = id && rowsEl.querySelector(`.mo-row.layer[data-layer="${id}"] .mo-lname`);
    const l = id && M.layer(id);
    if (row && l) renameLayer(l, row);
  }

  el.api = { zoomBy, pan, schedule, renameSelected, fit: () => { const c = M.comp(); if (c) { views.set(c.id, { start: 0, end: c.duration }); syncZoomSlider(); schedule(); } },
    // the visible time span and setting it (pinch zoom on touch screens, markers.js)
    view: () => ({ ...view(), width: trackW }), tx, xt,
    setView(start, end) {
      const c = M.comp();
      if (!c) return;
      const span = clamp(end - start, Math.min(c.duration, 10 / c.fps), c.duration);
      const s = clamp(start, 0, Math.max(0, c.duration - span));
      views.set(c.id, { start: s, end: s + span });
      syncZoomSlider();
      paintTime();
      refresh();
    },
    // the graph editor (ui/graph.js) covers the track area of the body
    leftWidth, body, rowsEl };
  schedule(true);
  return el;
}
