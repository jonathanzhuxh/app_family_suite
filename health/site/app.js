import {
  bootstrapSuiteModule, createToastController, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=1';
import { closeDialog, el, escapeHtml, nowTimeHm, openDialog, todayIso } from '/family/family-ui.js?v=1';

const toast = createToastController('toast');
const ACTIVE_MEMBER = 'J'; // UI intentionally shows Jerry only for now; schema preserves `member` field.
const state = {
  ctx: null,
  tab: 'measurements',
  profiles: [],
  measurements: [],
  medical: [],
  editing: null,
};

function render() {
  const latestM = [...state.measurements].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''))[0];
  const vaccines = state.medical.filter((r) => String(r.record_type || '').includes('疫苗')).length;
  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">最新身高</div><div class="fam-kpi-value">${latestM?.height_cm ? `${escapeHtml(latestM.height_cm)} cm` : '—'}</div><div class="fam-kpi-sub">${escapeHtml(latestM?.record_date || '')}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">最新体重</div><div class="fam-kpi-value">${latestM?.weight_kg ? `${escapeHtml(latestM.weight_kg)} kg` : '—'}</div><div class="fam-kpi-sub">${escapeHtml(latestM?.record_date || '')}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">疫苗记录</div><div class="fam-kpi-value">${vaccines}</div><div class="fam-kpi-sub">共 ${state.medical.length} 条医疗记录</div></div>
  `;

  document.querySelectorAll('#health-tabs .fam-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  el('add-btn').classList.toggle('hidden', state.tab === 'profile');

  if (state.tab === 'measurements') {
    const rows = [...state.measurements].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
    el('content').innerHTML = rows.length ? `<div class="fam-list">${rows.map((r) => `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(r.record_date)} · 身高 ${escapeHtml(r.height_cm ?? '—')} cm / 体重 ${escapeHtml(r.weight_kg ?? '—')} kg</div>
          ${r.note ? `<div class="fam-row-meta">${escapeHtml(r.note)}</div>` : ''}
        </div>
        <button class="fam-btn fam-btn-sm" data-edit-m="${escapeHtml(r.id)}" type="button">编辑</button>
      </div>`).join('')}</div>` : '<div class="fam-card fam-empty">暂无身高体重记录</div>';
    el('content').querySelectorAll('[data-edit-m]').forEach((b) => {
      b.addEventListener('click', () => openModal('measurement', state.measurements.find((x) => x.id === b.dataset.editM)));
    });
  } else if (state.tab === 'medical') {
    const rows = [...state.medical].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
    el('content').innerHTML = rows.length ? `<div class="fam-list">${rows.map((r) => `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(r.item)} <span class="fam-badge fam-badge-accent">${escapeHtml(r.record_type || '记录')}</span></div>
          <div class="fam-row-meta"><span>${escapeHtml(r.record_date)}</span>${r.clinic ? `<span>${escapeHtml(r.clinic)}</span>` : ''}${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}</div>
        </div>
        <button class="fam-btn fam-btn-sm" data-edit-med="${escapeHtml(r.id)}" type="button">编辑</button>
      </div>`).join('')}</div>` : '<div class="fam-card fam-empty">暂无就医或疫苗记录</div>';
    el('content').querySelectorAll('[data-edit-med]').forEach((b) => {
      b.addEventListener('click', () => openModal('medical', state.medical.find((x) => x.id === b.dataset.editMed)));
    });
  } else {
    const LABELS = { name: '姓名', nickname: '小名', birthday: '生日', blood_type: '血型', allergy: '过敏史', medication_alert: '用药提醒', primary_clinic: '常用诊所', dental_clinic: '牙科诊所' };
    const rows = state.profiles.filter((p) => LABELS[p.key]);
    el('content').innerHTML = `<div class="fam-list">${rows.map((p) => `
      <div class="fam-row-card"><div class="fam-row-main"><div class="fam-row-title">${escapeHtml(LABELS[p.key] || p.key)}</div><div class="fam-row-meta">${escapeHtml(p.value || '—')}</div></div></div>`).join('')}</div>`;
  }
}

function hydrate(events) {
  state.profiles = replayEventsByEntity(events, 'health_profile').filter((r) => (r.member || 'J') === ACTIVE_MEMBER);
  state.measurements = replayEventsByEntity(events, 'measurement').filter((r) => (r.member || 'J') === ACTIVE_MEMBER);
  state.medical = replayEventsByEntity(events, 'medical').filter((r) => (r.member || 'J') === ACTIVE_MEMBER);
}

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '同步中…');
  try {
    const events = await store.loadDomainShards('health/events');
    hydrate(events);
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('健康数据已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err.message || '同步失败', true);
  }
}

function openModal(entity, row = null) {
  state.editing = { entity, id: row?.id || null };
  el('dlg-title').textContent = row ? '编辑记录' : (entity === 'measurement' ? '新增身高体重' : '新增就医/疫苗记录');
  el('del-btn').classList.toggle('hidden', !row);
  if (entity === 'measurement') {
    el('form-fields').innerHTML = `
      <div class="fam-field"><label>日期</label><input id="f-date" class="fam-input" type="date" value="${escapeHtml(row?.record_date || todayIso())}" required></div>
      <div class="fam-field"><label>身高 (cm)</label><input id="f-h" class="fam-input" type="number" step="0.1" value="${escapeHtml(row?.height_cm ?? '')}"></div>
      <div class="fam-field"><label>体重 (kg)</label><input id="f-w" class="fam-input" type="number" step="0.01" value="${escapeHtml(row?.weight_kg ?? '')}"></div>
      <div class="fam-field" style="grid-column:1/-1;"><label>备注</label><input id="f-note" class="fam-input" value="${escapeHtml(row?.note || '')}"></div>
    `;
  } else {
    el('form-fields').innerHTML = `
      <div class="fam-field"><label>日期</label><input id="f-date" class="fam-input" type="date" value="${escapeHtml(row?.record_date || todayIso())}" required></div>
      <div class="fam-field"><label>类型</label><select id="f-type" class="fam-select">${['疫苗', '就医', '体检', '牙科', '用药'].map((t) => `<option ${row?.record_type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      <div class="fam-field" style="grid-column:1/-1;"><label>项目名称</label><input id="f-item" class="fam-input" value="${escapeHtml(row?.item || '')}" required></div>
      <div class="fam-field"><label>诊所/医院</label><input id="f-clinic" class="fam-input" value="${escapeHtml(row?.clinic || '')}"></div>
      <div class="fam-field"><label>备注</label><input id="f-note" class="fam-input" value="${escapeHtml(row?.note || '')}"></div>
    `;
  }
  openDialog(el('health-dialog'));
}

async function saveEvent(entity, id, data, op = 'upsert') {
  const { store, member, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '保存中…');
  const ev = { entity, id, op, updated_at: new Date().toISOString(), updated_by: member, data: { ...data, member: ACTIVE_MEMBER } };
  try {
    await store.upsertShardEvents(`health/events/health.${member}.jsonl`, [ev], `chore(health): ${op} ${entity}/${id}`);
    const arrKey = entity === 'measurement' ? 'measurements' : 'medical';
    if (op === 'delete') state[arrKey] = state[arrKey].filter((x) => x.id !== id);
    else {
      const idx = state[arrKey].findIndex((x) => x.id === id);
      const next = { ...ev.data, id, updated_at: ev.updated_at, updated_by: member };
      if (idx >= 0) state[arrKey][idx] = next; else state[arrKey].push(next);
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
    route: 'health', title: 'Family', accentText: 'Health', parentOnly: true, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  document.querySelectorAll('#health-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });
  });
  el('add-btn').addEventListener('click', () => openModal(state.tab === 'measurements' ? 'measurement' : 'medical'));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('health-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editing?.id || !confirm('确认删除该记录？')) return;
    await saveEvent(state.editing.entity, state.editing.id, {}, 'delete');
    closeDialog(el('health-dialog'));
  });
  el('health-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { entity, id } = state.editing;
    const rid = id || uid(entity === 'measurement' ? 'm' : 'med');
    const data = entity === 'measurement'
      ? { record_date: el('f-date').value, height_cm: el('f-h').value ? Number(el('f-h').value) : null, weight_kg: el('f-w').value ? Number(el('f-w').value) : null, note: el('f-note').value.trim() }
      : { record_date: el('f-date').value, record_type: el('f-type').value, item: el('f-item').value.trim(), clinic: el('f-clinic').value.trim(), note: el('f-note').value.trim() };
    await saveEvent(entity, rid, data);
    closeDialog(el('health-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'health/events');
  if (cached.length) { hydrate(cached); render(); }
  await syncRemote(cached.length > 0);
}

init();
