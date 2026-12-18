// The motion editor's shared state and API (appMode.M). Panels, tools, menus and later modules
// read the project and the interface state here and change the project through M.edit() so every
// change can be undone.
//
// State
//   M.project                      the Project (see model.js)
//   M.ui.compId                    the composition in the 컴포지션 / 타임라인 panels
//   M.ui.openComps                 timeline tabs (comp ids)
//   M.ui.sel.layers                selected layer ids (in click order)
//   M.ui.sel.keys                  Set of selected keyframes 'layerId|path|keyId'
//   M.ui.sel.items                 Set of selected project items
//   M.ui.tool                      'select' | 'hand' | 'zoom' | 'rotate' | 'anchor' | 'shape' | 'text' | later 'pen'
//   M.ui.expanded                  Set of twirled-open rows: layerId or 'layerId|path'
//   M.ui.reveal                    { [layerId]: [paths] } props shown alone (P/S/R/T/A/U), or absent
//   M.footage                      FootageStore (footage.js)
// Reading
//   M.comp() M.item(id) M.layer(id) M.selectedLayers() M.time() M.fps() M.frame()
// Changing (undoable)
//   M.edit(label, fn)              run fn() and record one undo step
//   M.begin(label) → { end(), cancel() }   for drags: change freely, end() records one step
//   M.changed(reason)              redraw after a change made inside edit / begin
// Events: M.on(name, fn) — 'change' (project), 'comp', 'time', 'selection', 'history', 'tool',
//   'play', 'view', 'expand', 'saved', 'items'

import { MotionHistory } from './history.js';
import { FootageStore } from './footage.js';
import { newProject, layerById } from './model.js';

const listeners = new Map();

export const M = {
  project: newProject(),
  ui: {
    compId: null,
    openComps: [],
    times: {},
    sel: { layers: [], keys: new Set(), items: new Set() },
    tool: 'select',
    shapeKind: 'rect',
    playing: false,
    expanded: new Set(),
    reveal: {},
    hideShy: false,
    motionBlur: true,
    loop: true,
    shapeFill: '#e8413c',
    shapeStroke: '#ffffff',
    shapeStrokeWidth: 0,
  },
  on(ev, fn) {
    if (!listeners.has(ev)) listeners.set(ev, new Set());
    listeners.get(ev).add(fn);
    return () => listeners.get(ev)?.delete(fn);
  },
  emit(ev, arg) {
    for (const fn of [...(listeners.get(ev) || [])]) {
      try {
        fn(arg);
      } catch (err) {
        console.error(`[motion ${ev}]`, err);
      }
    }
  },

  // ---------------------------------------------------------------- reading
  comp() {
    const c = this.project.items[this.ui.compId];
    return c?.type === 'comp' ? c : null;
  },
  item(id) {
    return this.project.items[id] || null;
  },
  layer(id, comp = this.comp()) {
    return layerById(comp, id);
  },
  selectedLayers(comp = this.comp()) {
    if (!comp) return [];
    return this.ui.sel.layers.map((id) => layerById(comp, id)).filter(Boolean);
  },
  time() {
    const c = this.comp();
    return c ? this.ui.times[c.id] ?? 0 : 0;
  },
  fps() {
    return this.comp()?.fps || 30;
  },
  /** The current frame number of the active comp. */
  frame() {
    return Math.round(this.time() * this.fps());
  },
  title() {
    const c = this.comp();
    return c ? `${c.name} · ${c.width}×${c.height}` : '모션';
  },

  // ---------------------------------------------------------------- time
  setTime(t, { quiet = false } = {}) {
    const c = this.comp();
    if (!c) return;
    const fps = c.fps || 30;
    const max = Math.max(0, c.duration - 1 / fps);
    const snapped = Math.round(Math.min(max, Math.max(0, t)) * fps) / fps;
    if (snapped === this.ui.times[c.id]) return;
    this.ui.times[c.id] = snapped;
    if (!quiet) this.emit('time', snapped);
  },

  // ---------------------------------------------------------------- editing
  edit(label, fn) {
    const before = this.json();
    let r;
    try {
      r = fn();
    } finally {
      this.hist.record(label, before);
      this.changed(label);
    }
    return r;
  },
  begin(label) {
    const before = this.json();
    let done = false;
    return {
      end: () => {
        if (done) return;
        done = true;
        this.hist.record(label, before);
        this.changed(label);
      },
      cancel: () => {
        if (done) return;
        done = true;
        this.setJson(before);
        this.changed('cancel');
      },
    };
  },
  changed(reason = '') {
    this.emit('change', reason);
  },
  json() {
    return JSON.stringify(this.project);
  },
  setJson(json) {
    this.project = JSON.parse(json);
    this.pruneSelection();
  },
  undo() {
    const label = this.hist.undo();
    if (label) {
      this.changed('undo');
      this.emit('items');
    }
    return label;
  },
  redo() {
    const label = this.hist.redo();
    if (label) {
      this.changed('redo');
      this.emit('items');
    }
    return label;
  },
  canUndo() {
    return this.hist.canUndo();
  },
  canRedo() {
    return this.hist.canRedo();
  },

  // ---------------------------------------------------------------- selection
  selectLayers(ids, { add = false } = {}) {
    const cur = add ? this.ui.sel.layers.filter((x) => !ids.includes(x)) : [];
    this.ui.sel.layers = [...cur, ...ids];
    this.emit('selection');
  },
  toggleLayer(id) {
    const s = this.ui.sel.layers;
    this.ui.sel.layers = s.includes(id) ? s.filter((x) => x !== id) : [...s, id];
    this.emit('selection');
  },
  clearSelection() {
    this.ui.sel.layers = [];
    this.ui.sel.keys.clear();
    this.emit('selection');
  },
  /** Drop selected ids that no longer exist (after undo, deleting). */
  pruneSelection() {
    const c = this.comp();
    if (!c) {
      const first = Object.values(this.project.items).find((it) => it.type === 'comp');
      this.ui.compId = first?.id || null;
    }
    const comp = this.comp();
    this.ui.sel.layers = this.ui.sel.layers.filter((id) => layerById(comp, id));
    for (const k of [...this.ui.sel.keys]) {
      const [lid, path, kid] = k.split('|');
      const l = layerById(comp, lid);
      const p = l && path.split('.').reduce((o, s) => (o == null ? o : Array.isArray(o) ? o.find((x) => x?.id === s) : o[s]), l.props);
      if (!p?.keys?.some((x) => x.id === kid)) this.ui.sel.keys.delete(k);
    }
    for (const id of [...this.ui.sel.items]) if (!this.project.items[id]) this.ui.sel.items.delete(id);
    this.ui.openComps = this.ui.openComps.filter((id) => this.project.items[id]?.type === 'comp');
  },

  // ---------------------------------------------------------------- comps on screen
  openComp(id) {
    const c = this.project.items[id];
    if (c?.type !== 'comp') return;
    if (!this.ui.openComps.includes(id)) this.ui.openComps.push(id);
    if (this.ui.compId === id) return;
    this.stop?.();
    this.ui.compId = id;
    this.ui.sel.layers = [];
    this.ui.sel.keys.clear();
    this.emit('comp', id);
    this.emit('selection');
  },
  closeComp(id) {
    this.ui.openComps = this.ui.openComps.filter((x) => x !== id);
    if (this.ui.compId === id) {
      this.stop?.();
      this.ui.compId = this.ui.openComps.at(-1) || null;
      this.ui.sel.layers = [];
      this.ui.sel.keys.clear();
      this.emit('comp', this.ui.compId);
      this.emit('selection');
    } else this.emit('comp', this.ui.compId);
  },
  setTool(id) {
    if (this.ui.tool === id) return;
    this.ui.tool = id;
    this.emit('tool', id);
  },
  requestRender() {
    this.emit('view', 'render');
  },
};

M.hist = new MotionHistory(() => M.json(), (j) => M.setJson(j), () => M.emit('history'));
M.footage = new FootageStore(() => M.requestRender());
