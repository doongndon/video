// Autosave of the motion project in this browser (IndexedDB 'montage-motion'): the project JSON
// and interface state under 'kv', footage files under 'files' (by fileKey). Restored on reload.
//
// installPersist(M) adds M.persist = { putFile(key, blob), saveNow(), restore() → bool, clear() }
// and saves a moment after every change.

import { debounce } from '../util.js';

const DB_NAME = 'montage-motion';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).then((d) => {
      d.onversionchange = () => d.close();
      return d;
    });
  }
  return dbp;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r instanceof IDBRequest ? r.result : r);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export function installPersist(M) {
  let lastJson = null;
  let restoring = false;

  const uiState = () => ({
    compId: M.ui.compId,
    openComps: M.ui.openComps,
    times: M.ui.times,
    expanded: [...M.ui.expanded],
  });

  async function saveNow() {
    if (restoring) return;
    const json = M.json();
    const ui = JSON.stringify(uiState());
    if (json === lastJson?.json && ui === lastJson?.ui) return;
    try {
      await tx('kv', 'readwrite', (s) => s.put({ json, ui, time: Date.now() }, 'project'));
      lastJson = { json, ui };
      M.emit('saved');
    } catch (err) {
      console.warn('motion autosave failed', err);
    }
  }
  const later = debounce(saveNow, 1200);

  async function putFile(key, blob) {
    try {
      await tx('files', 'readwrite', (s) => s.put(blob, key));
    } catch (err) {
      console.warn('motion file save failed', err);
    }
  }

  /** Load the saved project and its files; false when there is none. */
  async function restore() {
    let rec = null;
    try {
      rec = await tx('kv', 'readonly', (s) => s.get('project'));
    } catch {
      return false;
    }
    if (!rec?.json) return false;
    restoring = true;
    try {
      M.project = JSON.parse(rec.json);
      const ui = rec.ui ? JSON.parse(rec.ui) : {};
      M.ui.times = ui.times || {};
      M.ui.openComps = ui.openComps || [];
      M.ui.expanded = new Set(ui.expanded || []);
      M.ui.compId = ui.compId || null;
      for (const it of Object.values(M.project.items)) {
        if (it.type !== 'footage') continue;
        const blob = await tx('files', 'readonly', (s) => s.get(it.fileKey)).catch(() => null);
        if (blob) M.footage.setBlob(it.fileKey, blob);
      }
      M.pruneSelection();
      lastJson = { json: rec.json, ui: rec.ui };
    } finally {
      restoring = false;
    }
    return true;
  }

  /** Drop stored files no item uses any more. */
  async function pruneFiles() {
    try {
      const keys = await tx('files', 'readonly', (s) => s.getAllKeys());
      const used = new Set(Object.values(M.project.items).filter((x) => x.type === 'footage').map((x) => x.fileKey));
      // keep files an undo step may bring back: everything referenced in the undo / redo stacks
      for (const e of [...M.hist.undoStack, ...M.hist.redoStack]) for (const m of e.json.matchAll(/"fileKey":"([^"]+)"/g)) used.add(m[1]);
      // and the footage of projects kept in this browser (projectfile.js: kv 'proj:<id>')
      const kept = await tx('kv', 'readonly', (s) => s.getAll(IDBKeyRange.bound('proj:', 'proj:\uffff')));
      for (const rec of kept || []) for (const m of String(rec?.json || '').matchAll(/"fileKey":"([^"]+)"/g)) used.add(m[1]);
      const gone = keys.filter((k) => !used.has(k));
      if (gone.length) await tx('files', 'readwrite', (s) => gone.forEach((k) => s.delete(k)));
    } catch { /* storage unavailable */ }
  }

  async function clear() {
    await tx('kv', 'readwrite', (s) => s.clear()).catch(() => {});
    lastJson = null;
  }

  M.on('change', later);
  M.on('comp', later);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') later.flushPending();
  });
  window.addEventListener('pagehide', () => later.flushPending());
  setTimeout(pruneFiles, 20000);

  const getFile = (key) => tx('files', 'readonly', (s) => s.get(key)).catch(() => null);
  M.persist = { putFile, getFile, saveNow: () => later.flush(), restore, clear, pruneFiles };
  M.saveNow = () => later.flush();
}
