// Project files of the motion editor (After Effects' .aep): 파일 ▸ 저장 (Ctrl+S), 다른 이름으로 저장
// (Ctrl+Shift+S), 프로젝트 열기 (Ctrl+O), 최근 프로젝트 열기, 프로젝트 관리 (projects kept in this
// browser) and 가져오기 ▸ 프로젝트 (another .mmotion's items added to this one).
//
// A .mmotion file is a ZIP (stored, src/export.js ZipWriter): project.json = { format, version,
// project, ui, footage: { fileKey: { name, embedded } } } and footage/<fileKey> = the footage files
// (left out by '푸티지 없이 사본 저장'; such footage is relinked by name with 누락된 푸티지 다시 연결).
// Where the browser can (Chrome, Edge, the Windows app), saving keeps the file and Ctrl+S writes it
// again; otherwise each save downloads the file (the Android app puts it in Documents/Montage).
// Projects replaced by 열기 / 새 프로젝트 are kept in this browser (IndexedDB 'montage-motion', kv
// 'projects' + 'proj:<id>') so nothing is lost; persist.js keeps their footage files.
//
// installProjectFiles(M) adds M.files = { save(as), open(), openFile(file), importProject(file),
//   recent(), manage(), relink() }.

import { h, uid, downloadBlob, formatBytes } from '../util.js';
import { toast, openModal, confirmDialog, promptDialog } from '../ui/common.js';
import { pickFiles } from '../ui/project-panel.js';
import { M } from './core.js';
import { C } from './commands.js';
import { renderComp } from './render.js';
import { shortcutHooks } from './ui/shortcuts.js';
import { mod } from './ui/keynames.js';
import { SHORTCUTS } from './ui/dialogs.js';

const FORMAT = 'montage-motion';
const EXT = '.mmotion';
const MAX_KEPT = 12;
const isProjectFile = (f) => /\.mmotion$/i.test(f?.name || '');
const native = () => !!window.montageNative;
const safe = (s) => String(s || '제목 없음').replace(/[\\/:*?"<>|]+/g, '_').trim() || '제목 없음';

// ---------------------------------------------------------------- storage (same database as persist.js)

let dbp = null;
function db() {
  dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('montage-motion', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function kv(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('kv', mode);
    const r = fn(t.objectStore('kv'));
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
  });
}
const kvGet = (key) => kv('readonly', (s) => s.get(key)).catch(() => null);
const kvPut = (key, v) => kv('readwrite', (s) => s.put(v, key));
const kvDel = (key) => kv('readwrite', (s) => s.delete(key));

// ---------------------------------------------------------------- ZIP reading (stored or deflated entries)

async function readZip(blob) {
  const tailLen = Math.min(blob.size, 65557);
  const tail = new DataView(await blob.slice(blob.size - tailLen).arrayBuffer());
  let e = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('모션 프로젝트 파일이 아닙니다');
  const count = tail.getUint16(e + 10, true);
  const cenSize = tail.getUint32(e + 12, true);
  const cenOff = tail.getUint32(e + 16, true);
  const cen = new DataView(await blob.slice(cenOff, cenOff + cenSize).arrayBuffer());
  const dec = new TextDecoder();
  const out = new Map();
  let p = 0;
  for (let n = 0; n < count && cen.getUint32(p, true) === 0x02014b50; n++) {
    const method = cen.getUint16(p + 10, true);
    const csize = cen.getUint32(p + 20, true);
    const nlen = cen.getUint16(p + 28, true);
    const xlen = cen.getUint16(p + 30, true);
    const clen = cen.getUint16(p + 32, true);
    const lho = cen.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cen.buffer, p + 46, nlen));
    const lh = new DataView(await blob.slice(lho, lho + 30).arrayBuffer());
    const start = lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    let data = blob.slice(start, start + csize);
    if (method === 8) data = await new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    else if (method !== 0) throw new Error('이 압축 방식은 열 수 없습니다');
    out.set(name, data);
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

/** The project of a .mmotion (or a bare project .json): { data, blobs: Map(fileKey → Blob) }. */
async function readProjectFile(file) {
  const head = await file.slice(0, 1).text();
  let data;
  const blobs = new Map();
  if (head === '{') data = JSON.parse(await file.text());
  else {
    const entries = await readZip(file);
    const pj = entries.get('project.json');
    if (!pj) throw new Error('project.json이 없습니다');
    data = JSON.parse(await pj.text());
    for (const [name, b] of entries) if (name.startsWith('footage/')) blobs.set(name.slice(8), b);
  }
  if (data?.format !== FORMAT || !data.project?.items) throw new Error('Montage 모션 프로젝트 파일이 아닙니다');
  for (const [key, b] of blobs) {
    const mime = Object.values(data.project.items).find((it) => it.fileKey === key)?.mime;
    if (mime && !b.type) blobs.set(key, new Blob([b], { type: mime }));
  }
  return { data, blobs };
}

// ---------------------------------------------------------------- writing

const uiState = () => ({ compId: M.ui.compId, openComps: M.ui.openComps, times: M.ui.times });

async function buildFile({ embed = true } = {}) {
  M.viewer?.api.commitText?.();
  const { ZipWriter } = await import('../export.js');
  const zip = new ZipWriter();
  const footage = {};
  const files = [];
  for (const it of Object.values(M.project.items)) {
    if (it.type !== 'footage') continue;
    const b = M.footage.blob(it.fileKey);
    footage[it.fileKey] = { name: it.name, embedded: !!(embed && b) };
    if (embed && b) files.push([it.fileKey, b]);
  }
  const data = { format: FORMAT, version: 1, app: 'Montage', saved: new Date().toISOString(), project: M.project, ui: uiState(), footage };
  await zip.add('project.json', new Blob([JSON.stringify(data)], { type: 'application/json' }));
  for (const [key, b] of files) await zip.add(`footage/${key}`, b);
  const missing = Object.values(footage).filter((f) => !f.embedded).length;
  return { blob: new Blob([zip.finish()], { type: 'application/zip' }), missing: embed ? missing : 0 };
}

let handle = null; // the file saved to / opened in this session (File System Access API)
let fileName = null;

async function writeTo(h2, blob) {
  const w = await h2.createWritable();
  await w.write(blob);
  await w.close();
}

/** 저장 (Ctrl+S) / 다른 이름으로 저장 (Ctrl+Shift+S); copy: 사본 저장 (this file stays the current one). */
async function save({ as = false, copy = false, embed = true } = {}) {
  if (!Object.keys(M.project.items).length) {
    toast('저장할 내용이 없습니다');
    return false;
  }
  let target = !as && !copy ? handle : null;
  let name = `${safe(M.project.name)}${EXT}`;
  // the save prompt has to open right away (it needs the click or key press that asked for it)
  if (!target && window.showSaveFilePicker && !native()) {
    try {
      target = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Montage 모션 프로젝트', accept: { 'application/zip': [EXT] } }] });
      name = target.name;
    } catch (err) {
      if (err?.name === 'AbortError') return false;
      target = null; // not allowed here (an embedded page): download instead
    }
  }
  if (!target && (as || copy || !fileName)) {
    const v = await promptDialog(copy ? '사본 저장' : '다른 이름으로 저장', '프로젝트 이름', safe(M.project.name));
    if (v == null) return false;
    name = `${safe(v)}${EXT}`;
  } else if (!target && fileName) name = fileName;
  const base = name.replace(/\.mmotion$/i, '');
  if (!copy) M.project.name = base;
  toast('프로젝트를 저장하는 중…');
  const { blob, missing } = await buildFile({ embed });
  let ok;
  if (target) {
    try {
      await writeTo(target, blob);
      ok = true;
    } catch (err) {
      console.warn(err);
      ok = await downloadBlob(blob, name);
      target = null;
    }
  } else ok = await downloadBlob(blob, name);
  if (!ok) return false;
  if (!copy) {
    handle = target;
    fileName = name;
    M.emit('comp', M.ui.compId);
  }
  keep({ force: true, file: name }).catch(() => {});
  toast(`${name} 저장됨 (${formatBytes(blob.size)})${missing ? ` · 찾을 수 없는 푸티지 ${missing}개는 빠졌습니다` : ''}${!embed ? ' · 푸티지는 빠졌습니다 (열 때 다시 연결)' : ''}`);
  return true;
}

// ---------------------------------------------------------------- opening

/** Replace the open project (the old one is kept in this browser first). */
async function load(data, blobs, { name = null, fileHandle = null } = {}) {
  await keep().catch(() => {});
  M.stop?.();
  for (const [key, b] of blobs) {
    M.footage.setBlob(key, b);
    await M.persist?.putFile(key, b);
  }
  // footage already in this browser (an earlier save of the same project) is used as it is
  for (const it of Object.values(data.project.items)) {
    if (it.type === 'footage' && !M.footage.has(it.fileKey)) {
      const b = await M.persist?.getFile?.(it.fileKey);
      if (b) M.footage.setBlob(it.fileKey, b);
    }
  }
  M.project = data.project;
  if (name) M.project.name = name.replace(/\.mmotion$/i, '');
  const ui = data.ui || {};
  M.ui.times = ui.times || {};
  M.ui.openComps = (ui.openComps || []).filter((id) => M.project.items[id]?.type === 'comp');
  M.ui.sel.layers = [];
  M.ui.sel.keys.clear();
  M.ui.sel.items.clear();
  M.ui.expanded.clear();
  M.ui.reveal = {};
  M.ui.compId = null;
  M.hist.clear();
  handle = fileHandle;
  fileName = name;
  const first = M.project.items[ui.compId]?.type === 'comp' ? ui.compId : Object.values(M.project.items).find((x) => x.type === 'comp')?.id;
  if (first) M.openComp(first);
  else M.emit('comp', null);
  M.changed('load');
  M.emit('items');
  M.viewer?.api.fit();
  const missing = Object.values(M.project.items).filter((it) => it.type === 'footage' && !M.footage.has(it.fileKey)).length;
  toast(`${M.project.name} 프로젝트를 열었습니다${missing ? ` · 누락된 푸티지 ${missing}개: 파일 ▸ 누락된 푸티지 다시 연결` : ''}`);
}

async function openFile(file, fileHandle = null) {
  try {
    const { data, blobs } = await readProjectFile(file);
    await load(data, blobs, { name: file.name, fileHandle });
    return true;
  } catch (err) {
    console.error(err);
    toast(`프로젝트를 열지 못했습니다: ${err.message || err}`);
    return false;
  }
}

/** 프로젝트 열기 (Ctrl+O). */
async function open() {
  if (window.showOpenFilePicker && !native()) {
    try {
      const [fh] = await window.showOpenFilePicker({ types: [{ description: 'Montage 모션 프로젝트', accept: { 'application/zip': [EXT] } }] });
      return openFile(await fh.getFile(), fh);
    } catch (err) {
      if (err?.name === 'AbortError') return false;
    }
  }
  // phones: no filter (an unknown extension would be greyed out in the picker)
  const [file] = await pickFiles({ accept: native() ? '' : `${EXT},application/zip,application/json`, multiple: false });
  return file ? openFile(file) : false;
}

/** 파일 ▸ 가져오기 ▸ 프로젝트: the items of another project added to this one (fresh ids). */
async function importProject(file) {
  try {
    const { data, blobs } = await readProjectFile(file);
    const map = new Map(Object.keys(data.project.items).map((id) => [id, uid(id.split('_')[0] || 'item')]));
    const keys = new Map();
    const items = [];
    for (const id of data.project.order || Object.keys(data.project.items)) {
      const it = data.project.items[id];
      if (!it) continue;
      it.id = map.get(id);
      if (it.type === 'footage') {
        const nk = uid('ftg');
        keys.set(it.fileKey, nk);
        it.fileKey = nk;
      }
      if (it.type === 'comp') for (const l of it.layers) if (l.source && map.has(l.source)) l.source = map.get(l.source);
      items.push(it);
    }
    for (const [old, nk] of keys) {
      const b = blobs.get(old);
      if (!b) continue;
      M.footage.setBlob(nk, b);
      await M.persist?.putFile(nk, b);
    }
    M.edit(`가져오기: ${file.name}`, () => {
      for (const it of items) {
        M.project.items[it.id] = it;
        M.project.order.push(it.id);
      }
    });
    M.ui.sel.items = new Set(items.map((x) => x.id));
    M.emit('items');
    toast(`${file.name}의 항목 ${items.length}개를 가져왔습니다 (컴포지션 ${items.filter((x) => x.type === 'comp').length}개)`);
    return items;
  } catch (err) {
    toast(`${file.name}: 가져오지 못했습니다 (${err.message || err})`);
    return [];
  }
}

/** 누락된 푸티지 다시 연결: pick the files; they are matched to missing footage by name. */
async function relink() {
  const missing = Object.values(M.project.items).filter((it) => it.type === 'footage' && !M.footage.has(it.fileKey));
  if (!missing.length) {
    toast('누락된 푸티지가 없습니다');
    return;
  }
  const files = await pickFiles({ accept: 'video/*,audio/*,image/*' });
  let n = 0;
  for (const it of missing) {
    const f = files.find((x) => x.name === it.name) || (missing.length === 1 && files.length === 1 ? files[0] : null);
    if (!f) continue;
    M.footage.setBlob(it.fileKey, f);
    await M.persist?.putFile(it.fileKey, f);
    n++;
  }
  M.emit('items');
  M.requestRender();
  toast(n ? `푸티지 ${n}개를 다시 연결했습니다${missing.length > n ? ` (남은 것 ${missing.length - n}개: 같은 이름의 파일을 고르세요)` : ''}` : '이름이 같은 파일이 없습니다. 원래 파일 이름 그대로 고르세요.');
}

// ---------------------------------------------------------------- projects kept in this browser

async function thumbnail() {
  const c = M.comp() || Object.values(M.project.items).find((x) => x.type === 'comp');
  if (!c) return null;
  try {
    const k = Math.min(1, 192 / c.width, 108 / c.height);
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(c.width * k));
    cv.height = Math.max(1, Math.round(c.height * k));
    renderComp(cv.getContext('2d'), c, M.ui.times[c.id] ?? 0, { project: M.project, footage: M.footage, scale: k, background: true });
    return cv.toDataURL('image/jpeg', 0.7);
  } catch {
    return null;
  }
}

/** Keep the open project in this browser's list (skipped when empty or unchanged). */
async function keep({ force = false, file = null } = {}) {
  if (!Object.values(M.project.items).some((x) => x.type === 'comp')) return;
  M.project.uid ||= uid('mproj');
  const id = M.project.uid;
  const json = M.json();
  const prev = await kvGet(`proj:${id}`);
  if (!force && prev?.json === json) return;
  await kvPut(`proj:${id}`, { json, ui: JSON.stringify(uiState()) });
  const list = ((await kvGet('projects')) || []).filter((x) => x.id !== id);
  const old = (await kvGet('projects'))?.find((x) => x.id === id);
  list.unshift({ id, name: M.project.name || '제목 없음', time: Date.now(), thumb: await thumbnail(), file: file || old?.file || null,
    comps: Object.values(M.project.items).filter((x) => x.type === 'comp').length });
  for (const gone of list.splice(MAX_KEPT)) await kvDel(`proj:${gone.id}`);
  await kvPut('projects', list);
}

async function recent() {
  return (await kvGet('projects')) || [];
}

async function openKept(id) {
  const rec = await kvGet(`proj:${id}`);
  if (!rec?.json) {
    toast('보관한 프로젝트를 찾지 못했습니다');
    return false;
  }
  if (M.project.uid === id) {
    toast('지금 열려 있는 프로젝트입니다');
    return false;
  }
  const project = JSON.parse(rec.json);
  await load({ project, ui: rec.ui ? JSON.parse(rec.ui) : {} }, new Map(), {});
  return true;
}

async function forget(id) {
  await kvDel(`proj:${id}`);
  await kvPut('projects', (await recent()).filter((x) => x.id !== id));
}

const when = (t) => new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** 프로젝트 관리: the projects kept in this browser, like the video editor's home screen. */
async function manage() {
  await keep().catch(() => {});
  const grid = h('div.mo-projs');
  let dlg = null;
  const paint = async () => {
    const list = await recent();
    grid.replaceChildren(...(list.length ? list.map((p) => h(`div.mo-proj${p.id === M.project.uid ? '.cur' : ''}`,
      h('button.mo-proj-thumb', { 'aria-label': `${p.name} 열기`, onclick: async () => { if (await openKept(p.id)) dlg?.close(); } },
        p.thumb ? h('img', { src: p.thumb, alt: '' }) : h('span', '미리 보기 없음')),
      h('b', p.name), h('small', `${when(p.time)}${p.file ? ` · ${p.file}` : ''}${p.id === M.project.uid ? ' · 지금 열림' : ''}`),
      h('div.mo-proj-btns',
        h('button.small', { disabled: p.id === M.project.uid, onclick: async () => { if (await openKept(p.id)) dlg?.close(); } }, '열기'),
        h('button.small', { onclick: async () => {
          if (!(await confirmDialog('보관한 프로젝트 지우기', `'${p.name}'을(를) 이 브라우저의 목록에서 지울까요? 저장해 둔 .mmotion 파일은 그대로입니다.`))) return;
          await forget(p.id);
          paint();
        } }, '지우기')))) : [h('p.mo-empty', '아직 보관한 프로젝트가 없습니다. 파일 ▸ 저장(Ctrl+S)하거나 다른 프로젝트를 열면 지금 프로젝트가 여기 보관됩니다.')]));
  };
  await paint();
  dlg = openModal({
    title: '프로젝트 관리 (이 브라우저에 보관)',
    width: 'min(720px, 96vw)',
    body: h('div.mo-form', grid, h('p.mo-hint', '프로젝트를 열거나 새로 만들면 지금 프로젝트가 자동으로 여기 보관됩니다. 다른 컴퓨터로 옮기려면 파일 ▸ 저장으로 .mmotion 파일을 만드세요.')),
    buttons: [
      { label: '파일 열기…', action: () => { open(); return true; } },
      { label: '새 프로젝트', action: () => { newProject(); return true; } },
      { label: '닫기', primary: true },
    ],
  });
}

async function newProject() {
  await keep().catch(() => {});
  M.stop?.();
  M.edit('새 프로젝트', () => {
    M.project = { version: 1, name: '제목 없음', items: {}, order: [], nextLayerNo: {} };
  });
  handle = null;
  fileName = null;
  M.ui.openComps = [];
  M.ui.compId = null;
  M.emit('comp', null);
  M.emit('items');
  toast('새 프로젝트를 만들었습니다. 이전 프로젝트는 파일 ▸ 최근 프로젝트 열기에 보관했습니다.');
}

// ---------------------------------------------------------------- menus and keys

let recentCache = [];
function installMenus() {
  const refresh = () => recent().then((l) => { recentCache = l; }).catch(() => {});
  refresh();
  M.on('saved', refresh);
  M.extendMenu('파일', (items) => {
    const out = [];
    for (const it of items) {
      if (typeof it === 'object' && /^저장: /.test(it.label || '')) continue;
      if (it?.label === '새로 만들기') {
        const sub = it.submenu.map((s) => (s.label === '새 프로젝트' ? { ...s, action: newProject } : s));
        refresh();
        out.push({ ...it, submenu: sub },
          { label: '프로젝트 열기…', key: `${mod}O`, action: open },
          { label: '최근 프로젝트 열기', disabled: !recentCache.length, submenu: () => [
            ...recentCache.slice(0, 8).map((p) => ({ label: `${p.name} (${when(p.time)})`, checked: p.id === M.project.uid, action: () => openKept(p.id) })),
            '-',
            { label: '프로젝트 관리…', action: manage },
          ] },
          '-',
          { label: '저장', key: `${mod}S`, action: () => save() },
          { label: '다른 이름으로 저장', submenu: [
            { label: '다른 이름으로 저장…', key: `${mod}Shift+S`, action: () => save({ as: true }) },
            { label: '사본 저장…', action: () => save({ copy: true }) },
            { label: '푸티지 없이 사본 저장… (작은 파일)', action: () => save({ copy: true, embed: false }) },
          ] },
          { label: '프로젝트 관리 (이 브라우저에 보관)…', action: manage });
        continue;
      }
      if (it?.label === '가져오기' && Array.isArray(it.submenu)) {
        out.push({ ...it, submenu: [...it.submenu, { label: '프로젝트 (.mmotion)…', action: async () => {
          const [f] = await pickFiles({ accept: native() ? '' : `${EXT},application/zip`, multiple: false });
          if (f) importProject(f);
        } }] });
        const missing = Object.values(M.project.items).some((x) => x.type === 'footage' && !M.footage.has(x.fileKey));
        if (missing) out.push({ label: '누락된 푸티지 다시 연결…', action: relink });
        continue;
      }
      out.push(it);
    }
    out.push('-', { label: '작업은 이 브라우저에도 자동 저장됩니다', disabled: true });
    return out;
  });
  shortcutHooks.push((e, combo) => {
    if (combo === 'Ctrl+KeyS') { save(); return true; }
    if (combo === 'Ctrl+Shift+KeyS') { save({ as: true }); return true; }
    if (combo === 'Ctrl+KeyO') { open(); return true; }
    return false;
  });
  // a dropped or imported .mmotion is added as a project (After Effects imports an .aep the same way)
  const importFiles = C.importFiles;
  C.importFiles = async (files) => {
    const list = [...files];
    const projects = list.filter(isProjectFile);
    const added = [];
    for (const f of projects) added.push(...(await importProject(f)));
    const rest = list.filter((f) => !isProjectFile(f));
    return rest.length ? [...added, ...(await importFiles(rest))] : added;
  };
  M.importFiles = (files) => C.importFiles(files);
}

export function installProjectFiles(MM = M) {
  SHORTCUTS.unshift(['파일', [[`${mod}S`, '저장 (.mmotion)'], [`${mod}Shift+S`, '다른 이름으로 저장'], [`${mod}O`, '프로젝트 열기'], [`${mod}Alt+N`, '새 프로젝트']]]);
  installMenus();
  MM.files = { save, open, openFile, importProject, recent, manage, relink, keep, newProject, openKept, readZip };
}
