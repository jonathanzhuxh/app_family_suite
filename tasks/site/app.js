import {
  bootstrapSuiteModule, createToastController, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=1';
import { closeDialog, daysUntil, el, escapeHtml, nowTimeHm, openDialog, todayIso } from '/family/family-ui.js?v=1';

const toast = createToastController('toast');
const state = { ctx: null, tasks: [], vaultItems: [], recurring: [], tab: 'todo', editingId: null };

function buildRadar() {
  const items = [];
  for (const t of state.tasks) {
    if (t.status === '已完成' || !t.target_date) continue;
    const d = daysUntil(t.target_date);
    if (d !== null && d <= 30) items.push({ source: '任务', title: t.title, date: t.target_date, days: d, href: null });
  }
  for (const v of state.vaultItems) {
    if (v.expiry_date) {
      const d = daysUntil(v.expiry_date);
      if (d !== null && d <= 180) items.push({ source: '证照到期', title: v.title, date: v.expiry_date, days: d, href: '/app_family_suite/vault/' });
    }
    if (v.annual_fee_date) {
      const d = daysUntil(v.annual_fee_date);
      if (d !== null && d <= 60) items.push({ source: '银行卡年费', title: v.title, date: v.annual_fee_date, days: d, href: '/app_family_suite/vault/' });
    }
  }
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth() + 1;
  for (const r of state.recurring) {
    if (r.enabled === 0 || !r.day_of_month) continue;
    const due = new Date(y, m - 1, Math.min(28, Number(r.day_of_month)));
    if (due < new Date(y, m - 1, now.getDate())) due.setMonth(due.getMonth() + 1);
    const iso = todayIso(due);
    const d = daysUntil(iso);
    if (d !== null && d <= 14) items.push({ source: '固定账单', title: `${r.name}（${r.currency || 'SGD'} ${r.amount}）`, date: iso, days: d, href: '/app_family_suite/finance/' });
  }
  return items.sort((a, b) => a.days - b.days);
}

function render() {
  const radar = buildRadar();
  el('radar-list').innerHTML = radar.length ? radar.map((it) => {
    const cls = it.days <= 7 ? 'fam-badge-danger' : (it.days <= 30 ? 'fam-badge-warn' : 'fam-badge-accent');
    const label = it.days < 0 ? `已逾期 ${-it.days} 天` : (it.days === 0 ? '今天' : `${it.days} 天后`);
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(it.title)} <span class="fam-badge ${cls}">${escapeHtml(label)}</span></div>
          <div class="fam-row-meta"><span class="fam-badge">${escapeHtml(it.source)}</span><span>${escapeHtml(it.date)}</span></div>
        </div>
        ${it.href ? `<a class="fam-btn fam-btn-sm" href="${escapeHtml(it.href)}">查看</a>` : ''}
      </div>`;
  }).join('') : '<div class="fam-card fam-empty">未来 30 天暂无临期提醒</div>';

  document.querySelectorAll('#task-tabs .fam-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  el('add-btn').classList.toggle('hidden', state.tab === 'settings');
  if (state.tab === 'settings') { state.ctx.renderSettings(el('task-list')); return; }
  const list = state.tasks.filter((t) => state.tab === 'done' ? t.status === '已完成' : t.status !== '已完成')
    .sort((a, b) => (a.target_date || '9999-12-31').localeCompare(b.target_date || '9999-12-31'));

  el('task-list').innerHTML = list.length ? list.map((t) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(t.title)} ${t.mode === '周期' ? '<span class="fam-badge fam-badge-accent">周期</span>' : ''}</div>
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

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '同步中…');
  try {
    const [taskEvs, vaultEvs, recRes] = await Promise.all([
      store.loadDomainShards('tasks/events'),
      store.loadDomainShards('vault/events'),
      store.readFile('finance/config/recurring.json'),
    ]);
    state.tasks = replayEventsByEntity(taskEvs, 'task');
    state.vaultItems = replayEventsByEntity(vaultEvs, 'vault_item');
    state.recurring = recRes ? (JSON.parse(recRes.text).items || []) : [];
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('任务与家庭雷达已同步');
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
  el('f-mode').value = row?.mode || '一次性';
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

  const [ct, cv] = await Promise.all([
    readCachedDomainEvents(state.ctx.store, 'tasks/events'),
    readCachedDomainEvents(state.ctx.store, 'vault/events'),
  ]);
  if (ct.length || cv.length) {
    state.tasks = replayEventsByEntity(ct, 'task');
    state.vaultItems = replayEventsByEntity(cv, 'vault_item');
    render();
  }
  await syncRemote(ct.length > 0);
}

init();
