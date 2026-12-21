import {
  bootstrapSuiteModule, createToastController, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=2';
import { closeDialog, daysUntil, el, escapeHtml, nowTimeHm, openDialog, todayIso } from '/family/family-ui.js?v=3';
import { evaluateVaccinationMatrix, isVaccineRecord } from '/app_family_suite/health/site/vaccine-schedule.js?v=2';

const toast = createToastController('toast');
const ACTIVE_MEMBER = 'J';
const DEFAULT_MODES = ['一次性', '周期', '备忘预案'];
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
    if ((v.category === '证件' || v.category === '银行卡') && v.expiry_date) {
      const d = daysUntil(v.expiry_date);
      if (d !== null && d <= 180) {
        let badgeText;
        let badgeClass;
        let severity;
        if (d < 0) {
          badgeText = `已过期 ${-d} 天`;
          badgeClass = 'fam-badge-danger';
          severity = 0;
        } else if (d === 0) {
          badgeText = '今日到期';
          badgeClass = 'fam-badge-danger';
          severity = 0;
        } else if (d <= 30) {
          badgeText = `${d} 天后到期`;
          badgeClass = 'fam-badge-danger';
          severity = 0;
        } else {
          badgeText = `${d} 天后到期`;
          badgeClass = 'fam-badge-warn';
          severity = 1;
        }
        items.push({
          severity,
          sourceOrder: 0,
          sortKey: d,
          source: 'Vault 到期',
          title: v.title,
          badgeText,
          badgeClass,
          meta: [`到期日 ${v.expiry_date}`],
          href: '/app_family_suite/vault/',
        });
      }
    }
  }

  const birthday = getHealthBirthday();
  const vaccineRecords = state.healthMedical.filter(isVaccineRecord);
  const vaxMatrix = evaluateVaccinationMatrix(vaccineRecords, birthday);
  vaxMatrix.forEach((v, idx) => {
    if (v.status !== 'action-sg' && v.status !== 'action-sh') return;
    const isSg = v.status === 'action-sg';
    items.push({
      severity: isSg ? 0 : 1,
      sourceOrder: 1,
      sortKey: idx,
      source: 'Health 疫苗',
      title: v.name,
      badgeText: isSg ? '新加坡待补' : '上海待补',
      badgeClass: isSg ? 'fam-badge-danger' : 'fam-badge-warn',
      meta: [v.progress, v.nextHint].filter(Boolean),
      href: '/app_family_suite/health/',
    });
  });

  for (const it of state.storageItems) {
    const minQty = Number(it.low_threshold ?? 1);
    const stock = Number(it.stock) || 0;
    const opened = Number(it.opened) || 0;
    const total = stock + opened;
    if (!(Number.isFinite(minQty) && minQty > 0 && total <= minQty)) continue;
    const unit = it.unit || '件';
    const isEmpty = total <= 0;
    items.push({
      severity: isEmpty ? 0 : 1,
      sourceOrder: 2,
      sortKey: total,
      source: 'Storage 待补货',
      title: it.name,
      badgeText: isEmpty ? '已用完' : '待补货',
      badgeClass: isEmpty ? 'fam-badge-danger' : 'fam-badge-warn',
      meta: [it.category || '日用', `库存 ${stock} + 拆封 ${opened}${unit}（阈值 ${minQty}）`],
      href: '/app_family_suite/storage/',
    });
  }

  return items.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity - b.severity;
    if (a.sourceOrder !== b.sourceOrder) return a.sourceOrder - b.sourceOrder;
    if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
    return String(a.title || '').localeCompare(String(b.title || ''));
  });
}

function render() {
  const reminders = buildLinkedReminders();
  el('radar-list').innerHTML = reminders.length ? reminders.map((it) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(it.title)} <span class="fam-badge ${it.badgeClass}">${escapeHtml(it.badgeText)}</span></div>
        <div class="fam-row-meta"><span class="fam-badge">${escapeHtml(it.source)}</span>${it.meta.map((m) => `<span>${escapeHtml(m)}</span>`).join('')}</div>
      </div>
      <a class="fam-btn fam-btn-sm" href="${escapeHtml(it.href)}">查看</a>
    </div>`).join('') : '<div class="fam-card fam-empty">暂无联动提醒</div>';

  document.querySelectorAll('#task-tabs .fam-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  el('add-btn').classList.remove('hidden');
  const list = state.tasks.filter((t) => state.tab === 'done' ? t.status === '已完成' : t.status !== '已完成')
    .sort((a, b) => (a.target_date || '9999-12-31').localeCompare(b.target_date || '9999-12-31'));

  el('task-list').innerHTML = list.length ? list.map((t) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(t.title)} ${t.mode && t.mode !== '一次性' ? `<span class="fam-badge fam-badge-accent">${escapeHtml(t.mode)}</span>` : ''}</div>
        <div class="fam-row-meta"><span class="fam-badge">${escapeHtml(t.category || '任务')}</span>${t.target_date ? `<span>${escapeHtml(t.target_date)}</span>` : ''}${t.note ? `<span>${escapeHtml(t.note)}</span>` : ''}</div>
      </div>
      <div class="fam-row-actions">
        <button class="fam-btn fam-btn-sm" data-toggle="${escapeHtml(t.id)}" type="button">${t.status === '已完成' ? '恢复待办' : '标记完成'}</button>
        <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(t.id)}" type="button">编辑</button>
      </div>
    </div>`).join('') : '<div class="fam-card fam-empty">暂无任务</div>';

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

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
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
    if (!silent) toast(err.message || '同步失败', true);
  }
}

async function saveTask(id, data, op = 'upsert') {
  const { store, member, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '保存中…');
  const ev = { entity: 'task', id, op, updated_at: new Date().toISOString(), updated_by: member, data };
  try {
    await store.upsertShardEvents(`tasks/events/tasks.${member}.jsonl`, [ev], `chore(tasks): ${op} ${id}`);
    if (op === 'delete') state.tasks = state.tasks.filter((x) => x.id !== id);
    else {
      const idx = state.tasks.findIndex((x) => x.id === id);
      const next = { ...data, id, updated_at: ev.updated_at, updated_by: member };
      if (idx >= 0) state.tasks[idx] = next; else state.tasks.push(next);
    }
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(op === 'delete' ? '已删除' : '已保存');
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err.message || '保存失败', true);
  }
}

async function toggleTask(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  const nextStatus = t.status === '已完成' ? '待办' : '已完成';
  await saveTask(id, { ...t, status: nextStatus, last_completed: nextStatus === '已完成' ? todayIso() : (t.last_completed || '') });
}

function openModal(row = null) {
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑任务' : '新增任务';
  el('f-title').value = row?.title || '';
  el('f-category').value = row?.category || '家庭事务';
  const modeVal = row?.mode || '一次性';
  const modes = DEFAULT_MODES.includes(modeVal) ? DEFAULT_MODES : [modeVal, ...DEFAULT_MODES];
  el('f-mode').innerHTML = modes.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
  el('f-mode').value = modeVal;
  el('f-date').value = row?.target_date || '';
  el('f-cycle').value = row?.repeat_cycle || '';
  el('f-status').value = row?.status || '待办';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('task-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'tasks', title: 'Tasks', parentOnly: true, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  document.querySelectorAll('#task-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });
  });
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('task-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该任务？')) return;
    await saveTask(state.editingId, {}, 'delete');
    closeDialog(el('task-dialog'));
  });
  el('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = state.editingId || uid('task');
    await saveTask(id, {
      title: el('f-title').value.trim(),
      category: el('f-category').value.trim(),
      mode: el('f-mode').value,
      target_date: el('f-date').value,
      repeat_cycle: el('f-cycle').value.trim(),
      status: el('f-status').value,
      note: el('f-note').value.trim(),
    });
    closeDialog(el('task-dialog'));
  });

  const [ct, cs, cv, ch] = await Promise.all([
    readCachedDomainEvents(state.ctx.store, 'tasks/events'),
    readCachedDomainEvents(state.ctx.store, 'storage/events'),
    readCachedDomainEvents(state.ctx.store, 'vault/events'),
    readCachedDomainEvents(state.ctx.store, 'health/events'),
  ]);
  if (ct.length || cs.length || cv.length || ch.length) {
    hydrateDomains(ct, cs, cv, ch);
    render();
  }
  await syncRemote(ct.length > 0 || cs.length > 0 || cv.length > 0 || ch.length > 0);
}

init();
