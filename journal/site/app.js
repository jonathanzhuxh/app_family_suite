import {
  bootstrapSuiteModule, createToastController, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=1';
import { closeDialog, el, escapeHtml, nowTimeHm, openDialog, todayIso } from '/family/family-ui.js?v=1';

const toast = createToastController('toast');
const state = { ctx: null, entries: [], filter: 'all', editingId: null };

function visibleEntries() {
  return state.entries.filter((e) => {
    if (state.ctx.isChild && e.member !== 'family' && e.member !== 'J') return false;
    if (state.filter !== 'all' && e.member !== state.filter) return false;
    return true;
  }).sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
}

function render() {
  const tabs = [{ value: 'all', label: '全部' }, ...memberOptions(state.ctx.contents, { includeFamily: true }), { value: 'settings', label: '设置' }]
    .filter((t) => !state.ctx.isChild || ['all', 'family', 'J', 'settings'].includes(t.value));
  el('member-tabs').innerHTML = tabs
    .map((t) => `<button class="fam-tab ${state.filter === t.value ? 'active' : ''}" data-f="${t.value}" type="button">${escapeHtml(t.label)}</button>`)
    .join('');
  el('member-tabs').querySelectorAll('[data-f]').forEach((b) => {
    b.addEventListener('click', () => { state.filter = b.dataset.f; render(); });
  });

  el('add-btn').classList.toggle('hidden', state.filter === 'settings');
  if (state.filter === 'settings') { state.ctx.renderSettings(el('journal-list')); return; }
  const rows = visibleEntries();
  if (!rows.length) {
    el('journal-list').innerHTML = '<div class="fam-card fam-empty">还没有日志记录</div>';
    return;
  }
  el('journal-list').innerHTML = rows.map((r) => `
    <div class="fam-row-card fam-row-card-top">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(r.title)} <span class="fam-badge fam-badge-accent">${escapeHtml(r.entry_type || '日志')}</span> <span class="fam-badge">${escapeHtml(displayMemberName(r.member || 'family', state.ctx.contents))}</span></div>
        <div class="fam-row-meta"><span>${escapeHtml(r.record_date)}</span></div>
        ${r.content ? `<p class="fam-journal-body">${escapeHtml(r.content)}</p>` : ''}
      </div>
      <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(r.id)}" type="button">编辑</button>
    </div>`).join('');
  el('journal-list').querySelectorAll('[data-edit]').forEach((b) => {
    b.addEventListener('click', () => openModal(state.entries.find((x) => x.id === b.dataset.edit)));
  });
}

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '同步中…');
  try {
    const events = await store.loadDomainShards('journal/events');
    state.entries = replayEventsByEntity(events, 'journal');
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('家庭日志已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err.message || '同步失败', true);
  }
}

function openModal(row = null) {
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑日志' : '写新日志';
  const opts = state.ctx.isChild
    ? [{ value: 'J', label: displayMemberName('J', state.ctx.contents) }, { value: 'family', label: '全家' }]
    : memberOptions(state.ctx.contents, { includeFamily: true });
  el('f-member').innerHTML = opts.map((o) => `<option value="${o.value}" ${(row?.member || (state.ctx.isChild ? 'J' : 'family')) === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
  el('f-date').value = row?.record_date || todayIso();
  el('f-type').value = row?.entry_type || '里程碑';
  el('f-title').value = row?.title || '';
  el('f-content').value = row?.content || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('journal-dialog'));
}

async function saveEntry(id, data, op = 'upsert') {
  const { store, member, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '保存中…');
  const ev = { entity: 'journal', id, op, updated_at: new Date().toISOString(), updated_by: member, data };
  try {
    await store.upsertShardEvents(`journal/events/journal.${member}.jsonl`, [ev], `chore(journal): ${op} ${id}`);
    if (op === 'delete') state.entries = state.entries.filter((x) => x.id !== id);
    else {
      const idx = state.entries.findIndex((x) => x.id === id);
      const next = { ...data, id, updated_at: ev.updated_at, updated_by: member };
      if (idx >= 0) state.entries[idx] = next; else state.entries.push(next);
    }
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(op === 'delete' ? '已删除' : '已保存');
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err.message || '保存失败', true);
  }
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'journal', title: 'Journal', parentOnly: false, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('journal-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该日志？')) return;
    await saveEntry(state.editingId, {}, 'delete');
    closeDialog(el('journal-dialog'));
  });
  el('journal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = state.editingId || uid('jrn');
    await saveEntry(id, {
      record_date: el('f-date').value,
      member: el('f-member').value,
      entry_type: el('f-type').value,
      title: el('f-title').value.trim(),
      content: el('f-content').value.trim(),
    });
    closeDialog(el('journal-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'journal/events');
  if (cached.length) { state.entries = replayEventsByEntity(cached, 'journal'); render(); }
  await syncRemote(cached.length > 0);
}

init();
