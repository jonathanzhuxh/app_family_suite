import {
  bootstrapSuiteModule, displayMemberName, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=48';
import { applyEventToList, createDomainController } from '/shared/suite-domain.js?v=48';
import {
  closeDialog, createToastController, el, escapeHtml, openDialog, todayIso,
} from '/shared/family-ui.js?v=48';

const toast = createToastController('toast');
const state = { ctx: null, entries: [], search: '', editingId: null, initialSyncPending: false };

function canEditEntry(row) {
  if (!state.ctx) return false;
  if (!state.ctx.isChild) return true;
  return (row?.created_by || row?.updated_by) === state.ctx.member;
}

const domain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'journal/events',
  shardPrefix: 'journal',
  entity: 'journal',
  label: '家庭日志',
  toast,
  onSyncSuccess: (evs) => {
    state.initialSyncPending = false;
    state.entries = replayEventsByEntity(evs, 'journal');
    render();
  },
  onWriteSuccess: (ev) => {
    state.entries = applyEventToList(state.entries, ev);
    render();
  },
});

function render() {
  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const rows = [...state.entries]
    .filter((r) => {
      if (!q) return true;
      const author = displayMemberName(r.created_by || r.updated_by || 'Z', state.ctx.contents);
      const hay = `${r.title || ''} ${r.content || ''} ${author} ${r.record_date || ''}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (
      (b.record_date || '').localeCompare(a.record_date || '')
      || (b.updated_at || '').localeCompare(a.updated_at || '')
    ));
  if (!rows.length) {
    const emptyText = state.initialSyncPending && !state.entries.length
      ? '正在同步数据…'
      : (q ? `未找到与「${escapeHtml(qRaw)}」匹配的记录` : '还没有日志记录');
    el('journal-list').innerHTML = `<div class="fam-card fam-empty">${emptyText}</div>`;
    return;
  }
  el('journal-list').innerHTML = rows.map((r) => `
    <div class="fam-row-card fam-row-card-top">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(r.title)}</div>
        <div class="fam-row-meta">
          <span>${escapeHtml(r.record_date)}</span>
          <span class="fam-badge">${escapeHtml(displayMemberName(r.created_by || r.updated_by || 'Z', state.ctx.contents))}</span>
        </div>
        ${r.content ? `<p class="fam-journal-body">${escapeHtml(r.content)}</p>` : ''}
      </div>
      ${canEditEntry(r) ? `
        <div class="fam-row-actions">
          <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(r.id)}" type="button">编辑</button>
        </div>
      ` : ''}
    </div>`).join('');

  el('journal-list').querySelectorAll('[data-edit]').forEach((b) => {
    b.addEventListener('click', () => openModal(state.entries.find((x) => x.id === b.dataset.edit)));
  });
}

function openModal(row = null, prefillDate = '') {
  if (row && !canEditEntry(row)) return;
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑日志' : '写日志';
  el('f-date').value = row?.record_date || prefillDate || todayIso();
  el('f-title').value = row?.title || '';
  el('f-content').value = row?.content || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('journal-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'journal',
    title: 'Journal',
    parentOnly: false,
    onSync: () => domain.syncRemote(false),
    search: {
      placeholder: '搜索标题、正文、成员或日期…',
      ariaLabel: '搜索家庭日志',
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

  el('add-btn').hidden = false;
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('journal-dialog')));
  el('del-btn').addEventListener('click', async () => {
    const existing = state.editingId ? state.entries.find((x) => x.id === state.editingId) : null;
    if (!existing || !canEditEntry(existing) || !confirm('确认删除该日志？')) return;
    const ok = await domain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('journal-form') });
    if (ok) closeDialog(el('journal-dialog'));
  });
  el('journal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el('f-title').value.trim();
    if (!title) { toast('请填写日志标题', true); return; }
    const existing = state.editingId ? state.entries.find((x) => x.id === state.editingId) : null;
    if (existing && !canEditEntry(existing)) return;
    const ok = await domain.saveEvent(state.editingId || uid('jrn'), {
      record_date: el('f-date').value,
      member: existing?.member || (state.ctx.isChild ? 'J' : 'family'),
      title,
      content: el('f-content').value.trim(),
      created_by: existing?.created_by || state.ctx.member,
    }, { busyTarget: el('journal-form') });
    if (ok) closeDialog(el('journal-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'journal/events');
  state.entries = replayEventsByEntity(cached, 'journal');
  state.initialSyncPending = cached.length === 0;
  render();

  try {
    const params = new URLSearchParams(location.search);
    if (params.get('new') === '1') {
      const preDate = /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') || '') ? params.get('date') : '';
      history.replaceState(null, '', location.pathname);
      openModal(null, preDate);
    }
  } catch {}

  try {
    await domain.syncRemote(cached.length > 0);
  } finally {
    if (state.initialSyncPending) {
      state.initialSyncPending = false;
      render();
    }
  }
}

init();
