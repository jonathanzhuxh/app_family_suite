import {
  bootstrapSuiteModule, createToastController, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=1';
import { closeDialog, el, escapeHtml, nowTimeHm, openDialog } from '/family/family-ui.js?v=1';

const toast = createToastController('toast');
const state = {
  ctx: null,
  categories: [],
  items: [],
  activeCat: 'all',
  onlyLow: false,
  search: '',
  editingId: null,
};

function render() {
  const lowCount = state.items.filter((it) => Number(it.stock || 0) <= Number(it.low_threshold ?? 1)).length;
  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">物品总数</div><div class="fam-kpi-value">${state.items.length}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">低库存提醒</div><div class="fam-kpi-value" style="color:${lowCount ? 'var(--fam-danger)' : 'var(--fam-success)'};">${lowCount}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">分类数</div><div class="fam-kpi-value">${state.categories.length}</div></div>
  `;

  const cats = ['all', ...state.categories];
  el('cat-tabs').innerHTML = cats
    .map((c) => `<button class="fam-tab ${state.activeCat === c ? 'active' : ''}" data-cat="${escapeHtml(c)}" type="button">${escapeHtml(c === 'all' ? '全部' : c)}</button>`)
    .join('');
  el('cat-tabs').querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => { state.activeCat = btn.dataset.cat; render(); });
  });
  el('cat-datalist').innerHTML = state.categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('');
  el('toggle-low').classList.toggle('fam-btn-primary', state.onlyLow);

  const q = state.search.trim().toLowerCase();
  const list = state.items.filter((it) => {
    if (state.activeCat !== 'all' && it.category !== state.activeCat) return false;
    if (state.onlyLow && Number(it.stock || 0) > Number(it.low_threshold ?? 1)) return false;
    if (q && !`${it.name} ${it.category} ${it.note || ''}`.toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => (Number(a.stock || 0) <= Number(a.low_threshold ?? 1) ? -1 : 1) - (Number(b.stock || 0) <= Number(b.low_threshold ?? 1) ? -1 : 1) || String(a.name).localeCompare(String(b.name), 'zh-CN'));

  if (!list.length) {
    el('item-list').innerHTML = '<div class="fam-card fam-empty">没有符合条件的库存记录</div>';
    return;
  }

  el('item-list').innerHTML = list.map((it) => {
    const low = Number(it.stock || 0) <= Number(it.low_threshold ?? 1);
    const unit = it.unit || '';
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(it.name)} ${low ? '<span class="fam-badge fam-badge-danger">低库存</span>' : ''}</div>
          <div class="fam-row-meta">
            <span class="fam-badge">${escapeHtml(it.category || '未分类')}</span>
            <span>余量：<strong>${escapeHtml(it.stock)}</strong> ${escapeHtml(unit)}</span>
            ${Number(it.opened || 0) > 0 ? `<span>已开封：${escapeHtml(it.opened)}</span>` : ''}
            ${it.note ? `<span>${escapeHtml(it.note)}</span>` : ''}
          </div>
        </div>
        <div class="fam-row-actions">
          <button class="fam-btn fam-btn-sm" data-delta="-1" data-id="${escapeHtml(it.id)}" type="button">−1</button>
          <button class="fam-btn fam-btn-sm" data-delta="1" data-id="${escapeHtml(it.id)}" type="button">+1</button>
          <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(it.id)}" type="button">编辑</button>
        </div>
      </div>`;
  }).join('');

  el('item-list').querySelectorAll('[data-delta]').forEach((btn) => {
    btn.addEventListener('click', () => adjustStock(btn.dataset.id, Number(btn.dataset.delta)));
  });
  el('item-list').querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', () => openItemDialog(state.items.find((x) => x.id === btn.dataset.edit)));
  });
}

function hydrate(cfgText, events) {
  let cats = [];
  if (cfgText) {
    try { cats = JSON.parse(cfgText).categories || []; } catch {}
  }
  const catEvents = replayEventsByEntity(events, 'categories');
  if (catEvents.length && Array.isArray(catEvents[catEvents.length - 1].categories)) {
    cats = catEvents[catEvents.length - 1].categories;
  }
  const items = replayEventsByEntity(events, 'item');
  const seen = new Set(cats);
  for (const it of items) {
    if (it.category && !seen.has(it.category)) { seen.add(it.category); cats.push(it.category); }
  }
  state.categories = cats;
  state.items = items;
}

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '同步中…');
  try {
    const [cfg, events] = await Promise.all([
      store.readFile('storage/config.json'),
      store.loadDomainShards('storage/events'),
    ]);
    hydrate(cfg?.text || '', events);
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('库存已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err.message || '同步失败', true);
  }
}

async function upsertItem(id, data, op = 'upsert') {
  const { store, member, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '保存中…');
  const ev = { entity: 'item', id, op, updated_at: new Date().toISOString(), updated_by: member, data };
  try {
    await store.upsertShardEvents(`storage/events/items.${member}.jsonl`, [ev], `chore(storage): ${op} ${id}`);
    if (op === 'delete') state.items = state.items.filter((x) => x.id !== id);
    else {
      const idx = state.items.findIndex((x) => x.id === id);
      const next = { ...data, id, updated_at: ev.updated_at, updated_by: member };
      if (idx >= 0) state.items[idx] = next; else state.items.push(next);
      if (data.category && !state.categories.includes(data.category)) state.categories.push(data.category);
    }
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(op === 'delete' ? '已删除' : '已保存');
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err.message || '保存失败', true);
  }
}

async function adjustStock(id, delta) {
  const item = state.items.find((x) => x.id === id);
  if (!item) return;
  const nextStock = Math.max(0, Number(item.stock || 0) + delta);
  await upsertItem(id, { ...item, stock: nextStock });
}

function openItemDialog(item = null) {
  state.editingId = item ? item.id : null;
  el('dlg-title').textContent = item ? '编辑物品' : '新增物品';
  el('f-name').value = item?.name || '';
  el('f-category').value = item?.category || state.categories[0] || '日用品';
  el('f-stock').value = item?.stock ?? 1;
  el('f-opened').value = item?.opened ?? 0;
  el('f-unit').value = item?.unit || '';
  el('f-low').value = item?.low_threshold ?? 1;
  el('f-note').value = item?.note || '';
  el('del-btn').classList.toggle('hidden', !item);
  openDialog(el('item-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'storage', title: 'Family', accentText: 'Storage', parentOnly: true, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  el('search-input').addEventListener('input', (e) => { state.search = e.target.value; render(); });
  el('toggle-low').addEventListener('click', () => { state.onlyLow = !state.onlyLow; render(); });
  el('add-btn').addEventListener('click', () => openItemDialog(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('item-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该物品？')) return;
    await upsertItem(state.editingId, {}, 'delete');
    closeDialog(el('item-dialog'));
  });
  el('item-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = state.editingId || uid('item');
    await upsertItem(id, {
      name: el('f-name').value.trim(),
      category: el('f-category').value.trim(),
      stock: Number(el('f-stock').value || 0),
      opened: Number(el('f-opened').value || 0),
      unit: el('f-unit').value.trim(),
      low_threshold: Number(el('f-low').value || 1),
      note: el('f-note').value.trim(),
    });
    closeDialog(el('item-dialog'));
  });

  const cached = await state.ctx.store.readCachedPrefix('storage/');
  const cfgFile = cached.find((f) => f.path === 'storage/config.json');
  const cachedEvents = await readCachedDomainEvents(state.ctx.store, 'storage/events');
  if (cachedEvents.length) { hydrate(cfgFile?.text || '', cachedEvents); render(); }
  await syncRemote(cachedEvents.length > 0);
}

init();
