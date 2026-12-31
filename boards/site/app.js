import {
  bootstrapSuiteModule, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=38';
import { setFormBusy } from '/shared/suite-domain.js?v=38';
import {
  closeDialog, createToastController, el, escapeHtml, nowTimeHm, openDialog,
} from '/shared/family-ui.js?v=38';
import {
  BOARDS_DIR, BOARDS_INDEX_PATH, openBoardPreview, sanitizeBoardFilename,
} from './preview.js?v=38';

const toast = createToastController('toast');
const state = {
  ctx: null,
  boards: [],
  tasks: [],
  search: '',
  tagFilter: 'all',
  uploadMode: 'create',
  targetBoardId: null,
  editingMetaId: null,
};

function parseBoardsIndex(text) {
  try {
    const parsed = JSON.parse(text || '{}');
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function getTaskDocPaths(task) {
  const out = [];
  const seen = new Set();
  const list = Array.isArray(task?.doc_paths) ? task.doc_paths : [];
  for (const raw of [...list, task?.doc_path]) {
    const clean = sanitizeBoardFilename(raw, { allowEmpty: true });
    if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
  }
  return out;
}

function buildLinkedTaskMap() {
  const map = new Map();
  for (const t of state.tasks) {
    for (const f of getTaskDocPaths(t)) {
      let arr = map.get(f);
      if (!arr) { arr = []; map.set(f, arr); }
      arr.push(t);
    }
  }
  return map;
}

function extractHtmlTitle(html) {
  try {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    return (doc?.title || '').trim();
  } catch {
    return '';
  }
}

function suggestFilename(title, fileObjName = '') {
  const rawName = String(fileObjName || '').trim();
  if (rawName) {
    const clean = rawName
      .toLowerCase()
      .replace(/\.html?$/i, '')
      .replace(/[^a-z0-9._-]+/g, '_')
      .replace(/^[^a-z0-9]+|_+$/g, '');
    if (clean) return `${clean}.html`;
  }
  const ascii = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (ascii && ascii.length >= 2) return `${ascii.slice(0, 48)}.html`;
  return `board_${Date.now().toString(36)}.html`;
}

function parseTagsInput(raw) {
  const out = [];
  const seen = new Set();
  for (const part of String(raw || '').split(/[,，]/)) {
    const t = part.trim();
    if (t && !seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

function renderTagFilters() {
  const bar = el('boards-tags-bar');
  if (!bar) return;
  const tagSet = new Set();
  for (const b of state.boards) {
    for (const t of b.tags || []) if (t) tagSet.add(t);
  }
  const tags = ['all', ...tagSet];
  if (state.tagFilter !== 'all' && !tagSet.has(state.tagFilter)) state.tagFilter = 'all';
  bar.innerHTML = tags.map((t) => {
    const active = state.tagFilter === t;
    return `<button class="fam-tab${active ? ' active' : ''}" data-tag="${escapeHtml(t)}" type="button">${t === 'all' ? '全部标签' : escapeHtml(t)}</button>`;
  }).join('');

  bar.querySelectorAll('[data-tag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tagFilter = btn.dataset.tag;
      render();
    });
  });
}

function render() {
  renderTagFilters();
  const q = state.search.trim().toLowerCase();
  const linkedMap = buildLinkedTaskMap();
  const filtered = [...state.boards]
    .filter((b) => state.tagFilter === 'all' || (b.tags || []).includes(state.tagFilter))
    .filter((b) => {
      if (!q) return true;
      const hay = `${b.title || ''} ${b.filename || ''} ${b.note || ''} ${(b.tags || []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));

  const grid = el('boards-grid');
  if (!filtered.length) {
    grid.innerHTML = '<div class="fam-card fam-empty boards-empty">暂无匹配的专题看板，点击右上角「+ 上传 / 新建看板」添加。</div>';
    return;
  }

  grid.innerHTML = filtered.map((b) => {
    const linked = linkedMap.get(b.filename) || [];
    const tagsHtml = (b.tags || []).map((t) => `<span class="fam-badge fam-badge-accent">${escapeHtml(t)}</span>`).join('');
    const updatedDay = String(b.updated_at || '').slice(0, 10);
    return `
      <article class="fam-card board-card">
        <div class="board-card-head">
          <div class="board-card-titles">
            <h2 class="board-card-title">${escapeHtml(b.title || b.filename)}</h2>
            <div class="board-card-meta">
              <code class="fam-mono board-filename">${escapeHtml(b.filename)}</code>
              ${updatedDay ? `<span>更新于 ${escapeHtml(updatedDay)}</span>` : ''}
            </div>
          </div>
          ${linked.length ? `<a class="fam-badge fam-badge-success board-linked-badge" href="/tasks/">关联 ${linked.length} 项任务</a>` : ''}
        </div>
        ${tagsHtml ? `<div class="board-card-tags">${tagsHtml}</div>` : ''}
        ${b.note ? `<p class="board-card-note">${escapeHtml(b.note)}</p>` : ''}
        <div class="board-card-actions">
          <button class="fam-btn fam-btn-sm" data-preview="${escapeHtml(b.filename)}" type="button">预览</button>
          <button class="fam-btn fam-btn-sm" data-edit-meta="${escapeHtml(b.id)}" type="button">编辑信息</button>
          <button class="fam-btn fam-btn-sm" data-update-html="${escapeHtml(b.id)}" type="button">更新 HTML</button>
          <button class="fam-btn fam-btn-danger fam-btn-sm" data-del-board="${escapeHtml(b.id)}" type="button">删除</button>
        </div>
      </article>`;
  }).join('');

  grid.querySelectorAll('[data-preview]').forEach((btn) => {
    btn.addEventListener('click', () => openBoardPreview(state.ctx.store, state.ctx.hasToken, btn.dataset.preview, toast));
  });
  grid.querySelectorAll('[data-edit-meta]').forEach((btn) => {
    btn.addEventListener('click', () => openMetaModal(state.boards.find((x) => x.id === btn.dataset.editMeta)));
  });
  grid.querySelectorAll('[data-update-html]').forEach((btn) => {
    btn.addEventListener('click', () => openUploadModal('update', state.boards.find((x) => x.id === btn.dataset.updateHtml)));
  });
  grid.querySelectorAll('[data-del-board]').forEach((btn) => {
    btn.addEventListener('click', () => deleteBoard(btn.dataset.delBoard));
  });
}

async function syncAll(silent = false) {
  const { store, setSyncStatus, hasToken } = state.ctx;
  if (!hasToken) {
    setSyncStatus('idle', '未连接同步令牌');
    if (!silent) toast('尚未配置同步令牌，请前往「数据同步」配置', true);
    return;
  }
  setSyncStatus('syncing', '同步中…');
  try {
    const [idxFile, taskEvs] = await Promise.all([
      store.readFile(BOARDS_INDEX_PATH).catch(() => null),
      store.loadDomainShards('tasks/events'),
    ]);
    if (idxFile) state.boards = parseBoardsIndex(idxFile.text);
    state.tasks = replayEventsByEntity(taskEvs, 'task');
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('看板列表已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err?.message || '同步失败', true);
  }
}

function openUploadModal(mode = 'create', board = null) {
  state.uploadMode = mode;
  state.targetBoardId = board?.id || null;
  const isUpdate = mode === 'update' && Boolean(board);
  el('upload-dlg-title').textContent = isUpdate ? `更新 HTML：${board.title}` : '上传 / 新建看板';
  el('f-board-file').value = '';
  el('board-file-status').textContent = isUpdate
    ? `将替换 ${BOARDS_DIR}/${board.filename} 的 HTML 内容`
    : '也可在下方直接粘贴完整 HTML 源码';
  el('f-board-html').value = '';
  el('f-board-title').value = isUpdate ? (board.title || '') : '';
  el('f-board-filename').value = isUpdate ? board.filename : '';
  el('f-board-filename').readOnly = isUpdate;
  el('upload-meta-extra').classList.toggle('hidden', isUpdate);
  el('f-board-tags').value = isUpdate ? (board.tags || []).join(', ') : '';
  el('f-board-note').value = isUpdate ? (board.note || '') : '';
  openDialog(el('board-upload-dialog'));
}

function openMetaModal(board) {
  if (!board) return;
  state.editingMetaId = board.id;
  el('m-board-title').value = board.title || '';
  el('m-board-tags').value = (board.tags || []).join(', ');
  el('m-board-note').value = board.note || '';
  openDialog(el('board-meta-dialog'));
}

async function handlePickedFile(file) {
  if (!file) return;
  if (!/\.html?$/i.test(file.name)) {
    toast('请选择 .html 或 .htm 文件', true);
    return;
  }
  const text = await file.text();
  el('f-board-html').value = text;
  el('board-file-status').textContent = `已加载文件：${file.name}（${Math.round(file.size / 1024)} KB）`;
  const extracted = extractHtmlTitle(text);
  if (!el('f-board-title').value.trim()) {
    el('f-board-title').value = extracted || file.name.replace(/\.html?$/i, '');
  }
  if (state.uploadMode === 'create' && !el('f-board-filename').value.trim()) {
    el('f-board-filename').value = suggestFilename(extracted, file.name);
  }
}

async function submitUpload(e) {
  e.preventDefault();
  if (!state.ctx?.hasToken) {
    toast('尚未配置同步令牌，无法提交看板，请前往「数据同步」配置', true);
    return;
  }
  const html = el('f-board-html').value;
  if (!html.trim()) { toast('请先选择 HTML 文件或粘贴 HTML 源码', true); return; }
  const title = el('f-board-title').value.trim();
  if (!title) { toast('请填写看板标题', true); return; }
  const filename = sanitizeBoardFilename(el('f-board-filename').value, { allowEmpty: false });
  if (!filename || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.html$/i.test(filename)) {
    toast('文件名需为英文数字且以 .html 结尾（如 travel_plan.html）', true);
    return;
  }
  if (state.uploadMode === 'create' && state.boards.some((b) => b.filename === filename)) {
    toast(`文件名 ${filename} 已存在，请换一个文件名或直接在对应卡片点击「更新 HTML」`, true);
    return;
  }

  const form = el('board-upload-form');
  setFormBusy(form, true);
  state.ctx.setSyncStatus('syncing', '正在上传看板…');
  try {
    const filePath = `${BOARDS_DIR}/${filename}`;
    const existingRemote = await state.ctx.store.readFile(filePath).catch(() => null);
    await state.ctx.store.writeFile(
      filePath,
      html,
      `chore(boards): ${state.uploadMode === 'update' ? 'update' : 'add'} ${filename}`,
      existingRemote?.sha ?? null,
    );

    const nowIso = new Date().toISOString();
    const targetId = state.uploadMode === 'update' && state.targetBoardId ? state.targetBoardId : uid('board');
    const updatedIdx = await state.ctx.store.updateJson(
      BOARDS_INDEX_PATH,
      (cur) => {
        const items = Array.isArray(cur?.items) ? [...cur.items] : [];
        const i = items.findIndex((x) => x.id === targetId || x.filename === filename);
        if (i >= 0) {
          items[i] = {
            ...items[i],
            title,
            ...(state.uploadMode === 'create' ? { tags: parseTagsInput(el('f-board-tags').value), note: el('f-board-note').value.trim() } : {}),
            updated_at: nowIso,
            updated_by: state.ctx.member,
          };
        } else {
          items.push({
            id: targetId,
            filename,
            title,
            tags: parseTagsInput(el('f-board-tags').value),
            note: el('f-board-note').value.trim(),
            updated_at: nowIso,
            updated_by: state.ctx.member,
          });
        }
        return { version: Number(cur?.version || 1), updated_at: nowIso, items };
      },
      `chore(boards): update index for ${filename}`,
    );

    state.boards = Array.isArray(updatedIdx?.items) ? updatedIdx.items : state.boards;
    render();
    closeDialog(el('board-upload-dialog'));
    state.ctx.setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(state.uploadMode === 'update' ? '看板 HTML 已更新' : '新看板已上传并加入索引');
  } catch (err) {
    state.ctx.setSyncStatus('error', '保存失败');
    toast(err?.message || '上传失败，请重试', true);
  } finally {
    setFormBusy(form, false);
  }
}

async function submitMeta(e) {
  e.preventDefault();
  if (!state.ctx?.hasToken) {
    toast('尚未配置同步令牌，无法保存', true);
    return;
  }
  const title = el('m-board-title').value.trim();
  if (!title) { toast('请填写看板标题', true); return; }
  const form = el('board-meta-form');
  setFormBusy(form, true);
  state.ctx.setSyncStatus('syncing', '保存中…');
  try {
    const nowIso = new Date().toISOString();
    const updatedIdx = await state.ctx.store.updateJson(
      BOARDS_INDEX_PATH,
      (cur) => {
        const items = Array.isArray(cur?.items) ? [...cur.items] : [];
        const i = items.findIndex((x) => x.id === state.editingMetaId);
        if (i >= 0) {
          items[i] = {
            ...items[i],
            title,
            tags: parseTagsInput(el('m-board-tags').value),
            note: el('m-board-note').value.trim(),
            updated_at: nowIso,
            updated_by: state.ctx.member,
          };
        }
        return { version: Number(cur?.version || 1), updated_at: nowIso, items };
      },
      'chore(boards): update board metadata',
    );
    state.boards = Array.isArray(updatedIdx?.items) ? updatedIdx.items : state.boards;
    render();
    closeDialog(el('board-meta-dialog'));
    state.ctx.setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast('看板信息已更新');
  } catch (err) {
    state.ctx.setSyncStatus('error', '保存失败');
    toast(err?.message || '保存失败，请重试', true);
  } finally {
    setFormBusy(form, false);
  }
}

async function deleteBoard(id) {
  const board = state.boards.find((x) => x.id === id);
  if (!board) return;
  if (!state.ctx?.hasToken) {
    toast('尚未配置同步令牌，无法删除看板', true);
    return;
  }
  const linked = buildLinkedTaskMap().get(board.filename) || [];
  const warn = linked.length
    ? `看板「${board.title}」仍关联了 ${linked.length} 项任务，删除后这些任务将无法预览该看板。确认删除？`
    : `确认删除看板「${board.title}」（${board.filename}）？`;
  if (!confirm(warn)) return;

  state.ctx.setSyncStatus('syncing', '正在删除…');
  try {
    await state.ctx.store.deleteFile(`${BOARDS_DIR}/${board.filename}`, `chore(boards): delete ${board.filename}`);
    const nowIso = new Date().toISOString();
    const updatedIdx = await state.ctx.store.updateJson(
      BOARDS_INDEX_PATH,
      (cur) => ({
        version: Number(cur?.version || 1),
        updated_at: nowIso,
        items: (Array.isArray(cur?.items) ? cur.items : []).filter((x) => x.id !== id),
      }),
      `chore(boards): remove ${board.filename} from index`,
    );
    state.boards = Array.isArray(updatedIdx?.items) ? updatedIdx.items : state.boards.filter((x) => x.id !== id);
    render();
    state.ctx.setSyncStatus('ok', `已删除 ${nowTimeHm()}`);
    toast('看板已删除');
  } catch (err) {
    state.ctx.setSyncStatus('error', '删除失败');
    toast(err?.message || '删除失败，请重试', true);
  }
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'boards',
    title: 'Boards',
    parentOnly: true,
    onSync: () => syncAll(false),
  });
  if (!state.ctx) return;

  el('boards-search')?.addEventListener('input', (e) => {
    state.search = e.target.value || '';
    render();
  });
  el('upload-board-btn')?.addEventListener('click', () => openUploadModal('create'));
  el('cancel-upload-btn')?.addEventListener('click', () => closeDialog(el('board-upload-dialog')));
  el('cancel-meta-btn')?.addEventListener('click', () => closeDialog(el('board-meta-dialog')));

  el('f-board-file')?.addEventListener('change', (e) => handlePickedFile(e.target.files?.[0]));
  const dropzone = el('board-dropzone');
  dropzone?.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('is-drag'); });
  dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('is-drag'));
  dropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-drag');
    handlePickedFile(e.dataTransfer?.files?.[0]);
  });
  el('f-board-html')?.addEventListener('input', () => {
    if (state.uploadMode !== 'create') return;
    const html = el('f-board-html').value;
    if (!html.trim()) return;
    const title = extractHtmlTitle(html);
    if (title && !el('f-board-title').value.trim()) el('f-board-title').value = title;
    if (!el('f-board-filename').value.trim()) el('f-board-filename').value = suggestFilename(title);
  });

  el('board-upload-form')?.addEventListener('submit', submitUpload);
  el('board-meta-form')?.addEventListener('submit', submitMeta);

  const [cachedIdx, cachedTasks] = await Promise.all([
    state.ctx.store.readCachedFile(BOARDS_INDEX_PATH),
    readCachedDomainEvents(state.ctx.store, 'tasks/events'),
  ]);
  if (cachedIdx) state.boards = parseBoardsIndex(cachedIdx.text);
  state.tasks = replayEventsByEntity(cachedTasks, 'task');
  render();
  await syncAll(Boolean(cachedIdx));
}

init();
