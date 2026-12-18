// Value editors for property rows (timeline, 효과 컨트롤): blue numbers you drag or type, colour
// swatches, check boxes and pop-ups. Changing a value sets a keyframe at the current time when
// the stopwatch is on (keys.js setValue).
//
// valueEditor(layer, path, def?, prop?) → { el, update() }
// valueHooks[type] = (M, layer, { path, def, prop }, live) → { el, update } for other value kinds.

import { h } from '../../util.js';
import { scrubNumber, toast } from '../../ui/common.js';
import { icon } from '../../ui/icons.js';
import { M } from '../core.js';
import { getProp, defOf } from '../props.js';
import { valueAt } from '../eval.js';
import * as K from '../keys.js';
import { colorToHex, hexToColor } from '../shapes.js';

export const valueHooks = {};

export function valueEditor(layer, path, def = defOf(layer, path), prop = getProp(layer, path)) {
  const custom = valueHooks[def?.type];
  if (custom) return custom(M, layer, { path, def, prop }, live);
  const read = () => valueAt(getProp(layer, path), def, K.nowFor(layer));
  let txn = null;
  const start = (label) => {
    if (!txn) txn = M.begin(label || `${def?.name || '값'} 바꾸기`);
  };
  const commit = () => {
    txn?.end();
    txn = null;
  };
  function live(v) {
    K.setValue(layer, path, v);
    M.changed('value');
  }
  const lockGuard = () => {
    if (!layer.locked) return false;
    toast('잠긴 레이어입니다');
    return true;
  };
  const type = def?.type || 'number';
  if (type === 'number' || type === 'angle') {
    const fmt = type === 'angle' ? (v) => {
      const turns = Math.trunc(v / 360);
      const rest = v - turns * 360;
      return `${turns}x${rest >= 0 ? '+' : ''}${rest.toFixed(def.decimals ?? 1)}°`;
    } : undefined;
    const parse = type === 'angle' ? (s) => {
      const m = /^\s*(-?\d+)\s*x\s*([+-]?\d*\.?\d+)?/i.exec(s);
      if (m) return +m[1] * 360 + (+m[2] || 0);
      return parseFloat(String(s).replace('°', ''));
    } : undefined;
    const n = scrubNumber({ value: read(), step: def.step ?? 1, min: def.min, max: def.max, decimals: def.decimals ?? 1, unit: type === 'angle' ? '' : def.unit, format: fmt, parse,
      onStart: () => { if (!lockGuard()) start(); },
      onChange: (v) => { if (!layer.locked) live(v); },
      onCommit: commit });
    return { el: h('span.mo-val', n), update: () => n.update(read()) };
  }
  if (type === 'vec2' || type === 'vec3') {
    const dims = type === 'vec3' ? 3 : 2;
    const p0 = getProp(layer, path);
    const linked = def.linked && !p0?.unlinked;
    const nums = [];
    for (let d = 0; d < dims; d++) {
      nums.push(scrubNumber({ value: read()?.[d], step: def.step ?? 1, decimals: def.decimals ?? 1, unit: d === dims - 1 ? def.unit : '',
        onStart: () => { if (!lockGuard()) start(); },
        onChange: (v) => {
          if (layer.locked) return;
          const cur = read().slice();
          if (def.linked && !getProp(layer, path)?.unlinked) {
            const ratio = cur[d] ? v / cur[d] : null;
            for (let j = 0; j < dims; j++) cur[j] = j === d ? v : ratio != null ? cur[j] * ratio : v;
          } else cur[d] = v;
          live(cur);
        },
        onCommit: commit }));
    }
    const parts = [];
    if (def.linked) {
      parts.push(h(`button.mo-link${linked ? '.on' : ''}`, { title: '비율 고정 (가로세로 함께 바꾸기)', 'aria-label': '비율 고정', onclick: (e) => {
        e.stopPropagation();
        M.edit('비율 고정', () => { const p = getProp(layer, path); p.unlinked = !p.unlinked || undefined; if (!p.unlinked) delete p.unlinked; });
      } }, icon('chainLink', 12)));
    }
    nums.forEach((n, i) => { if (i) parts.push(h('span.mo-comma', ',')); parts.push(n); });
    return { el: h('span.mo-val', parts), update: () => { const v = read() || []; nums.forEach((n, d) => n.update(v[d])); } };
  }
  if (type === 'color') {
    const inp = h('input.mo-color', { type: 'color', value: colorToHex(read()) });
    inp.addEventListener('pointerdown', (e) => e.stopPropagation());
    inp.addEventListener('input', () => {
      if (lockGuard()) return;
      start('색상');
      live(hexToColor(inp.value, read()?.[3] ?? 1));
    });
    inp.addEventListener('change', commit);
    return { el: h('span.mo-val', inp), update: () => { if (document.activeElement !== inp) inp.value = colorToHex(read()); } };
  }
  if (type === 'text') {
    const span = h('span.mo-textval', { title: '컴포지션 패널에서 글자를 두 번 눌러 고칩니다' });
    return { el: h('span.mo-val', span), update: () => { span.textContent = `"${String(read()?.text || '').split('\n')[0].slice(0, 24)}"`; } };
  }
  if (type === 'bool') {
    const cb = h('input', { type: 'checkbox', checked: !!read(), onchange: () => M.edit(def.name, () => K.setValue(layer, path, cb.checked)) });
    return { el: h('span.mo-val', cb), update: () => { cb.checked = !!read(); } };
  }
  if (type === 'enum') {
    const sel = h('select', { onchange: () => M.edit(def.name, () => K.setValue(layer, path, sel.value)) }, (def.options || []).map(([v, l]) => h('option', { value: v }, l)));
    return { el: h('span.mo-val', sel), update: () => { sel.value = read(); } };
  }
  return { el: h('span.mo-val'), update() {} };
}
