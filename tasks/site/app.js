import {
  bootstrapSuiteModule, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=10';
import { createDomainController, setFormBusy } from '/shared/suite-domain.js?v=10';
import { labelFor, TASK_CATEGORIES, TASK_CATEGORY_LABELS } from '/shared/family-enums.js?v=10';
import {
  closeDialog, createToastController, daysUntil, el, escapeHtml, nowTimeHm, openDialog, todayIso,
} from '/shared/family-ui.js?v=10';
import { evaluateVaccinationMatrix, isVaccineRecord } from '/health/site/vaccine-schedule.js?v=10';

const toast = createToastController('toast');
const ACTIVE_MEMBER = 'J';
const TASKS_CONFIG_PATH = 'tasks/config.json';
const TASK_DOCS_PREFIX = 'tasks/docs/';
const VIEWER_SRC = '/tasks/viewer.html';

function cloneDefaultCategories() {
  return TASK_CATEGORIES.map((c) => ({ value: c.value, label: c.label }));
}

const state = {
  ctx: null,
  tasks: [],
  categories: cloneDefaultCategories(),
  configSha: null,
  draftCategories: [],
  storageItems: [],
  vaultItems: [],
  healthProfiles: [],
  healthMedical: [],
  tab: 'todo',
  editingId: null,
};

let docRequestSeq = 0;
let viewerReady = false;
let viewerDirty = false;
let viewerWaiters = [];

function resolveViewerWaiters() {
  viewerReady = true;
  const pending = viewerWaiters.splice(0, viewerWaiters.length);
  for (const resolve of pending) resolve();
}

function normalizeCategories(rawList) {
  if (!Array.isArray(rawList)) return cloneDefaultCategories();
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const value = String(item?.value || '').trim();
    const label = String(item?.label || '').trim();
    if (!value || !label || seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label });
  }
  return out.length ? out : cloneDefaultCategories();
}

function applyConfigFile(file) {
  if (!file) return;
  state.configSha = file.sha || null;
  try {
    const parsed = JSON.parse(file.text || '{}');
    if (Array.isArray(parsed?.categories)) {
      state.categories = normalizeCategories(parsed.categories);
    }
  } catch {
    // Keep existing categories if config JSON is malformed.
  }
}

function categoryLabel(value) {
  const hit = state.categories.find((c) => c.value === value);
  if (hit) return hit.label;
  return labelFor(TASK_CATEGORY_LABELS, value);
}

function renderCategorySelect(preferred = '') {
  const selectEl = el('f-category');
  if (!selectEl) return;
  const options = state.categories.map((c) => ({ value: c.value, label: c.label }));
  const target = preferred || state.categories[0]?.value || 'household';
  if (target && !options.some((o) => o.value === target)) {
    options.push({ value: target, label: `${categoryLabel(target)}（已移除）` });
  }
  selectEl.innerHTML = options
    .map((c) => `<option value="${escapeHtml(c.value)}">${escapeHtml(c.label)}</option>`)
    .join('');
  selectEl.value = target;
}

function sanitizeDocPath(raw, { allowEmpty = true, notify = true } = {}) {
  let s = String(raw ?? '').trim();
  if (!s) {
    if (allowEmpty) return '';
    if (notify) toast('关联材料文件名不能为空', true);
    return null;
  }
  if (s.startsWith(TASK_DOCS_PREFIX)) {
    s = s.slice(TASK_DOCS_PREFIX.length).trim();
  }
  if (!s || s.includes('..') || s.includes('\\') || s.includes('/') || /[\u0000-\u001f\u007f]/.test(s)) {
    if (notify) toast('文件名不合法：请仅填写文件名（不可包含 /、\\、.. 或控制字符）', true);
    return null;
  }
  return s;
}

function applyTaskLocal(ev) {
  if (ev.op === 'delete') {
    state.tasks = state.tasks.filter((x) => x.id !== ev.id);
  } else {
    const next = { ...ev.data, id: ev.id, updated_at: ev.updated_at, updated_by: ev.updated_by };
    const idx = state.tasks.findIndex((x) => x.id === ev.id);
    if (idx >= 0) state.tasks[idx] = next;
    else state.tasks.push(next);
  }
}

const taskDomain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'tasks/events',
  shardPrefix: 'tasks',
  entity: 'task',
  label: '任务',
  toast,
  onSyncSuccess: async () => {},
  onWriteSuccess: (ev) => {
    applyTaskLocal(ev);
    render();
  },
});

function getHealthBirthday() {
  for (const p of state.healthProfiles) {
    if ((p.member || ACTIVE_MEMBER) === ACTIVE_MEMBER) {
      const k = p.key || String(p.id || '').split(':').pop();
      if (k === 'birthday' && p.value) return p.value;
    }
  }
  return '2023-10-19';
}

function buildLinkedReminders() {
  const items = [];

  for (const v of state.vaultItems) {
    if ((v.category === 'id_doc' || v.category === 'bank_card') && v.expiry_date) {
      const d = daysUntil(v.expiry_date);
      if (d !== null && d <= 180) {
        const badgeText = d < 0 ? `已过期 ${-d} 天` : (d === 0 ? '今日到期' : `${d} 天后到期`);
        const isUrgent = d <= 30;
        items.push({
          severity: isUrgent ? 0 : 1,
          sourceOrder: 0,
          sortKey: d,
          source: v.category === 'id_doc' ? '证件到期' : '银行卡到期',
          title: v.title,
          badgeText,
          badgeClass: isUrgent ? 'fam-badge-danger' : 'fam-badge-warn',
          meta: [`到期日 ${v.expiry_date}`],
          href: '/vault/',
        });
      }
    }
  }

  const birthday = getHealthBirthday();
  const vaccineRecords = state.healthMedical.filter(isVaccineRecord);
  evaluateVaccinationMatrix(vaccineRecords, birthday).forEach((v, idx) => {
    if (v.status !== 'action-sg' && v.status !== 'action-sh') return;
    const isSg = v.status === 'action-sg';
    items.push({
      severity: isSg ? 0 : 1,
      sourceOrder: 1,
      sortKey: idx,
      source: '疫苗提醒',
      title: v.name,
      badgeText: isSg ? '新加坡待补' : '上海待补',
      badgeClass: isSg ? 'fam-badge-danger' : 'fam-badge-warn',
      meta: [v.progress, v.nextHint].filter(Boolean),
      href: '/health/',
    });
  });

  for (const it of state.storageItems) {
    const minQty = Number(it.low_threshold ?? 1);
    const stock = Math.trunc(Number(it.stock) || 0);
    const opened = Math.trunc(Number(it.opened) || 0);
    const total = stock + opened;
    if (!(Number.isFinite(minQty) && minQty > 0 && total <= minQty)) continue;
    const unit = it.unit || '件';
    const isEmpty = total <= 0;
    items.push({
      severity: isEmpty ? 0 : 1,
      sourceOrder: 2,
      sortKey: total,
      source: '库存补货',
      title: it.name,
      badgeText: isEmpty ? '已用完' : '待补货',
      badgeClass: isEmpty ? 'fam-badge-danger' : 'fam-badge-warn',
      meta: [it.category || '日用', `库存 ${stock} + 拆封 ${opened}${unit}（阈值 ${minQty}）`],
      href: '/storage/',
    });
  }

  return items.sort((a, b) => (
    a.severity - b.severity
    || a.sourceOrder - b.sourceOrder
    || a.sortKey - b.sortKey
    || String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN')
  ));
}

function render() {
  const reminders = buildLinkedReminders();
  el('radar-list').innerHTML = reminders.length ? reminders.map((it) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(it.title)} <span class="fam-badge ${it.badgeClass}">${escapeHtml(it.badgeText)}</span></div>
        <div class="fam-row-meta"><span class="fam-badge">${escapeHtml(it.source)}</span>${it.meta.map((m) => `<span>${escapeHtml(m)}</span>`).join('')}</div>
      </div>
      <div class="fam-row-actions">
        <a class="fam-btn fam-btn-sm" href="${escapeHtml(it.href)}">查看</a>
      </div>
    </div>`).join('') : '<div class="fam-card fam-empty">暂无联动提醒</div>';

  document.querySelectorAll('#task-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.tab === state.tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });

  const list = state.tasks
    .filter((t) => (state.tab === 'done' ? t.status === 'done' : t.status !== 'done'))
    .sort((a, b) => (a.target_date || '9999-12-31').localeCompare(b.target_date || '9999-12-31'));

  el('task-list').innerHTML = list.length ? list.map((t) => {
    const d = t.status !== 'done' ? daysUntil(t.target_date) : null;
    const overdueBadge = d !== null && d < 0 ? `<span class="fam-badge fam-badge-danger">已逾期 ${-d} 天</span>` : (d === 0 ? '<span class="fam-badge fam-badge-warn">今日到期</span>' : '');
    const docPath = sanitizeDocPath(t.doc_path, { allowEmpty: true, notify: false });
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(t.title)} ${overdueBadge}</div>
          <div class="fam-row-meta">
            <span class="fam-badge fam-badge-accent">${escapeHtml(categoryLabel(t.category))}</span>
            ${t.target_date ? `<span>${escapeHtml(t.target_date)}</span>` : ''}
            ${t.status === 'done' && t.completed_date ? `<span>完成于 ${escapeHtml(t.completed_date)}</span>` : ''}
            ${t.note ? `<span>${escapeHtml(t.note)}</span>` : ''}
          </div>
        </div>
        <div class="fam-row-actions">
          ${docPath ? `<button class="fam-btn fam-btn-sm" data-view-doc="${escapeHtml(t.id)}" type="button">查看材料</button>` : ''}
          <button class="fam-btn fam-btn-sm" data-toggle="${escapeHtml(t.id)}" type="button">${t.status === 'done' ? '恢复待办' : '标记完成'}</button>
          <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(t.id)}" type="button">编辑</button>
        </div>
      </div>`;
  }).join('') : '<div class="fam-card fam-empty">暂无任务</div>';

  el('task-list').querySelectorAll('[data-view-doc]').forEach((b) => {
    b.addEventListener('click', () => {
      const task = state.tasks.find((x) => x.id === b.dataset.viewDoc);
      if (task) openDocPreview(task);
    });
  });
  el('task-list').querySelectorAll('[data-toggle]').forEach((b) => {
    b.addEventListener('click', () => toggleTask(b.dataset.toggle));
  });
  el('task-list').querySelectorAll('[data-edit]').forEach((b) => {
    b.addEventListener('click', () => openModal(state.tasks.find((x) => x.id === b.dataset.edit)));
  });
}

function hydrateDomains(taskEvs, storageEvs, vaultEvs, healthEvs) {
  state.tasks = replayEventsByEntity(taskEvs, 'task');
  state.storageItems = replayEventsByEntity(storageEvs, 'item');
  state.vaultItems = replayEventsByEntity(vaultEvs, 'vault_item');
  state.healthProfiles = replayEventsByEntity(healthEvs, 'health_profile').filter((r) => (r.member || ACTIVE_MEMBER) === ACTIVE_MEMBER);
  state.healthMedical = replayEventsByEntity(healthEvs, 'medical').filter((r) => (r.member || ACTIVE_MEMBER) === ACTIVE_MEMBER);
}

async function syncAllDomains(silent = false) {
  const { store, setSyncStatus, hasToken } = state.ctx;
  if (!hasToken) {
    setSyncStatus('idle', '未连接同步令牌');
    if (!silent) toast('尚未配置同步令牌，请前往「数据同步」配置', true);
    return;
  }
  setSyncStatus('syncing', '同步中…');
  try {
    const [cfgFile, taskEvs, storageEvs, vaultEvs, healthEvs] = await Promise.all([
      store.readFile(TASKS_CONFIG_PATH).catch(() => null),
      store.loadDomainShards('tasks/events'),
      store.loadDomainShards('storage/events'),
      store.loadDomainShards('vault/events'),
      store.loadDomainShards('health/events'),
    ]);
    if (cfgFile) applyConfigFile(cfgFile);
    hydrateDomains(taskEvs, storageEvs, vaultEvs, healthEvs);
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('任务与联动提醒已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err?.message || '同步失败', true);
  }
}

async function toggleTask(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  const nextStatus = t.status === 'done' ? 'todo' : 'done';
  await taskDomain.saveEvent(id, {
    ...t,
    doc_path: t.doc_path || '',
    status: nextStatus,
    completed_date: nextStatus === 'done' ? todayIso() : '',
  });
}

function openModal(row = null) {
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑任务' : '新增任务';
  el('f-title').value = row?.title || '';
  renderCategorySelect(row?.category || state.categories[0]?.value || 'household');
  el('f-date').value = row?.target_date || '';
  el('f-status').value = row?.status || 'todo';
  el('f-doc-path').value = row?.doc_path || '';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('task-dialog'));
}

function setDocStatus(text, isError = false) {
  const statusEl = el('doc-status');
  const frameEl = el('doc-frame');
  if (statusEl) {
    statusEl.textContent = text;
    statusEl.classList.toggle('is-error', isError);
    statusEl.hidden = false;
  }
  if (frameEl) frameEl.hidden = true;
}

function resetDocFrame() {
  const frameEl = el('doc-frame');
  viewerReady = false;
  viewerDirty = false;
  viewerWaiters = [];
  if (frameEl) {
    frameEl.hidden = true;
    if (frameEl.getAttribute('src') !== 'about:blank') {
      frameEl.src = 'about:blank';
    }
  }
}

function ensureViewerReady() {
  const frameEl = el('doc-frame');
  if (!frameEl) return Promise.reject(new Error('预览容器不可用'));
  if (viewerReady && !viewerDirty && frameEl.getAttribute('src') === VIEWER_SRC) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    viewerWaiters.push(resolve);
    if (viewerDirty || frameEl.getAttribute('src') !== VIEWER_SRC) {
      viewerReady = false;
      viewerDirty = false;
      frameEl.src = VIEWER_SRC;
    }
  });
}

async function openDocPreview(task) {
  const docPath = sanitizeDocPath(task?.doc_path, { allowEmpty: false, notify: true });
  if (!docPath) return;

  docRequestSeq += 1;
  const seq = docRequestSeq;
  const fullPath = `${TASK_DOCS_PREFIX}${docPath}`;

  el('doc-dialog-title').textContent = task.title || '关联材料预览';
  el('doc-dialog-meta').textContent = fullPath;
  setDocStatus('正在读取材料…');
  openDialog(el('doc-dialog'));

  try {
    const loadFile = async () => {
      if (state.ctx.hasToken) {
        return state.ctx.store.readFile(fullPath);
      }
      const cached = await state.ctx.store.readCachedFile(fullPath);
      if (!cached) {
        throw new Error('尚未配置同步令牌且本地无缓存，请前往「数据同步」配置后重试');
      }
      return cached;
    };

    const [, file] = await Promise.all([ensureViewerReady(), loadFile()]);
    if (seq !== docRequestSeq) return;

    if (!file || typeof file.text !== 'string') {
      setDocStatus(`未找到材料文件：${fullPath}（请确认已上传至 meta_family）`, true);
      return;
    }

    const frameEl = el('doc-frame');
    const statusEl = el('doc-status');
    if (statusEl) statusEl.hidden = true;
    frameEl.hidden = false;
    viewerDirty = true;
    frameEl.contentWindow?.postMessage({ type: 'render-doc', html: file.text }, '*');
  } catch (err) {
    if (seq !== docRequestSeq) return;
    setDocStatus(err?.message || '读取材料失败，请稍后重试', true);
  }
}

function generateTagSlug(label, existingValues) {
  const ascii = String(label || '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/^_+|_+$/g, '');
  if (ascii && !existingValues.has(ascii)) return ascii;
  const base = `tag_${Date.now().toString(36).slice(-4)}`;
  if (!existingValues.has(base)) return base;
  let idx = 2;
  while (existingValues.has(`${base}_${idx}`)) idx += 1;
  return `${base}_${idx}`;
}

function renderTagsList() {
  const listEl = el('tags-list');
  if (!listEl) return;
  const total = state.draftCategories.length;
  listEl.innerHTML = state.draftCategories.map((cat, idx) => `
    <li class="tag-row">
      <input class="fam-input tag-label-input" data-tag-label="${idx}" value="${escapeHtml(cat.label)}" maxlength="24" aria-label="标签名称 ${escapeHtml(cat.value)}">
      <span class="tag-slug-badge" title="标签编码">${escapeHtml(cat.value)}</span>
      <div class="tag-row-actions">
        <button class="fam-btn fam-btn-sm tag-move-btn" data-tag-up="${idx}" type="button" aria-label="上移 ${escapeHtml(cat.label)}"${idx === 0 ? ' disabled' : ''}>↑</button>
        <button class="fam-btn fam-btn-sm tag-move-btn" data-tag-down="${idx}" type="button" aria-label="下移 ${escapeHtml(cat.label)}"${idx === total - 1 ? ' disabled' : ''}>↓</button>
        <button class="fam-btn fam-btn-danger fam-btn-sm" data-tag-del="${idx}" type="button">删除</button>
      </div>
    </li>`).join('');

  listEl.querySelectorAll('[data-tag-label]').forEach((input) => {
    input.addEventListener('input', () => {
      const idx = Number(input.dataset.tagLabel);
      if (state.draftCategories[idx]) {
        state.draftCategories[idx].label = input.value;
      }
    });
  });

  listEl.querySelectorAll('[data-tag-up]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.tagUp);
      if (idx <= 0) return;
      const items = state.draftCategories;
      [items[idx - 1], items[idx]] = [items[idx], items[idx - 1]];
      renderTagsList();
    });
  });

  listEl.querySelectorAll('[data-tag-down]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.tagDown);
      const items = state.draftCategories;
      if (idx < 0 || idx >= items.length - 1) return;
      [items[idx], items[idx + 1]] = [items[idx + 1], items[idx]];
      renderTagsList();
    });
  });

  listEl.querySelectorAll('[data-tag-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.tagDel);
      const target = state.draftCategories[idx];
      if (!target) return;
      if (state.draftCategories.length <= 1) {
        toast('至少保留 1 个任务标签', true);
        return;
      }
      const usedCount = state.tasks.filter((t) => t.category === target.value).length;
      if (usedCount > 0 && !confirm(`标签「${target.label}」正在被 ${usedCount} 个任务使用。删除后这些任务仍会保留原编码显示，确认删除？`)) {
        return;
      }
      state.draftCategories.splice(idx, 1);
      renderTagsList();
    });
  });
}

function openTagsDialog() {
  state.draftCategories = state.categories.map((c) => ({ value: c.value, label: c.label }));
  el('new-tag-label').value = '';
  el('new-tag-value').value = '';
  renderTagsList();
  openDialog(el('tags-dialog'));
}

function addDraftTag() {
  const label = el('new-tag-label').value.trim();
  const rawSlug = el('new-tag-value').value.trim();
  if (!label) {
    toast('请输入新标签名称', true);
    return;
  }
  const existingValues = new Set(state.draftCategories.map((c) => c.value));
  const existingLabels = new Set(state.draftCategories.map((c) => c.label.trim()));
  let value = '';
  if (rawSlug) {
    value = rawSlug.toLowerCase().replace(/[\s-]+/g, '_');
    if (!/^[a-z0-9_]+$/.test(value)) {
      toast('英文编码仅支持小写字母、数字和下划线', true);
      return;
    }
  } else {
    value = generateTagSlug(label, existingValues);
  }
  if (existingValues.has(value)) {
    toast(`标签编码「${value}」已存在`, true);
    return;
  }
  if (existingLabels.has(label)) {
    toast(`标签「${label}」已存在`, true);
    return;
  }
  state.draftCategories.push({ value, label });
  el('new-tag-label').value = '';
  el('new-tag-value').value = '';
  renderTagsList();
}

async function saveTags() {
  if (!state.ctx?.hasToken) {
    toast('尚未配置同步令牌，无法保存标签，请前往「数据同步」配置', true);
    return;
  }
  if (state.draftCategories.length < 1) {
    toast('至少保留 1 个任务标签', true);
    return;
  }
  const categories = [];
  const seenValues = new Set();
  const seenLabels = new Set();
  for (const item of state.draftCategories) {
    const value = String(item.value || '').trim();
    const label = String(item.label || '').trim();
    if (!value || !label) {
      toast('标签名称和编码均不能为空', true);
      return;
    }
    if (seenValues.has(value)) {
      toast(`存在重复标签编码：${value}`, true);
      return;
    }
    if (seenLabels.has(label)) {
      toast(`存在重复标签名称：${label}`, true);
      return;
    }
    seenValues.add(value);
    seenLabels.add(label);
    categories.push({ value, label });
  }

  const tagsForm = el('tags-form');
  setFormBusy(tagsForm, true);
  state.ctx.setSyncStatus('syncing', '保存标签…');
  try {
    if (!state.configSha) {
      const remote = await state.ctx.store.readFile(TASKS_CONFIG_PATH).catch(() => null);
      state.configSha = remote?.sha || null;
    }
    const res = await state.ctx.store.writeFile(
      TASKS_CONFIG_PATH,
      JSON.stringify({ categories }, null, 2) + '\n',
      'chore(tasks): update task categories',
      state.configSha,
    );
    state.configSha = res?.sha || state.configSha;
    state.categories = categories;
    renderCategorySelect(el('f-category')?.value || '');
    render();
    state.ctx.setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    closeDialog(el('tags-dialog'));
    toast('任务标签已保存');
  } catch (err) {
    state.ctx.setSyncStatus('error', '保存失败');
    toast(err?.code === 'CONFLICT' ? '云端标签配置已更新，请先点击右上角同步后再试' : (err?.message || '保存标签失败'), true);
  } finally {
    setFormBusy(tagsForm, false);
  }
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'tasks',
    title: 'Tasks',
    parentOnly: true,
    onSync: () => syncAllDomains(false),
  });
  if (!state.ctx) return;

  el('add-btn').hidden = false;
  renderCategorySelect();

  window.addEventListener('message', (event) => {
    const frameEl = el('doc-frame');
    if (frameEl && event.source === frameEl.contentWindow && event.data?.type === 'viewer-ready') {
      resolveViewerWaiters();
    }
  });
  el('doc-frame').addEventListener('load', () => {
    if (el('doc-frame').getAttribute('src') === VIEWER_SRC && !viewerDirty) {
      resolveViewerWaiters();
    }
  });

  document.querySelectorAll('#task-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });
  });
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('task-dialog')));
  el('manage-tags-btn').addEventListener('click', openTagsDialog);
  el('tags-close-btn').addEventListener('click', () => closeDialog(el('tags-dialog')));
  el('tags-cancel-btn').addEventListener('click', () => closeDialog(el('tags-dialog')));
  el('add-tag-btn').addEventListener('click', addDraftTag);
  el('new-tag-label').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addDraftTag();
    }
  });
  el('new-tag-value').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addDraftTag();
    }
  });
  el('tags-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await saveTags();
  });
  el('doc-close-btn').addEventListener('click', () => closeDialog(el('doc-dialog')));
  el('doc-dialog').addEventListener('close', () => {
    docRequestSeq += 1;
    resetDocFrame();
  });

  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该任务？')) return;
    const ok = await taskDomain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('task-form') });
    if (ok) closeDialog(el('task-dialog'));
  });
  el('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el('f-title').value.trim();
    if (!title) { toast('请填写任务标题', true); return; }
    const docPath = sanitizeDocPath(el('f-doc-path').value, { allowEmpty: true, notify: true });
    if (docPath === null) return;
    const existing = state.editingId ? state.tasks.find((x) => x.id === state.editingId) : null;
    const status = el('f-status').value === 'done' ? 'done' : 'todo';
    const completedDate = status === 'done'
      ? (existing?.status === 'done' && existing.completed_date ? existing.completed_date : todayIso())
      : '';
    const ok = await taskDomain.saveEvent(state.editingId || uid('task'), {
      title,
      category: el('f-category').value,
      target_date: el('f-date').value,
      status,
      completed_date: completedDate,
      doc_path: docPath,
      note: el('f-note').value.trim(),
    }, { busyTarget: el('task-form') });
    if (ok) closeDialog(el('task-dialog'));
  });

  const [cachedCfg, ct, cs, cv, ch] = await Promise.all([
    state.ctx.store.readCachedFile(TASKS_CONFIG_PATH),
    readCachedDomainEvents(state.ctx.store, 'tasks/events'),
    readCachedDomainEvents(state.ctx.store, 'storage/events'),
    readCachedDomainEvents(state.ctx.store, 'vault/events'),
    readCachedDomainEvents(state.ctx.store, 'health/events'),
  ]);
  if (cachedCfg) applyConfigFile(cachedCfg);
  hydrateDomains(ct, cs, cv, ch);
  render();
  await syncAllDomains(ct.length > 0 || cs.length > 0 || cv.length > 0 || ch.length > 0);
}

init();
