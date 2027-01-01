import {
  bootstrapSuiteModule, createToastController, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=47';
import { closeDialog, copyText, el, escapeHtml, nowTimeHm, openDialog } from '/shared/family-ui.js?v=47';
import { sortEvents } from '/shared/family-db.js?v=47';

const DEFAULT_CATEGORIES = ['纸品', '清洁', '洗衣', '饮料', '护理', '洗浴', '厨房', '宠物', '药品', '口腔'];
const toast = createToastController('toast');
const state = {
  ctx: null,
  items: [],
  categories: [],
  configCategories: null,
  storageEvents: [],
  pendingEvents: [],
  activeTab: 'inventory',
  selectedCategory: '',
  searchQuery: '',
  syncInFlight: false,
  syncQueued: false,
  syncDebounceTimer: null,
  searchDebounceTimer: null,
  categoryBusy: false,
  initialSyncPending: false,
};

const normCat = (v) => String(v ?? '').replace(/\|/g, '／').replace(/\r?\n/g, ' ').trim().slice(0, 30);
const parseInt0 = (v, fb) => (v === '' || v == null ? fb : (Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : fb));
const totalQty = (it) => parseInt0(it?.qty, 0) + parseInt0(it?.openedQty, 0);
const isLowStock = (it) => { const m = parseInt0(it?.minQty, 0); return m > 0 && totalQty(it) <= m; };
const getLowStockItems = () => state.items.filter(isLowStock);
const getNoRestockItems = () => state.items.filter((it) => parseInt0(it?.minQty, 1) === 0);
const countInCat = (cat) => state.items.filter((it) => it.category === cat).length;

function normalizeItem(it, idx = 0) {
  return {
    id: String(it?.id || `item-${String(idx + 1).padStart(2, '0')}`),
    name: String(it?.name || '未命名物品').trim(),
    category: normCat(it?.category) || '日用',
    qty: parseInt0(it?.qty ?? it?.stock, 0),
    qtyDetail: String(it?.qtyDetail ?? it?.stock_note ?? '').trim().slice(0, 80),
    openedQty: parseInt0(it?.openedQty ?? it?.opened, 0),
    openedDetail: String(it?.openedDetail ?? it?.opened_note ?? '').trim().slice(0, 80),
    unit: String(it?.unit || '件').trim() || '件',
    minQty: parseInt0(it?.minQty ?? it?.low_threshold, 1),
    note: String(it?.note || '').trim(),
  };
}

function itemToEvent(it, op = 'upsert') {
  const member = state.ctx?.member || 'Z';
  const updated_at = new Date().toISOString();
  if (op === 'delete') return { entity: 'item', id: it.id, op: 'delete', updated_at, updated_by: member, data: {} };
  return {
    entity: 'item',
    id: it.id,
    op: 'upsert',
    updated_at,
    updated_by: member,
    data: {
      name: it.name,
      category: it.category,
      stock: parseInt0(it.qty, 0),
      stock_note: it.qtyDetail || '',
      opened: parseInt0(it.openedQty, 0),
      opened_note: it.openedDetail || '',
      unit: it.unit || '件',
      low_threshold: parseInt0(it.minQty, 1),
      note: it.note || '',
    },
  };
}

function rehydrateState() {
  const merged = sortEvents([...state.storageEvents, ...state.pendingEvents]);
  state.items = replayEventsByEntity(merged, 'item')
    .map((row, idx) => normalizeItem(row, idx))
    .sort((a, b) => a.category.localeCompare(b.category, 'zh-Hans-CN') || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  const next = [];
  const pushCat = (raw) => { const n = normCat(raw); if (n && !next.includes(n)) next.push(n); };
  if (Array.isArray(state.configCategories)) state.configCategories.forEach(pushCat);
  state.items.forEach((it) => pushCat(it.category));
  state.categories = !Array.isArray(state.configCategories) && !next.length ? [...DEFAULT_CATEGORIES] : next;
}

function scheduleDebouncedFlush(delayMs = 500) {
  clearTimeout(state.syncDebounceTimer);
  state.ctx?.setSyncStatus('syncing', '待保存…');
  state.syncDebounceTimer = setTimeout(() => { state.syncDebounceTimer = null; flushEvents({ silent: true }); }, delayMs);
}

async function flushEvents({ silent = false } = {}) {
  clearTimeout(state.syncDebounceTimer);
  state.syncDebounceTimer = null;
  if (!state.ctx || !state.pendingEvents.length) return;
  if (!state.ctx.hasToken) {
    state.ctx.setSyncStatus('idle', '未连接同步令牌');
    if (!silent) toast('尚未配置同步令牌，更改暂存于当前页面，请前往「数据同步」配置', true);
    return;
  }
  if (state.syncInFlight) { state.syncQueued = true; return; }
  state.syncInFlight = true;
  const batch = state.pendingEvents.splice(0, state.pendingEvents.length);
  const member = state.ctx.member;
  state.ctx.setSyncStatus('syncing', '同步中…');
  let ok = false;
  try {
    await state.ctx.store.upsertShardEvents(`storage/events/items.${member}.jsonl`, batch, `chore(storage): ${member} sync ${batch.length} inventory event(s)`, (r) => `${r.entity}:${r.id}`);
    state.storageEvents = sortEvents([...state.storageEvents, ...batch]);
    ok = true;
    state.ctx.setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('库存已同步');
  } catch (err) {
    state.pendingEvents.unshift(...batch);
    state.ctx.setSyncStatus('error', '同步失败');
    toast(err?.message || '同步失败，请稍后点击右上角重试', true);
  } finally {
    state.syncInFlight = false;
    const retry = ok && (state.syncQueued || state.pendingEvents.length);
    state.syncQueued = false;
    if (retry) flushEvents({ silent: true });
  }
}

async function loadFromCacheFirst() {
  const [cfgFile, evs] = await Promise.all([
    state.ctx.store.readCachedFile('storage/config.json'),
    readCachedDomainEvents(state.ctx.store, 'storage/events'),
  ]);
  if (!cfgFile && !evs.length) return false;
  try {
    const parsed = cfgFile ? JSON.parse(cfgFile.text) : null;
    if (Array.isArray(parsed?.categories)) state.configCategories = parsed.categories;
    state.storageEvents = evs;
    rehydrateState();
    return true;
  } catch { return false; }
}

async function syncFromRemote({ silent = false } = {}) {
  if (!state.ctx) return;
  if (!state.ctx.hasToken) {
    state.ctx.setSyncStatus('idle', '未连接同步令牌');
    if (!silent) toast('尚未配置同步令牌，请前往系统管理「数据同步」配置', true);
    return;
  }
  state.ctx.setSyncStatus('syncing', '同步中…');
  try {
    const [cfgFile, events] = await Promise.all([
      state.ctx.store.readFile('storage/config.json'),
      state.ctx.store.loadDomainShards('storage/events'),
    ]);
    const parsed = cfgFile ? JSON.parse(cfgFile.text) : null;
    if (Array.isArray(parsed?.categories)) state.configCategories = parsed.categories;
    state.storageEvents = events;
    rehydrateState();
    state.initialSyncPending = false;
    renderAll();
    state.ctx.setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('库存已同步');
  } catch (err) {
    state.ctx.setSyncStatus('error', '同步失败');
    if (!silent) toast(err?.message || '拉取最新库存失败', true);
  }
}

async function persistCategories(nextCats, successMsg) {
  if (state.categoryBusy) return false;
  if (!state.ctx?.hasToken) { toast('尚未配置同步令牌，无法修改分类，请前往「数据同步」配置', true); return false; }
  state.categoryBusy = true;
  state.ctx.setSyncStatus('syncing', '保存分类…');
  try {
    const updated = await state.ctx.store.updateJson(
      'storage/config.json',
      (cur) => ({ ...cur, version: Number(cur?.version || 1), updated_at: new Date().toISOString(), categories: [...nextCats] }),
      'chore(storage): update categories',
    );
    state.configCategories = Array.isArray(updated?.categories) ? updated.categories : [...nextCats];
    rehydrateState();
    renderAll();
    state.ctx.setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    if (successMsg) toast(successMsg);
    return true;
  } catch (err) {
    state.ctx.setSyncStatus('error', '保存失败');
    toast(err?.message || '分类保存失败，请重试', true);
    return false;
  } finally { state.categoryBusy = false; }
}

async function addCategory(rawName) {
  const name = normCat(rawName);
  if (!name) { toast('请输入分类名称', true); return ''; }
  if (state.categories.includes(name)) { toast(`分类「${name}」已存在`); return name; }
  return (await persistCategories([...state.categories, name], `已新增分类「${name}」`)) ? name : '';
}

async function deleteCategory(cat) {
  const count = countInCat(cat);
  if (count > 0) { toast(`「${cat}」下仍有 ${count} 件物品，请先移走或删除物品后再删除该分类`, true); return false; }
  if (!window.confirm(`确认删除分类「${cat}」？`)) return false;
  const ok = await persistCategories(state.categories.filter((c) => c !== cat), `已删除分类「${cat}」`);
  if (ok && state.selectedCategory === cat) { state.selectedCategory = ''; renderAll(); }
  return ok;
}

async function moveCategory(cat, delta) {
  const idx = state.categories.indexOf(cat);
  const nextIdx = idx + delta;
  if (idx < 0 || nextIdx < 0 || nextIdx >= state.categories.length) return false;
  const nextCats = [...state.categories];
  [nextCats[idx], nextCats[nextIdx]] = [nextCats[nextIdx], nextCats[idx]];
  return persistCategories(nextCats, '分类顺序已更新');
}

async function renameCategory(oldCat) {
  if (!state.ctx?.hasToken) { toast('尚未配置同步令牌，无法修改分类，请前往「数据同步」配置', true); return false; }
  const raw = window.prompt(`重命名分类「${oldCat}」：`, oldCat);
  if (raw === null) return false;
  const newCat = normCat(raw);
  if (!newCat) { toast('分类名称不能为空', true); return false; }
  if (newCat === oldCat) return false;
  if (state.categories.includes(newCat)) { toast(`分类「${newCat}」已存在`, true); return false; }

  const nextCats = state.categories.map((c) => (c === oldCat ? newCat : c));
  const ok = await persistCategories(nextCats, '');
  if (!ok) return false;

  const affected = state.items.filter((it) => it.category === oldCat);
  if (state.selectedCategory === oldCat) state.selectedCategory = newCat;
  if (affected.length) {
    const newEvents = affected.map((it) => itemToEvent({ ...it, category: newCat }, 'upsert'));
    state.pendingEvents.push(...newEvents);
    rehydrateState();
    renderAll();
    await flushEvents({ silent: true });
  } else {
    renderAll();
  }
  toast(`已将分类「${oldCat}」重命名为「${newCat}」`);
  return true;
}

function enqueueAndSync(newEvents, toastMsg) {
  if (newEvents?.length) { state.pendingEvents.push(...newEvents); rehydrateState(); }
  renderAll();
  if (state.ctx?.hasToken) { flushEvents({ silent: true }); if (toastMsg) toast(toastMsg); }
  else toast('尚未配置同步令牌，更改仅暂存于当前页面', true);
}

function deleteItem(id) {
  const target = state.items.find((x) => x.id === id);
  if (!target || !window.confirm(`确认删除「${target.name}」？`)) return false;
  enqueueAndSync([itemToEvent(target, 'delete')], `已删除「${target.name}」`);
  return true;
}

const matchesSearch = (it, q) => !q || `${it.name} ${it.category} ${it.qtyDetail} ${it.openedDetail} ${it.note}`.toLowerCase().includes(q);

function renderFilters() {
  const catRoot = el('categoryFilters');
  if (!catRoot) return;
  if (state.selectedCategory && !state.categories.includes(state.selectedCategory)) state.selectedCategory = '';
  catRoot.innerHTML = ['', ...state.categories].map((cat) => {
    const label = cat ? escapeHtml(cat) : '全部';
    return `<button type="button" class="fam-tab${state.selectedCategory === cat ? ' active' : ''}" data-cat="${escapeHtml(cat)}">${label}</button>`;
  }).join('');
}

function renderCategorySelect(preferred = '') {
  const selectEl = el('fieldCategory');
  if (!selectEl) return;
  const opts = [...state.categories];
  if (preferred && !opts.includes(preferred)) opts.push(preferred);
  if (!opts.length) { selectEl.innerHTML = '<option value="">请先新增分类</option>'; selectEl.value = ''; return; }
  selectEl.innerHTML = opts.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  selectEl.value = (preferred && opts.includes(preferred)) ? preferred : (opts.includes(state.selectedCategory) ? state.selectedCategory : opts[0]);
}

function renderCategoryManageList() {
  const listEl = el('categoryManageList');
  if (!listEl) return;
  if (!state.categories.length) { listEl.innerHTML = '<li class="fam-card fam-empty">暂无分类，请在上方输入名称新增。</li>'; return; }
  const total = state.categories.length;
  listEl.innerHTML = state.categories.map((cat, idx) => {
    const count = countInCat(cat);
    const eCat = escapeHtml(cat);
    return `<li class="category-manage-row"><div class="category-manage-meta"><span class="category-manage-name">${eCat}</span><span class="fam-badge">${count} 件物品</span></div><div class="category-manage-actions"><button type="button" class="fam-btn fam-btn-sm cat-move-btn" data-move-cat="${eCat}" data-move-delta="-1" aria-label="上移分类 ${eCat}"${idx === 0 ? ' disabled' : ''}>↑</button><button type="button" class="fam-btn fam-btn-sm cat-move-btn" data-move-cat="${eCat}" data-move-delta="1" aria-label="下移分类 ${eCat}"${idx === total - 1 ? ' disabled' : ''}>↓</button><button type="button" class="fam-btn fam-btn-sm" data-rename-cat="${eCat}" aria-label="重命名分类 ${eCat}">改名</button><button type="button" class="fam-btn fam-btn-danger fam-btn-sm${count > 0 ? ' is-blocked' : ''}" data-del-cat="${eCat}" aria-label="删除分类 ${eCat}">删除</button></div></li>`;
  }).join('');
}

function updateStatsAndBadges() {
  const lowCount = getLowStockItems().length;
  const noRestockCount = getNoRestockItems().length;
  const kpisEl = el('storage-kpis');
  if (kpisEl) {
    kpisEl.innerHTML = `<div class="fam-kpi-card"><div class="fam-kpi-label">待补货</div><div class="fam-kpi-value${lowCount ? ' fam-text-danger' : ''}">${lowCount}</div></div><div class="fam-kpi-card"><div class="fam-kpi-label">不补货</div><div class="fam-kpi-value">${noRestockCount}</div></div>`;
  }
  const statsEl = el('inventoryStats');
  if (statsEl) statsEl.textContent = `共 ${state.items.length} 种日用品 · ${state.categories.length} 个分类 · ${lowCount} 项低库存待补货`;
  const badgeEl = el('restockBadge');
  if (badgeEl) { badgeEl.textContent = String(lowCount); badgeEl.classList.toggle('hidden', lowCount === 0); }
}

function updateItemCardDom(item) {
  const isLow = isLowStock(item);
  const unitHtml = escapeHtml(item.unit);
  document.querySelectorAll(`.item-card[data-item-id="${CSS.escape(item.id)}"]`).forEach((card) => {
    card.classList.toggle('is-low', isLow);
    const badges = card.querySelector('.item-badges');
    if (badges) {
      const existingLow = badges.querySelector('.fam-badge-danger');
      if (isLow && !existingLow) badges.insertAdjacentHTML('beforeend', '<span class="fam-badge fam-badge-danger">低库存</span>');
      else if (!isLow && existingLow) existingLow.remove();
    }
    for (const field of ['qty', 'openedQty']) {
      const readout = card.querySelector(`.qty-readout[data-readout="${field}"]`);
      if (readout) readout.innerHTML = `${escapeHtml(item[field])} <span class="qty-unit">${unitHtml}</span>`;
      const decBtn = card.querySelector(`.step-btn[data-field="${field}"][data-delta="-1"]`);
      if (decBtn) decBtn.disabled = item[field] <= 0;
    }
  });
}

function renderQtyBlock(it, field, detailField, title, sub, placeholder) {
  const val = it[field];
  const eId = escapeHtml(it.id);
  const eName = escapeHtml(it.name);
  return `<div class="qty-block"><div class="qty-row"><div class="qty-row-label"><span class="qty-row-title">${title}</span><span class="qty-row-sub">${sub}</span></div><div class="qty-stepper"><button type="button" class="step-btn" data-field="${field}" data-delta="-1" data-id="${eId}" aria-label="减少 ${eName} ${title}"${val <= 0 ? ' disabled' : ''}>−</button><div class="qty-readout" data-readout="${field}">${escapeHtml(val)} <span class="qty-unit">${escapeHtml(it.unit)}</span></div><button type="button" class="step-btn" data-field="${field}" data-delta="1" data-id="${eId}" aria-label="增加 ${eName} ${title}">+</button></div></div><input type="text" class="qty-detail-input" data-detail-field="${detailField}" data-id="${eId}" value="${escapeHtml(it[detailField])}" placeholder="${placeholder}" maxlength="80" aria-label="${eName} ${title}补充"></div>`;
}

function renderItemGrid(listEl, list, emptyMsg) {
  if (!listEl) return;
  if (!list.length) { listEl.innerHTML = `<div class="fam-card fam-empty">${escapeHtml(emptyMsg)}</div>`; return; }
  listEl.innerHTML = list.map((it) => {
    const isLow = isLowStock(it);
    const eId = escapeHtml(it.id);
    const eName = escapeHtml(it.name);
    const minText = it.minQty > 0 ? `总阈值 ${escapeHtml(it.minQty)}` : '不补货';
    return `<article class="item-card${isLow ? ' is-low' : ''}" data-item-id="${eId}"><div class="item-top"><div><h3 class="item-name">${eName}</h3><div class="item-badges"><span class="fam-badge fam-badge-accent">${escapeHtml(it.category)}</span>${isLow ? '<span class="fam-badge fam-badge-danger">低库存</span>' : ''}</div></div><div class="item-actions"><button type="button" class="fam-btn fam-btn-sm" data-edit="${eId}">编辑</button><button type="button" class="fam-btn fam-btn-danger fam-btn-sm" data-delete="${eId}" aria-label="删除 ${eName}">删除</button></div></div>${it.note ? `<p class="item-note">${escapeHtml(it.note)}</p>` : ''}<div class="item-controls">${renderQtyBlock(it, 'qty', 'qtyDetail', '库存', minText, '库存补充（选填，如：30粒/板）')}${renderQtyBlock(it, 'openedQty', 'openedDetail', '拆封', '在用', '拆封补充（选填，如：剩12粒）')}</div></article>`;
  }).join('');
}

function persistCardChange(item) {
  state.pendingEvents.push(itemToEvent(item, 'upsert'));
  updateStatsAndBadges();
  if (state.ctx?.hasToken) scheduleDebouncedFlush(500);
  else toast('尚未配置同步令牌，更改暂存于当前页面', true);
}

function renderActiveView() {
  updateStatsAndBadges();
  const q = state.searchQuery.trim().toLowerCase();
  if (state.activeTab === 'restock') {
    const listEl = el('restockList');
    if (!listEl) return;
    const allLow = getLowStockItems();
    const filtered = allLow.filter((it) => matchesSearch(it, q));
    if (!filtered.length) {
      const emptyMsg = state.initialSyncPending && !state.items.length
        ? '正在同步数据…'
        : (allLow.length ? '当前搜索条件下暂无待补货物品。' : '所有日用品库存充足，暂无待补货项目。');
      listEl.innerHTML = `<div class="fam-card fam-empty">${emptyMsg}</div>`;
      return;
    }
    listEl.innerHTML = filtered.map((it) => {
      const qtyExtra = it.qtyDetail ? `（${escapeHtml(it.qtyDetail)}）` : '';
      const openedPart = it.openedQty > 0 || it.openedDetail ? ` · 拆封 ${escapeHtml(it.openedQty)} ${escapeHtml(it.unit)}${it.openedDetail ? `（${escapeHtml(it.openedDetail)}）` : ''}` : '';
      return `<button type="button" class="restock-card" data-open-item="${escapeHtml(it.id)}"><span class="restock-info"><span class="restock-title">${escapeHtml(it.name)}</span><span class="restock-meta">${escapeHtml(it.category)} · 库存 <strong>${escapeHtml(it.qty)} ${escapeHtml(it.unit)}</strong>${qtyExtra}${openedPart}（总阈值 ${escapeHtml(it.minQty)}）${it.note ? ` · ${escapeHtml(it.note)}` : ''}</span></span><span class="restock-arrow" aria-hidden="true">→</span></button>`;
    }).join('');
    return;
  }
  if (state.activeTab === 'no-restock') {
    const noRestock = getNoRestockItems();
    const statsEl = el('noRestockStats');
    if (statsEl) statsEl.textContent = `共 ${noRestock.length} 项低库存阈值为 0（后续不再补货）的物品。`;
    const emptyMsg = state.initialSyncPending && !state.items.length
      ? '正在同步数据…'
      : (noRestock.length ? '当前搜索条件下暂无不补货物品。' : '暂无阈值为 0 的不补货物品。');
    renderItemGrid(el('noRestockList'), noRestock.filter((it) => matchesSearch(it, q)), emptyMsg);
    return;
  }
  if (state.activeTab === 'settings') {
    renderCategoryManageList();
    return;
  }
  const emptyMsg = state.initialSyncPending && !state.items.length
    ? '正在同步数据…'
    : '当前筛选条件下暂无物品。点击右下角「+」新增物品。';
  renderItemGrid(el('inventoryList'), state.items.filter((it) => (!state.selectedCategory || it.category === state.selectedCategory) && matchesSearch(it, q)), emptyMsg);
}

function renderAll() {
  renderFilters();
  renderActiveView();
}

function getSearchConfig() {
  return {
    placeholder: '搜索物品或分类…',
    ariaLabel: '搜索物品或分类',
    value: state.searchQuery,
    onInput: (val) => {
      clearTimeout(state.searchDebounceTimer);
      state.searchDebounceTimer = setTimeout(() => {
        state.searchQuery = val;
        renderActiveView();
      }, 150);
    },
    onClear: () => {
      clearTimeout(state.searchDebounceTimer);
      state.searchQuery = '';
      renderActiveView();
    },
  };
}

function switchTab(tabName) {
  const nextTab = ['inventory', 'restock', 'no-restock', 'settings'].includes(tabName) ? tabName : 'inventory';
  state.activeTab = nextTab;
  const isSettings = nextTab === 'settings';
  state.ctx?.setHeaderSearch(isSettings ? null : getSearchConfig());
  el('storage-kpis')?.classList.toggle('hidden', isSettings);
  if (el('add-btn')) el('add-btn').hidden = isSettings;
  document.querySelectorAll('.view-section').forEach((sec) => sec.classList.add('hidden'));
  el(`view-${nextTab}`)?.classList.remove('hidden');
  el('storageSubnav')?.querySelectorAll('[data-tab]').forEach((btn) => {
    const active = btn.dataset.tab === nextTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) btn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  });
  renderActiveView();
}

function hideQuickCategoryBox() {
  el('quickCategoryBox')?.classList.add('hidden');
  if (el('quickCategoryInput')) el('quickCategoryInput').value = '';
}

function openItemDialog(editId = '') {
  const existing = editId ? state.items.find((x) => x.id === editId) : null;
  el('modalTitle').textContent = existing ? '编辑物品' : '新增物品';
  el('editItemId').value = existing?.id || '';
  el('fieldName').value = existing?.name || '';
  renderCategorySelect(existing?.category || state.selectedCategory);
  hideQuickCategoryBox();
  el('fieldQty').value = existing ? existing.qty : 1;
  el('fieldQtyDetail').value = existing?.qtyDetail || '';
  el('fieldOpenedQty').value = existing ? existing.openedQty : 0;
  el('fieldOpenedDetail').value = existing?.openedDetail || '';
  el('fieldUnit').value = existing?.unit || '件';
  el('fieldMinQty').value = existing ? existing.minQty : 1;
  el('fieldNote').value = existing?.note || '';
  el('deleteModalBtn').classList.toggle('hidden', !existing);
  openDialog(el('itemDialog'));
  if (window.innerWidth > 820) el('fieldName').focus();
}

async function handleQuickAddCategory() {
  const added = await addCategory(el('quickCategoryInput')?.value);
  if (added) { renderCategorySelect(added); hideQuickCategoryBox(); }
}

function bindEvents() {
  el('storageSubnav')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (btn) switchTab(btn.dataset.tab);
  });
  el('categoryFilters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    state.selectedCategory = btn.dataset.cat;
    renderFilters();
    renderActiveView();
  });
  el('categoryManageList')?.addEventListener('click', (e) => {
    const moveBtn = e.target.closest('[data-move-cat]');
    if (moveBtn) { moveCategory(moveBtn.dataset.moveCat, Number(moveBtn.dataset.moveDelta)); return; }
    const renameBtn = e.target.closest('[data-rename-cat]');
    if (renameBtn) { renameCategory(renameBtn.dataset.renameCat); return; }
    const delBtn = e.target.closest('[data-del-cat]');
    if (delBtn) deleteCategory(delBtn.dataset.delCat);
  });
  el('restockList')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-open-item]');
    if (btn) openItemDialog(btn.dataset.openItem);
  });

  for (const listId of ['inventoryList', 'noRestockList']) {
    const listEl = el(listId);
    listEl?.addEventListener('click', (e) => {
      const stepBtn = e.target.closest('[data-delta]');
      if (stepBtn) {
        const item = state.items.find((x) => x.id === stepBtn.dataset.id);
        if (!item) return;
        const field = stepBtn.dataset.field === 'openedQty' ? 'openedQty' : 'qty';
        const cur = parseInt0(item[field], 0);
        const next = Math.max(0, cur + Number(stepBtn.dataset.delta));
        if (next === cur) return;
        item[field] = next;
        updateItemCardDom(item);
        persistCardChange(item);
        return;
      }
      const editBtn = e.target.closest('[data-edit]');
      if (editBtn) { openItemDialog(editBtn.dataset.edit); return; }
      const delBtn = e.target.closest('[data-delete]');
      if (delBtn) deleteItem(delBtn.dataset.delete);
    });
    listEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.matches('[data-detail-field]')) { e.preventDefault(); e.target.blur(); }
    });
    listEl?.addEventListener('change', (e) => {
      const input = e.target.closest('[data-detail-field]');
      if (!input) return;
      const item = state.items.find((x) => x.id === input.dataset.id);
      if (!item) return;
      const field = input.dataset.detailField === 'openedDetail' ? 'openedDetail' : 'qtyDetail';
      const next = input.value.trim().slice(0, 80);
      if (next === (item[field] || '')) return;
      item[field] = next;
      input.value = next;
      persistCardChange(item);
    });
  }

  el('addCategoryForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = el('newCategoryInput');
    if (await addCategory(input?.value) && input) { input.value = ''; if (window.innerWidth > 820) input.focus(); }
  });

  el('quickAddCategoryBtn')?.addEventListener('click', () => {
    const box = el('quickCategoryBox');
    if (!box) return;
    box.classList.toggle('hidden');
    if (!box.classList.contains('hidden')) el('quickCategoryInput')?.focus();
  });
  el('confirmQuickCategoryBtn')?.addEventListener('click', handleQuickAddCategory);
  el('cancelQuickCategoryBtn')?.addEventListener('click', hideQuickCategoryBox);
  el('quickCategoryInput')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); handleQuickAddCategory(); } });

  el('add-btn')?.addEventListener('click', () => openItemDialog(''));
  const closeItemModal = () => { hideQuickCategoryBox(); closeDialog(el('itemDialog')); };
  el('closeModalBtn')?.addEventListener('click', closeItemModal);
  el('cancelModalBtn')?.addEventListener('click', closeItemModal);
  el('deleteModalBtn')?.addEventListener('click', () => {
    const id = el('editItemId').value.trim();
    if (id && deleteItem(id)) closeDialog(el('itemDialog'));
  });

  el('itemForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = el('editItemId').value.trim();
    const name = el('fieldName').value.trim();
    if (!name) { toast('请输入物品名称', true); return; }
    const category = normCat(el('fieldCategory').value);
    if (!category) { toast('请先选择一个分类，或点击「+ 新分类」创建', true); return; }
    const record = {
      id: editId || uid('item'),
      name,
      category,
      qty: parseInt0(el('fieldQty').value, 0),
      qtyDetail: el('fieldQtyDetail').value.trim().slice(0, 80),
      openedQty: parseInt0(el('fieldOpenedQty').value, 0),
      openedDetail: el('fieldOpenedDetail').value.trim().slice(0, 80),
      unit: el('fieldUnit').value.trim() || '件',
      minQty: parseInt0(el('fieldMinQty').value, 0),
      note: el('fieldNote').value.trim(),
    };
    if (!state.categories.includes(record.category)) await persistCategories([...state.categories, record.category], '');
    closeItemModal();
    enqueueAndSync([itemToEvent(record, 'upsert')], editId ? `已保存「${record.name}」` : `已新增「${record.name}」`);
  });

  el('copyRestockBtn')?.addEventListener('click', async () => {
    const low = getLowStockItems();
    if (!low.length) { toast('当前没有需要补货的物品'); return; }
    const text = '【家庭待补货清单】\n' + low.map((it) => {
      const qtyExtra = it.qtyDetail ? `(${it.qtyDetail})` : '';
      const openedExtra = it.openedQty > 0 || it.openedDetail ? `，拆封 ${it.openedQty}${it.unit}${it.openedDetail ? `(${it.openedDetail})` : ''}` : '';
      return `- [ ] ${it.name}（${it.category}，库存 ${it.qty}${it.unit}${qtyExtra}${openedExtra}${it.note ? `，${it.note}` : ''}）`;
    }).join('\n');
    const ok = await copyText(text);
    toast(ok ? '已复制待补货清单到剪贴板' : '复制失败，请手动查看清单', !ok);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.pendingEvents.length && state.ctx?.hasToken) flushEvents({ silent: true });
  });
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'storage',
    title: 'Storage',
    parentOnly: true,
    onSync: () => (state.pendingEvents.length ? flushEvents({ silent: false }) : syncFromRemote({ silent: false })),
    onBeforeHide: () => {
      clearTimeout(state.syncDebounceTimer);
      if (state.pendingEvents.length && state.ctx?.hasToken) flushEvents({ silent: true });
    },
    search: getSearchConfig(),
  });
  if (!state.ctx) return;
  el('storageSubnav').hidden = false;
  el('add-btn').hidden = false;
  bindEvents();
  const hasCached = await loadFromCacheFirst();
  state.initialSyncPending = state.storageEvents.length === 0;
  renderAll();
  try {
    await syncFromRemote({ silent: hasCached });
  } finally {
    if (state.initialSyncPending) {
      state.initialSyncPending = false;
      renderAll();
    }
  }
}

init();
