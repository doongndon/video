// Motion editor ("모션"): an After Effects-style compositing and animation editor living next to
// the video and photo editors. Loaded on first use by src/mode.js (motionEditor()); builds the
// panels into #motion and returns the API object M (src/motion/core.js), which the shared menu
// bar, phone bars and later modules use.
//
// Module map
//   core.js       M: state, events, undo (edit / begin), selection, time
//   props.js      property definitions and the property tree (registerGroup / registerPropDef)
//   model.js      project, items, comps, layers, presets, labels, blend modes
//   eval.js       keyframe interpolation, transforms, parenting
//   keys.js       values and keyframes (setValue, stopwatch, easing, interpolation)
//   render.js     the renderer (renderComp) and its hooks
//   text.js       text layers · shapes.js shape layers · effects.js effects
//   footage.js    footage files and media elements · persist.js autosave · playback.js preview
//   commands.js   project / comp / layer commands (M.cmd) · renderq.js render queue · sample.js
//   ui/*          toolbar, project, viewer, timeline, side panels, menus, dialogs, shortcuts

import { h, downloadBlob } from '../util.js';
import { toast, loadPref, savePref } from '../ui/common.js';
import { M } from './core.js';
import { C } from './commands.js';
import * as K from './keys.js';
import './shapes.js';
import './effects.js';
import './masks.js';
import './mattes.js';
import './layer3d.js';
import './mblur.js';
import './fxlib.js';
import { installMaskTools } from './ui/masktools.js';
import { installCompositing } from './ui/compositing.js';
import { installPlayback } from './playback.js';
import { installPersist } from './persist.js';
import { loadSample } from './sample.js';
import { openRenderQueue, saveFramePng } from './renderq.js';
import { allPropNodes, getProp, isAnimated, PROP_DEFS, valuesEqual } from './props.js';
import { defaultTransform, layerSize } from './model.js';
import { createToolbar } from './ui/toolbar.js';
import { createProjectPanel } from './ui/project.js';
import { createViewer } from './ui/viewer.js';
import { createTimeline } from './ui/timeline.js';
import { createEffectControls, createInfoPanel, createPreviewPanel, createEffectsPanel, createCharacterPanel } from './ui/side.js';
import { buildMenus, extendMenu, reveal } from './ui/menus.js';
import { installDialogs } from './ui/dialogs.js';
import { installShortcuts } from './ui/shortcuts.js';
import { keyframeMenu } from './ui/keymenu.js';
import { DRAG_TYPE } from './ui/project.js';
import { installPhone } from './ui/phone.js';
import { installTouch } from './ui/touch.js';
import { installMarkers } from './markers.js';
import { installProjectFiles } from './projectfile.js';
import { createMotionLearn, installLearnMenus } from './learn.js';
import { installTextShapesExpr } from './ui/tse.js';

/** A group of panels with tabs (After Effects' panel groups). */
function tabGroup(id, panels, onShow) {
  const tabs = h('div.mo-tabs', { role: 'tablist' });
  const bodies = h('div.mo-gbodies');
  const el = h(`section.mo-group#mo-g-${id}`, tabs, bodies);
  const entries = panels.map((p) => {
    const tab = h('button.mo-tab', { role: 'tab', onclick: () => show(p.id) }, p.title);
    const body = h('div.mo-gbody', { dataset: { panel: p.id } }, p.el);
    tabs.append(tab);
    bodies.append(body);
    return { ...p, tab, body };
  });
  function show(pid) {
    for (const e of entries) {
      const on = e.id === pid;
      e.tab.classList.toggle('on', on);
      e.tab.setAttribute('aria-selected', String(on));
      e.body.hidden = !on;
    }
    savePref(`motion.tab.${id}`, pid);
    onShow?.(pid);
    window.dispatchEvent(new Event('resize'));
  }
  const saved = loadPref(`motion.tab.${id}`, panels[0].id);
  show(entries.some((e) => e.id === saved) ? saved : panels[0].id);
  return { el, show, has: (pid) => entries.some((e) => e.id === pid), entries };
}

/** A splitter that resizes a panel through a CSS variable on the editor (saved). */
function splitter(root, cssVar, dir, { min = 120, invert = false } = {}) {
  const sp = h(`div.mo-split.${dir}`, { role: 'separator', 'aria-orientation': dir === 'v' ? 'vertical' : 'horizontal' });
  const saved = loadPref(`motion.split${cssVar}`, null);
  if (saved) root.style.setProperty(cssVar, saved);
  sp.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    sp.setPointerCapture(e.pointerId);
    const target = dir === 'v' ? (invert ? sp.nextElementSibling : sp.previousElementSibling) : sp.previousElementSibling;
    const r0 = target.getBoundingClientRect();
    const start = dir === 'v' ? e.clientX : e.clientY;
    const size0 = dir === 'v' ? r0.width : r0.height;
    const move = (ev) => {
      const d = (dir === 'v' ? ev.clientX : ev.clientY) - start;
      const size = Math.max(min, size0 + (invert ? -d : d));
      root.style.setProperty(cssVar, `${Math.round(size)}px`);
      window.dispatchEvent(new Event('resize'));
    };
    const up = () => {
      sp.removeEventListener('pointermove', move);
      sp.removeEventListener('pointerup', up);
      sp.removeEventListener('pointercancel', up);
      savePref(`motion.split${cssVar}`, root.style.getPropertyValue(cssVar));
    };
    sp.addEventListener('pointermove', move);
    sp.addEventListener('pointerup', up);
    sp.addEventListener('pointercancel', up);
  });
  return sp;
}

export function createMotionEditor(root) {
  M.cmd = C;
  installDialogs();
  installPlayback(M);
  installPersist(M);

  const toolbar = createToolbar();
  const viewer = createViewer();
  const timeline = createTimeline();
  M.viewer = viewer;
  M.timeline = timeline;

  const left = tabGroup('left', [
    { id: 'project', title: '프로젝트', el: createProjectPanel() },
    { id: 'effectControls', title: '효과 컨트롤', el: createEffectControls() },
  ]);
  const center = h('section.mo-group#mo-g-center', h('div.mo-tabs', h('span.mo-tab.on', '컴포지션')), h('div.mo-gbodies', h('div.mo-gbody', viewer)));
  const rightTop = tabGroup('rtop', [
    { id: 'info', title: '정보', el: createInfoPanel(() => viewer) },
    { id: 'preview', title: '미리 보기', el: createPreviewPanel() },
  ]);
  const rightBottom = tabGroup('rbot', [
    { id: 'effects', title: '효과 및 사전 설정', el: createEffectsPanel() },
    { id: 'character', title: '문자', el: createCharacterPanel() },
    { id: 'learn', title: '학습', el: createMotionLearn() },
  ]);
  const right = h('div.mo-right', rightTop.el, rightBottom.el);
  const bottom = h('section.mo-group#mo-g-bottom', h('div.mo-gbodies', h('div.mo-gbody', timeline)));
  const top = h('div.mo-top');
  const work = h('div.mo-work');
  const ed = h('div.mo');
  top.append(left.el, splitter(ed, '--mo-left-w', 'v', { min: 180 }), center, splitter(ed, '--mo-right-w', 'v', { min: 180, invert: true }), right);
  work.append(top, splitter(ed, '--mo-top-h', 'h', { min: 160 }), bottom);
  ed.append(toolbar, work);
  root.append(ed);
  const groups = [left, rightTop, rightBottom];

  // ---------------------------------------------------------------- API used by menus and other editors
  M.menus = buildMenus();
  M.extendMenu = extendMenu;
  M.showPanel = (id) => {
    const g = groups.find((x) => x.has(id));
    if (!g) return;
    g.show(id);
    M.phone?.openPanel(id);
  };
  M.resetLayout = () => {
    for (const v of ['--mo-left-w', '--mo-right-w', '--mo-top-h']) {
      ed.style.removeProperty(v);
      savePref(`motion.split${v}`, null);
    }
    window.dispatchEvent(new Event('resize'));
  };
  M.sample = () => loadSample();
  M.guide = () => M.dialogs.guide();
  M.exportDialog = () => (M.comp() ? openRenderQueue(M, M.ui.compId) : openRenderQueue(M));
  M.importFiles = (files) => C.importFiles(files);
  M.saveFrame = async () => {
    const c = M.comp();
    if (!c) return;
    const blob = await saveFramePng(M, c, M.time());
    if (blob) downloadBlob(blob, `${c.name} ${M.frame()}.png`);
  };
  M.deleteSelection = () => {
    if (K.resolveKeys().length) M.edit('키프레임 삭제', () => K.deleteSelectedKeys());
    else if (M.ui.sel.layers.length) C.deleteLayers();
  };
  /** Alt+Shift+P …: a keyframe of that property on every selected layer, and show it. */
  M.addKeys = (path) => {
    const ls = M.selectedLayers();
    if (!ls.length) {
      toast('레이어를 먼저 선택하세요');
      return;
    }
    M.edit(`${PROP_DEFS[path]?.name || ''} 키프레임 추가`, () => {
      for (const l of ls) K.addKeyNow(l, path);
    });
    for (const l of ls) {
      const cur = M.ui.reveal[l.id];
      if (!M.ui.expanded.has(l.id) && !cur?.includes(path)) M.ui.reveal[l.id] = [...(cur || []), path];
    }
    M.emit('expand');
  };
  M.selectAllKeys = () => {
    for (const l of M.selectedLayers()) {
      for (const n of allPropNodes(l)) for (const k of getProp(l, n.path)?.keys || []) M.ui.sel.keys.add(K.keyRef(l, n.path, k));
    }
    M.emit('selection');
  };
  /** UU: properties changed from their defaults (변형 only for now, plus anything animated). */
  M.revealModified = () => {
    const c = M.comp();
    if (!c) return;
    const layers = M.selectedLayers().length ? M.selectedLayers() : c.layers;
    for (const l of layers) {
      const def = defaultTransform(c, layerSize(M.project, l));
      const paths = allPropNodes(l).map((n) => n.path).filter((p) => {
        const prop = getProp(l, p);
        if (isAnimated(prop)) return true;
        const k = p.startsWith('transform.') ? p.slice(10) : null;
        return k && def[k] !== undefined && !valuesEqual(prop.value, def[k]);
      });
      if (paths.length) M.ui.reveal[l.id] = paths;
      else delete M.ui.reveal[l.id];
      M.ui.expanded.delete(l.id);
    }
    M.emit('expand');
  };
  M.layerContextMenu = () => {
    const l = M.selectedLayers()[0];
    const items = M.menus['레이어']();
    return [
      ...(l?.type === 'text' ? [{ label: '텍스트 편집', action: () => viewer.api.editText(l) }] : []),
      ...(l?.type === 'precomp' ? [{ label: '프리컴포지션 열기', action: () => M.openComp(l.source) }] : []),
      { label: '복제', key: 'Ctrl+D', action: () => C.duplicateLayers() },
      { label: '레이어 분할', key: 'Ctrl+Shift+D', action: () => C.splitLayers() },
      { label: '삭제', key: 'Delete', action: () => C.deleteLayers() },
      '-',
      ...items.slice(1),
      '-',
      { label: '키프레임', submenu: keyframeMenu },
    ];
  };
  M.compContextMenu = () => [
    { label: '새로 만들기', submenu: M.menus['레이어']()[0].submenu },
    { label: '컴포지션 설정…', action: () => M.dialogs.compSettings() },
    '-',
    { label: '화면에 맞추기', action: () => viewer.api.fit() },
    { label: '투명 격자', checked: viewer.api.grid, action: () => viewer.api.toggleGrid() },
  ];
  M.reveal = reveal;

  // ---------------------------------------------------------------- dropping project items and files
  const dropTarget = (el, at) => {
    el.addEventListener('dragover', (e) => {
      if ([...e.dataTransfer.types].includes(DRAG_TYPE)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    });
    el.addEventListener('drop', (e) => {
      const raw = e.dataTransfer.getData(DRAG_TYPE);
      if (!raw) return;
      e.preventDefault();
      e.stopPropagation();
      const ids = JSON.parse(raw);
      if (!M.comp()) C.compFromItems(ids);
      else C.addItemsToComp(ids, at(e));
    });
  };
  dropTarget(timeline, (e) => {
    const r = timeline.querySelector('.mo-ruler-box')?.getBoundingClientRect();
    const c = M.comp();
    if (!r || !c || e.clientX < r.left) return { time: 0 };
    return { time: Math.max(0, Math.round(((e.clientX - r.left) / r.width) * c.duration * c.fps) / c.fps) };
  });
  dropTarget(viewer, () => ({ time: 0 }));

  installShortcuts();
  // text drawn before its web font arrived is drawn again once it has
  document.fonts?.addEventListener?.('loadingdone', () => M.requestRender());
  installPhone(M, { left, rightTop, rightBottom, viewer, timeline, toolbar, ed });
  installMarkers(M);
  installMaskTools();
  installCompositing();
  installProjectFiles(M);
  installTouch(M, { viewer, timeline, ed });
  installLearnMenus();
  installTextShapesExpr(M, { viewer, timeline });

  // ---------------------------------------------------------------- start
  let restored = false;
  let started = false;
  M.restoreSession = async () => {
    if (started) return;
    started = true;
    restored = await M.persist.restore().catch(() => false);
    if (restored) {
      if (!M.ui.compId) {
        const first = Object.values(M.project.items).find((x) => x.type === 'comp');
        if (first) M.openComp(first.id);
      } else {
        const id = M.ui.compId;
        M.ui.compId = null;
        M.openComp(id);
      }
      M.changed('load');
      M.emit('items');
      toast('지난번 모션 작업을 불러왔습니다');
    } else {
      loadSample();
      M.hist.clear();
      if (!loadPref('motion.guideSeen', false)) {
        savePref('motion.guideSeen', true);
        M.dialogs.guide();
      } else toast('샘플 컴포지션을 열었습니다. 파일 ▸ 새로 만들기로 새로 시작할 수 있습니다.');
    }
    viewer.api.fit();
  };
  M.shown = () => {
    window.dispatchEvent(new Event('resize'));
    M.requestRender();
    timeline.api.schedule(true);
  };
  M.hidden = () => {
    M.stop?.();
    M.saveNow?.();
  };
  return M;
}
