// Smaller panels: 효과 컨트롤, 정보, 미리 보기, 효과 및 사전 설정, 문자.

import { h, formatTimecode } from '../../util.js';
import { toast } from '../../ui/common.js';
import { icon } from '../../ui/icons.js';
import { openFontPicker } from '../../ui/font-picker.js';
import { fontLabel } from '../../fonts.js';
import { M } from '../core.js';
import { getProp, isAnimated } from '../props.js';
import * as K from '../keys.js';
import { valueEditor } from './values.js';
import { EFFECTS, EFFECT_CATEGORIES, applyEffect, removeEffect } from '../effects.js';
import { textDoc } from '../text.js';

/** Re-run paint at most once a frame on the given events. */
function painter(paint, events, el) {
  let raf = 0;
  const later = () => {
    if (!raf) raf = requestAnimationFrame(() => {
      raf = 0;
      if (el.isConnected) paint();
    });
  };
  for (const ev of events) M.on(ev, later);
  return later;
}

// ---------------------------------------------------------------- 효과 컨트롤

export function createEffectControls() {
  const el = h('div.mo-fxc');
  let sig = '';
  let editors = [];
  const paint = () => {
    const l = M.selectedLayers()[0];
    const fx = l?.props.effects || [];
    const s = `${l?.id}|${fx.map((e) => `${e.id}:${e.enabled}:${Object.values(e.params).map((p) => (isAnimated(p) ? 'a' : 's') + (p.expr ? (p.expr.enabled ? '=' : '-') : '')).join('')}`).join(',')}`;
    if (s === sig) {
      for (const e of editors) e.update();
      return;
    }
    sig = s;
    editors = [];
    if (!l) {
      el.replaceChildren(h('p.mo-empty', '레이어를 선택하면 그 레이어의 효과가 여기 나옵니다.'));
      return;
    }
    const rows = [h('div.mo-fxc-head', `${M.comp().name} • ${l.name}`)];
    if (!fx.length) rows.push(h('p.mo-empty', '효과가 없습니다. 효과 메뉴나 효과 및 사전 설정 패널에서 효과를 고르면 여기에서 조절합니다.'));
    for (const inst of fx) {
      const def = EFFECTS[inst.effect];
      const on = h('button.mo-sw', { title: '효과 켜기/끄기', 'aria-label': '효과 켜기/끄기', onclick: () => M.edit('효과 켜기/끄기', () => { inst.enabled = inst.enabled === false; }) }, icon('fx', 13));
      on.classList.toggle('on', inst.enabled !== false);
      rows.push(h('div.mo-fxc-fx', on, h('b', inst.name),
        h('button.mo-link', { title: '재설정', onclick: () => M.edit('효과 재설정', () => { for (const p of def.params) { inst.params[p.id] = { value: typeof p.default === 'function' ? p.default(l) : p.default }; } }) }, '재설정'),
        h('button.mo-link', { title: '효과 삭제', onclick: () => M.edit('효과 삭제', () => removeEffect(l, inst.id)) }, icon('trash', 13))));
      for (const p of def?.params || []) {
        const path = `effects.${inst.id}.params.${p.id}`;
        const prop = getProp(l, path);
        const ed = valueEditor(l, path);
        editors.push(ed);
        // Alt+click: add or remove an expression (표현식); '=' marks a property with one
        const watch = h(`button.mo-watch${isAnimated(prop) ? '.on' : ''}`, { title: '스톱워치 (Alt+클릭: 표현식)', 'aria-label': '스톱워치', onclick: (e) => (e.altKey && M.expr ? M.expr.toggle(l, path) : M.edit('스톱워치', () => K.toggleStopwatch(l, path))) }, icon('stopwatch', 14));
        rows.push(h(`div.mo-fxc-row${prop?.expr?.enabled ? '.has-expr' : ''}`, watch, h('span.mo-pname', prop?.expr ? `= ${p.name}` : p.name), ed.el));
      }
    }
    el.replaceChildren(...rows);
    for (const e of editors) e.update();
  };
  painter(paint, ['selection', 'change', 'time', 'comp'], el);
  paint();
  return el;
}

// ---------------------------------------------------------------- 정보

export function createInfoPanel(getViewer) {
  const rgb = h('div.mo-info-rgb');
  const xy = h('div.mo-info-xy');
  const what = h('div.mo-info-what');
  const el = h('div.mo-info', h('div.mo-info-top', rgb, xy), what);
  const paint = () => {
    const c = M.comp();
    const p = getViewer()?.api?.pointerComp;
    const fr = getViewer()?.api?.frame;
    if (c && p && fr && p[0] >= 0 && p[1] >= 0 && p[0] < c.width && p[1] < c.height) {
      const k = fr.width / c.width;
      let d = [0, 0, 0, 0];
      try {
        d = fr.getContext('2d').getImageData(Math.floor(p[0] * k), Math.floor(p[1] * k), 1, 1).data;
      } catch { /* not readable */ }
      rgb.replaceChildren(h('span', { style: { color: '#ff7b7b' } }, `R: ${d[0]}`), h('span', { style: { color: '#7bff8e' } }, `G: ${d[1]}`), h('span', { style: { color: '#7bb4ff' } }, `B: ${d[2]}`), h('span', `A: ${d[3]}`));
    } else rgb.replaceChildren(h('span', 'R:'), h('span', 'G:'), h('span', 'B:'), h('span', 'A:'));
    xy.replaceChildren(h('span', `X: ${p ? Math.round(p[0]) : ''}`), h('span', `Y: ${p ? Math.round(p[1]) : ''}`));
    const l = M.selectedLayers()[0];
    what.textContent = !c ? '' : l ? `${l.name} · 길이 ${formatTimecode(l.outPoint - l.inPoint, c.fps)} · 인 ${formatTimecode(l.inPoint, c.fps)} · 아웃 ${formatTimecode(l.outPoint, c.fps)}` : `${c.name} · ${formatTimecode(M.time(), c.fps)}`;
  };
  painter(paint, ['pointer', 'selection', 'time', 'change'], el);
  paint();
  return el;
}

// ---------------------------------------------------------------- 미리 보기

export function createPreviewPanel() {
  const b = (ic, title, fn) => h('button.mo-pv', { title, 'aria-label': title, onclick: fn }, icon(ic, 16));
  const first = b('goStart', '첫 프레임 (Home)', () => M.setTime(0));
  const prev = b('stepBack', '이전 프레임 (Page Up)', () => M.setTime(M.time() - 1 / M.fps()));
  const play = b('play', '재생/정지 (Space)', () => M.togglePlay());
  const next = b('stepForward', '다음 프레임 (Page Down)', () => M.setTime(M.time() + 1 / M.fps()));
  const last = b('goEnd', '마지막 프레임 (End)', () => { const c = M.comp(); if (c) M.setTime(c.duration); });
  const loop = h('input', { type: 'checkbox', checked: M.ui.loop, onchange: () => { M.ui.loop = loop.checked; } });
  const el = h('div.mo-preview', h('div.mo-pv-row', first, prev, play, next, last),
    h('label.mo-check', loop, ' 반복 재생'),
    h('p.mo-hint', '재생 범위: 작업 영역 (B: 시작, N: 끝) · 재생은 실시간이며 느린 컴퓨터에서는 프레임을 건너뜁니다.'));
  M.on('play', (on) => play.replaceChildren(icon(on ? 'stop' : 'play', 16)));
  return el;
}

// ---------------------------------------------------------------- 효과 및 사전 설정

export function createEffectsPanel() {
  const search = h('input.mo-psearch', { type: 'search', placeholder: '효과 검색', 'aria-label': '효과 검색' });
  const list = h('div.mo-fxlist');
  const el = h('div.mo-effects', search, list);
  const open = new Set(EFFECT_CATEGORIES);
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren();
    const byCat = {};
    for (const e of Object.values(EFFECTS)) if (!q || e.name.toLowerCase().includes(q)) (byCat[e.category] ||= []).push(e);
    const cats = EFFECT_CATEGORIES.filter((c) => byCat[c]);
    if (!cats.length) list.append(h('p.mo-empty', '찾는 효과가 없습니다.'));
    for (const cat of cats) {
      const head = h('button.mo-fxcat', { onclick: () => { if (open.has(cat)) open.delete(cat); else open.add(cat); paint(); } }, icon(open.has(cat) || q ? 'chevDown' : 'chevRight', 12), cat);
      list.append(head);
      if (!open.has(cat) && !q) continue;
      for (const e of byCat[cat]) {
        const row = h('div.mo-fxitem', { tabindex: 0, title: '두 번 눌러 선택한 레이어에 적용' }, icon('fx', 13), e.name);
        row.addEventListener('dblclick', () => applyToSelected(e.id));
        row.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.stopPropagation(); applyToSelected(e.id); } });
        list.append(row);
      }
    }
  };
  search.addEventListener('input', paint);
  search.addEventListener('keydown', (e) => e.stopPropagation());
  paint();
  el.api = { paint };
  return el;
}

/** 효과 ▸ name: add an effect to every selected layer and show it in 효과 컨트롤. */
export function applyToSelected(effectId) {
  const layers = M.selectedLayers();
  if (!layers.length) {
    toast('먼저 레이어를 선택하세요');
    return;
  }
  M.edit(`효과: ${EFFECTS[effectId].name}`, () => {
    for (const l of layers) applyEffect(l, effectId);
  });
  M.showPanel?.('effectControls');
}

// ---------------------------------------------------------------- 문자

export function createCharacterPanel() {
  const el = h('div.mo-char');
  let built = null;
  const textLayers = () => M.selectedLayers().filter((l) => l.type === 'text');
  /** Change the text document of the selected text layers (a keyframe when 소스 텍스트 is animated). */
  const change = (label, patch) => {
    const ls = textLayers();
    if (!ls.length) return;
    M.edit(label, () => {
      for (const l of ls) K.setValue(l, 'text.sourceText', { ...K.currentValue(l, 'text.sourceText'), ...patch });
    });
  };
  const paint = () => {
    const l = textLayers()[0];
    if (!l) {
      built = null;
      el.replaceChildren(h('p.mo-empty', '텍스트 레이어를 선택하면 글꼴, 크기, 색상을 바꿀 수 있습니다. 새 텍스트: 문자 도구 (Ctrl+T)로 컴포지션을 누르세요.'));
      return;
    }
    const d = textDoc(K.currentValue(l, 'text.sourceText'));
    if (built?.id !== l.id) build();
    built.font.textContent = fontLabel(d.font);
    built.size.value = String(d.size);
    built.fill.value = d.fill || '#ffffff';
    built.useFill.checked = !!d.fill;
    built.stroke.value = d.stroke || '#000000';
    built.strokeW.value = String(d.strokeWidth || 0);
    built.track.value = String(d.tracking || 0);
    built.lead.value = String(d.leading || 0);
    built.bold.classList.toggle('on', !!d.bold);
    built.italic.classList.toggle('on', !!d.italic);
    built.caps.classList.toggle('on', !!d.allCaps);
    for (const [k, b] of Object.entries(built.align)) b.classList.toggle('on', d.justify === k);
  };
  function build() {
    const l = textLayers()[0];
    const num = (label, min, max, step, key) => {
      const inp = h('input.scrubbable', { type: 'number', min, max, step, 'aria-label': label });
      inp.addEventListener('change', () => change(label, { [key]: +inp.value }));
      inp.addEventListener('keydown', (e) => e.stopPropagation());
      return inp;
    };
    const font = h('button.mo-font', { title: '글꼴', onclick: (e) => {
      const cur = textDoc(K.currentValue(textLayers()[0], 'text.sourceText'));
      openFontPicker(e.currentTarget, { current: cur.font, sample: cur.text, onPick: (family) => change('글꼴', { font: family }) });
    } });
    const size = num('글꼴 크기', 1, 2000, 1, 'size');
    const fill = h('input', { type: 'color', 'aria-label': '칠 색상' });
    const useFill = h('input', { type: 'checkbox', 'aria-label': '칠 사용' });
    const stroke = h('input', { type: 'color', 'aria-label': '선 색상' });
    const strokeW = num('선 폭', 0, 200, 1, 'strokeWidth');
    const track = num('자간', -500, 2000, 10, 'tracking');
    const lead = num('행간 (0: 자동)', 0, 2000, 1, 'leading');
    fill.addEventListener('change', () => change('칠 색상', { fill: fill.value }));
    useFill.addEventListener('change', () => change('칠', { fill: useFill.checked ? fill.value : null }));
    stroke.addEventListener('change', () => change('선 색상', { stroke: stroke.value, strokeWidth: Math.max(1, +strokeW.value || 0) }));
    const tog = (label, key, ic) => {
      const b = h('button.mo-tbtn', { title: label, 'aria-label': label, onclick: () => change(label, { [key]: !textDoc(K.currentValue(textLayers()[0], 'text.sourceText'))[key] }) }, ic);
      return b;
    };
    const bold = tog('굵게', 'bold', h('b', 'T'));
    const italic = tog('기울임', 'italic', h('i', 'T'));
    const caps = tog('모두 대문자', 'allCaps', 'TT');
    const align = {};
    for (const [k, ic, label] of [['left', 'paraLeft', '왼쪽 정렬'], ['center', 'paraCenter', '가운데 정렬'], ['right', 'paraRight', '오른쪽 정렬']]) {
      align[k] = h('button.mo-tbtn', { title: label, 'aria-label': label, onclick: () => change(label, { justify: k }) }, icon(ic, 14));
    }
    built = { id: l.id, font, size, fill, useFill, stroke, strokeW, track, lead, bold, italic, caps, align };
    el.replaceChildren(
      h('div.mo-char-row', font),
      h('div.mo-char-grid',
        h('label', '크기'), h('span', size, ' px'),
        h('label', '칠'), h('span', useFill, fill),
        h('label', '선'), h('span', stroke, strokeW, ' px'),
        h('label', '자간'), track,
        h('label', '행간'), lead),
      h('div.mo-char-row', bold, italic, caps, h('span.grow'), align.left, align.center, align.right),
      h('p.mo-hint', '글자 내용은 컴포지션 패널에서 텍스트 레이어를 두 번 눌러 고칩니다.'));
  }
  painter(paint, ['selection', 'change', 'time', 'comp'], el);
  paint();
  return el;
}

