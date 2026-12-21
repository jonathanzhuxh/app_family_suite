import {
  bootstrapSuiteModule, createToastController, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=10';
import { setFormBusy } from '/shared/suite-domain.js?v=10';
import { closeDialog, daysUntil, el, escapeHtml, nowTimeHm, openDialog } from '/shared/family-ui.js?v=10';
import {
  ORBIT_CITIES,
  ORBIT_CITY_LABELS,
  ORBIT_SCHOOL_STATUSES,
  ORBIT_SCHOOL_STATUS_BADGE,
  ORBIT_SCHOOL_STATUS_LABELS,
  ORBIT_SCHOOL_TYPES,
  ORBIT_SCHOOL_TYPE_LABELS,
  labelFor,
} from '/shared/family-enums.js?v=10';
import { buildDecisionLights, buildDualCityTimeline, computeEducationMilestones } from './education-plan.js?v=10';

const toast = createToastController('toast');
const META_FIELDS = [
  { key: 'sg_identity_status', label: '新加坡身份现状' },
  { key: 'sg_p1_strategy', label: '留新路径策略' },
  { key: 'sg_school_budget', label: '学费底线' },
  { key: 'sh_hukou_status', label: '上海户口与房产' },
  { key: 'sh_district_school', label: '上海对口保底小学' },
  { key: 'sh_lease_expiry', label: '上海租约到期日' },
];

const state = {
  ctx: null,
  schools: [],
  eduMeta: [],
  profiles: [],
  cityFilter: 'all',
  editingSchoolId: null,
  busy: false,
};

function getEduMap() {
  return Object.fromEntries(state.eduMeta.map((e) => [e.id, e.value ?? '']));
}

function getBirthday() {
  const jBirth = state.profiles.find((p) => (p.member || 'J') === 'J' && (p.key === 'birthday' || p.id === 'J:birthday'));
  return jBirth?.value || '2023-10-19';
}

function populateSelectOptions(selectEl, items) {
  selectEl.innerHTML = items
    .map((item) => `<option value="${escapeHtml(item.value)}">${escapeHtml(item.label)}</option>`)
    .join('');
}

function leaseCountdownBadge(dateStr) {
  const d = daysUntil(dateStr);
  if (d === null) return '';
  if (d < 0) return `<span class="fam-badge fam-badge-danger">已到期 ${-d} 天</span>`;
  if (d === 0) return '<span class="fam-badge fam-badge-danger">今日到期</span>';
  if (d <= 90) return `<span class="fam-badge fam-badge-danger">剩 ${d} 天</span>`;
  if (d <= 180) return `<span class="fam-badge fam-badge-warn">剩 ${d} 天</span>`;
  return `<span class="fam-badge fam-badge-accent">剩 ${d} 天</span>`;
}

function renderMetaGrid(eduMap) {
  el('plan-meta-grid').innerHTML = META_FIELDS.map(({ key, label }) => {
    const val = eduMap[key] || '';
    const extraBadge = key === 'sh_lease_expiry' && val ? leaseCountdownBadge(val) : '';
    return `
      <article class="orbit-meta-card">
        <div class="orbit-meta-label">
          <span>${escapeHtml(label)}</span>
          ${extraBadge}
        </div>
        <div class="orbit-meta-val">${escapeHtml(val || '待补充')}</div>
      </article>`;
  }).join('');
}

function renderDecisionLights(lights) {
  const levelMap = { green: 'is-green', amber: 'is-amber', red: 'is-red' };
  const badgeMap = { green: 'fam-badge-success', amber: 'fam-badge-warn', red: 'fam-badge-danger' };

  el('decision-lights').innerHTML = lights.map((l) => `
    <article class="light-card ${levelMap[l.level] || ''}">
      <div class="light-head">
        <span class="fam-badge ${badgeMap[l.level] || 'fam-badge-accent'}">${escapeHtml(l.badge)}</span>
        <h3 class="light-title">${escapeHtml(l.title)}</h3>
      </div>
      <div class="light-cols">
        <div>
          <div class="light-block-title">触发条件</div>
          <ul class="light-list">${(l.conditions || []).map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>
        </div>
        <div>
          <div class="light-block-title">应对行动</div>
          <ul class="light-list">${(l.actions || []).map((a) => `<li>${escapeHtml(a)}</li>`).join('')}</ul>
        </div>
      </div>
    </article>
  `).join('');
}

function renderTimeline(timeline) {
  el('dual-timeline').innerHTML = timeline.map((t) => `
    <article class="timeline-card${t.isCurrent ? ' is-current' : ''}">
      <div class="timeline-head">
        <span class="timeline-year">${escapeHtml(t.yearLabel)}</span>
        ${t.isCurrent ? '<span class="fam-badge fam-badge-accent">当前年份</span>' : ''}
      </div>
      <div class="timeline-cols">
        <div class="timeline-city-box">
          <div class="timeline-city-tag">新加坡节点</div>
          <div class="timeline-stage">${escapeHtml(t.sgStage)}</div>
          <div class="timeline-detail">${escapeHtml(t.sgDetail)}</div>
        </div>
        <div class="timeline-city-box">
          <div class="timeline-city-tag">上海回沪窗口</div>
          <div class="timeline-stage">${escapeHtml(t.shStage)}</div>
          <div class="timeline-detail">${escapeHtml(t.shDetail)}</div>
        </div>
      </div>
      ${t.decisionNote ? `<div class="timeline-note">决策提示：${escapeHtml(t.decisionNote)}</div>` : ''}
    </article>
  `).join('');
}

function renderSchools() {
  const filtered = state.cityFilter === 'all'
    ? state.schools
    : state.schools.filter((s) => s.city === state.cityFilter);
  const sorted = [...filtered].sort((a, b) => (
    labelFor(ORBIT_CITY_LABELS, a.city).localeCompare(labelFor(ORBIT_CITY_LABELS, b.city), 'zh-Hans-CN')
    || (a.name || '').localeCompare(b.name || '', 'zh-Hans-CN')
    || (a.id || '').localeCompare(b.id || '')
  ));

  el('school-list').innerHTML = sorted.length
    ? sorted.map((s) => {
      const cityLabel = labelFor(ORBIT_CITY_LABELS, s.city);
      const typeLabel = labelFor(ORBIT_SCHOOL_TYPE_LABELS, s.school_type);
      const statusLabel = labelFor(ORBIT_SCHOOL_STATUS_LABELS, s.status);
      const statusBadge = ORBIT_SCHOOL_STATUS_BADGE[s.status] || '';
      return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">
            <span>${escapeHtml(s.name)}</span>
            ${cityLabel ? `<span class="fam-badge fam-badge-accent">${escapeHtml(cityLabel)}</span>` : ''}
            ${s.stage ? `<span class="fam-badge">${escapeHtml(s.stage)}</span>` : ''}
            ${statusLabel ? `<span class="fam-badge ${escapeHtml(statusBadge)}">${escapeHtml(statusLabel)}</span>` : ''}
          </div>
          <div class="fam-row-meta">
            ${typeLabel ? `<span>${escapeHtml(typeLabel)}</span>` : ''}
            ${s.area ? `<span>${escapeHtml(s.area)}</span>` : ''}
            ${s.note ? `<span>${escapeHtml(s.note)}</span>` : ''}
          </div>
        </div>
        <div class="fam-row-actions">
          <button class="fam-btn fam-btn-sm" data-edit-school="${escapeHtml(s.id)}" type="button">编辑</button>
        </div>
      </div>`;
    }).join('')
    : '<div class="fam-card fam-empty">当前筛选条件下暂无备选学校记录</div>';

  el('school-list').querySelectorAll('[data-edit-school]').forEach((b) => {
    b.addEventListener('click', () => openSchoolModal(state.schools.find((x) => x.id === b.dataset.editSchool)));
  });
}

function render() {
  const eduMap = getEduMap();
  const birthday = getBirthday();
  const milestones = computeEducationMilestones(birthday);
  const metaCtx = {
    sgIdentityStatus: eduMap.sg_identity_status,
    sgP1Strategy: eduMap.sg_p1_strategy,
    sgSchoolBudget: eduMap.sg_school_budget,
    shHukouStatus: eduMap.sh_hukou_status,
    shDistrictSchool: eduMap.sh_district_school,
    shLeaseExpiry: eduMap.sh_lease_expiry,
  };
  const lights = buildDecisionLights(milestones, metaCtx);
  const timeline = buildDualCityTimeline(milestones, metaCtx);

  renderMetaGrid(eduMap);
  renderDecisionLights(lights);
  renderTimeline(timeline);
  renderSchools();
}

function openMetaModal() {
  const eduMap = getEduMap();
  el('m-sg-identity').value = eduMap.sg_identity_status || '';
  el('m-sg-strategy').value = eduMap.sg_p1_strategy || '';
  el('m-sg-budget').value = eduMap.sg_school_budget || '';
  el('m-sh-hukou').value = eduMap.sh_hukou_status || '';
  el('m-sh-school').value = eduMap.sh_district_school || '';
  el('m-sh-lease').value = eduMap.sh_lease_expiry || '';
  openDialog(el('meta-dialog'));
}

function openSchoolModal(row = null) {
  state.editingSchoolId = row?.id || null;
  el('school-dlg-title').textContent = row ? '编辑备选学校' : '新增备选学校';
  el('s-city').value = ORBIT_CITY_LABELS[row?.city] ? row.city : 'sg';
  el('s-type').value = ORBIT_SCHOOL_TYPE_LABELS[row?.school_type] ? row.school_type : 'public';
  el('s-name').value = row?.name || '';
  el('s-stage').value = row?.stage || '';
  el('s-area').value = row?.area || '';
  el('s-status').value = ORBIT_SCHOOL_STATUS_LABELS[row?.status] ? row.status : 'researching';
  el('s-note').value = row?.note || '';
  el('school-del-btn').classList.toggle('hidden', !row);
  openDialog(el('school-dialog'));
}

async function saveMetaBatch(values) {
  if (state.busy) return false;
  const { store, member, setSyncStatus, hasToken } = state.ctx;
  if (!hasToken) {
    toast('尚未配置同步令牌，无法保存更改，请前往「数据同步」设置', true);
    return false;
  }
  const currentMap = getEduMap();
  const changed = META_FIELDS.filter(({ key }) => String(values[key] ?? '') !== String(currentMap[key] ?? ''));
  if (!changed.length) {
    toast('未检测到变更');
    return true;
  }
  state.busy = true;
  setFormBusy(el('meta-form'), true);
  setSyncStatus('syncing', '保存中…');
  const now = new Date().toISOString();
  const events = changed.map(({ key }) => ({
    entity: 'education_meta',
    id: key,
    op: 'upsert',
    updated_at: now,
    updated_by: member,
    data: { value: String(values[key] ?? '') },
  }));
  try {
    await store.upsertShardEvents(`orbit/events/orbit.${member}.jsonl`, events, 'chore(orbit): update dual-city meta');
    for (const ev of events) {
      const idx = state.eduMeta.findIndex((x) => x.id === ev.id);
      const next = { id: ev.id, entity: 'education_meta', value: ev.data.value, updated_at: now, updated_by: member };
      if (idx >= 0) state.eduMeta[idx] = next;
      else state.eduMeta.push(next);
    }
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast('核心现状已保存');
    return true;
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err?.message || '保存失败，请重试', true);
    return false;
  } finally {
    state.busy = false;
    setFormBusy(el('meta-form'), false);
  }
}

async function saveSchool(id, data, op = 'upsert') {
  if (state.busy) return false;
  const { store, member, setSyncStatus, hasToken } = state.ctx;
  if (!hasToken) {
    toast('尚未配置同步令牌，无法保存更改，请前往「数据同步」设置', true);
    return false;
  }
  state.busy = true;
  setFormBusy(el('school-form'), true);
  setSyncStatus('syncing', '保存中…');
  const ev = { entity: 'school', id, op, updated_at: new Date().toISOString(), updated_by: member, data };
  try {
    await store.upsertShardEvents(`orbit/events/orbit.${member}.jsonl`, [ev], `chore(orbit): ${op} school/${id}`);
    if (op === 'delete') state.schools = state.schools.filter((x) => x.id !== id);
    else {
      const idx = state.schools.findIndex((x) => x.id === id);
      const next = { ...data, id, entity: 'school', updated_at: ev.updated_at, updated_by: member };
      if (idx >= 0) state.schools[idx] = next;
      else state.schools.push(next);
    }
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(op === 'delete' ? '已删除学校' : '学校已保存');
    return true;
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err?.message || '保存失败，请重试', true);
    return false;
  } finally {
    state.busy = false;
    setFormBusy(el('school-form'), false);
  }
}

async function syncRemote(silent = false) {
  const { store, setSyncStatus, hasToken } = state.ctx;
  if (!hasToken) {
    setSyncStatus('idle', '未连接同步令牌');
    if (!silent) toast('尚未配置同步令牌，请前往系统管理「数据同步」配置', true);
    return;
  }
  setSyncStatus('syncing', '同步中…');
  try {
    const [orbitEvs, healthEvs] = await Promise.all([
      store.loadDomainShards('orbit/events'),
      store.loadDomainShards('health/events').catch(() => []),
    ]);
    state.schools = replayEventsByEntity(orbitEvs, 'school');
    state.eduMeta = replayEventsByEntity(orbitEvs, 'education_meta');
    if (healthEvs.length) {
      state.profiles = replayEventsByEntity(healthEvs, 'health_profile');
    }
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('双城预案已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err?.message || '同步失败，请稍后重试', true);
  }
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'orbit', title: 'Orbit', parentOnly: true, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  el('add-btn').hidden = false;
  populateSelectOptions(el('s-city'), ORBIT_CITIES);
  populateSelectOptions(el('s-type'), ORBIT_SCHOOL_TYPES);
  populateSelectOptions(el('s-status'), ORBIT_SCHOOL_STATUSES);

  el('city-filters').querySelectorAll('[data-city]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cityFilter = btn.dataset.city;
      el('city-filters').querySelectorAll('[data-city]').forEach((b) => {
        const active = b.dataset.city === state.cityFilter;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      renderSchools();
    });
  });

  el('edit-meta-btn').addEventListener('click', openMetaModal);
  el('meta-cancel-btn').addEventListener('click', () => closeDialog(el('meta-dialog')));
  el('meta-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ok = await saveMetaBatch({
      sg_identity_status: el('m-sg-identity').value.trim(),
      sg_p1_strategy: el('m-sg-strategy').value.trim(),
      sg_school_budget: el('m-sg-budget').value.trim(),
      sh_hukou_status: el('m-sh-hukou').value.trim(),
      sh_district_school: el('m-sh-school').value.trim(),
      sh_lease_expiry: el('m-sh-lease').value,
    });
    if (ok) closeDialog(el('meta-dialog'));
  });

  el('add-btn').addEventListener('click', () => openSchoolModal(null));
  el('school-cancel-btn').addEventListener('click', () => closeDialog(el('school-dialog')));
  el('school-del-btn').addEventListener('click', async () => {
    if (!state.editingSchoolId || !confirm('确认删除该学校记录？')) return;
    const ok = await saveSchool(state.editingSchoolId, {}, 'delete');
    if (ok) closeDialog(el('school-dialog'));
  });
  el('school-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = el('s-name').value.trim();
    if (!name) {
      toast('请填写学校名称', true);
      return;
    }
    const id = state.editingSchoolId || uid('sch');
    const ok = await saveSchool(id, {
      city: el('s-city').value,
      name,
      school_type: el('s-type').value,
      stage: el('s-stage').value.trim(),
      area: el('s-area').value.trim(),
      status: el('s-status').value,
      note: el('s-note').value.trim(),
    });
    if (ok) closeDialog(el('school-dialog'));
  });

  const [co, ch] = await Promise.all([
    readCachedDomainEvents(state.ctx.store, 'orbit/events'),
    readCachedDomainEvents(state.ctx.store, 'health/events'),
  ]);
  state.schools = replayEventsByEntity(co, 'school');
  state.eduMeta = replayEventsByEntity(co, 'education_meta');
  state.profiles = replayEventsByEntity(ch, 'health_profile');
  render();
  await syncRemote(co.length > 0);
}

init();
