import {
  bootstrapSuiteModule, displayMemberName,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=48';
import { applyEventToList, createDomainController } from '/shared/suite-domain.js?v=48';
import {
  FEEDBACK_KIND_LABELS, FEEDBACK_MODULE_LABELS,
  FEEDBACK_PRIORITY_LABELS, FEEDBACK_STATUS_LABELS, labelFor,
} from '/shared/family-enums.js?v=48';
import {
  closeDialog, createToastController, el, escapeHtml, openDialog,
} from '/shared/family-ui.js?v=48';

const toast = createToastController('toast');
const PRIORITY_RANK = Object.freeze({ high: 0, medium: 1, low: 2 });
const ACTIVE_STATUSES = new Set(['open', 'in_progress']);
const RESOLVED_STATUSES = new Set(['resolved', 'closed']);
const state = { ctx: null, tickets: [], tab: 'active', search: '', editingId: null };

const domain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'feedback/events',
  shardPrefix: 'tickets',
  entity: 'ticket',
  label: '反馈工单',
  toast,
  onSyncSuccess: (evs) => {
    state.tickets = replayEventsByEntity(evs, 'ticket');
    render();
  },
  onWriteSuccess: (ev) => {
    state.tickets = applyEventToList(state.tickets, ev);
    render();
  },
});

function detectDeviceInfo() {
  const ua = navigator.userAgent || '';
  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/CriOS|Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';
  let os = '';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Linux/i.test(ua)) os = 'Linux';
  const vp = `${window.innerWidth}x${window.innerHeight}`;
  return [vp, os, browser].filter(Boolean).join(' · ');
}

function formatTicketTime(iso) {
  const s = String(iso || '').trim();
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 16).replace('T', ' ');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day} ${hh}:${mm}`;
}

function canEditTicket(row) {
  if (!state.ctx) return false;
  if (!state.ctx.isChild) return true;
  return (row?.reporter || row?.updated_by) === state.ctx.member;
}

function statusBadgeClass(status) {
  if (status === 'in_progress') return 'fam-badge-accent';
  if (status === 'resolved') return 'fam-badge-success';
  if (status === 'closed') return 'fam-badge-muted';
  return 'fam-badge-warn';
}

function priorityBadgeClass(priority) {
  if (priority === 'high') return 'fam-badge-danger';
  if (priority === 'low') return 'fam-badge-muted';
  return 'fam-badge';
}

function renderSelectOptions(selectId, map) {
  const node = el(selectId);
  if (!node) return;
  node.innerHTML = Object.entries(map)
    .map(([val, lbl]) => `<option value="${escapeHtml(val)}">${escapeHtml(lbl)}</option>`)
    .join('');
}

function sortTickets(rows) {
  return [...rows].sort((a, b) => {
    const aDone = RESOLVED_STATUSES.has(a.status) ? 1 : 0;
    const bDone = RESOLVED_STATUSES.has(b.status) ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    if (!aDone) {
      const pa = PRIORITY_RANK[a.priority] ?? 1;
      const pb = PRIORITY_RANK[b.priority] ?? 1;
      if (pa !== pb) return pa - pb;
    }
    return (b.updated_at || '').localeCompare(a.updated_at || '');
  });
}

function render() {
  document.querySelectorAll('#status-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.tab === state.tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) {
      b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });

  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const filtered = sortTickets(state.tickets.filter((t) => {
    const st = t.status || 'open';
    if (state.tab === 'active' && !ACTIVE_STATUSES.has(st)) return false;
    if (state.tab === 'resolved' && !RESOLVED_STATUSES.has(st)) return false;
    if (!q) return true;
    const modLabel = labelFor(FEEDBACK_MODULE_LABELS, t.module || 'global');
    const reporter = displayMemberName(t.reporter || t.updated_by || 'Z', state.ctx.contents);
    const hay = `${t.title || ''} ${t.description || ''} ${t.resolution || ''} ${modLabel} ${t.module || ''} ${reporter}`.toLowerCase();
    return hay.includes(q);
  }));

  const listEl = el('ticket-list');
  if (!filtered.length) {
    const emptyText = q
      ? `未找到与「${escapeHtml(qRaw)}」匹配的记录`
      : (state.tab === 'resolved' ? '还没有已修复的工单' : '暂无待处理工单，遇到问题可随时提交');
    listEl.innerHTML = `<div class="fam-card fam-empty">${emptyText}</div>`;
    return;
  }

  listEl.innerHTML = filtered.map((t) => {
    const st = t.status || 'open';
    const pri = t.priority || 'medium';
    const reporter = t.reporter || t.updated_by || 'Z';
    const timeText = formatTicketTime(t.updated_at || t.created_at);
    return `
      <div class="fam-row-card fam-row-card-top">
        <div class="fam-row-main">
          <div class="fam-row-title">
            <span>${escapeHtml(t.title)}</span>
            <span class="fam-badge ${statusBadgeClass(st)}">${escapeHtml(labelFor(FEEDBACK_STATUS_LABELS, st))}</span>
            <span class="fam-badge ${priorityBadgeClass(pri)}">${escapeHtml(labelFor(FEEDBACK_PRIORITY_LABELS, pri))}</span>
          </div>
          <div class="fam-row-meta">
            <span class="fam-badge fam-badge-accent">${escapeHtml(labelFor(FEEDBACK_KIND_LABELS, t.kind || 'bug'))}</span>
            <span class="fam-badge">${escapeHtml(labelFor(FEEDBACK_MODULE_LABELS, t.module || 'global'))}</span>
            <span>${escapeHtml(displayMemberName(reporter, state.ctx.contents))}</span>
            ${timeText ? `<span>${escapeHtml(timeText)}</span>` : ''}
            ${t.device_info ? `<span class="fam-mono">${escapeHtml(t.device_info)}</span>` : ''}
          </div>
          ${t.description ? `<p class="fam-journal-body">${escapeHtml(t.description)}</p>` : ''}
          ${t.resolution ? `<p class="fam-journal-body fam-text-success">修复说明：${escapeHtml(t.resolution)}</p>` : ''}
        </div>
        ${canEditTicket(t) ? `
          <div class="fam-row-actions">
            <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(t.id)}" type="button">编辑</button>
          </div>
        ` : ''}
      </div>`;
  }).join('');

  listEl.querySelectorAll('[data-edit]').forEach((b) => {
    b.addEventListener('click', () => openModal(state.tickets.find((x) => x.id === b.dataset.edit)));
  });
}

function openModal(row = null) {
  if (row && !canEditTicket(row)) return;
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑工单' : '提交反馈工单';
  el('f-title').value = row?.title || '';
  el('f-kind').value = FEEDBACK_KIND_LABELS[row?.kind] ? row.kind : 'bug';
  el('f-module').value = FEEDBACK_MODULE_LABELS[row?.module] ? row.module : 'global';
  el('f-priority').value = FEEDBACK_PRIORITY_LABELS[row?.priority] ? row.priority : 'medium';
  el('f-device-info').value = row?.device_info || detectDeviceInfo();
  el('f-description').value = row?.description || '';
  const showAdminFields = Boolean(row && !state.ctx.isChild);
  el('admin-fields-wrap').classList.toggle('hidden', !showAdminFields);
  el('f-status').value = FEEDBACK_STATUS_LABELS[row?.status] ? row.status : 'open';
  el('f-resolution').value = row?.resolution || '';
  el('del-btn').classList.toggle('hidden', !row || !canEditTicket(row));
  openDialog(el('ticket-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'feedback',
    title: 'Feedback',
    parentOnly: false,
    onSync: () => domain.syncRemote(false),
    search: {
      placeholder: '搜索工单标题、描述、处理结果、模块或提交人…',
      ariaLabel: '搜索反馈工单',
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

  renderSelectOptions('f-kind', FEEDBACK_KIND_LABELS);
  renderSelectOptions('f-module', FEEDBACK_MODULE_LABELS);
  renderSelectOptions('f-priority', FEEDBACK_PRIORITY_LABELS);
  renderSelectOptions('f-status', FEEDBACK_STATUS_LABELS);
  el('feedbackSubnav').hidden = false;
  el('add-btn').hidden = false;

  document.querySelectorAll('#status-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });
  });
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('ticket-dialog')));
  el('del-btn').addEventListener('click', async () => {
    const existing = state.editingId ? state.tickets.find((x) => x.id === state.editingId) : null;
    if (!existing || !canEditTicket(existing) || !confirm('确认删除该反馈工单？')) return;
    const ok = await domain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('ticket-form') });
    if (ok) closeDialog(el('ticket-dialog'));
  });

  el('ticket-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el('f-title').value.trim();
    if (!title) { toast('请填写问题标题', true); return; }
    const existing = state.editingId ? state.tickets.find((x) => x.id === state.editingId) : null;
    if (existing && !canEditTicket(existing)) return;
    const isAdultEdit = Boolean(existing && !state.ctx.isChild);
    const kind = FEEDBACK_KIND_LABELS[el('f-kind').value] ? el('f-kind').value : 'bug';
    const mod = FEEDBACK_MODULE_LABELS[el('f-module').value] ? el('f-module').value : 'global';
    const priority = FEEDBACK_PRIORITY_LABELS[el('f-priority').value] ? el('f-priority').value : 'medium';
    const status = isAdultEdit && FEEDBACK_STATUS_LABELS[el('f-status').value]
      ? el('f-status').value
      : (existing?.status || 'open');
    const resolution = isAdultEdit ? el('f-resolution').value.trim() : (existing?.resolution || '');

    const ok = await domain.saveEvent(state.editingId || uid('tkt'), {
      title,
      kind,
      module: mod,
      priority,
      description: el('f-description').value.trim(),
      device_info: el('f-device-info').value.trim() || detectDeviceInfo(),
      status,
      resolution,
      reporter: existing?.reporter || state.ctx.member,
      created_at: existing?.created_at || new Date().toISOString(),
    }, { busyTarget: el('ticket-form') });
    if (ok) closeDialog(el('ticket-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'feedback/events');
  state.tickets = replayEventsByEntity(cached, 'ticket');
  render();
  await domain.syncRemote(cached.length > 0);
}

init();
