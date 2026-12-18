// Expressions in the interface (표현식): Alt+click on a stopwatch (or 애니메이션 ▸ 표현식 추가,
// Alt+Shift+=) adds an expression under the property in the timeline: the = switch (표현식 사용),
// the pick whip (속성 연결 도구: drag onto another property to write a reference to it), the
// 표현식 언어 메뉴 and the text field. Clicking outside the field or Enter on the number pad applies
// it; a failing expression is switched off and shown with a yellow warning bar, like After Effects.
// EE shows the properties that have expressions.

import { h } from '../../util.js';
import { showMenu, toast } from '../../ui/common.js';
import { icon } from '../../ui/icons.js';
import { M } from '../core.js';
import { getProp, defOf, allPropNodes } from '../props.js';
import { layerTime, layerById } from '../model.js';
import { testExpression, exprReference } from '../expr.js';
import { timelineHooks } from './timeline.js';
import * as K from '../keys.js';

// ---------------------------------------------------------------- commands

const nowLT = (layer) => layerTime(layer, M.time());

/** Set an expression's text (enables it; a failing one is switched off with its error). One undo step. */
export function applyExpression(layer, path, text) {
  const prop = getProp(layer, path);
  if (!prop) return null;
  let err = null;
  M.edit('표현식 편집', () => {
    prop.expr = { text, enabled: true };
    const def = defOf(layer, path);
    err = testExpression(prop, def, nowLT(layer));
    if (err) {
      prop.expr.enabled = false;
      prop.expr.error = err;
    }
  });
  if (err) M.emit('exprError', { layer, path, msg: err });
  return err;
}

export function addExpression(layer, path) {
  const prop = getProp(layer, path);
  if (!prop || prop.expr) return;
  M.edit('표현식 추가', () => { prop.expr = { text: exprReference(layer, path), enabled: true }; });
  focusSoon(layer, path);
}

export function removeExpression(layer, path) {
  const prop = getProp(layer, path);
  if (!prop?.expr) return;
  M.edit('표현식 제거', () => { delete prop.expr; });
}

export function toggleExpression(layer, path) {
  if (getProp(layer, path)?.expr) removeExpression(layer, path);
  else addExpression(layer, path);
}

function setEnabled(layer, path, on) {
  const prop = getProp(layer, path);
  if (!prop?.expr) return;
  M.edit(on ? '표현식 사용' : '표현식 사용 안 함', () => {
    prop.expr.enabled = on;
    if (on) {
      const err = testExpression(prop, defOf(layer, path), nowLT(layer));
      if (err) {
        prop.expr.enabled = false;
        prop.expr.error = err;
      } else delete prop.expr.error;
    }
  });
}

let pendingFocus = null;
function focusSoon(layer, path) {
  pendingFocus = `${layer.id}|${path}`;
  // the property must be visible: open the layer and the groups on the way
  const parts = path.split('.');
  M.ui.expanded.add(layer.id);
  for (let i = 1; i < parts.length; i++) M.ui.expanded.add(`${layer.id}|${parts.slice(0, i).join('.')}`);
  if (M.ui.reveal[layer.id] && !M.ui.reveal[layer.id].includes(path)) M.ui.reveal[layer.id].push(path);
  M.emit('expand');
}

/** The property the user works on: the last clicked property row, else the one of the selected keyframes. */
export function currentProperty() {
  const sp = M.ui.selProp;
  const l = sp && M.layer(sp.layer);
  if (l && getProp(l, sp.path) && M.ui.sel.layers.includes(l.id)) return { layer: l, path: sp.path };
  const k = K.resolveKeys()[0];
  if (k) return { layer: k.layer, path: k.path };
  return null;
}

// ---------------------------------------------------------------- 표현식 언어 메뉴

const LANG = [
  ['Global', ['comp(name)', 'time', 'colorDepth', 'posterizeTime(framesPerSecond)', 'timeToFrames(t = time, fps = 1.0 / thisComp.frameDuration)', 'framesToTime(frames, fps = 1.0 / thisComp.frameDuration)', 'timeToTimecode(t = time, timecodeBase = 30)']],
  ['Vector Math', ['add(vec1, vec2)', 'sub(vec1, vec2)', 'mul(vec, amount)', 'div(vec, amount)', 'clamp(value, limit1, limit2)', 'dot(vec1, vec2)', 'cross(vec1, vec2)', 'normalize(vec)', 'length(vec)', 'length(point1, point2)']],
  ['Random Numbers', ['seedRandom(offset, timeless = false)', 'random()', 'random(maxValOrArray)', 'random(minValOrArray, maxValOrArray)', 'gaussRandom()', 'gaussRandom(maxValOrArray)', 'gaussRandom(minValOrArray, maxValOrArray)', 'noise(valOrArray)']],
  ['Interpolation', ['linear(t, tMin, tMax, value1, value2)', 'linear(t, value1, value2)', 'ease(t, tMin, tMax, value1, value2)', 'ease(t, value1, value2)', 'easeIn(t, tMin, tMax, value1, value2)', 'easeOut(t, tMin, tMax, value1, value2)']],
  ['Color Conversion', ['rgbToHsl(rgbaArray)', 'hslToRgb(hslaArray)', 'hexToRgb(hexString)']],
  ['Other Math', ['degreesToRadians(degrees)', 'radiansToDegrees(radians)']],
  ['JavaScript Math', ['Math.cos(value)', 'Math.sin(value)', 'Math.tan(value)', 'Math.atan2(y, x)', 'Math.sqrt(value)', 'Math.exp(value)', 'Math.pow(value, exponent)', 'Math.log(value)', 'Math.abs(value)', 'Math.round(value)', 'Math.ceil(value)', 'Math.floor(value)', 'Math.min(value1, value2)', 'Math.max(value1, value2)', 'Math.PI']],
  ['Comp', ['layer(index)', 'layer(name)', 'layer(otherLayer, relIndex)', 'numLayers', 'width', 'height', 'duration', 'frameDuration', 'name']],
  ['Layer Sub-objects', ['effect(name)', 'effect(index)', 'content(name)', 'text.sourceText']],
  ['Layer General', ['width', 'height', 'index', 'parent', 'hasParent', 'inPoint', 'outPoint', 'startTime', 'name', 'sourceRectAtTime(t = time)']],
  ['Layer Properties', ['anchorPoint', 'position', 'scale', 'rotation', 'opacity']],
  ['Layer Space Transforms', ['toComp(point, t = time)', 'fromComp(point, t = time)', 'toWorld(point, t = time)', 'fromWorld(point, t = time)']],
  ['Property', ['value', 'valueAtTime(t)', 'velocity', 'velocityAtTime(t)', 'speed', 'speedAtTime(t)', 'wiggle(freq, amp, octaves = 1, amp_mult = .5, t = time)', 'smooth(width = .2, samples = 5, t = time)', "loopIn(type = 'cycle', numKeyframes = 0)", "loopOut(type = 'cycle', numKeyframes = 0)", "loopInDuration(type = 'cycle', duration = 0)", "loopOutDuration(type = 'cycle', duration = 0)", 'key(index)', 'nearestKey(t)', 'numKeys']],
  ['Key', ['value', 'time', 'index']],
];

/** Ready-made expressions (자주 쓰는 표현식), in Korean with what they do. */
const SNIPPETS = [
  ['흔들기: wiggle(2, 30)', 'wiggle(2, 30)'],
  ['반복: loopOut("cycle")', 'loopOut("cycle")'],
  ['왕복 반복: loopOut("pingpong")', 'loopOut("pingpong")'],
  ['계속 진행: loopOut("continue")', 'loopOut("continue")'],
  ['계속 돌기: time * 90', 'time * 90'],
  ['튀어오르기 (탄성)', 'amp = .06;\nfreq = 3;\ndecay = 6;\nn = 0;\nif (numKeys > 0) {\n  n = nearestKey(time).index;\n  if (key(n).time > time) n--;\n}\nif (n == 0) {\n  value\n} else {\n  t = time - key(n).time;\n  v = velocityAtTime(key(n).time - thisComp.frameDuration / 10);\n  value + v * amp * Math.sin(freq * t * 2 * Math.PI) / Math.exp(decay * t)\n}'],
  ['초 단위 타이머 텍스트', 'Math.floor(time) + "초"'],
  ['다른 레이어 따라가기', 'thisComp.layer(1).transform.position'],
  ['시간 띄엄띄엄 (초당 8회)', 'posterizeTime(8);\nwiggle(8, 40)'],
];

function langMenu(insert) {
  return [
    { label: '자주 쓰는 표현식', submenu: SNIPPETS.map(([l, code]) => ({ label: l, action: () => insert(code, true) })) },
    '-',
    ...LANG.map(([cat, list]) => ({ label: cat, submenu: list.map((s) => ({ label: s, action: () => insert(s) })) })),
  ];
}

// ---------------------------------------------------------------- the expression row

function exprRow(r) {
  const { layer, node, depth } = r;
  const path = node.path;
  const prop = () => getProp(layer, path);
  const on = h('button.mo-expr-on', { title: '표현식 사용 (=)', 'aria-label': '표현식 사용', 'aria-pressed': 'true' }, '=');
  const whip = h('button.mo-expr-btn', { title: '속성 연결 도구: 다른 속성 위로 끌어 놓으면 그 속성을 읽는 표현식이 됩니다', 'aria-label': '속성 연결 도구' }, icon('link', 13));
  const lang = h('button.mo-expr-btn', { title: '표현식 언어 메뉴', 'aria-label': '표현식 언어 메뉴' }, icon('chevRight', 12));
  const warn = h('span.mo-expr-warn-ic', { title: '' }, icon('alert', 13));
  const ta = h('textarea.mo-expr-text', { spellcheck: false, 'aria-label': `표현식: ${node.name}`, rows: 1 });
  const err = h('div.mo-expr-err');
  const left = h('div.mo-row-l', h('span.c-av'), h('span.mo-indent', { style: { width: `${depth * 14 + 14}px` } }), on, whip, lang, warn, h('span.mo-pname', '표현식: ', node.name));
  const right = h('div.mo-row-r.mo-expr-r', ta, err);
  const row = h('div.mo-row.expr', left, right);
  let dirty = false;
  const fit = () => { ta.rows = Math.max(1, Math.min(10, ta.value.split('\n').length)); };
  const commit = () => {
    if (!dirty) return;
    dirty = false;
    const p = prop();
    if (!p) return;
    const text = ta.value;
    if (!text.trim()) {
      removeExpression(layer, path);
      return;
    }
    if (p.expr?.text === text && p.expr.enabled) return;
    const e = applyExpression(layer, path, text);
    if (e) toast(`표현식 오류: ${e}`);
  };
  ta.addEventListener('input', () => {
    dirty = true;
    fit();
  });
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.code === 'NumpadEnter' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      ta.blur();
    } else if (e.key === 'Escape') {
      dirty = false;
      ta.value = prop()?.expr?.text || '';
      fit();
      ta.blur();
    }
  });
  ta.addEventListener('blur', commit);
  ta.addEventListener('pointerdown', (e) => e.stopPropagation());
  on.addEventListener('click', (e) => {
    e.stopPropagation();
    setEnabled(layer, path, !prop()?.expr?.enabled);
  });
  const insert = (s, whole = false) => {
    if (whole) ta.value = s;
    else {
      const a = ta.selectionStart ?? ta.value.length;
      const b = ta.selectionEnd ?? a;
      ta.value = ta.value.slice(0, a) + s + ta.value.slice(b);
      ta.selectionStart = ta.selectionEnd = a + s.length;
    }
    dirty = true;
    fit();
    commit();
  };
  lang.addEventListener('click', (e) => {
    e.stopPropagation();
    const rr = lang.getBoundingClientRect();
    showMenu(langMenu(insert), rr.left, rr.bottom);
  });
  whip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    pickWhip(e, layer, (ref) => insert(ref, !ta.value.trim() || ta.value === exprReference(layer, path) || !dirty));
  });
  left.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    M.ui.selProp = { layer: layer.id, path };
    if (!M.ui.sel.layers.includes(layer.id)) M.selectLayers([layer.id]);
  });
  const update = () => {
    const p = prop();
    const x = p?.expr;
    if (!x) return;
    if (document.activeElement !== ta && ta.value !== x.text) {
      ta.value = x.text;
      fit();
    }
    on.classList.toggle('on', !!x.enabled);
    on.setAttribute('aria-pressed', String(!!x.enabled));
    warn.hidden = !x.error;
    warn.title = x.error || '';
    err.hidden = !x.error;
    err.textContent = x.error ? `표현식 사용 안 함: ${x.error}` : '';
    row.classList.toggle('bad', !!x.error);
  };
  update();
  if (pendingFocus === `${layer.id}|${path}`) {
    pendingFocus = null;
    setTimeout(() => {
      ta.focus();
      ta.select();
    }, 0);
  }
  return { el: row, update };
}

/** Drag from the pick whip to a property row: its reference (as seen from layer). */
function pickWhip(e, me, done) {
  const line = h('div.mo-whip-line');
  document.body.append(line);
  document.body.classList.add('mo-whipping');
  const x0 = e.clientX;
  const y0 = e.clientY;
  let over = null;
  const move = (ev) => {
    const dx = ev.clientX - x0;
    const dy = ev.clientY - y0;
    Object.assign(line.style, { left: `${x0}px`, top: `${y0}px`, width: `${Math.hypot(dx, dy)}px`, transform: `rotate(${Math.atan2(dy, dx)}rad)` });
    over?.classList.remove('whip-target');
    over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.mo-row.prop[data-path]') || null;
    over?.classList.add('whip-target');
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    line.remove();
    document.body.classList.remove('mo-whipping');
    over?.classList.remove('whip-target');
    if (!over) return;
    const target = layerById(M.comp(), over.dataset.layer);
    if (target) done(exprReference(target, over.dataset.path, me));
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// ---------------------------------------------------------------- warning bar

function warningBar(timeline) {
  const text = h('span.mo-expr-bar-text');
  const bar = h('div.mo-expr-bar', { hidden: true, role: 'alert' }, icon('alert', 14), text,
    h('button', { onclick: () => showFirst() }, '표시'),
    h('button', { title: '닫기', 'aria-label': '닫기', onclick: () => { bar.hidden = true; } }, icon('close', 11)));
  let first = null;
  const showFirst = () => {
    if (!first) return;
    M.selectLayers([first.layer.id]);
    focusSoon(first.layer, first.path);
  };
  const scan = () => {
    const c = M.comp();
    first = null;
    let n = 0;
    for (const l of c?.layers || []) {
      for (const nd of allPropNodes(l)) {
        const p = getProp(l, nd.path);
        if (p?.expr?.error) {
          n++;
          first ||= { layer: l, path: nd.path, name: nd.name, msg: p.expr.error };
        }
      }
    }
    if (!first) {
      bar.hidden = true;
      return;
    }
    text.textContent = `${n > 1 ? `표현식 오류 ${n}개 · ` : ''}${first.layer.name} › ${first.name}: ${first.msg} (표현식을 사용하지 않습니다)`;
  };
  M.on('exprError', () => {
    scan();
    if (first) bar.hidden = false;
  });
  M.on('change', () => { if (!bar.hidden) scan(); });
  M.on('comp', () => { bar.hidden = true; });
  const foot = timeline.querySelector('.mo-tl-foot');
  timeline.insertBefore(bar, foot);
  return bar;
}

// ---------------------------------------------------------------- install

export function installExpressionUI(timeline) {
  timelineHooks.altStopwatch = (layer, path) => toggleExpression(layer, path);
  timelineHooks.rows = (list) => {
    const out = [];
    for (const r of list) {
      out.push(r);
      if (r.kind !== 'prop') continue;
      const p = getProp(r.layer, r.node.path);
      if (p?.expr) out.push({ kind: 'expr', layer: r.layer, node: r.node, depth: r.depth, key: `${r.key}|=${p.expr.enabled ? 1 : 0}${p.expr.error ? '!' : ''}`, build: exprRow });
    }
    return out;
  };
  // the property row last clicked is the one 표현식 추가 works on
  timeline.addEventListener('pointerdown', (e) => {
    const row = e.target.closest?.('.mo-row.prop[data-path], .mo-row.expr');
    if (row?.dataset.path) M.ui.selProp = { layer: row.dataset.layer, path: row.dataset.path };
  }, true);
  warningBar(timeline);
  M.expr = { add: addExpression, remove: removeExpression, toggle: toggleExpression, apply: applyExpression, current: currentProperty };
}

/** 애니메이션 menu items. */
export function expressionMenuItems() {
  const cur = currentProperty();
  const has = cur && getProp(cur.layer, cur.path)?.expr;
  return [
    { label: has ? '표현식 제거' : '표현식 추가', key: 'Alt+Shift+=', disabled: !cur, action: () => cur && toggleExpression(cur.layer, cur.path) },
    { label: '표현식이 있는 속성 표시', key: 'EE', disabled: !M.comp(), action: revealExpressions },
  ];
}

/** EE: the properties with expressions. */
export function revealExpressions() {
  const c = M.comp();
  if (!c) return;
  const layers = M.selectedLayers().length ? M.selectedLayers() : c.layers;
  for (const l of layers) {
    const paths = allPropNodes(l).map((n) => n.path).filter((p) => getProp(l, p)?.expr);
    if (paths.length) M.ui.reveal[l.id] = paths;
    else delete M.ui.reveal[l.id];
    M.ui.expanded.delete(l.id);
  }
  M.emit('expand');
}

