import {
  bootstrapSuiteModule,
  createToastController,
  replayEventsByEntity,
  uid,
} from '/shared/suite-bootstrap.js?v=10';
import { closeDialog, copyText, el, escapeHtml, nowTimeHm, openDialog } from '/shared/family-ui.js?v=10';
import { parseJsonl, sortEvents } from '/shared/family-db.js?v=10';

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
  categoryBusy: false,
};

function normalizeCategoryName(val) {
  return String(val ?? '')
    .replace(/\|/g, '／')
    .replace(/\r?\n/g, ' ')
    .trim()
    .slice(0, 30);
}

function parseNonNegInt(val, fallback) {
  if (val === '' || val === null || val === undefined) return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : fallback;
}

function normalizeItem(it, idx = 0) {
  return {
    id: String(it?.id || `item-${String(idx + 1).padStart(2, '0')}`),
    name: String(it?.name || '未命名物品').trim(),
    category: normalizeCategoryName(it?.category) || '日用',
    qty: parseNonNegInt(it?.qty ?? it?.stock, 0),
    qtyDetail: String(it?.qtyDetail ?? it?.stock_note ?? '').trim().slice(0, 80),
    openedQty: parseNonNegInt(it?.openedQty ?? it?.opened, 0),
    openedDetail: String(it?.openedDetail ?? it?.opened_note ?? '').trim().slice(0, 80),
    unit: String(it?.unit || '件').trim() || '件',
    minQty: parseNonNegInt(it?.minQty ?? it?.low_threshold, 1),
    note: String(it?.note || '').trim(),
  };
}

function itemToEvent(it, op = 'upsert') {
  const member = state.ctx?.member || 'Z';
  const nowIso = new Date().toISOString();
  if (op === 'delete') {
    return { entity: 'item', id: it.id, op: 'delete', updated_at: nowIso, updated_by: member, data: {} };
  }
  return {
    entity: 'item',
    id: it.id,
    op: 'upsert',
    updated_at: nowIso,
    updated_by: member,
    data: {
      name: it.name,
      category: it.category,
      stock: parseNonNegInt(it.qty, 0),
      stock_note: it.qtyDetail || '',
      opened: parseNonNegInt(it.openedQty, 0),
      opened_note: it.openedDetail || '',
      unit: it.unit || '件',
      low_threshold: parseNonNegInt(it.minQty, 1),
      note: it.note || '',
    },
  };
}

function buildCategoryList(explicitCategories, itemList) {
  const next = [];
  if (Array.isArray(explicitCategories)) {
    for (const raw of explicitCategories) {
      const name = normalizeCategoryName(raw);
      if (name && !next.includes(name)) next.push(name);
    }
  }
  for (const it of itemList) {
    const name = normalizeCategoryName(it.category);
    if (name && !next.includes(name)) next.push(name);
  }
  if (!Array.isArray(explicitCategories) && next.length === 0) {
    return [...DEFAULT_CATEGORIES];
  }
  return next;
}

function rehydrateState() {
  const merged = sortEvents([...state.storageEvents, ...state.pendingEvents]);
  const replayed = replayEventsByEntity(merged, 'item');
  state.items = replayed
    .map((row, idx) => normalizeItem(row, idx))
    .sort((a, b) => a.category.localeCompare(b.category, 'zh-Hans-CN') || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  state.categories = buildCategoryList(state.configCategories, state.items);
}

function getTotalQty(it) {
  return parseNonNegInt(it?.qty, 0) + parseNonNegInt(it?.openedQty, 0);
}

function isLowStock(it) {
  const minQty = parseNonNegInt(it?.minQty, 0);
  return minQty > 0 && getTotalQty(it) <= minQty;
}

function getLowStockItems() {
  return state.items.filter(isLowStock);
}

function getNoRestockItems() {
  return state.items.filter((it) => parseNonNegInt(it?.minQty, 1) === 0);
}

function countItemsInCategory(cat) {
  return state.items.filter((it) => it.category === cat).length;
}

function scheduleDebouncedFlush(delayMs = 500) {
  clearTimeout(state.syncDebounceTimer);
  state.ctx?.setSyncStatus('syncing', '待保存…');
  state.syncDebounceTimer = setTimeout(() => {
    state.syncDebounceTimer = null;
    flushEvents({ silent: true });
  }, delayMs);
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
  if (state.syncInFlight) {
    state.syncQueued = true;
    return;
  }

  state.syncInFlight = true;
  const batch = state.pendingEvents.splice(0, state.pendingEvents.length);
  const member = state.ctx.member;
  state.ctx.setSyncStatus('syncing', '同步中…');
  let succeeded = false;
  try {
    await state.ctx.store.upsertShardEvents(
      `storage/events/items.${member}.jsonl`,
      batch,
      `chore(storage): ${member} sync ${batch.length} inventory event(s)`,
      (r) => `${r.entity}:${r.id}`,
    );
    state.storageEvents = sortEvents([...state.storageEvents, ...batch]);
    succeeded = true;
    state.ctx.setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('库存已同步');
  } catch (err) {
    // Re-queue failed batch without recursive retry to avoid tight failure loops.
    state.pendingEvents.unshift(...batch);
    state.ctx.setSyncStatus('error', '同步失败');
    toast(err?.message || '同步失败，请稍后点击右上角重试', true);
  } finally {
    state.syncInFlight = false;
    if (succeeded && (state.syncQueued || state.pendingEvents.length)) {
      state.syncQueued = false;
      flushEvents({ silent: true });
    } else {
      state.syncQueued = false;
    }
  }
}

async function loadFromCacheFirst() {
  const cached = await state.ctx.store.readCachedPrefix('storage/');
  if (!cached.length) return false;
  try {
    const cfgFile = cached.find((f) => f.path === 'storage/config.json');
    if (cfgFile) {
      const parsed = JSON.parse(cfgFile.text);
      if (Array.isArray(parsed?.categories)) state.configCategories = parsed.categories;
    }
    const evs = [];
    for (const f of cached) {
      if (f.path.startsWith('storage/events/') && f.path.endsWith('.jsonl')) {
        evs.push(...parseJsonl(f.text, f.path));
      }
    }
    state.storageEvents = evs;
    rehydrateState();
    return true;
  } catch {
    return false;
  }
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
    if (cfgFile) {
      const parsed = JSON.parse(cfgFile.text);
      if (Array.isArray(parsed?.categories)) state.configCategories = parsed.categories;
    }
    state.storageEvents = events;
    // Preserve any un-flushed local pendingEvents on top of remote state.
    rehydrateState();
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
  if (!state.ctx?.hasToken) {
    toast('尚未配置同步令牌，无法修改分类，请前往「数据同步」配置', true);
    return false;
  }
  state.categoryBusy = true;
  state.ctx.setSyncStatus('syncing', '保存分类…');
  try {
    const updated = await state.ctx.store.updateJson(
      'storage/config.json',
      (current) => ({
        ...current,
        version: Number(current?.version || 1),
        updated_at: new Date().toISOString(),
        categories: [...nextCats],
      }),
      `chore(storage): update categories`,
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
  } finally {
    state.categoryBusy = false;
  }
}

async function addCategory(rawName) {
  const name = normalizeCategoryName(rawName);
  if (!name) {
    toast('请输入分类名称', true);
    return '';
  }
  if (state.categories.includes(name)) {
    toast(`分类「${name}」已存在`);
    return name;
  }
  const nextCats = [...state.categories, name];
  const ok = await persistCategories(nextCats, `已新增分类「${name}」`);
  return ok ? name : '';
}

async function deleteCategory(cat) {
  const count = countItemsInCategory(cat);
  if (count > 0) {
    toast(`「${cat}」下仍有 ${count} 件物品，请先移走或删除物品后再删除该分类`, true);
    return false;
  }
  if (!window.confirm(`确认删除分类「${cat}」？`)) return false;
  const nextCats = state.categories.filter((c) => c !== cat);
  const ok = await persistCategories(nextCats, `已删除分类「${cat}」`);
  if (ok && state.selectedCategory === cat) {
    state.selectedCategory = '';
    renderAll();
  }
  return ok;
}

function enqueueAndSync(newEvents, toastMsg) {
  if (Array.isArray(newEvents) && newEvents.length) {
    state.pendingEvents.push(...newEvents);
    rehydrateState();
  }
  renderAll();
  if (state.ctx?.hasToken) {
    flushEvents({ silent: true });
    if (toastMsg) toast(toastMsg);
  } else {
    toast('尚未配置同步令牌，更改仅暂存于当前页面', true);
  }
}

function deleteItem(id) {
  const target = state.items.find((x) => x.id === id);
  if (!target || !window.confirm(`确认删除「${target.name}」？`)) return false;
  enqueueAndSync([itemToEvent(target, 'delete')], `已删除「${target.name}」`);
  return true;
}

function matchesSearch(it, q) {
  if (!q) return true;
  const hay = `${it.name} ${it.category} ${it.qtyDetail} ${it.openedDetail} ${it.note}`.toLowerCase();
  return hay.includes(q);
}

function renderFilters() {
  const catRoot = el('categoryFilters');
  if (!catRoot) return;
  if (state.selectedCategory && !state.categories.includes(state.selectedCategory)) {
    state.selectedCategory = '';
  }
  const pills = [
    `<button type="button" class="fam-tab${state.selectedCategory === '' ? ' active' : ''}" data-cat="">全部</button>`,
    ...state.categories.map(
      (cat) => `<button type="button" class="fam-tab${state.selectedCategory === cat ? ' active' : ''}" data-cat="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`,
    ),
  ];
  catRoot.innerHTML = pills.join('');
  catRoot.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedCategory = btn.dataset.cat;
      renderAll();
    });
  });
}

function renderCategorySelect(preferred = '') {
  const selectEl = el('fieldCategory');
  if (!selectEl) return;
  const optionList = [...state.categories];
  if (preferred && !optionList.includes(preferred)) optionList.push(preferred);
  if (!optionList.length) {
    selectEl.innerHTML = '<option value="">请先新增分类</option>';
    selectEl.value = '';
    return;
  }
  selectEl.innerHTML = optionList
    .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`)
    .join('');
  if (preferred && optionList.includes(preferred)) selectEl.value = preferred;
  else if (state.selectedCategory && optionList.includes(state.selectedCategory)) selectEl.value = state.selectedCategory;
  else selectEl.value = optionList[0];
}

function renderCategoryManageList() {
  const listEl = el('categoryManageList');
  if (!listEl) return;
  if (!state.categories.length) {
    listEl.innerHTML = '<li class="fam-card fam-empty">暂无分类，请在上方输入名称新增。</li>';
    return;
  }
  listEl.innerHTML = state.categories
    .map((cat) => {
      const count = countItemsInCategory(cat);
      return `
        <li class="category-manage-row">
          <div class="category-manage-meta">
            <span class="category-manage-name">${escapeHtml(cat)}</span>
            <span class="fam-badge">${count} 件物品</span>
          </div>
          <button type="button" class="fam-btn fam-btn-danger fam-btn-sm${count > 0 ? ' is-blocked' : ''}" data-del-cat="${escapeHtml(cat)}" aria-label="删除分类 ${escapeHtml(cat)}">删除</button>
        </li>`;
    })
    .join('');
  listEl.querySelectorAll('[data-del-cat]').forEach((btn) => {
    btn.addEventListener('click', () => deleteCategory(btn.dataset.delCat));
  });
}

function renderStorageKpis() {
  const kpisEl = el('storage-kpis');
  if (!kpisEl) return;
  const lowCount = getLowStockItems().length;
  const noRestockCount = getNoRestockItems().length;
  kpisEl.innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">待补货</div><div class="fam-kpi-value${lowCount ? ' fam-text-danger' : ''}">${lowCount}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">不补货</div><div class="fam-kpi-value">${noRestockCount}</div></div>
  `;
}

function updateStatsLine() {
  const statsEl = el('inventoryStats');
  if (statsEl) {
    statsEl.textContent = `共 ${state.items.length} 种日用品 · ${state.categories.length} 个分类 · ${getLowStockItems().length} 项低库存待补货`;
  }
  renderStorageKpis();
}

function updateItemCardDom(item) {
  const isLow = isLowStock(item);
  const unitHtml = escapeHtml(item.unit);
  document.querySelectorAll(`.item-card[data-item-id="${CSS.escape(item.id)}"]`).forEach((card) => {
    card.classList.toggle('is-low', isLow);
    const badges = card.querySelector('.item-badges');
    if (badges) {
      const existingLow = badges.querySelector('.fam-badge-danger');
      if (isLow && !existingLow) {
        badges.insertAdjacentHTML('beforeend', '<span class="fam-badge fam-badge-danger">低库存</span>');
      } else if (!isLow && existingLow) {
        existingLow.remove();
      }
    }
    for (const field of ['qty', 'openedQty']) {
      const readout = card.querySelector(`.qty-readout[data-readout="${field}"]`);
      if (readout) readout.innerHTML = `${escapeHtml(item[field])} <span class="qty-unit">${unitHtml}</span>`;
      const decBtn = card.querySelector(`.step-btn[data-field="${field}"][data-delta="-1"]`);
      if (decBtn) decBtn.disabled = item[field] <= 0;
    }
  });
}

function renderItemGrid(listEl, list, emptyMsg) {
  if (!listEl) return;
  if (!list.length) {
    listEl.innerHTML = `<div class="fam-card fam-empty">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  listEl.innerHTML = list
    .map((it) => {
      const isLow = isLowStock(it);
      const minText = it.minQty > 0 ? `总阈值 ${escapeHtml(it.minQty)}` : '不补货';
      return `
        <article class="item-card${isLow ? ' is-low' : ''}" data-item-id="${escapeHtml(it.id)}">
          <div class="item-top">
            <div>
              <h3 class="item-name">${escapeHtml(it.name)}</h3>
              <div class="item-badges">
                <span class="fam-badge fam-badge-accent">${escapeHtml(it.category)}</span>
                ${isLow ? '<span class="fam-badge fam-badge-danger">低库存</span>' : ''}
              </div>
            </div>
            <div class="item-actions">
              <button type="button" class="fam-btn fam-btn-sm" data-edit="${escapeHtml(it.id)}">编辑</button>
              <button type="button" class="fam-btn fam-btn-danger fam-btn-sm" data-delete="${escapeHtml(it.id)}" aria-label="删除 ${escapeHtml(it.name)}">删除</button>
            </div>
          </div>
          ${it.note ? `<p class="item-note">${escapeHtml(it.note)}</p>` : ''}
          <div class="item-controls">
            <div class="qty-block">
              <div class="qty-row">
                <div class="qty-row-label">
                  <span class="qty-row-title">库存</span>
                  <span class="qty-row-sub">${minText}</span>
                </div>
                <div class="qty-stepper">
                  <button type="button" class="step-btn" data-field="qty" data-delta="-1" data-id="${escapeHtml(it.id)}" aria-label="减少 ${escapeHtml(it.name)} 库存"${it.qty <= 0 ? ' disabled' : ''}>−</button>
                  <div class="qty-readout" data-readout="qty">${escapeHtml(it.qty)} <span class="qty-unit">${escapeHtml(it.unit)}</span></div>
                  <button type="button" class="step-btn" data-field="qty" data-delta="1" data-id="${escapeHtml(it.id)}" aria-label="增加 ${escapeHtml(it.name)} 库存">+</button>
                </div>
              </div>
              <input type="text" class="qty-detail-input" data-detail-field="qtyDetail" data-id="${escapeHtml(it.id)}" value="${escapeHtml(it.qtyDetail)}" placeholder="库存补充（选填，如：30粒/板）" maxlength="80" aria-label="${escapeHtml(it.name)} 库存补充">
            </div>
            <div class="qty-block">
              <div class="qty-row">
                <div class="qty-row-label">
                  <span class="qty-row-title">拆封</span>
                  <span class="qty-row-sub">在用</span>
                </div>
                <div class="qty-stepper">
                  <button type="button" class="step-btn" data-field="openedQty" data-delta="-1" data-id="${escapeHtml(it.id)}" aria-label="减少 ${escapeHtml(it.name)} 拆封"${it.openedQty <= 0 ? ' disabled' : ''}>−</button>
                  <div class="qty-readout" data-readout="openedQty">${escapeHtml(it.openedQty)} <span class="qty-unit">${escapeHtml(it.unit)}</span></div>
                  <button type="button" class="step-btn" data-field="openedQty" data-delta="1" data-id="${escapeHtml(it.id)}" aria-label="增加 ${escapeHtml(it.name)} 拆封">+</button>
                </div>
              </div>
              <input type="text" class="qty-detail-input" data-detail-field="openedDetail" data-id="${escapeHtml(it.id)}" value="${escapeHtml(it.openedDetail)}" placeholder="拆封补充（选填，如：剩12粒）" maxlength="80" aria-label="${escapeHtml(it.name)} 拆封补充">
            </div>
          </div>
        </article>`;
    })
    .join('');

  listEl.querySelectorAll('[data-delta]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.items.find((x) => x.id === btn.dataset.id);
      if (!item) return;
      const field = btn.dataset.field === 'openedQty' ? 'openedQty' : 'qty';
      const current = parseNonNegInt(item[field], 0);
      const next = Math.max(0, current + Number(btn.dataset.delta));
      if (next === current) return;
      item[field] = next;
      updateItemCardDom(item);
      state.pendingEvents.push(itemToEvent(item, 'upsert'));
      updateStatsLine();
      renderRestock();
      if (state.ctx?.hasToken) scheduleDebouncedFlush(500);
      else toast('尚未配置同步令牌，更改暂存于当前页面', true);
    });
  });

  listEl.querySelectorAll('[data-detail-field]').forEach((input) => {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      }
    });
    input.addEventListener('change', () => {
      const item = state.items.find((x) => x.id === input.dataset.id);
      if (!item) return;
      const field = input.dataset.detailField === 'openedDetail' ? 'openedDetail' : 'qtyDetail';
      const next = input.value.trim().slice(0, 80);
      if (next === (item[field] || '')) return;
      item[field] = next;
      input.value = next;
      state.pendingEvents.push(itemToEvent(item, 'upsert'));
      renderRestock();
      if (listEl.id === 'inventoryList') renderNoRestock();
      else renderInventory();
      if (state.ctx?.hasToken) scheduleDebouncedFlush(500);
      else toast('尚未配置同步令牌，更改暂存于当前页面', true);
    });
  });

  listEl.querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', () => openItemDialog(btn.dataset.edit));
  });
  listEl.querySelectorAll('[data-delete]').forEach((btn) => {
    btn.addEventListener('click', () => deleteItem(btn.dataset.delete));
  });
}

function renderInventory() {
  updateStatsLine();
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.items.filter((it) => {
    if (state.selectedCategory && it.category !== state.selectedCategory) return false;
    return matchesSearch(it, q);
  });
  renderItemGrid(el('inventoryList'), filtered, '当前筛选条件下暂无物品。点击右下角「+」新增物品。');
}

function renderNoRestock() {
  const noRestockItems = getNoRestockItems();
  const statsEl = el('noRestockStats');
  if (statsEl) {
    statsEl.textContent = `共 ${noRestockItems.length} 项低库存阈值为 0（后续不再补货）的物品。`;
  }
  renderStorageKpis();
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = noRestockItems.filter((it) => matchesSearch(it, q));
  renderItemGrid(
    el('noRestockList'),
    filtered,
    noRestockItems.length ? '当前搜索条件下暂无不补货物品。' : '暂无阈值为 0 的不补货物品。',
  );
}

function renderRestock() {
  const listEl = el('restockList');
  const badgeEl = el('restockBadge');
  const allLow = getLowStockItems();
  if (badgeEl) {
    badgeEl.textContent = String(allLow.length);
    badgeEl.classList.toggle('hidden', allLow.length === 0);
  }
  if (!listEl) return;

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = allLow.filter((it) => matchesSearch(it, q));
  if (!filtered.length) {
    listEl.innerHTML = `<div class="fam-card fam-empty">${allLow.length ? '当前搜索条件下暂无待补货物品。' : '所有日用品库存充足，暂无待补货项目。'}</div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((it) => {
      const qtyDetailText = it.qtyDetail ? `（${escapeHtml(it.qtyDetail)}）` : '';
      const openedPart = it.openedQty > 0 || it.openedDetail
        ? ` · 拆封 ${escapeHtml(it.openedQty)} ${escapeHtml(it.unit)}${it.openedDetail ? `（${escapeHtml(it.openedDetail)}）` : ''}`
        : '';
      return `
        <button type="button" class="restock-card" data-open-item="${escapeHtml(it.id)}">
          <span class="restock-info">
            <span class="restock-title">${escapeHtml(it.name)}</span>
            <span class="restock-meta">
              ${escapeHtml(it.category)} · 库存 <strong>${escapeHtml(it.qty)} ${escapeHtml(it.unit)}</strong>${qtyDetailText}${openedPart}（总阈值 ${escapeHtml(it.minQty)}）${it.note ? ` · ${escapeHtml(it.note)}` : ''}
            </span>
          </span>
          <span class="restock-arrow" aria-hidden="true">→</span>
        </button>`;
    })
    .join('');

  listEl.querySelectorAll('[data-open-item]').forEach((btn) => {
    btn.addEventListener('click', () => openItemDialog(btn.dataset.openItem));
  });
}

function renderAll() {
  renderFilters();
  renderInventory();
  renderRestock();
  renderNoRestock();
  renderCategoryManageList();
}

function switchTab(tabName) {
  const nextTab = ['inventory', 'restock', 'no-restock'].includes(tabName) ? tabName : 'inventory';
  state.activeTab = nextTab;
  document.querySelectorAll('.view-section').forEach((sec) => sec.classList.add('hidden'));
  el(`view-${nextTab}`)?.classList.remove('hidden');
  el('storageSubnav')?.querySelectorAll('[data-tab]').forEach((btn) => {
    const active = btn.dataset.tab === nextTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) {
      btn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });
}

function hideQuickCategoryBox() {
  el('quickCategoryBox')?.classList.add('hidden');
  if (el('quickCategoryInput')) el('quickCategoryInput').value = '';
}

function openItemDialog(editId = '') {
  const existing = editId ? state.items.find((x) => x.id === editId) : null;
  el('modalTitle').textContent = existing ? '编辑物品' : '新增物品';
  el('editItemId').value = existing ? existing.id : '';
  el('fieldName').value = existing ? existing.name : '';
  renderCategorySelect(existing ? existing.category : state.selectedCategory);
  hideQuickCategoryBox();
  el('fieldQty').value = existing ? existing.qty : 1;
  el('fieldQtyDetail').value = existing ? existing.qtyDetail : '';
  el('fieldOpenedQty').value = existing ? existing.openedQty : 0;
  el('fieldOpenedDetail').value = existing ? existing.openedDetail : '';
  el('fieldUnit').value = existing ? existing.unit : '件';
  el('fieldMinQty').value = existing ? existing.minQty : 1;
  el('fieldNote').value = existing ? existing.note : '';
  el('deleteModalBtn').classList.toggle('hidden', !existing);
  openDialog(el('itemDialog'));
  if (window.innerWidth > 820) {
    el('fieldName').focus();
  }
}

function openCategoryDialog() {
  renderCategoryManageList();
  openDialog(el('categoryDialog'));
  if (window.innerWidth > 820) {
    el('newCategoryInput')?.focus();
  }
}

async function handleQuickAddCategory() {
  const added = await addCategory(el('quickCategoryInput')?.value);
  if (!added) return;
  renderCategorySelect(added);
  hideQuickCategoryBox();
}

function bindEvents() {
  el('storageSubnav')?.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  el('searchInput')?.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    if (state.activeTab === 'restock') renderRestock();
    else if (state.activeTab === 'no-restock') renderNoRestock();
    else renderInventory();
  });

  el('manageCategoriesBtn')?.addEventListener('click', openCategoryDialog);
  el('closeCategoryModalBtn')?.addEventListener('click', () => closeDialog(el('categoryDialog')));
  el('addCategoryForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = el('newCategoryInput');
    const added = await addCategory(input?.value);
    if (added && input) {
      input.value = '';
      if (window.innerWidth > 820) input.focus();
    }
  });

  el('quickAddCategoryBtn')?.addEventListener('click', () => {
    const box = el('quickCategoryBox');
    if (!box) return;
    box.classList.toggle('hidden');
    if (!box.classList.contains('hidden')) {
      el('quickCategoryInput')?.focus();
    }
  });
  el('confirmQuickCategoryBtn')?.addEventListener('click', handleQuickAddCategory);
  el('cancelQuickCategoryBtn')?.addEventListener('click', hideQuickCategoryBox);
  el('quickCategoryInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleQuickAddCategory();
    }
  });

  el('add-btn')?.addEventListener('click', () => openItemDialog(''));
  el('closeModalBtn')?.addEventListener('click', () => {
    hideQuickCategoryBox();
    closeDialog(el('itemDialog'));
  });
  el('cancelModalBtn')?.addEventListener('click', () => {
    hideQuickCategoryBox();
    closeDialog(el('itemDialog'));
  });
  el('deleteModalBtn')?.addEventListener('click', () => {
    const id = el('editItemId').value.trim();
    if (id && deleteItem(id)) closeDialog(el('itemDialog'));
  });

  el('itemForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = el('editItemId').value.trim();
    const name = el('fieldName').value.trim();
    if (!name) {
      toast('请输入物品名称', true);
      return;
    }
    const category = normalizeCategoryName(el('fieldCategory').value);
    if (!category) {
      toast('请先选择一个分类，或点击「+ 新分类」创建', true);
      return;
    }
    const record = {
      id: editId || uid('item'),
      name,
      category,
      qty: parseNonNegInt(el('fieldQty').value, 0),
      qtyDetail: el('fieldQtyDetail').value.trim().slice(0, 80),
      openedQty: parseNonNegInt(el('fieldOpenedQty').value, 0),
      openedDetail: el('fieldOpenedDetail').value.trim().slice(0, 80),
      unit: el('fieldUnit').value.trim() || '件',
      minQty: parseNonNegInt(el('fieldMinQty').value, 0),
      note: el('fieldNote').value.trim(),
    };
    if (!state.categories.includes(record.category)) {
      await persistCategories([...state.categories, record.category], '');
    }
    hideQuickCategoryBox();
    closeDialog(el('itemDialog'));
    enqueueAndSync([itemToEvent(record, 'upsert')], editId ? `已保存「${record.name}」` : `已新增「${record.name}」`);
  });

  el('copyRestockBtn')?.addEventListener('click', async () => {
    const low = getLowStockItems();
    if (!low.length) {
      toast('当前没有需要补货的物品');
      return;
    }
    const text = '【家庭待补货清单】\n' + low.map((it) => {
      const qtyExtra = it.qtyDetail ? `(${it.qtyDetail})` : '';
      const openedExtra = it.openedQty > 0 || it.openedDetail
        ? `，拆封 ${it.openedQty}${it.unit}${it.openedDetail ? `(${it.openedDetail})` : ''}`
        : '';
      return `- [ ] ${it.name}（${it.category}，库存 ${it.qty}${it.unit}${qtyExtra}${openedExtra}${it.note ? `，${it.note}` : ''}）`;
    }).join('\n');
    const ok = await copyText(text);
    toast(ok ? '已复制待补货清单到剪贴板' : '复制失败，请手动查看清单', !ok);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.pendingEvents.length && state.ctx?.hasToken) {
      flushEvents({ silent: true });
    }
  });
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'storage',
    title: 'Storage',
    parentOnly: true,
    onSync: () => {
      if (state.pendingEvents.length) flushEvents({ silent: false });
      else syncFromRemote({ silent: false });
    },
    onBeforeHide: () => {
      clearTimeout(state.syncDebounceTimer);
      state.syncDebounceTimer = null;
    },
  });
  if (!state.ctx) return;

  el('storageSubnav').hidden = false;
  el('add-btn').hidden = false;
  bindEvents();
  switchTab('inventory');

  const hasCache = await loadFromCacheFirst();
  rehydrateState();
  renderAll();
  await syncFromRemote({ silent: hasCache });
}

init();
