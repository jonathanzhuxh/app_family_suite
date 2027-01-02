import { bootstrapSuiteModule, displayMemberName, readCachedDomainEvents, replayEventsByEntity } from '/frame/suite-bootstrap.js?v=70';
import { applyEventToList, createDomainController } from '/frame/suite-domain.js?v=70';
import { HEALTH_RECORD_TYPE_LABELS, VAULT_CATEGORY_LABELS, labelFor } from '/frame/family-enums.js?v=70';
import { createToastController, el, emptyStateHtml, escapeHtml, nowTimeHm, todayIso } from '/frame/family-ui.js?v=70';
import {
  buildAgendaGroups, cleanIsoDate, collectEventsByDate, countEventsInDays,
  countEventsInPrefix, filterEventsMapBySearch, formatDayRel, KIND_LABELS,
} from './events.js?v=70';
import {
  buildMonthCells, buildWeekDays, parseIsoLocal, renderAgendaView,
  renderCalendarGrid, renderWeekView, renderYearView, shiftIsoDays, shiftMonth,
} from './grid.js?v=70';
import { createDatesController, DATES_PATH } from './dates-dialog.js?v=70';

const toast = createToastController('toast');
const NOW = new Date();
const CHILD_HIDDEN_DOMAINS = ['modules/tasks/events', 'modules/vault/events', 'modules/health/events'];

const state = {
  ctx: null,
  tab: 'month',
  view: 'month', // 'week' | 'month' | 'year' | 'agenda'
  year: NOW.getFullYear(),
  month: NOW.getMonth(),
  selectedDate: todayIso(),
  search: '',
  dates: [],
  journals: [],
  tasks: [],
  vaults: [],
  medical: [],
  layers: { dates: true, journal: true, tasks: true, vault: false, health: false },
};

const datesCtrl = createDatesController({
  getCtx: () => state.ctx,
  getDates: () => state.dates,
  setDates: (items) => { state.dates = items; },
  getSearch: () => state.search,
  onRender: () => render(),
  toast,
});

const taskToggleDomain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'modules/tasks/events',
  shardPrefix: 'tasks',
  entity: 'task',
  label: '任务',
  toast,
  onSyncSuccess: () => {},
  onWriteSuccess: (ev) => { state.tasks = applyEventToList(state.tasks, ev); render(); },
});

function parseDatesJson(text) {
  try {
    const parsed = JSON.parse(text || '{}');
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch { return []; }
}

function hydrateFromCacheResults(datesFile, journalEvs, taskEvs = [], vaultEvs = [], healthEvs = []) {
  if (datesFile) state.dates = parseDatesJson(datesFile.text);
  state.journals = replayEventsByEntity(journalEvs, 'journal');
  const allowExtra = !state.ctx?.isChild;
  state.tasks = allowExtra ? replayEventsByEntity(taskEvs, 'task') : [];
  state.vaults = allowExtra ? replayEventsByEntity(vaultEvs, 'vault_item') : [];
  state.medical = allowExtra ? replayEventsByEntity(healthEvs, 'medical') : [];
}

async function loadCachedAll() {
  const { store, isChild } = state.ctx;
  const reqs = [store.readCachedFile(DATES_PATH), readCachedDomainEvents(store, 'modules/journal/events')];
  if (!isChild) reqs.push(...CHILD_HIDDEN_DOMAINS.map((p) => readCachedDomainEvents(store, p)));
  hydrateFromCacheResults(...await Promise.all(reqs));
}

async function syncAll(silent = false) {
  const { store, setSyncStatus, hasToken, isChild } = state.ctx;
  if (!hasToken) {
    setSyncStatus('idle', '未连接同步令牌');
    if (!silent) toast('尚未配置同步令牌，请前往「数据同步」配置', true);
    return;
  }
  setSyncStatus('syncing', '同步中…');
  try {
    const reqs = [store.readFile(DATES_PATH).catch(() => null), store.loadDomainShards('modules/journal/events')];
    if (!isChild) reqs.push(...CHILD_HIDDEN_DOMAINS.map((p) => store.loadDomainShards(p)));
    hydrateFromCacheResults(...await Promise.all(reqs));
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('家庭日历已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err?.message || '同步失败', true);
  }
}

function renderLayerChips() {
  const root = el('cal-layers');
  if (!root || !state.ctx) return;
  const defs = [
    { key: 'dates', label: '重要日子', tone: 'birthday' },
    { key: 'journal', label: 'Journal 里程碑', tone: 'journal' },
    ...(state.ctx.isChild ? [] : [
      { key: 'tasks', label: 'Tasks 待办', tone: 'task' },
      { key: 'vault', label: 'Vault 证件到期', tone: 'vault' },
      { key: 'health', label: 'Health 医疗疫苗', tone: 'health' },
    ]),
  ];
  root.innerHTML = defs.map((d) => {
    const active = Boolean(state.layers[d.key]);
    return `<button class="cal-layer-chip${active ? ' is-active' : ''}" data-layer="${d.key}" type="button" aria-pressed="${String(active)}"><span class="cal-dot tone-${d.tone}" aria-hidden="true"></span><span>${escapeHtml(d.label)}</span></button>`;
  }).join('');
  root.querySelectorAll('[data-layer]').forEach((btn) => {
    btn.addEventListener('click', () => { state.layers[btn.dataset.layer] = !state.layers[btn.dataset.layer]; render(); });
  });
}

function setSelectedDate(iso) {
  const d = parseIsoLocal(iso);
  state.selectedDate = iso;
  state.year = d.getFullYear();
  state.month = d.getMonth();
}

function jumpToDateInMonth(iso) {
  const clean = cleanIsoDate(iso);
  if (!clean) return;
  setSelectedDate(clean);
  state.view = 'month';
  render();
}

async function toggleTaskById(taskId) {
  const t = state.tasks.find((x) => x.id === taskId);
  if (!t || state.ctx.isChild) return;
  const nextStatus = t.status === 'done' ? 'todo' : 'done';
  await taskToggleDomain.saveEvent(t.id, {
    ...t, doc_path: t.doc_path || '', status: nextStatus, completed_date: nextStatus === 'done' ? todayIso() : '',
  });
}

const detailCard = (tone, head, title, body = '', footer = '') => `
  <article class="cal-ev-card tone-${escapeHtml(tone)}">
    <div class="cal-ev-head">${head}</div>
    <h4 class="cal-ev-title">${escapeHtml(title)}</h4>
    ${body}${footer}
  </article>`;

function renderDetailItem(ev) {
  const { layer, item } = ev;
  const contents = state.ctx.contents;
  if (layer === 'dates') {
    const head = `<span class="fam-badge fam-badge-accent">${escapeHtml(KIND_LABELS[item.kind] || '重要日子')}</span><span class="fam-badge">${escapeHtml(displayMemberName(item.member || 'family', contents))}</span>${ev.milestone ? `<span class="fam-badge fam-badge-success">${escapeHtml(ev.milestone)}</span>` : ''}`;
    return detailCard(ev.tone, head, item.title, item.note ? `<p class="cal-ev-note">${escapeHtml(item.note)}</p>` : '');
  }
  if (layer === 'journal') {
    const head = `<span class="fam-badge fam-badge-success">Journal</span><span class="fam-badge">${escapeHtml(displayMemberName(item.created_by || item.updated_by || 'Jonathan', contents))}</span>`;
    return detailCard('journal', head, item.title, item.content ? `<p class="cal-journal-preview">${escapeHtml(item.content)}</p>` : '', '<div class="cal-ev-links"><a class="cal-ev-link" href="/modules/journal/">前往 Journal →</a></div>');
  }
  if (layer === 'tasks') {
    const isDone = item.status === 'done';
    const badgeCls = isDone ? 'fam-badge-success' : (ev.tone === 'task-overdue' ? 'fam-badge-danger' : 'fam-badge-accent');
    const badgeText = isDone ? '已完成' : (ev.tone === 'task-overdue' ? '已逾期' : '待办任务');
    const actions = `<div class="cal-ev-actions"><button class="fam-btn fam-btn-sm" data-toggle-task="${escapeHtml(item.id)}" type="button">${isDone ? '恢复待办' : '标记完成'}</button><a class="cal-ev-link" href="/modules/tasks/">前往 Tasks →</a></div>`;
    return detailCard(ev.tone, `<span class="fam-badge ${badgeCls}">${badgeText}</span>`, item.title, item.note ? `<p class="cal-ev-note">${escapeHtml(item.note)}</p>` : '', actions);
  }
  if (layer === 'vault') {
    const head = `<span class="fam-badge">Vault · ${escapeHtml(labelFor(VAULT_CATEGORY_LABELS, item.category))}</span><span class="fam-badge">${escapeHtml(displayMemberName(item.member || 'family', contents))}</span>`;
    return detailCard('vault', head, `${item.title} 到期`, item.note ? `<p class="cal-ev-note">${escapeHtml(item.note)}</p>` : '', '<div class="cal-ev-links"><a class="cal-ev-link" href="/modules/vault/">前往 Vault →</a></div>');
  }
  const head = `<span class="fam-badge fam-badge-danger">Health · ${escapeHtml(labelFor(HEALTH_RECORD_TYPE_LABELS, item.record_type, '医疗'))}</span>${item.clinic ? `<span class="fam-badge">${escapeHtml(item.clinic)}</span>` : ''}`;
  return detailCard('health', head, item.item, item.note ? `<p class="cal-ev-note">${escapeHtml(item.note)}</p>` : '', '<div class="cal-ev-links"><a class="cal-ev-link" href="/modules/health/">前往 Health →</a></div>');
}

function renderDetailPanel(eventsByDate) {
  const card = el('cal-detail-card');
  if (!card) return;
  const iso = state.selectedDate || todayIso();
  const [y, m, d] = iso.split('-').map(Number);
  const rel = formatDayRel(iso);
  const list = eventsByDate.get(iso) || [];
  const qRaw = state.search.trim();
  const emptyText = emptyStateHtml(state.search, '这一天还没有安排，可以顺手写一篇日记或规划任务。');

  card.innerHTML = `
    <div class="cal-detail-head">
      <div>
        <h3 class="cal-detail-title">${y}年${m}月${d}日</h3>
        <p class="cal-detail-sub">${rel ? `${escapeHtml(rel)} · ` : ''}${list.length ? `共 ${list.length} 条记录` : (qRaw ? '无匹配记录' : '暂无日程或记录')}</p>
      </div>
    </div>
    <div class="cal-detail-list">
      ${list.length ? list.map(renderDetailItem).join('') : `<div class="cal-detail-empty">${emptyText}</div>`}
    </div>
    <div class="cal-detail-quick">
      <a class="fam-btn fam-btn-sm" href="/modules/journal/?new=1&date=${encodeURIComponent(iso)}">写当日 Journal</a>
      ${state.ctx.isChild ? '' : `
        <a class="fam-btn fam-btn-sm" href="/modules/tasks/?new=1&date=${encodeURIComponent(iso)}">新建当日任务</a>
        <button class="fam-btn fam-btn-sm" id="quick-add-date-btn" type="button">添加重要日子</button>
      `}
    </div>`;

  card.querySelector('#quick-add-date-btn')?.addEventListener('click', () => {
    datesCtrl.openDateModal(null, iso.slice(5, 10), Number(iso.slice(0, 4)));
  });
  card.querySelectorAll('[data-toggle-task]').forEach((btn) => {
    btn.addEventListener('click', () => toggleTaskById(btn.dataset.toggleTask));
  });
}

function collectFiltered(rangeOpts) {
  return filterEventsMapBySearch(collectEventsByDate({
    ...rangeOpts,
    layers: state.layers,
    dates: state.dates,
    journals: state.journals,
    tasks: state.tasks,
    vaults: state.vaults,
    medical: state.medical,
    isChild: state.ctx.isChild,
  }), state.search, state.ctx.contents);
}

function render() {
  const isDates = !state.ctx.isChild && state.tab === 'dates';
  document.querySelectorAll('#cal-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.tab === state.tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  });
  el('cal-month-view')?.classList.toggle('hidden', isDates);
  el('cal-dates-view')?.classList.toggle('hidden', !isDates);

  if (isDates) { datesCtrl.renderDatesManager(); return; }

  document.querySelectorAll('#cal-view-switch [data-cal-view]').forEach((b) => {
    const active = b.dataset.calView === state.view;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });

  renderLayerChips();

  const workbench = el('cal-workbench');
  const gridCard = el('cal-grid-card');
  const detailCard = el('cal-detail-card');
  const showDetail = state.view === 'month';
  workbench?.classList.toggle('is-single', !showDetail);
  detailCard?.classList.toggle('hidden', !showDetail);

  const qRaw = state.search.trim();

  if (state.view === 'week') {
    const weekDays = buildWeekDays(state.selectedDate);
    const eventsByDate = collectFiltered({ cells: weekDays });
    const searchEmptyMsg = qRaw && countEventsInDays(eventsByDate, weekDays) === 0 ? emptyStateHtml(state.search) : '';
    renderWeekView(gridCard, {
      anchorDate: state.selectedDate,
      eventsByDate,
      searchEmptyMsg,
      onPrevWeek: () => { setSelectedDate(shiftIsoDays(state.selectedDate, -7)); render(); },
      onNextWeek: () => { setSelectedDate(shiftIsoDays(state.selectedDate, 7)); render(); },
      onThisWeek: () => { setSelectedDate(todayIso()); render(); },
      onOpenDate: jumpToDateInMonth,
    });
    return;
  }

  if (state.view === 'year') {
    const eventsByDate = collectFiltered({ years: [state.year] });
    const searchEmptyMsg = qRaw && countEventsInPrefix(eventsByDate, `${state.year}-`) === 0 ? emptyStateHtml(state.search) : '';
    renderYearView(gridCard, {
      year: state.year,
      selectedDate: state.selectedDate,
      eventsByDate,
      searchEmptyMsg,
      onPrevYear: () => { state.year -= 1; render(); },
      onNextYear: () => { state.year += 1; render(); },
      onThisYear: () => { state.year = new Date().getFullYear(); render(); },
      onSelectMonth: (m) => { state.month = m; state.view = 'month'; render(); },
      onSelectDate: jumpToDateInMonth,
    });
    return;
  }

  if (state.view === 'agenda') {
    const groups = buildAgendaGroups({
      layers: state.layers,
      dates: state.dates,
      journals: state.journals,
      tasks: state.tasks,
      vaults: state.vaults,
      medical: state.medical,
      isChild: state.ctx.isChild,
      contents: state.ctx.contents,
      query: state.search,
    });
    renderAgendaView(gridCard, { groups, search: state.search, onToggleTask: toggleTaskById, onJumpDate: jumpToDateInMonth });
    return;
  }

  const cells = buildMonthCells(state.year, state.month);
  const eventsByDate = collectFiltered({ cells });
  const monthPrefix = `${state.year}-${String(state.month + 1).padStart(2, '0')}-`;
  const searchEmptyMsg = qRaw && countEventsInPrefix(eventsByDate, monthPrefix) === 0 ? emptyStateHtml(state.search) : '';

  renderCalendarGrid(gridCard, {
    year: state.year,
    month: state.month,
    selectedDate: state.selectedDate,
    eventsByDate,
    searchEmptyMsg,
    onPrevMonth: () => { ({ year: state.year, month: state.month } = shiftMonth(state.year, state.month, -1)); render(); },
    onNextMonth: () => { ({ year: state.year, month: state.month } = shiftMonth(state.year, state.month, 1)); render(); },
    onToday: () => { setSelectedDate(todayIso()); render(); },
    onSelectDate: (iso) => { setSelectedDate(iso); render(); },
  });
  renderDetailPanel(eventsByDate);
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'calendar',
    title: 'Calendar',
    parentOnly: false,
    onSync: () => syncAll(false),
    search: {
      placeholder: '搜索标题、备注、日期或成员…',
      ariaLabel: '搜索家庭日历',
      value: state.search,
      onInput: (val) => { state.search = val || ''; render(); },
      onClear: () => { state.search = ''; render(); },
    },
  });
  if (!state.ctx) return;
  if (!state.ctx.isChild) el('calSubnav').hidden = false;

  document.querySelectorAll('#cal-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });
  });
  document.querySelectorAll('#cal-view-switch [data-cal-view]').forEach((b) => {
    b.addEventListener('click', () => { state.view = b.dataset.calView; render(); });
  });
  datesCtrl.bindEvents();

  await loadCachedAll();
  render();
  const hasAny = state.dates.length > 0 || state.journals.length > 0 || state.tasks.length > 0;
  await syncAll(hasAny);
}

init();
