import {
  bootstrapSuiteModule, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=48';
import { applyEventToList, createDomainController } from '/shared/suite-domain.js?v=48';
import { HEALTH_RECORD_TYPE_LABELS, HEALTH_RECORD_TYPES, labelFor } from '/shared/family-enums.js?v=48';
import {
  closeDialog, createToastController, el, escapeHtml, openDialog, todayIso,
} from '/shared/family-ui.js?v=48';
import { ageInMonths, describePercentile, renderGrowthChartSvg } from './who-growth.js?v=48';
import { evaluateVaccinationMatrix, isVaccineRecord } from './vaccine-schedule.js?v=48';

const toast = createToastController('toast');
const ACTIVE_MEMBER = 'J';
const CLINIC_TYPES = HEALTH_RECORD_TYPES.filter((t) => t.value !== 'vaccine');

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
  search: '',
  allProfiles: [],
  measurements: [],
  medical: [],
  editing: null,
  initialSyncPending: false,
};

function sortByDateDesc(list) {
  return [...list].sort((a, b) => (
    (b.record_date || '').localeCompare(a.record_date || '')
    || (b.updated_at || '').localeCompare(a.updated_at || '')
    || String(b.id || '').localeCompare(String(a.id || ''))
  ));
}

function hydrate(events) {
  state.allProfiles = replayEventsByEntity(events, 'health_profile');
  state.measurements = replayEventsByEntity(events, 'measurement').filter((r) => (r.member || 'J') === ACTIVE_MEMBER);
  state.medical = replayEventsByEntity(events, 'medical').filter((r) => (r.member || 'J') === ACTIVE_MEMBER);
}

const applyLocal = (ev) => {
  const key = ev.entity === 'measurement' ? 'measurements' : 'medical';
  state[key] = applyEventToList(state[key], ev);
};

const measDomain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'health/events',
  shardPrefix: 'health',
  entity: 'measurement',
  label: '健康数据',
  toast,
  onSyncSuccess: (evs) => { state.initialSyncPending = false; hydrate(evs); render(); },
  onWriteSuccess: (ev) => { applyLocal(ev); render(); },
});

const medDomain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'health/events',
  shardPrefix: 'health',
  entity: 'medical',
  label: '健康数据',
  toast,
  onSyncSuccess: (evs) => { state.initialSyncPending = false; hydrate(evs); render(); },
  onWriteSuccess: (ev) => { applyLocal(ev); render(); },
});

function getBirthday() {
  for (const p of state.allProfiles) {
    if ((p.member || ACTIVE_MEMBER) === ACTIVE_MEMBER) {
      const k = p.key || String(p.id || '').split(':').pop();
      if (k === 'birthday' && p.value) return p.value;
    }
  }
  return '2023-10-19';
}

function formatMonthsBadge(months) {
  if (months == null) return '';
  const rounded = Math.round(months * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} 月龄`;
}

function renderMeasurementsTab(birthday) {
  const isWeight = state.chartMetric === 'weight';
  const chartTitle = isWeight ? 'WHO 男童体重生长曲线' : 'WHO 男童身高生长曲线';
  const svg = renderGrowthChartSvg({ metric: state.chartMetric, birthday, measurements: state.measurements });

  const chartPanel = `
    <section class="chart-panel">
      <div class="chart-head">
        <h2 class="fam-section-title">${chartTitle}</h2>
        <div class="chart-seg" role="group" aria-label="生长曲线指标切换">
          <button class="chart-seg-btn ${!isWeight ? 'active' : ''}" data-metric="height" type="button">身高曲线</button>
          <button class="chart-seg-btn ${isWeight ? 'active' : ''}" data-metric="weight" type="button">体重曲线</button>
        </div>
      </div>
      <p id="chart-readout" class="chart-readout">点击曲线圆点可查看具体测量值</p>
      <div class="chart-scroll-wrap">${svg}</div>
    </section>
  `;

  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const rows = sortByDateDesc(state.measurements).filter((r) => {
    if (!q) return true;
    const mLabel = formatMonthsBadge(ageInMonths(birthday, r.record_date));
    const hText = r.height_cm != null ? `身高 ${r.height_cm} cm` : '';
    const wText = r.weight_kg != null ? `体重 ${r.weight_kg} kg` : '';
    const hay = `${r.record_date || ''} ${hText} ${wText} ${mLabel} ${r.note || ''}`.toLowerCase();
    return hay.includes(q);
  });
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
              <span>身高 ${r.height_cm != null ? `${escapeHtml(r.height_cm)} cm` : '—'}</span>
              <span>体重 ${r.weight_kg != null ? `${escapeHtml(r.weight_kg)} kg` : '—'}</span>
              ${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}
            </div>
          </div>
          <div class="fam-row-actions">
            <button class="fam-btn fam-btn-sm" data-edit-m="${escapeHtml(r.id)}" type="button">编辑</button>
          </div>
        </div>`;
    }).join('')}</div>`
    : `<div class="fam-card fam-empty">${state.initialSyncPending && !state.measurements.length ? '正在同步数据…' : (q ? `未找到与「${escapeHtml(qRaw)}」匹配的记录` : '暂无身高体重记录')}</div>`;

  el('content').innerHTML = chartPanel + listHtml;

  el('content').querySelectorAll('[data-tip]').forEach((dot) => {
    const show = () => { if (el('chart-readout')) el('chart-readout').textContent = dot.getAttribute('data-tip') || ''; };
    dot.addEventListener('click', show);
    dot.addEventListener('focus', show);
  });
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
  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const filteredMatrix = q
    ? vaxMatrix.filter((v) => {
      const recText = (v.matchedRecords || [])
        .map((m) => `${m.title || ''} ${m.clinic || ''} ${m.note || ''} ${m.date || ''}`)
        .join(' ');
      const hay = `${v.name || ''} ${v.presetTitle || ''} ${v.progress || ''} ${v.nextHint || ''} ${v.sgRule || ''} ${v.shRule || ''} ${recText}`.toLowerCase();
      return hay.includes(q);
    })
    : vaxMatrix;

  const matrixBodyHtml = filteredMatrix.length
    ? `<div class="vax-grid">
        ${filteredMatrix.map((v) => {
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
      </div>`
    : `<div class="fam-card fam-empty">未找到与「${escapeHtml(qRaw)}」匹配的记录</div>`;

  const matrixHtml = `
    <section class="fam-section">
      <h2 class="fam-section-title">疫苗接种矩阵（新加坡 NCIS × 上海标准）</h2>
      ${matrixBodyHtml}
    </section>
  `;

  const sortedVax = sortByDateDesc(vaccineRecords).filter((r) => {
    if (!q) return true;
    const typeLbl = labelFor(HEALTH_RECORD_TYPE_LABELS, r.record_type, '疫苗接种');
    const hay = `${r.item || ''} ${r.clinic || ''} ${r.note || ''} ${r.record_date || ''} ${typeLbl}`.toLowerCase();
    return hay.includes(q);
  });
  const recordsHtml = `
    <section class="fam-section">
      <h2 class="fam-section-title">疫苗接种记录（共 ${sortedVax.length} 条）</h2>
      ${sortedVax.length ? `<div class="fam-list">${sortedVax.map((r) => `
        <div class="fam-row-card">
          <div class="fam-row-main">
            <div class="fam-row-title">${escapeHtml(r.item)} <span class="fam-badge fam-badge-accent">${escapeHtml(labelFor(HEALTH_RECORD_TYPE_LABELS, r.record_type, '疫苗接种'))}</span></div>
            <div class="fam-row-meta">
              <span>${escapeHtml(r.record_date)}</span>
              ${r.clinic ? `<span>${escapeHtml(r.clinic)}</span>` : ''}
              ${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}
            </div>
          </div>
          <div class="fam-row-actions">
            <button class="fam-btn fam-btn-sm" data-edit-vax="${escapeHtml(r.id)}" type="button">编辑</button>
          </div>
        </div>`).join('')}</div>` : `<div class="fam-card fam-empty">${state.initialSyncPending && !state.medical.length ? '正在同步数据…' : (q ? `未找到与「${escapeHtml(qRaw)}」匹配的记录` : '暂无疫苗接种记录')}</div>`}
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
  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const rows = sortByDateDesc(clinicRecords).filter((r) => {
    if (!q) return true;
    const typeLbl = labelFor(HEALTH_RECORD_TYPE_LABELS, r.record_type, '就医');
    const hay = `${r.item || ''} ${r.clinic || ''} ${r.note || ''} ${r.record_date || ''} ${typeLbl}`.toLowerCase();
    return hay.includes(q);
  });
  el('content').innerHTML = rows.length
    ? `<div class="fam-list">${rows.map((r) => `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(r.item)} <span class="fam-badge fam-badge-accent">${escapeHtml(labelFor(HEALTH_RECORD_TYPE_LABELS, r.record_type, '就医'))}</span></div>
          <div class="fam-row-meta">
            <span>${escapeHtml(r.record_date)}</span>
            ${r.clinic ? `<span>${escapeHtml(r.clinic)}</span>` : ''}
            ${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}
          </div>
        </div>
        <div class="fam-row-actions">
          <button class="fam-btn fam-btn-sm" data-edit-med="${escapeHtml(r.id)}" type="button">编辑</button>
        </div>
      </div>`).join('')}</div>`
    : `<div class="fam-card fam-empty">${state.initialSyncPending && !state.medical.length ? '正在同步数据…' : (q ? `未找到与「${escapeHtml(qRaw)}」匹配的记录` : '暂无就医记录')}</div>`;

  el('content').querySelectorAll('[data-edit-med]').forEach((b) => {
    b.addEventListener('click', () => openModal('clinic', state.medical.find((x) => x.id === b.dataset.editMed)));
  });
}

function render() {
  const birthday = getBirthday();
  const sortedM = sortByDateDesc(state.measurements);
  const latestH = sortedM.find((r) => r.height_cm != null && Number(r.height_cm) > 0) || null;
  const latestW = sortedM.find((r) => r.weight_kg != null && Number(r.weight_kg) > 0) || null;
  const hMonths = latestH ? ageInMonths(birthday, latestH.record_date) : null;
  const wMonths = latestW ? ageInMonths(birthday, latestW.record_date) : null;
  const hPct = latestH && hMonths != null ? describePercentile('height', hMonths, Number(latestH.height_cm)) : '';
  const wPct = latestW && wMonths != null ? describePercentile('weight', wMonths, Number(latestW.weight_kg)) : '';

  const vaccineRecords = state.medical.filter(isVaccineRecord);
  const clinicRecords = state.medical.filter((r) => !isVaccineRecord(r));
  const vaxMatrix = evaluateVaccinationMatrix(vaccineRecords, birthday);
  const vaxDone = vaxMatrix.filter((v) => v.status === 'done').length;

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">最新身高</div><div class="fam-kpi-value">${latestH ? `${escapeHtml(latestH.height_cm)} cm` : '—'}</div><div class="fam-kpi-sub">${escapeHtml(hPct || latestH?.record_date || '')}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">最新体重</div><div class="fam-kpi-value">${latestW ? `${escapeHtml(latestW.weight_kg)} kg` : '—'}</div><div class="fam-kpi-sub">${escapeHtml(wPct || latestW?.record_date || '')}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">疫苗进度</div><div class="fam-kpi-value fam-text-accent">${vaxDone} / ${vaxMatrix.length} 项达标</div><div class="fam-kpi-sub">已接种 ${vaccineRecords.length} 剂 · 就医 ${clinicRecords.length} 次</div></div>
  `;

  document.querySelectorAll('#health-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.tab === state.tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) {
      b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });

  if (state.tab === 'measurements') renderMeasurementsTab(birthday);
  else if (state.tab === 'vaccines') renderVaccinesTab(vaxMatrix, vaccineRecords);
  else renderMedicalTab(clinicRecords);
}

function openModal(mode, row = null, opts = {}) {
  state.editing = { mode, id: row?.id || null };
  el('del-btn').classList.toggle('hidden', !row);

  if (mode === 'measurement') {
    el('dlg-title').textContent = row ? '编辑身高体重' : '新增身高体重';
    el('form-fields').innerHTML = `
      <div class="fam-field"><label for="f-date">日期</label><input id="f-date" class="fam-input" type="date" value="${escapeHtml(row?.record_date || todayIso())}" required></div>
      <div class="fam-field"><label for="f-h">身高 (cm)</label><input id="f-h" class="fam-input" type="number" step="0.1" min="20" max="220" value="${escapeHtml(row?.height_cm ?? '')}"></div>
      <div class="fam-field"><label for="f-w">体重 (kg)</label><input id="f-w" class="fam-input" type="number" step="0.01" min="0.5" max="150" value="${escapeHtml(row?.weight_kg ?? '')}"></div>
      <div class="fam-field fam-field-full"><label for="f-note">备注</label><input id="f-note" class="fam-input" value="${escapeHtml(row?.note || '')}"></div>
    `;
  } else if (mode === 'vaccine') {
    el('dlg-title').textContent = row ? '编辑疫苗接种记录' : '新增疫苗接种记录';
    const preset = row?.item || opts.presetTitle || '';
    el('form-fields').innerHTML = `
      <div class="fam-field"><label for="f-date">接种日期</label><input id="f-date" class="fam-input" type="date" value="${escapeHtml(row?.record_date || todayIso())}" required></div>
      <div class="fam-field"><label for="f-clinic">接种机构 / 诊所</label><input id="f-clinic" class="fam-input" value="${escapeHtml(row?.clinic || '')}"></div>
      <div class="fam-field fam-field-full"><label for="f-item">疫苗名称与剂次</label><input id="f-item" class="fam-input" value="${escapeHtml(preset)}" placeholder="例如：麻腮风疫苗 (MMR) 第2针" required></div>
      <div class="fam-field fam-field-full"><label for="f-note">厂商批号 / 备注</label><input id="f-note" class="fam-input" value="${escapeHtml(row?.note || '')}"></div>
    `;
  } else {
    el('dlg-title').textContent = row ? '编辑就医记录' : '新增就医记录';
    el('form-fields').innerHTML = `
      <div class="fam-field"><label for="f-date">日期</label><input id="f-date" class="fam-input" type="date" value="${escapeHtml(row?.record_date || todayIso())}" required></div>
      <div class="fam-field"><label for="f-type">类型</label><select id="f-type" class="fam-select">${CLINIC_TYPES.map((t) => `<option value="${t.value}" ${(row?.record_type || 'visit') === t.value ? 'selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}</select></div>
      <div class="fam-field fam-field-full"><label for="f-item">项目 / 症状</label><input id="f-item" class="fam-input" value="${escapeHtml(row?.item || '')}" required></div>
      <div class="fam-field"><label for="f-clinic">诊所 / 医院</label><input id="f-clinic" class="fam-input" value="${escapeHtml(row?.clinic || '')}"></div>
      <div class="fam-field"><label for="f-note">用药 / 备注</label><input id="f-note" class="fam-input" value="${escapeHtml(row?.note || '')}"></div>
    `;
  }

  openDialog(el('health-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'health',
    title: 'Health',
    parentOnly: true,
    onSync: () => measDomain.syncRemote(false),
    search: {
      placeholder: '搜索项目、诊所、备注或日期…',
      ariaLabel: '搜索健康记录',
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

  el('healthSubnav').hidden = false;
  el('add-btn').hidden = false;
  document.querySelectorAll('#health-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });
  });
  el('add-btn').addEventListener('click', () => {
    if (state.tab === 'measurements') openModal('measurement');
    else if (state.tab === 'vaccines') openModal('vaccine');
    else openModal('clinic');
  });
  el('cancel-btn').addEventListener('click', () => closeDialog(el('health-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editing?.id || !confirm('确认删除该记录？')) return;
    const ctrl = state.editing.mode === 'measurement' ? measDomain : medDomain;
    const ok = await ctrl.saveEvent(state.editing.id, {}, { op: 'delete', busyTarget: el('health-form') });
    if (ok) closeDialog(el('health-dialog'));
  });
  el('health-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { mode, id } = state.editing;
    let ok = false;
    if (mode === 'measurement') {
      const hRaw = el('f-h').value.trim();
      const wRaw = el('f-w').value.trim();
      const h = hRaw !== '' ? Number(hRaw) : null;
      const w = wRaw !== '' ? Number(wRaw) : null;
      if (h === null && w === null) { toast('身高和体重至少填写一项', true); return; }
      if ((h !== null && (!Number.isFinite(h) || h <= 0)) || (w !== null && (!Number.isFinite(w) || w <= 0))) {
        toast('请输入有效的正数身高/体重', true);
        return;
      }
      ok = await measDomain.saveEvent(id || uid('m'), {
        member: ACTIVE_MEMBER,
        record_date: el('f-date').value,
        height_cm: h,
        weight_kg: w,
        note: el('f-note').value.trim(),
      }, { busyTarget: el('health-form') });
    } else {
      const item = el('f-item').value.trim();
      if (!item) { toast('请填写名称或症状', true); return; }
      const recordType = mode === 'vaccine' ? 'vaccine' : el('f-type').value;
      ok = await medDomain.saveEvent(id || uid('med'), {
        member: ACTIVE_MEMBER,
        record_date: el('f-date').value,
        record_type: recordType,
        item,
        clinic: el('f-clinic').value.trim(),
        note: el('f-note').value.trim(),
      }, { busyTarget: el('health-form') });
    }
    if (ok) closeDialog(el('health-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'health/events');
  hydrate(cached);
  state.initialSyncPending = cached.length === 0;
  render();
  try {
    await measDomain.syncRemote(cached.length > 0);
  } finally {
    if (state.initialSyncPending) {
      state.initialSyncPending = false;
      render();
    }
  }
}

init();
