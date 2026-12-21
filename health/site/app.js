import {
  bootstrapSuiteModule, createToastController, displayMemberName,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=2';
import { closeDialog, el, escapeHtml, nowTimeHm, openDialog, todayIso } from '/family/family-ui.js?v=3';
import { ageInMonths, describePercentile, renderGrowthChartSvg } from './who-growth.js?v=2';
import { evaluateVaccinationMatrix, isVaccineRecord } from './vaccine-schedule.js?v=2';

const toast = createToastController('toast');
const ACTIVE_MEMBER = 'J';
const PROFILE_MEMBER_ORDER = ['J', 'Z', 'S'];
const PROFILE_KEYS = ['name', 'nickname', 'birthday', 'blood_type', 'allergy', 'medication_alert'];
const CLINIC_TYPES = ['就诊用药', '牙科', '体检', '其他'];

const VAX_STATUS_META = Object.freeze({
  done: { cls: 'fam-badge-success', text: '已完成' },
  'action-sg': { cls: 'fam-badge-danger', text: '新加坡待补' },
  'action-sh': { cls: 'fam-badge-warn', text: '上海待补' },
  upcoming: { cls: 'fam-badge', text: '后续加强' },
});

const state = {
  ctx: null,
  tab: 'measurements',
  chartMetric: 'height',
  allProfiles: [],
  measurements: [],
  medical: [],
  editing: null,
};

function getMemberProfileMap(memberCode) {
  const map = {};
  for (const p of state.allProfiles) {
    if ((p.member || 'J') === memberCode) {
      const k = p.key || String(p.id || '').split(':').pop();
      if (k) map[k] = p.value ?? '';
    }
  }
  return map;
}

function getBirthday() {
  return getMemberProfileMap(ACTIVE_MEMBER).birthday || '2023-10-19';
}

function formatAgeLabel(birthdayIso) {
  if (!birthdayIso || !/^\d{4}-\d{2}-\d{2}$/.test(birthdayIso)) return '';
  const b = new Date(`${birthdayIso}T00:00:00`);
  const now = new Date();
  if (Number.isNaN(b.getTime()) || b > now) return '';
  let years = now.getFullYear() - b.getFullYear();
  let months = now.getMonth() - b.getMonth();
  if (now.getDate() < b.getDate()) months -= 1;
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years >= 6) return `${years} 岁`;
  if (years > 0) return months > 0 ? `${years} 岁 ${months} 个月` : `${years} 岁`;
  const totalM = ageInMonths(birthdayIso, todayIso(now));
  return totalM != null ? `${Math.round(totalM)} 个月` : '';
}

function formatMonthsBadge(months) {
  if (months == null) return '';
  const rounded = Math.round(months * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} 月龄`;
}

function renderMeasurementsTab(birthday) {
  const isWeight = state.chartMetric === 'weight';
  const chartTitle = isWeight ? 'WHO 男童体重生长曲线' : 'WHO 男童身高生长曲线';
  const svg = renderGrowthChartSvg({
    metric: state.chartMetric,
    birthday,
    measurements: state.measurements,
  });

  const chartPanel = `
    <section class="chart-panel">
      <div class="chart-head">
        <h2 class="fam-section-title">${chartTitle}</h2>
        <div class="chart-seg" role="group" aria-label="生长曲线指标切换">
          <button class="chart-seg-btn ${!isWeight ? 'active' : ''}" data-metric="height" type="button">身高曲线</button>
          <button class="chart-seg-btn ${isWeight ? 'active' : ''}" data-metric="weight" type="button">体重曲线</button>
        </div>
      </div>
      <div class="chart-scroll-wrap">${svg}</div>
    </section>
  `;

  const rows = [...state.measurements].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const listHtml = rows.length
    ? `<div class="fam-list">${rows.map((r) => {
        const mLabel = formatMonthsBadge(ageInMonths(birthday, r.record_date));
        return `
          <div class="fam-row-card">
            <div class="fam-row-main">
              <div class="fam-row-title">
                <span>${escapeHtml(r.record_date)}</span>
                ${mLabel ? `<span class="fam-badge fam-badge-accent">${escapeHtml(mLabel)}</span>` : ''}
              </div>
              <div class="fam-row-meta">
                <span>身高 ${escapeHtml(r.height_cm ?? '—')} cm</span>
                <span>体重 ${escapeHtml(r.weight_kg ?? '—')} kg</span>
                ${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}
              </div>
            </div>
            <button class="fam-btn fam-btn-sm" data-edit-m="${escapeHtml(r.id)}" type="button">编辑</button>
          </div>`;
      }).join('')}</div>`
    : '<div class="fam-card fam-empty">暂无身高体重记录</div>';

  el('content').innerHTML = chartPanel + listHtml;

  el('content').querySelectorAll('[data-metric]').forEach((b) => {
    b.addEventListener('click', () => {
      if (state.chartMetric !== b.dataset.metric) {
        state.chartMetric = b.dataset.metric;
        render();
      }
    });
  });
  el('content').querySelectorAll('[data-edit-m]').forEach((b) => {
    b.addEventListener('click', () => openModal('measurement', state.measurements.find((x) => x.id === b.dataset.editM)));
  });
}

function renderVaccinesTab(vaxMatrix, vaccineRecords) {
  const matrixHtml = `
    <section class="fam-section">
      <h2 class="fam-section-title">疫苗接种矩阵（新加坡 NCIS × 上海标准）</h2>
      <div class="vax-grid">
        ${vaxMatrix.map((v) => {
          const badge = VAX_STATUS_META[v.status] || VAX_STATUS_META.upcoming;
          const datesHtml = v.matchedRecords?.length
            ? `<div class="vax-dates">${v.matchedRecords.map((m) => `<span class="vax-date-chip" title="${escapeHtml(`${m.title}${m.clinic ? ` · ${m.clinic}` : ''}`)}">${escapeHtml(m.date || '未知日期')}</span>`).join('')}</div>`
            : '';
          return `
            <article class="vax-card">
              <div class="vax-card-head">
                <div>
                  <div class="vax-card-title">
                    <span>${escapeHtml(v.name)}</span>
                    <span class="fam-badge ${badge.cls}">${escapeHtml(badge.text)}</span>
                  </div>
                  <div class="vax-progress">${escapeHtml(v.progress || '')}</div>
                </div>
                <button class="fam-btn fam-btn-sm" data-add-vax="${escapeHtml(v.presetTitle || v.name)}" type="button">+ 记一针</button>
              </div>
              <div class="vax-hint">${escapeHtml(v.nextHint || '')}</div>
              <div class="vax-rules">
                <div><span class="vax-rule-label">新加坡：</span>${escapeHtml(v.sgRule || '')}</div>
                <div><span class="vax-rule-label">上海：</span>${escapeHtml(v.shRule || '')}</div>
              </div>
              ${datesHtml}
            </article>`;
        }).join('')}
      </div>
    </section>
  `;

  const sortedVax = [...vaccineRecords].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const recordsHtml = `
    <section class="fam-section">
      <h2 class="fam-section-title">疫苗接种记录（共 ${sortedVax.length} 条）</h2>
      ${sortedVax.length ? `<div class="fam-list">${sortedVax.map((r) => `
        <div class="fam-row-card">
          <div class="fam-row-main">
            <div class="fam-row-title">${escapeHtml(r.item)} <span class="fam-badge fam-badge-accent">${escapeHtml(r.record_type || '疫苗接种')}</span></div>
            <div class="fam-row-meta">
              <span>${escapeHtml(r.record_date)}</span>
              ${r.clinic ? `<span>${escapeHtml(r.clinic)}</span>` : ''}
              ${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}
            </div>
          </div>
          <button class="fam-btn fam-btn-sm" data-edit-vax="${escapeHtml(r.id)}" type="button">编辑</button>
        </div>`).join('')}</div>` : '<div class="fam-card fam-empty">暂无疫苗接种记录</div>'}
    </section>
  `;

  el('content').innerHTML = matrixHtml + recordsHtml;
  el('content').querySelectorAll('[data-add-vax]').forEach((b) => {
    b.addEventListener('click', () => openModal('vaccine', null, { presetTitle: b.dataset.addVax }));
  });
  el('content').querySelectorAll('[data-edit-vax]').forEach((b) => {
    b.addEventListener('click', () => openModal('vaccine', state.medical.find((x) => x.id === b.dataset.editVax)));
  });
}

function renderMedicalTab(clinicRecords) {
  const rows = [...clinicRecords].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  el('content').innerHTML = rows.length
    ? `<div class="fam-list">${rows.map((r) => `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(r.item)} <span class="fam-badge fam-badge-accent">${escapeHtml(r.record_type || '就诊用药')}</span></div>
          <div class="fam-row-meta">
            <span>${escapeHtml(r.record_date)}</span>
            ${r.clinic ? `<span>${escapeHtml(r.clinic)}</span>` : ''}
            ${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}
          </div>
        </div>
        <button class="fam-btn fam-btn-sm" data-edit-med="${escapeHtml(r.id)}" type="button">编辑</button>
      </div>`).join('')}</div>`
    : '<div class="fam-card fam-empty">暂无就医记录</div>';

  el('content').querySelectorAll('[data-edit-med]').forEach((b) => {
    b.addEventListener('click', () => openModal('clinic', state.medical.find((x) => x.id === b.dataset.editMed)));
  });
}

function renderProfileTab() {
  const cards = PROFILE_MEMBER_ORDER.map((code) => {
    const p = getMemberProfileMap(code);
    const display = displayMemberName(code, state.ctx.contents);
    const fullName = [p.name, p.nickname ? `（${p.nickname}）` : ''].join('');
    const ageLabel = formatAgeLabel(p.birthday);
    const birthdayVal = p.birthday
      ? `${p.birthday}${ageLabel ? `（${ageLabel}）` : ''}`
      : '';

    return `
      <article class="profile-card">
        <div class="profile-card-head">
          <div>
            <div class="profile-name">${escapeHtml(display)}</div>
            ${fullName ? `<div class="profile-sub">${escapeHtml(fullName)}</div>` : ''}
          </div>
          <button class="fam-btn fam-btn-sm" data-edit-profile="${escapeHtml(code)}" type="button">编辑</button>
        </div>
        <div class="profile-kv-grid">
          <div class="profile-kv-item">
            <span class="profile-kv-label">出生日期</span>
            <span class="profile-kv-val${birthdayVal ? '' : ' is-empty'}">${escapeHtml(birthdayVal || '未填写')}</span>
          </div>
          <div class="profile-kv-item">
            <span class="profile-kv-label">血型</span>
            <span class="profile-kv-val${p.blood_type ? '' : ' is-empty'}">${escapeHtml(p.blood_type || '未填写')}</span>
          </div>
          <div class="profile-kv-item">
            <span class="profile-kv-label">过敏史</span>
            <span class="profile-kv-val${p.allergy ? '' : ' is-empty'}">${escapeHtml(p.allergy || '未填写')}</span>
          </div>
          <div class="profile-kv-item">
            <span class="profile-kv-label">用药提醒</span>
            ${p.medication_alert
              ? `<div class="profile-alert">${escapeHtml(p.medication_alert)}</div>`
              : '<span class="profile-kv-val is-empty">无特别提醒</span>'}
          </div>
        </div>
      </article>`;
  }).join('');

  el('content').innerHTML = `<div class="profile-grid">${cards}</div>`;
  el('content').querySelectorAll('[data-edit-profile]').forEach((b) => {
    b.addEventListener('click', () => openModal('profile', { memberCode: b.dataset.editProfile }));
  });
}

function render() {
  const birthday = getBirthday();
  const latestM = [...state.measurements].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''))[0];
  const latestMonths = latestM ? ageInMonths(birthday, latestM.record_date) : null;
  const hPct = latestM?.height_cm && latestMonths != null ? describePercentile('height', latestMonths, Number(latestM.height_cm)) : '';
  const wPct = latestM?.weight_kg && latestMonths != null ? describePercentile('weight', latestMonths, Number(latestM.weight_kg)) : '';

  const vaccineRecords = state.medical.filter(isVaccineRecord);
  const clinicRecords = state.medical.filter((r) => !isVaccineRecord(r));
  const vaxMatrix = evaluateVaccinationMatrix(vaccineRecords, birthday);
  const vaxDone = vaxMatrix.filter((v) => v.status === 'done').length;

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">最新身高</div><div class="fam-kpi-value">${latestM?.height_cm ? `${escapeHtml(latestM.height_cm)} cm` : '—'}</div><div class="fam-kpi-sub">${escapeHtml(hPct || latestM?.record_date || '')}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">最新体重</div><div class="fam-kpi-value">${latestM?.weight_kg ? `${escapeHtml(latestM.weight_kg)} kg` : '—'}</div><div class="fam-kpi-sub">${escapeHtml(wPct || latestM?.record_date || '')}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">疫苗进度</div><div class="fam-kpi-value fam-text-accent">${vaxDone} / ${vaxMatrix.length} 项达标</div><div class="fam-kpi-sub">已接种 ${vaccineRecords.length} 剂 · 就医 ${clinicRecords.length} 次</div></div>
  `;

  document.querySelectorAll('#health-tabs .fam-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  el('add-btn').classList.toggle('hidden', state.tab === 'profile');

  if (state.tab === 'measurements') {
    renderMeasurementsTab(birthday);
  } else if (state.tab === 'vaccines') {
    renderVaccinesTab(vaxMatrix, vaccineRecords);
  } else if (state.tab === 'medical') {
    renderMedicalTab(clinicRecords);
  } else {
    renderProfileTab();
  }
}

function hydrate(events) {
  state.allProfiles = replayEventsByEntity(events, 'health_profile');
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

function openModal(mode, row = null, opts = {}) {
  state.editing = { mode, id: row?.id || null, memberCode: row?.memberCode || null };

  if (mode === 'measurement') {
    el('dlg-title').textContent = row ? '编辑身高体重' : '新增身高体重';
    el('del-btn').classList.toggle('hidden', !row);
    el('form-fields').innerHTML = `
      <div class="fam-field"><label>日期</label><input id="f-date" class="fam-input" type="date" value="${escapeHtml(row?.record_date || todayIso())}" required></div>
      <div class="fam-field"><label>身高 (cm)</label><input id="f-h" class="fam-input" type="number" step="0.1" value="${escapeHtml(row?.height_cm ?? '')}"></div>
      <div class="fam-field"><label>体重 (kg)</label><input id="f-w" class="fam-input" type="number" step="0.01" value="${escapeHtml(row?.weight_kg ?? '')}"></div>
      <div class="fam-field fam-field-full"><label>备注</label><input id="f-note" class="fam-input" value="${escapeHtml(row?.note || '')}"></div>
    `;
  } else if (mode === 'vaccine') {
    el('dlg-title').textContent = row ? '编辑疫苗接种记录' : '新增疫苗接种记录';
    el('del-btn').classList.toggle('hidden', !row);
    const preset = row?.item || opts.presetTitle || '';
    el('form-fields').innerHTML = `
      <div class="fam-field"><label>接种日期</label><input id="f-date" class="fam-input" type="date" value="${escapeHtml(row?.record_date || todayIso())}" required></div>
      <div class="fam-field"><label>接种机构 / 诊所</label><input id="f-clinic" class="fam-input" value="${escapeHtml(row?.clinic || '')}"></div>
      <div class="fam-field fam-field-full"><label>疫苗名称与剂次</label><input id="f-item" class="fam-input" value="${escapeHtml(preset)}" placeholder="例如：麻腮风疫苗 (MMR) 第2针" required></div>
      <div class="fam-field fam-field-full"><label>厂商批号 / 备注</label><input id="f-note" class="fam-input" value="${escapeHtml(row?.note || '')}"></div>
    `;
  } else if (mode === 'clinic') {
    el('dlg-title').textContent = row ? '编辑就医记录' : '新增就医记录';
    el('del-btn').classList.toggle('hidden', !row);
    const types = row?.record_type && !CLINIC_TYPES.includes(row.record_type)
      ? [row.record_type, ...CLINIC_TYPES]
      : CLINIC_TYPES;
    el('form-fields').innerHTML = `
      <div class="fam-field"><label>日期</label><input id="f-date" class="fam-input" type="date" value="${escapeHtml(row?.record_date || todayIso())}" required></div>
      <div class="fam-field"><label>类型</label><select id="f-type" class="fam-select">${types.map((t) => `<option ${row?.record_type === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}</select></div>
      <div class="fam-field fam-field-full"><label>项目 / 症状</label><input id="f-item" class="fam-input" value="${escapeHtml(row?.item || '')}" required></div>
      <div class="fam-field"><label>诊所 / 医院</label><input id="f-clinic" class="fam-input" value="${escapeHtml(row?.clinic || '')}"></div>
      <div class="fam-field"><label>用药 / 备注</label><input id="f-note" class="fam-input" value="${escapeHtml(row?.note || '')}"></div>
    `;
  } else if (mode === 'profile') {
    const memberCode = row.memberCode;
    const display = displayMemberName(memberCode, state.ctx.contents);
    const p = getMemberProfileMap(memberCode);
    el('dlg-title').textContent = `编辑健康档案 · ${display}`;
    el('del-btn').classList.add('hidden');
    el('form-fields').innerHTML = `
      <div class="fam-field"><label>姓名</label><input id="f-p-name" class="fam-input" value="${escapeHtml(p.name || '')}"></div>
      <div class="fam-field"><label>小名 / 昵称</label><input id="f-p-nickname" class="fam-input" value="${escapeHtml(p.nickname || '')}"></div>
      <div class="fam-field"><label>出生日期</label><input id="f-p-birthday" class="fam-input" type="date" value="${escapeHtml(p.birthday || '')}"></div>
      <div class="fam-field"><label>血型</label><input id="f-p-blood" class="fam-input" value="${escapeHtml(p.blood_type || '')}" placeholder="例如：O 型"></div>
      <div class="fam-field fam-field-full"><label>过敏史</label><input id="f-p-allergy" class="fam-input" value="${escapeHtml(p.allergy || '')}" placeholder="如无已知过敏可填：无明显已知过敏"></div>
      <div class="fam-field fam-field-full"><label>用药提醒</label><textarea id="f-p-alert" class="fam-textarea" placeholder="需特别避开或注意的药物">${escapeHtml(p.medication_alert || '')}</textarea></div>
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

async function saveProfileBatch(memberCode, values) {
  const { store, member, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '保存中…');
  const now = new Date().toISOString();
  const events = PROFILE_KEYS.map((key) => ({
    entity: 'health_profile',
    id: `${memberCode}:${key}`,
    op: 'upsert',
    updated_at: now,
    updated_by: member,
    data: {
      member: memberCode,
      key,
      value: String(values[key] ?? ''),
    },
  }));
  try {
    await store.upsertShardEvents(`health/events/health.${member}.jsonl`, events, `chore(health): update profile ${memberCode}`);
    for (const ev of events) {
      const idx = state.allProfiles.findIndex((x) => x.id === ev.id);
      const next = { ...ev.data, id: ev.id, entity: 'health_profile', updated_at: now, updated_by: member };
      if (idx >= 0) state.allProfiles[idx] = next;
      else state.allProfiles.push(next);
    }
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast('健康档案已保存');
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err.message || '保存失败', true);
  }
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'health', title: 'Health', parentOnly: true, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  document.querySelectorAll('#health-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });
  });
  el('add-btn').addEventListener('click', () => {
    if (state.tab === 'measurements') openModal('measurement');
    else if (state.tab === 'vaccines') openModal('vaccine');
    else if (state.tab === 'medical') openModal('clinic');
  });
  el('cancel-btn').addEventListener('click', () => closeDialog(el('health-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editing?.id || state.editing.mode === 'profile' || !confirm('确认删除该记录？')) return;
    const entity = state.editing.mode === 'measurement' ? 'measurement' : 'medical';
    await saveEvent(entity, state.editing.id, {}, 'delete');
    closeDialog(el('health-dialog'));
  });
  el('health-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { mode, id, memberCode } = state.editing;
    if (mode === 'profile') {
      await saveProfileBatch(memberCode, {
        name: el('f-p-name').value.trim(),
        nickname: el('f-p-nickname').value.trim(),
        birthday: el('f-p-birthday').value,
        blood_type: el('f-p-blood').value.trim(),
        allergy: el('f-p-allergy').value.trim(),
        medication_alert: el('f-p-alert').value.trim(),
      });
    } else if (mode === 'measurement') {
      const rid = id || uid('m');
      await saveEvent('measurement', rid, {
        record_date: el('f-date').value,
        height_cm: el('f-h').value ? Number(el('f-h').value) : null,
        weight_kg: el('f-w').value ? Number(el('f-w').value) : null,
        note: el('f-note').value.trim(),
      });
    } else if (mode === 'vaccine') {
      const rid = id || uid('med');
      await saveEvent('medical', rid, {
        record_date: el('f-date').value,
        record_type: '疫苗接种',
        item: el('f-item').value.trim(),
        clinic: el('f-clinic').value.trim(),
        note: el('f-note').value.trim(),
      });
    } else {
      const rid = id || uid('med');
      await saveEvent('medical', rid, {
        record_date: el('f-date').value,
        record_type: el('f-type').value,
        item: el('f-item').value.trim(),
        clinic: el('f-clinic').value.trim(),
        note: el('f-note').value.trim(),
      });
    }
    closeDialog(el('health-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'health/events');
  if (cached.length) { hydrate(cached); render(); }
  await syncRemote(cached.length > 0);
}

init();
