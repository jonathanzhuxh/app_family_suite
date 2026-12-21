import {
  bootstrapSuiteModule, createToastController, readCachedDomainEvents, replayEventsByEntity,
} from '/app_family_suite/shared/suite-bootstrap.js?v=1';
import { el, escapeHtml, nowTimeHm } from '/family/family-ui.js?v=1';
import { buildDecisionLights, buildDualCityTimeline, computeEducationMilestones } from './education-plan.js?v=1';
import { evaluateVaccinationMatrix } from './vaccine-schedule.js?v=1';

const toast = createToastController('toast');
const state = { ctx: null, tab: 'board', schools: [], eduMeta: [], medical: [], profiles: [] };

function render() {
  document.querySelectorAll('#orbit-tabs .fam-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  el('orbit-board')?.classList.toggle('hidden', state.tab === 'settings');
  el('orbit-settings')?.classList.toggle('hidden', state.tab !== 'settings');
  if (state.tab === 'settings') { state.ctx.renderSettings(el('orbit-settings')); return; }
  const profileMap = Object.fromEntries(state.profiles.map((p) => [p.key, p.value]));
  const eduMap = Object.fromEntries(state.eduMeta.map((e) => [e.id, e.value]));
  const birthday = profileMap.birthday || '2023-10-19';
  const milestones = computeEducationMilestones(birthday);
  const lights = buildDecisionLights(milestones, profileMap, eduMap);
  const timeline = buildDualCityTimeline(milestones);
  const vaxMatrix = evaluateVaccinationMatrix(state.medical, birthday);
  const vaxDone = vaxMatrix.filter((v) => v.status === 'done' || v.completed).length;

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">升学关键决策灯</div><div class="fam-kpi-value fam-text-accent">${lights.length}</div><div class="fam-kpi-sub">新加坡 / 上海双城路线</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">调研学校</div><div class="fam-kpi-value">${state.schools.length}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">标准疫苗完成度</div><div class="fam-kpi-value fam-text-success">${vaxDone} / ${vaxMatrix.length}</div><div class="fam-kpi-sub">只读同步自 Family Health</div></div>
  `;

  const lightsHtml = lights.length ? `<div class="fam-list fam-mb-sm">${lights.map((l) => {
    const cls = l.tone === 'danger' || l.status === 'urgent' ? 'fam-badge-danger' : (l.tone === 'warn' ? 'fam-badge-warn' : 'fam-badge-accent');
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(l.title || l.label)} <span class="fam-badge ${cls}">${escapeHtml(l.badge || l.value || '关注')}</span></div>
          ${l.detail || l.desc ? `<div class="fam-row-meta">${escapeHtml(l.detail || l.desc)}</div>` : ''}
        </div>
      </div>`;
  }).join('')}</div>` : '';

  const timelineHtml = timeline.length ? `<h3 class="fam-section-title">双城升学时间轴</h3><div class="fam-list fam-mb-sm">${timeline.map((t) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(t.year || t.stage || '')} · ${escapeHtml(t.title || t.sg || '')}</div>
        <div class="fam-row-meta">${t.sg ? `<span>新加坡：${escapeHtml(t.sg)}</span>` : ''}${t.sh ? `<span>上海：${escapeHtml(t.sh)}</span>` : ''}${t.note ? `<span>${escapeHtml(t.note)}</span>` : ''}</div>
      </div>
    </div>`).join('')}</div>` : '';

  const schoolsHtml = state.schools.length ? state.schools.map((s) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(s.name)} <span class="fam-badge fam-badge-accent">${escapeHtml(s.stage || s.city || '学校')}</span></div>
        <div class="fam-row-meta">
          ${s.city ? `<span>${escapeHtml(s.city)}</span>` : ''}
          ${s.school_type ? `<span>${escapeHtml(s.school_type)}</span>` : ''}
          ${s.area ? `<span>${escapeHtml(s.area)}</span>` : ''}
          ${s.status ? `<span class="fam-badge">${escapeHtml(s.status)}</span>` : ''}
          ${s.note ? `<span>${escapeHtml(s.note)}</span>` : ''}
        </div>
      </div>
    </div>`).join('') : '<div class="fam-card fam-empty">暂无学校调研记录</div>';

  el('school-list').innerHTML = lightsHtml + timelineHtml + '<h3 class="fam-section-title">目标学校清单</h3>' + schoolsHtml;

  el('vaccine-list').innerHTML = vaxMatrix.length ? vaxMatrix.map((v) => {
    const done = v.status === 'done' || v.completed;
    const due = v.status === 'due' || v.status === 'overdue';
    const cls = done ? 'fam-badge-success' : (due ? 'fam-badge-warn' : 'fam-badge');
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(v.name || v.title || v.id)} <span class="fam-badge ${cls}">${escapeHtml(done ? '已完成' : (due ? '临近/建议' : '待规划'))}</span></div>
          <div class="fam-row-meta">${v.ageLabel || v.recommendedAge ? `<span>建议：${escapeHtml(v.ageLabel || v.recommendedAge)}</span>` : ''}${v.note || v.summary ? `<span>${escapeHtml(v.note || v.summary)}</span>` : ''}</div>
        </div>
      </div>`;
  }).join('') : '<div class="fam-card fam-empty">暂无疫苗规划数据</div>';
}

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '同步中…');
  try {
    const [orbitEvs, healthEvs] = await Promise.all([
      store.loadDomainShards('orbit/events'),
      store.loadDomainShards('health/events'),
    ]);
    state.schools = replayEventsByEntity(orbitEvs, 'school');
    state.eduMeta = replayEventsByEntity(orbitEvs, 'education_meta');
    state.medical = replayEventsByEntity(healthEvs, 'medical');
    state.profiles = replayEventsByEntity(healthEvs, 'health_profile');
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('决策看板已刷新');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err.message || '同步失败', true);
  }
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'orbit', title: 'Orbit', parentOnly: true, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  document.querySelectorAll('#orbit-tabs .fam-tab').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); }));
  const [co, ch] = await Promise.all([
    readCachedDomainEvents(state.ctx.store, 'orbit/events'),
    readCachedDomainEvents(state.ctx.store, 'health/events'),
  ]);
  if (co.length || ch.length) {
    state.schools = replayEventsByEntity(co, 'school');
    state.eduMeta = replayEventsByEntity(co, 'education_meta');
    state.medical = replayEventsByEntity(ch, 'medical');
    state.profiles = replayEventsByEntity(ch, 'health_profile');
    render();
  }
  await syncRemote(co.length > 0);
}

init();
