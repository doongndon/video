// 프로젝트 panel: compositions, footage and solids of the project. Double-click a composition to
// open it; drag items onto the timeline or the composition panel to make layers (or onto the
// 새 컴포지션 button for a comp made from them).

import { h, formatTimecode, formatShort } from '../../util.js';
import { showMenu, confirmDialog, inlineEdit } from '../../ui/common.js';
import { icon } from '../../ui/icons.js';
import { M } from '../core.js';
import { C } from '../commands.js';
import { LABELS } from '../model.js';

export const DRAG_TYPE = 'application/x-montage-motion-items';

const TYPE_NAME = { comp: '컴포지션', solid: '단색', folder: '폴더', image: '이미지', video: '동영상', audio: '오디오' };
const itemIcon = (it) => (it.type === 'comp' ? 'comp' : it.type === 'solid' ? 'solid' : it.type === 'folder' ? 'folder' : it.kind === 'audio' ? 'audio' : it.kind === 'image' ? 'image' : 'film');
const itemKind = (it) => TYPE_NAME[it.type === 'footage' ? it.kind : it.type] || '';

export function createProjectPanel() {
  const info = h('div.mo-pinfo');
  const search = h('input.mo-psearch', { type: 'search', placeholder: '검색', 'aria-label': '프로젝트 항목 검색' });
  const list = h('div.mo-plist', { tabindex: 0, role: 'listbox', 'aria-label': '프로젝트 항목' });
  const footBtn = (ic, title, fn) => h('button.mo-pbtn', { title, 'aria-label': title, onclick: fn }, icon(ic, 15));
  const newCompBtn = footBtn('comp', '새 컴포지션 만들기 (항목을 여기로 끌어 놓으면 그 크기로 만듭니다)', () => M.dialogs.newComp());
  const foot = h('div.mo-pfoot',
    footBtn('import', '가져오기 (Ctrl+I)', () => M.cmd.importDialog()),
    newCompBtn,
    footBtn('solid', '새 단색 (Ctrl+Y)', () => M.dialogs.solid()),
    h('span.grow'),
    footBtn('trash', '선택 항목 삭제', () => deleteSelected()));
  const el = h('div.mo-project', info, search, h('div.mo-phead', h('span', '이름'), h('span', '유형'), h('span', '크기·길이')), list, foot);

  const sel = () => M.ui.sel.items;
  const items = () => M.project.order.map((id) => M.project.items[id]).filter(Boolean);

  function paint() {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren();
    const all = items().filter((it) => !q || it.name.toLowerCase().includes(q));
    if (!all.length) list.append(h('p.mo-empty', q ? '찾는 항목이 없습니다.' : '빈 프로젝트입니다. 아래 단추나 파일 ▸ 가져오기로 파일을 넣으세요. 파일을 이 창에 끌어 놓아도 됩니다.'));
    for (const it of all) {
      const meta = it.type === 'comp' ? `${it.width}×${it.height} · ${formatShort(it.duration)}` : it.type === 'solid' ? `${it.width}×${it.height}` : it.kind === 'image' ? `${it.width}×${it.height}` : formatShort(it.duration);
      const nameEl = h('span.mo-pname', it.name);
      const row = h(`div.mo-prow${sel().has(it.id) ? '.sel' : ''}${it.id === M.ui.compId ? '.cur' : ''}`, { draggable: 'true', role: 'option', 'aria-selected': String(sel().has(it.id)), dataset: { id: it.id } },
        h('span.mo-plabel', { style: { background: LABELS[it.label]?.[1] } }),
        icon(itemIcon(it), 14), nameEl, h('span.mo-ptype', itemKind(it)), h('span.mo-pmeta', meta));
      if (it.type === 'footage' && !M.footage.has(it.fileKey)) row.classList.add('missing');
      row.addEventListener('click', (e) => {
        if (e.ctrlKey || e.metaKey) {
          if (sel().has(it.id)) sel().delete(it.id);
          else sel().add(it.id);
        } else {
          sel().clear();
          sel().add(it.id);
        }
        paint();
      });
      row.addEventListener('dblclick', () => {
        if (it.type === 'comp') M.openComp(it.id);
        else if (M.comp()) C.addItemsToComp([it.id], { time: 0 });
        else C.compFromItems([it.id]);
      });
      row.addEventListener('dragstart', (e) => {
        if (!sel().has(it.id)) {
          sel().clear();
          sel().add(it.id);
        }
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify([...sel()]));
        e.dataTransfer.effectAllowed = 'copy';
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (!sel().has(it.id)) {
          sel().clear();
          sel().add(it.id);
          paint();
        }
        showMenu(itemMenu(it, nameEl), e.clientX, e.clientY);
      });
      list.append(row);
    }
    paintInfo();
  }

  function paintInfo() {
    const it = M.item([...sel()].at(-1));
    if (!it) {
      info.replaceChildren(h('span.mo-pinfo-empty', '항목을 고르면 정보가 여기 나옵니다'));
      return;
    }
    const lines = [h('b', it.name)];
    if (it.type === 'comp') lines.push(`${it.width} × ${it.height} (1.00)`, `Δ ${formatTimecode(it.duration, it.fps)}, ${it.fps} fps`);
    else if (it.type === 'solid') lines.push(`${it.width} × ${it.height}`, h('span', '색상 ', h('i.mo-swatch', { style: { background: it.color } })));
    else lines.push(itemKind(it), it.width ? `${it.width} × ${it.height}` : '', it.duration ? `Δ ${formatShort(it.duration)}${it.fps ? ` · ${it.fps} fps` : ''}` : '', it.hasAudio ? '소리 있음' : '');
    const uses = C.itemUses(it.id);
    lines.push(h('small', uses ? `레이어 ${uses}개에서 사용 중` : '아직 쓰이지 않음'));
    info.replaceChildren(h('span.mo-pinfo-ic', icon(itemIcon(it), 28)), h('div', lines.filter(Boolean).map((x) => h('div', x))));
  }

  function itemMenu(it, nameEl) {
    const ids = [...sel()];
    return [
      ...(it.type === 'comp' ? [{ label: '타임라인에서 열기', action: () => M.openComp(it.id) }, { label: '컴포지션 설정…', action: () => M.dialogs.compSettings(it) }, '-'] : []),
      { label: '컴포지션에 추가', key: 'Ctrl+/', disabled: !M.comp(), action: () => C.addItemsToComp(ids, { time: 0 }) },
      { label: '선택 항목에서 새 컴포지션', action: () => C.compFromItems(ids) },
      ...(it.type === 'solid' ? [{ label: '단색 설정…', action: () => M.dialogs.solid(it) }] : []),
      '-',
      { label: '이름 바꾸기', action: () => inlineEdit(nameEl, { width: '160px', onCommit: (v) => C.renameItem(it.id, v) }) },
      { label: '삭제', key: 'Delete', action: () => deleteSelected() },
    ];
  }

  async function deleteSelected() {
    const ids = [...sel()];
    if (!ids.length) return;
    const uses = ids.reduce((n, id) => n + C.itemUses(id), 0);
    if (uses && !(await confirmDialog('항목 삭제', `선택한 항목을 쓰는 레이어 ${uses}개도 함께 지워집니다. 삭제할까요?`))) return;
    C.deleteItems(ids);
  }

  // dropping items on the 새 컴포지션 button makes a comp from them (After Effects)
  newCompBtn.addEventListener('dragover', (e) => {
    if ([...e.dataTransfer.types].includes(DRAG_TYPE)) e.preventDefault();
  });
  newCompBtn.addEventListener('drop', (e) => {
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (!raw) return;
    e.preventDefault();
    C.compFromItems(JSON.parse(raw));
  });

  list.addEventListener('keydown', (e) => {
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      deleteSelected();
    } else if (e.key === 'Enter') {
      const id = [...sel()].at(-1);
      const row = id && list.querySelector(`.mo-prow[data-id="${id}"] .mo-pname`);
      if (row) {
        e.preventDefault();
        e.stopPropagation();
        inlineEdit(row, { width: '160px', onCommit: (v) => C.renameItem(id, v) });
      }
    }
  });
  list.addEventListener('click', (e) => {
    if (e.target === list) {
      sel().clear();
      paint();
    }
  });
  search.addEventListener('input', paint);
  search.addEventListener('keydown', (e) => e.stopPropagation());
  el.addEventListener('pointerdown', () => { M.ui.focus = 'project'; }, true);

  // names and settings may change with any edit: repaint once a frame at most, and not while hidden
  let raf = 0;
  const later = () => {
    if (!raf) raf = requestAnimationFrame(() => {
      raf = 0;
      if (el.offsetParent) paint();
    });
  };
  M.on('items', paint);
  M.on('change', later);
  M.on('comp', later);
  paint();
  el.api = { paint, deleteSelected };
  return el;
}
