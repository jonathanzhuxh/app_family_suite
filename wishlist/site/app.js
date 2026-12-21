import {
  bootstrapSuiteModule, createToastController, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=1';
import { closeDialog, el, escapeHtml, nowTimeHm, openDialog, todayIso } from '/family/family-ui.js?v=1';

const toast = createToastController('toast');
const state = { ctx: null, items: [], weatherStars: 0, cat: 'all', showDone: false, editingId: null };

function render() {
  const openItems = state.items.filter((i) => i.status !== 'done' && (!state.ctx.isChild || i.member === 'J' || i.category === '孩子心愿'));
  const doneItems = state.items.filter((i) => i.status === 'done' && (!state.ctx.isChild || i.member === 'J' || i.category === '孩子心愿'));

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">待实现心愿</div><div class="fam-kpi-value">${openItems.length}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">已拔草</div><div class="fam-kpi-value fam-text-success">${doneItems.length}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">Jerry 晴天星星</div><div class="fam-kpi-value fam-text-accent">${state.weatherStars}</div><div class="fam-kpi-sub">仅孩子心愿可选挂钩</div></div>
  `;

  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => b.classList.toggle('active', b.dataset.cat === state.cat));
  el('toggle-done').classList.toggle('fam-btn-primary', state.showDone);

  el('add-btn').classList.toggle('hidden', state.cat === 'settings');
  if (state.cat === 'settings') { state.ctx.renderSettings(el('wish-list')); return; }
  const source = state.showDone ? doneItems : openItems;
  const list = source.filter((i) => state.cat === 'all' || i.category === state.cat)
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));

  if (!list.length) {
    el('wish-list').innerHTML = `<div class="fam-card fam-empty">${state.showDone ? '还没有已拔草的心愿' : '暂无待实现心愿，快记一个吧'}</div>`;
    return;
  }

  el('wish-list').innerHTML = list.map((it) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(it.title)} <span class="fam-badge fam-badge-accent">${escapeHtml(it.category || '心愿')}</span> ${it.star_cost ? `<span class="fam-badge fam-badge-warn">☀️ ${escapeHtml(it.star_cost)} 星</span>` : ''}</div>
        <div class="fam-row-meta">
          <span class="fam-badge">${escapeHtml(displayMemberName(it.member, state.ctx.contents))}</span>
          ${it.completed_at ? `<span>拔草于 ${escapeHtml(it.completed_at)}</span>` : ''}
          ${it.location_url ? `<span>${escapeHtml(it.location_url)}</span>` : ''}
          ${it.note ? `<span>${escapeHtml(it.note)}</span>` : ''}
        </div>
      </div>
      <div class="fam-row-actions">
        <button class="fam-btn fam-btn-sm" data-toggle="${escapeHtml(it.id)}" type="button">${it.status === 'done' ? '恢复待实现' : '已拔草'}</button>
        <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(it.id)}" type="button">编辑</button>
      </div>
    </div>`).join('');

  el('wish-list').querySelectorAll('[data-toggle]').forEach((b) => {
    b.addEventListener('click', () => toggleWish(b.dataset.toggle));
  });
  el('wish-list').querySelectorAll('[data-edit]').forEach((b) => {
    b.addEventListener('click', () => openModal(state.items.find((x) => x.id === b.dataset.edit)));
  });
}

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '同步中…');
  try {
    const [wishEvs, weatherEvs] = await Promise.all([
      store.loadDomainShards('wishlist/events'),
      store.loadDomainShards('weather/events'),
    ]);
    state.items = replayEventsByEntity(wishEvs, 'wish');
    state.weatherStars = replayEventsByEntity(weatherEvs, 'weather')
      .filter((w) => w.member === 'J' && w.kind === 'sunny')
      .reduce((s, w) => s + Number(w.points || 1), 0);
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('心愿单已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err.message || '同步失败', true);
  }
}

async function upsertWish(id, data, op = 'upsert') {
  const { store, member, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '保存中…');
  const ev = { entity: 'wish', id, op, updated_at: new Date().toISOString(), updated_by: member, data };
  try {
    await store.upsertShardEvents(`wishlist/events/wishlist.${member}.jsonl`, [ev], `chore(wishlist): ${op} ${id}`);
    if (op === 'delete') state.items = state.items.filter((x) => x.id !== id);
    else {
      const idx = state.items.findIndex((x) => x.id === id);
      const next = { ...data, id, updated_at: ev.updated_at, updated_by: member };
      if (idx >= 0) state.items[idx] = next; else state.items.push(next);
    }
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(op === 'delete' ? '已删除' : '已保存');
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err.message || '保存失败', true);
  }
}

async function toggleWish(id) {
  const it = state.items.find((x) => x.id === id);
  if (!it) return;
  const nextStatus = it.status === 'done' ? 'open' : 'done';
  await upsertWish(id, { ...it, status: nextStatus, completed_at: nextStatus === 'done' ? todayIso() : '' });
}

function toggleStarField() {
  el('wrap-stars').classList.toggle('hidden', el('f-cat').value !== '孩子心愿');
}

function openModal(row = null) {
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑心愿' : '记一个心愿';
  const opts = state.ctx.isChild
    ? [{ value: 'J', label: displayMemberName('J', state.ctx.contents) }]
    : memberOptions(state.ctx.contents, { includeFamily: true });
  el('f-member').innerHTML = opts.map((o) => `<option value="${o.value}" ${(row?.member || state.ctx.member) === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
  el('f-title').value = row?.title || '';
  el('f-cat').value = row?.category || (state.ctx.isChild ? '孩子心愿' : '想吃');
  el('f-stars').value = row?.star_cost ?? '';
  el('f-url').value = row?.location_url || '';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  toggleStarField();
  openDialog(el('wish-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'wishlist', title: 'Wishlist', parentOnly: false, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.cat = b.dataset.cat; render(); });
  });
  el('toggle-done').addEventListener('click', () => { state.showDone = !state.showDone; render(); });
  el('f-cat').addEventListener('change', toggleStarField);
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('wish-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该心愿？')) return;
    await upsertWish(state.editingId, {}, 'delete');
    closeDialog(el('wish-dialog'));
  });
  el('wish-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const cat = el('f-cat').value;
    await upsertWish(state.editingId || uid('wish'), {
      title: el('f-title').value.trim(),
      category: cat,
      member: el('f-member').value,
      star_cost: cat === '孩子心愿' && el('f-stars').value ? Number(el('f-stars').value) : null,
      location_url: el('f-url').value.trim(),
      note: el('f-note').value.trim(),
      status: state.editingId ? (state.items.find((x) => x.id === state.editingId)?.status || 'open') : 'open',
      completed_at: state.editingId ? (state.items.find((x) => x.id === state.editingId)?.completed_at || '') : '',
      created_by: state.ctx.member,
    });
    closeDialog(el('wish-dialog'));
  });

  const [cw, ct] = await Promise.all([
    readCachedDomainEvents(state.ctx.store, 'wishlist/events'),
    readCachedDomainEvents(state.ctx.store, 'weather/events'),
  ]);
  if (cw.length || ct.length) {
    state.items = replayEventsByEntity(cw, 'wish');
    state.weatherStars = replayEventsByEntity(ct, 'weather')
      .filter((w) => w.member === 'J' && w.kind === 'sunny')
      .reduce((s, w) => s + Number(w.points || 1), 0);
    render();
  }
  await syncRemote(cw.length > 0);
}

init();
