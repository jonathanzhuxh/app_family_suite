import {
  bootstrapSuiteModule, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=10';
import { createDomainController } from '/shared/suite-domain.js?v=10';
import { labelFor, TASK_CATEGORIES, TASK_CATEGORY_LABELS } from '/shared/family-enums.js?v=10';
import {
  closeDialog, createToastController, daysUntil, el, escapeHtml, nowTimeHm, openDialog, todayIso,
} from '/shared/family-ui.js?v=10';
import { evaluateVaccinationMatrix, isVaccineRecord } from '/health/site/vaccine-schedule.js?v=10';

const toast = createToastController('toast');
const ACTIVE_MEMBER = 'J';
const state = {
  ctx: null,
  tasks: [],
  storageItems: [],
  vaultItems: [],
  healthProfiles: [],
  healthMedical: [],
  tab: 'todo',
  editingId: null,
};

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
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(t.title)} ${overdueBadge}</div>
          <div class="fam-row-meta">
            <span class="fam-badge fam-badge-accent">${escapeHtml(labelFor(TASK_CATEGORY_LABELS, t.category))}</span>
            ${t.target_date ? `<span>${escapeHtml(t.target_date)}</span>` : ''}
            ${t.status === 'done' && t.completed_date ? `<span>完成于 ${escapeHtml(t.completed_date)}</span>` : ''}
            ${t.note ? `<span>${escapeHtml(t.note)}</span>` : ''}
          </div>
        </div>
        <div class="fam-row-actions">
          <button class="fam-btn fam-btn-sm" data-toggle="${escapeHtml(t.id)}" type="button">${t.status === 'done' ? '恢复待办' : '标记完成'}</button>
          <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(t.id)}" type="button">编辑</button>
        </div>
      </div>`;
  }).join('') : '<div class="fam-card fam-empty">暂无任务</div>';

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
    const [taskEvs, storageEvs, vaultEvs, healthEvs] = await Promise.all([
      store.loadDomainShards('tasks/events'),
      store.loadDomainShards('storage/events'),
      store.loadDomainShards('vault/events'),
      store.loadDomainShards('health/events'),
    ]);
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
    status: nextStatus,
    completed_date: nextStatus === 'done' ? todayIso() : '',
  });
}

function openModal(row = null) {
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑任务' : '新增任务';
  el('f-title').value = row?.title || '';
  el('f-category').value = row?.category || 'household';
  el('f-date').value = row?.target_date || '';
  el('f-status').value = row?.status || 'todo';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('task-dialog'));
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
  el('f-category').innerHTML = TASK_CATEGORIES.map((c) => `<option value="${c.value}">${escapeHtml(c.label)}</option>`).join('');

  document.querySelectorAll('#task-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });
  });
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('task-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该任务？')) return;
    const ok = await taskDomain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('task-form') });
    if (ok) closeDialog(el('task-dialog'));
  });
  el('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el('f-title').value.trim();
    if (!title) { toast('请填写任务标题', true); return; }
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
      note: el('f-note').value.trim(),
    }, { busyTarget: el('task-form') });
    if (ok) closeDialog(el('task-dialog'));
  });

  const [ct, cs, cv, ch] = await Promise.all([
    readCachedDomainEvents(state.ctx.store, 'tasks/events'),
    readCachedDomainEvents(state.ctx.store, 'storage/events'),
    readCachedDomainEvents(state.ctx.store, 'vault/events'),
    readCachedDomainEvents(state.ctx.store, 'health/events'),
  ]);
  hydrateDomains(ct, cs, cv, ch);
  render();
  await syncAllDomains(ct.length > 0 || cs.length > 0 || cv.length > 0 || ch.length > 0);
}

init();
