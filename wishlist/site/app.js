import {
  bootstrapSuiteModule, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=48';
import { applyEventToList, createDomainController } from '/shared/suite-domain.js?v=48';
import { labelFor, WISHLIST_CATEGORY_LABELS } from '/shared/family-enums.js?v=48';
import {
  closeDialog, createToastController, el, escapeHtml, openDialog, todayIso,
} from '/shared/family-ui.js?v=48';

const toast = createToastController('toast');
const state = { ctx: null, items: [], cat: 'all', search: '', editingId: null };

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
    state.items = applyEventToList(state.items, ev);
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

  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.cat === state.cat;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) {
      b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });

  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const isDoneTab = state.cat === 'done';
  const source = isDoneTab ? doneItems : openItems;
  const list = source
    .filter((i) => isDoneTab || state.cat === 'all' || i.category === state.cat)
    .filter((i) => {
      if (!q) return true;
      const catLabel = labelFor(WISHLIST_CATEGORY_LABELS, i.category);
      const memberName = displayMemberName(i.member, state.ctx.contents);
      const hay = `${i.title || ''} ${i.note || ''} ${catLabel} ${memberName}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));

  if (!list.length) {
    const emptyText = q
      ? `未找到与「${escapeHtml(qRaw)}」匹配的记录`
      : (isDoneTab ? '还没有已拔草的心愿' : '暂无待实现心愿，快记一个吧');
    el('wish-list').innerHTML = `<div class="fam-card fam-empty">${emptyText}</div>`;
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
  el('f-cat').value = row?.category || (WISHLIST_CATEGORY_LABELS[state.cat] ? state.cat : 'eat');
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
    search: {
      placeholder: '搜索心愿标题、备注、分类或成员…',
      ariaLabel: '搜索心愿单',
      value: state.search,
      onInput: (val) => {
        state.search = val || '';
        render();
      },
      onClear: () => {
        state.search = '';
        render();
      },
    },
  });
  if (!state.ctx) return;

  el('wishlistSubnav').hidden = false;
  el('add-btn').hidden = false;
  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.cat = b.dataset.cat; render(); });
  });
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
