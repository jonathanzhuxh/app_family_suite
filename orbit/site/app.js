import {
  bootstrapSuiteModule, createToastController, readCachedDomainEvents, replayEventsByEntity,
} from '/app_family_suite/shared/suite-bootstrap.js?v=1';
import { el, escapeHtml, nowTimeHm } from '/family/family-ui.js?v=1';

const toast = createToastController('toast');
const state = { ctx: null, schools: [], eduMeta: [], medical: [] };

function render() {
  const vaccineShots = state.medical.filter((m) => String(m.record_type || '').includes('疫苗'));
  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">调研学校</div><div class="fam-kpi-value">${state.schools.length}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">已记录疫苗针次</div><div class="fam-kpi-value">${vaccineShots.length}</div><div class="fam-kpi-sub">数据来源：Family Health</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">升学规划节点</div><div class="fam-kpi-value">${state.eduMeta.length}</div></div>
  `;

  el('school-list').innerHTML = state.schools.length ? state.schools.map((s) => `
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

  const recentVax = [...vaccineShots].sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  el('vaccine-list').innerHTML = recentVax.length ? recentVax.map((v) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(v.item)} <span class="fam-badge fam-badge-success">已接种</span></div>
        <div class="fam-row-meta"><span>${escapeHtml(v.record_date)}</span>${v.clinic ? `<span>${escapeHtml(v.clinic)}</span>` : ''}</div>
      </div>
    </div>`).join('') : '<div class="fam-card fam-empty">暂无疫苗接种记录</div>';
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
    route: 'orbit', title: 'Family', accentText: 'Orbit', parentOnly: true, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  const [co, ch] = await Promise.all([
    readCachedDomainEvents(state.ctx.store, 'orbit/events'),
    readCachedDomainEvents(state.ctx.store, 'health/events'),
  ]);
  if (co.length || ch.length) {
    state.schools = replayEventsByEntity(co, 'school');
    state.eduMeta = replayEventsByEntity(co, 'education_meta');
    state.medical = replayEventsByEntity(ch, 'medical');
    render();
  }
  await syncRemote(co.length > 0);
}

init();
