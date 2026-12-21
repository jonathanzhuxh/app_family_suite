import {
  bootstrapSuiteModule, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=10';
import { createDomainController } from '/shared/suite-domain.js?v=10';
import { labelFor, WISHLIST_CATEGORY_LABELS } from '/shared/family-enums.js?v=10';
import {
  closeDialog, createToastController, el, escapeHtml, openDialog, todayIso,
} from '/shared/family-ui.js?v=10';

const toast = createToastController('toast');
const state = { ctx: null, items: [], cat: 'all', showDone: false, editingId: null };

function applyEventLocal(ev) {
  if (ev.op === 'delete') {
    state.items = state.items.filter((x) => x.id !== ev.id);
  } else {
    const next = { ...ev.data, id: ev.id, updated_at: ev.updated_at, updated_by: ev.updated_by };
    const idx = state.items.findIndex((x) => x.id === ev.id);
    if (idx >= 0) state.items[idx] = next;
    else state.items.push(next);
  }
}

const domain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'wishlist/events',
  shardPrefix: 'wishlist',
  entity: 'wish',
  label: '心愿单',
  toast,
  onSyncSuccess: (evs) => {
    state.items = replayEventsByEntity(evs, 'wish');
    render();
  },
  onWriteSuccess: (ev) => {
    applyEventLocal(ev);
    render();
  },
});

function renderLocation(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    return `<a href="${escapeHtml(s)}" target="_blank" rel="noopener noreferrer">查看链接</a>`;
  }
  return `<span>${escapeHtml(s)}</span>`;
}

function render() {
  const scoped = state.items.filter((i) => !state.ctx.isChild || i.member === 'J');
  const openItems = scoped.filter((i) => i.status !== 'done');
  const doneItems = scoped.filter((i) => i.status === 'done');

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">待实现心愿</div><div class="fam-kpi-value">${openItems.length}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">已拔草</div><div class="fam-kpi-value fam-text-success">${doneItems.length}</div></div>
  `;

  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.cat === state.cat;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  el('toggle-done').textContent = state.showDone ? '返回待实现' : '查看已拔草';

  const source = state.showDone ? doneItems : openItems;
  const list = source
    .filter((i) => state.cat === 'all' || i.category === state.cat)
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));

  if (!list.length) {
    el('wish-list').innerHTML = `<div class="fam-card fam-empty">${state.showDone ? '还没有已拔草的心愿' : '暂无待实现心愿，快记一个吧'}</div>`;
    return;
  }

  el('wish-list').innerHTML = list.map((it) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(it.title)} <span class="fam-badge fam-badge-accent">${escapeHtml(labelFor(WISHLIST_CATEGORY_LABELS, it.category))}</span></div>
        <div class="fam-row-meta">
          <span class="fam-badge">${escapeHtml(displayMemberName(it.member, state.ctx.contents))}</span>
          ${it.completed_date ? `<span>拔草于 ${escapeHtml(it.completed_date)}</span>` : ''}
          ${renderLocation(it.location_url)}
          ${it.note ? `<span>${escapeHtml(it.note)}</span>` : ''}
        </div>
      </div>
      ${state.ctx.isChild ? '' : `
        <div class="fam-row-actions">
          <button class="fam-btn fam-btn-sm" data-toggle="${escapeHtml(it.id)}" type="button">${it.status === 'done' ? '恢复待实现' : '已拔草'}</button>
          <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(it.id)}" type="button">编辑</button>
        </div>
      `}
    </div>`).join('');

  if (!state.ctx.isChild) {
    el('wish-list').querySelectorAll('[data-toggle]').forEach((b) => {
      b.addEventListener('click', () => toggleWish(b.dataset.toggle));
    });
    el('wish-list').querySelectorAll('[data-edit]').forEach((b) => {
      b.addEventListener('click', () => openModal(state.items.find((x) => x.id === b.dataset.edit)));
    });
  }
}

async function toggleWish(id) {
  if (state.ctx.isChild) return;
  const it = state.items.find((x) => x.id === id);
  if (!it) return;
  const nextStatus = it.status === 'done' ? 'open' : 'done';
  await domain.saveEvent(id, {
    ...it,
    status: nextStatus,
    completed_date: nextStatus === 'done' ? todayIso() : '',
  });
}

function openModal(row = null) {
  if (row && state.ctx.isChild) return;
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑心愿' : '记一个心愿';
  const opts = state.ctx.isChild
    ? [{ value: 'J', label: displayMemberName('J', state.ctx.contents) }]
    : memberOptions(state.ctx.contents, { includeFamily: true });
  el('f-member').innerHTML = opts.map((o) => `<option value="${o.value}" ${(row?.member || state.ctx.member) === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
  el('f-title').value = row?.title || '';
  el('f-cat').value = row?.category || 'eat';
  el('f-url').value = row?.location_url || '';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row || state.ctx.isChild);
  openDialog(el('wish-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'wishlist',
    title: 'Wishlist',
    parentOnly: false,
    onSync: () => domain.syncRemote(false),
  });
  if (!state.ctx) return;

  el('add-btn').hidden = false;
  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.cat = b.dataset.cat; render(); });
  });
  el('toggle-done').addEventListener('click', () => { state.showDone = !state.showDone; render(); });
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('wish-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || state.ctx.isChild || !confirm('确认删除该心愿？')) return;
    const ok = await domain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('wish-form') });
    if (ok) closeDialog(el('wish-dialog'));
  });
  el('wish-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el('f-title').value.trim();
    if (!title) { toast('请填写心愿内容', true); return; }
    const existing = state.editingId ? state.items.find((x) => x.id === state.editingId) : null;
    if (existing && state.ctx.isChild) return;
    const ok = await domain.saveEvent(state.editingId || uid('wish'), {
      title,
      category: el('f-cat').value,
      member: state.ctx.isChild ? 'J' : el('f-member').value,
      location_url: el('f-url').value.trim(),
      note: el('f-note').value.trim(),
      status: existing?.status || 'open',
      completed_date: existing?.completed_date || '',
      created_by: existing?.created_by || state.ctx.member,
    }, { busyTarget: el('wish-form') });
    if (ok) closeDialog(el('wish-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'wishlist/events');
  state.items = replayEventsByEntity(cached, 'wish');
  render();
  await domain.syncRemote(cached.length > 0);
}

init();
