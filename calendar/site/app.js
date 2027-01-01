import {
  bootstrapSuiteModule, displayMemberName, memberOptions, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=48';
import { applyEventToList, createDomainController, setFormBusy } from '/shared/suite-domain.js?v=48';
import { HEALTH_RECORD_TYPE_LABELS, VAULT_CATEGORY_LABELS, labelFor } from '/shared/family-enums.js?v=48';
import {
  closeDialog, createToastController, daysUntil, el, escapeHtml, nowTimeHm, openDialog, todayIso,
} from '/shared/family-ui.js?v=48';
import {
  buildMonthCells, buildWeekDays, cleanIsoDate, collectEventsByDate, milestoneLabelForYear,
  parseIsoLocal, renderCalendarGrid, renderWeekView, renderYearView, shiftIsoDays, shiftMonth,
} from './grid.js?v=48';

const DATES_PATH = 'calendar/dates.json';
const KIND_LABELS = Object.freeze({
  birthday: '生日',
  anniversary: '纪念日',
  holiday: '节日',
  other: '其他',
});

const toast = createToastController('toast');
const NOW = new Date();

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
  editingDateId: null,
  layers: {
    dates: true,
    journal: true,
    tasks: true,
    vault: false,
    health: false,
  },
};

const taskToggleDomain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'tasks/events',
  shardPrefix: 'tasks',
  entity: 'task',
  label: '任务',
  toast,
  onSyncSuccess: () => {},
  onWriteSuccess: (ev) => {
    state.tasks = applyEventToList(state.tasks, ev);
    render();
  },
});

function parseDatesJson(text) {
  try {
    const parsed = JSON.parse(text || '{}');
    return Array.isArray(parsed?.items) ? parsed.items : [];
  } catch {
    return [];
  }
}

function hydrateFromCacheResults(datesFile, journalEvs, taskEvs, vaultEvs, healthEvs) {
  if (datesFile) state.dates = parseDatesJson(datesFile.text);
  state.journals = replayEventsByEntity(journalEvs, 'journal');
  if (!state.ctx?.isChild) {
    state.tasks = replayEventsByEntity(taskEvs, 'task');
    state.vaults = replayEventsByEntity(vaultEvs, 'vault_item');
    state.medical = replayEventsByEntity(healthEvs, 'medical');
  } else {
    state.tasks = [];
    state.vaults = [];
    state.medical = [];
  }
}

async function loadCachedAll() {
  const { store, isChild } = state.ctx;
  const base = [
    store.readCachedFile(DATES_PATH),
    readCachedDomainEvents(store, 'journal/events'),
  ];
  if (!isChild) {
    base.push(
      readCachedDomainEvents(store, 'tasks/events'),
      readCachedDomainEvents(store, 'vault/events'),
      readCachedDomainEvents(store, 'health/events'),
    );
  }
  const [datesFile, journalEvs, taskEvs = [], vaultEvs = [], healthEvs = []] = await Promise.all(base);
  hydrateFromCacheResults(datesFile, journalEvs, taskEvs, vaultEvs, healthEvs);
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
    const requests = [
      store.readFile(DATES_PATH).catch(() => null),
      store.loadDomainShards('journal/events'),
    ];
    if (!isChild) {
      requests.push(
        store.loadDomainShards('tasks/events'),
        store.loadDomainShards('vault/events'),
        store.loadDomainShards('health/events'),
      );
    }
    const [datesFile, journalEvs, taskEvs = [], vaultEvs = [], healthEvs = []] = await Promise.all(requests);
    hydrateFromCacheResults(datesFile, journalEvs, taskEvs, vaultEvs, healthEvs);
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
  ];
  if (!state.ctx.isChild) {
    defs.push(
      { key: 'tasks', label: 'Tasks 待办', tone: 'task' },
      { key: 'vault', label: 'Vault 证件到期', tone: 'vault' },
      { key: 'health', label: 'Health 医疗疫苗', tone: 'health' },
    );
  }
  root.innerHTML = defs.map((d) => {
    const active = Boolean(state.layers[d.key]);
    return `
      <button class="cal-layer-chip${active ? ' is-active' : ''}" data-layer="${d.key}" type="button" aria-pressed="${String(active)}">
        <span class="cal-dot tone-${d.tone}" aria-hidden="true"></span>
        <span>${escapeHtml(d.label)}</span>
      </button>`;
  }).join('');

  root.querySelectorAll('[data-layer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.layer;
      state.layers[key] = !state.layers[key];
      render();
    });
  });
}

function formatDayRel(iso) {
  const diff = daysUntil(iso);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === -1) return '昨天';
  if (diff !== null && diff > 1) return `${diff} 天后`;
  if (diff !== null && diff < -1) return `${-diff} 天前`;
  return '';
}

function nextAnnualOccurrence(monthDay) {
  if (!/^\d{2}-\d{2}$/.test(String(monthDay || ''))) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const yr = now.getFullYear();
  let cand = new Date(`${yr}-${monthDay}T00:00:00`);
  if (Number.isNaN(cand.getTime())) return null;
  if (cand.getTime() < now.getTime()) {
    cand = new Date(`${yr + 1}-${monthDay}T00:00:00`);
  }
  const iso = `${cand.getFullYear()}-${monthDay}`;
  const days = Math.round((cand.getTime() - now.getTime()) / 86400000);
  return { iso, days, year: cand.getFullYear() };
}

function jumpToDateInMonth(iso) {
  const clean = cleanIsoDate(iso);
  if (!clean) return;
  const d = parseIsoLocal(clean);
  state.selectedDate = clean;
  state.year = d.getFullYear();
  state.month = d.getMonth();
  state.view = 'month';
  render();
}

async function toggleTaskById(taskId) {
  const t = state.tasks.find((x) => x.id === taskId);
  if (!t || state.ctx.isChild) return;
  const nextStatus = t.status === 'done' ? 'todo' : 'done';
  await taskToggleDomain.saveEvent(t.id, {
    ...t,
    doc_path: t.doc_path || '',
    status: nextStatus,
    completed_date: nextStatus === 'done' ? todayIso() : '',
  });
}

function renderDetailItem(ev) {
  const { layer, item } = ev;
  if (layer === 'dates') {
    const kindLbl = KIND_LABELS[item.kind] || '重要日子';
    const memLbl = displayMemberName(item.member || 'family', state.ctx.contents);
    return `
      <article class="cal-ev-card tone-${escapeHtml(ev.tone)}">
        <div class="cal-ev-head">
          <span class="fam-badge fam-badge-accent">${escapeHtml(kindLbl)}</span>
          <span class="fam-badge">${escapeHtml(memLbl)}</span>
          ${ev.milestone ? `<span class="fam-badge fam-badge-success">${escapeHtml(ev.milestone)}</span>` : ''}
        </div>
        <h4 class="cal-ev-title">${escapeHtml(item.title)}</h4>
        ${item.note ? `<p class="cal-ev-note">${escapeHtml(item.note)}</p>` : ''}
      </article>`;
  }
  if (layer === 'journal') {
    const author = displayMemberName(item.created_by || item.updated_by || 'Z', state.ctx.contents);
    return `
      <article class="cal-ev-card tone-journal">
        <div class="cal-ev-head">
          <span class="fam-badge fam-badge-success">Journal</span>
          <span class="fam-badge">${escapeHtml(author)}</span>
        </div>
        <h4 class="cal-ev-title">${escapeHtml(item.title)}</h4>
        ${item.content ? `<p class="cal-journal-preview">${escapeHtml(item.content)}</p>` : ''}
        <div class="cal-ev-links"><a class="cal-ev-link" href="/journal/">前往 Journal →</a></div>
      </article>`;
  }
  if (layer === 'tasks') {
    const isDone = item.status === 'done';
    return `
      <article class="cal-ev-card tone-${escapeHtml(ev.tone)}">
        <div class="cal-ev-head">
          <span class="fam-badge ${isDone ? 'fam-badge-success' : (ev.tone === 'task-overdue' ? 'fam-badge-danger' : 'fam-badge-accent')}">
            ${isDone ? '已完成' : (ev.tone === 'task-overdue' ? '已逾期' : '待办任务')}
          </span>
        </div>
        <h4 class="cal-ev-title">${escapeHtml(item.title)}</h4>
        ${item.note ? `<p class="cal-ev-note">${escapeHtml(item.note)}</p>` : ''}
        <div class="cal-ev-actions">
          <button class="fam-btn fam-btn-sm" data-toggle-task="${escapeHtml(item.id)}" type="button">${isDone ? '恢复待办' : '标记完成'}</button>
          <a class="cal-ev-link" href="/tasks/">前往 Tasks →</a>
        </div>
      </article>`;
  }
  if (layer === 'vault') {
    const catLbl = labelFor(VAULT_CATEGORY_LABELS, item.category);
    const memLbl = displayMemberName(item.member || 'family', state.ctx.contents);
    return `
      <article class="cal-ev-card tone-vault">
        <div class="cal-ev-head">
          <span class="fam-badge">Vault · ${escapeHtml(catLbl)}</span>
          <span class="fam-badge">${escapeHtml(memLbl)}</span>
        </div>
        <h4 class="cal-ev-title">${escapeHtml(item.title)} 到期</h4>
        ${item.note ? `<p class="cal-ev-note">${escapeHtml(item.note)}</p>` : ''}
        <div class="cal-ev-links"><a class="cal-ev-link" href="/vault/">前往 Vault →</a></div>
      </article>`;
  }
  const typeLbl = labelFor(HEALTH_RECORD_TYPE_LABELS, item.record_type, '医疗');
  return `
    <article class="cal-ev-card tone-health">
      <div class="cal-ev-head">
        <span class="fam-badge fam-badge-danger">Health · ${escapeHtml(typeLbl)}</span>
        ${item.clinic ? `<span class="fam-badge">${escapeHtml(item.clinic)}</span>` : ''}
      </div>
      <h4 class="cal-ev-title">${escapeHtml(item.item)}</h4>
      ${item.note ? `<p class="cal-ev-note">${escapeHtml(item.note)}</p>` : ''}
      <div class="cal-ev-links"><a class="cal-ev-link" href="/health/">前往 Health →</a></div>
    </article>`;
}

function eventMemberText(ev) {
  const { layer, item } = ev;
  if (layer === 'dates' || layer === 'vault') {
    return displayMemberName(item?.member || 'family', state.ctx.contents);
  }
  if (layer === 'journal') {
    return displayMemberName(item?.created_by || item?.updated_by || 'Z', state.ctx.contents);
  }
  if (layer === 'health') {
    return displayMemberName(item?.member || 'J', state.ctx.contents);
  }
  if (layer === 'tasks' && item?.member) {
    return displayMemberName(item.member, state.ctx.contents);
  }
  return '';
}

function filterEventsMapBySearch(eventsByDate, q) {
  if (!q) return eventsByDate;
  const out = new Map();
  for (const [iso, list] of eventsByDate.entries()) {
    const matched = list.filter((ev) => {
      const item = ev.item || {};
      const note = ev.layer === 'journal'
        ? (item.content || '')
        : (ev.layer === 'health' ? `${item.clinic || ''} ${item.note || ''}` : (item.note || ''));
      const dates = `${iso} ${item.record_date || ''} ${item.target_date || ''} ${item.completed_date || ''} ${item.expiry_date || ''} ${item.month_day || ''} ${item.start_year ?? ''}`;
      const member = eventMemberText(ev);
      const hay = `${ev.title || ''} ${note} ${dates} ${member}`.toLowerCase();
      return hay.includes(q);
    });
    if (matched.length) out.set(iso, matched);
  }
  return out;
}

function countEventsInPrefix(eventsByDate, prefix) {
  let n = 0;
  for (const [iso, list] of eventsByDate.entries()) {
    if (iso.startsWith(prefix)) n += list.length;
  }
  return n;
}

function countEventsInDays(eventsByDate, days) {
  let n = 0;
  for (const d of days) n += (eventsByDate.get(d.iso) || []).length;
  return n;
}

function renderDetailPanel(eventsByDate) {
  const card = el('cal-detail-card');
  if (!card) return;
  const iso = state.selectedDate || todayIso();
  const [y, m, d] = iso.split('-').map(Number);
  const rel = formatDayRel(iso);
  const list = eventsByDate.get(iso) || [];
  const qRaw = state.search.trim();
  const emptyText = qRaw
    ? `未找到与「${escapeHtml(qRaw)}」匹配的记录`
    : '这一天还没有安排，可以顺手写一篇日记或规划任务。';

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
      <a class="fam-btn fam-btn-sm" href="/journal/?new=1&date=${encodeURIComponent(iso)}">写当日 Journal</a>
      ${state.ctx.isChild ? '' : `
        <a class="fam-btn fam-btn-sm" href="/tasks/?new=1&date=${encodeURIComponent(iso)}">新建当日任务</a>
        <button class="fam-btn fam-btn-sm" id="quick-add-date-btn" type="button">添加重要日子</button>
      `}
    </div>
  `;

  card.querySelector('#quick-add-date-btn')?.addEventListener('click', () => {
    openDateModal(null, iso.slice(5, 10), Number(iso.slice(0, 4)));
  });
  card.querySelectorAll('[data-toggle-task]').forEach((btn) => {
    btn.addEventListener('click', () => toggleTaskById(btn.dataset.toggleTask));
  });
}

function buildAgendaGroups(q = '') {
  const isChild = state.ctx.isChild;
  const overdue = [];
  const todayList = [];
  const next30 = [];
  const later = [];
  const importantDates = [];
  const pastJournals = [];
  const pastHealth = [];

  const matchesAgenda = (entry) => {
    if (!q) return true;
    const hay = `${entry.title || ''} ${entry.searchNote ?? entry.note ?? ''} ${entry.iso || ''} ${entry.dateText || ''} ${entry.member || ''}`.toLowerCase();
    return hay.includes(q);
  };

  const pushTimed = (entry) => {
    if (!matchesAgenda(entry)) return;
    if (entry.days < 0) overdue.push(entry);
    else if (entry.days === 0) todayList.push(entry);
    else if (entry.days <= 30) next30.push(entry);
    else later.push(entry);
  };

  if (state.layers.dates) {
    for (const d of state.dates) {
      const occ = nextAnnualOccurrence(d.month_day);
      if (!occ) continue;
      const ms = milestoneLabelForYear(d, occ.year);
      const entry = {
        iso: occ.iso,
        days: occ.days,
        layer: 'dates',
        tone: d.kind === 'birthday' ? 'birthday' : 'date',
        badge: KIND_LABELS[d.kind] || '重要日子',
        title: ms ? `${d.title}（${ms}）` : d.title,
        note: d.note || '',
        dateText: `${d.month_day || ''} ${d.start_year ?? ''}`,
        member: displayMemberName(d.member || 'family', state.ctx.contents),
        href: null,
      };
      if (!matchesAgenda(entry)) continue;
      importantDates.push(entry);
      if (occ.days === 0) todayList.push(entry);
    }
  }

  if (state.layers.journal) {
    for (const j of state.journals) {
      const iso = cleanIsoDate(j.record_date);
      if (!iso) continue;
      const diff = daysUntil(iso);
      if (diff === null) continue;
      const entry = {
        iso,
        days: diff,
        layer: 'journal',
        tone: 'journal',
        badge: 'Journal',
        title: j.title || '成长日志',
        note: j.content ? j.content.slice(0, 80) : '',
        searchNote: j.content || '',
        member: displayMemberName(j.created_by || j.updated_by || 'Z', state.ctx.contents),
        href: '/journal/',
      };
      if (diff < 0) {
        if (matchesAgenda(entry)) pastJournals.push(entry);
      } else {
        pushTimed(entry);
      }
    }
  }

  if (!isChild && state.layers.tasks) {
    for (const t of state.tasks) {
      if (t.status === 'done') continue;
      const iso = cleanIsoDate(t.target_date);
      if (!iso) continue;
      const diff = daysUntil(iso);
      if (diff === null) continue;
      pushTimed({
        iso,
        days: diff,
        layer: 'tasks',
        taskId: t.id,
        tone: diff < 0 ? 'task-overdue' : 'task',
        badge: diff < 0 ? '已逾期任务' : 'Tasks 待办',
        title: t.title || '未命名任务',
        note: t.note || '',
        dateText: t.completed_date || '',
        member: t.member ? displayMemberName(t.member, state.ctx.contents) : '',
        href: '/tasks/',
      });
    }
  }

  if (!isChild && state.layers.vault) {
    for (const v of state.vaults) {
      if (!['id_doc', 'bank_card', 'contract'].includes(v.category)) continue;
      const iso = cleanIsoDate(v.expiry_date);
      if (!iso) continue;
      const diff = daysUntil(iso);
      if (diff === null) continue;
      pushTimed({
        iso,
        days: diff,
        layer: 'vault',
        tone: diff < 0 ? 'task-overdue' : 'vault',
        badge: `Vault · ${labelFor(VAULT_CATEGORY_LABELS, v.category)}`,
        title: `${v.title} 到期`,
        note: v.note || '',
        member: displayMemberName(v.member || 'family', state.ctx.contents),
        href: '/vault/',
      });
    }
  }

  if (!isChild && state.layers.health) {
    for (const h of state.medical) {
      const iso = cleanIsoDate(h.record_date);
      if (!iso) continue;
      const diff = daysUntil(iso);
      if (diff === null) continue;
      const entry = {
        iso,
        days: diff,
        layer: 'health',
        tone: 'health',
        badge: `Health · ${labelFor(HEALTH_RECORD_TYPE_LABELS, h.record_type, '医疗')}`,
        title: h.item || '医疗记录',
        note: [h.clinic, h.note].filter(Boolean).join(' · '),
        member: displayMemberName(h.member || 'J', state.ctx.contents),
        href: '/health/',
      };
      if (diff < 0) {
        if (matchesAgenda(entry)) pastHealth.push(entry);
      } else {
        pushTimed(entry);
      }
    }
  }

  const byAsc = (a, b) => a.days - b.days || a.iso.localeCompare(b.iso);
  const byDesc = (a, b) => b.iso.localeCompare(a.iso);
  overdue.sort(byAsc);
  todayList.sort(byAsc);
  next30.sort(byAsc);
  later.sort(byAsc);
  importantDates.sort(byAsc);
  pastJournals.sort(byDesc);
  pastHealth.sort(byDesc);

  return [
    { key: 'overdue', label: '已逾期', tone: 'danger', items: overdue },
    { key: 'today', label: '今日', tone: 'accent', items: todayList },
    { key: 'next30', label: '未来 30 天', tone: 'default', items: next30 },
    { key: 'later', label: '更远', tone: 'default', items: later },
    { key: 'dates', label: '重要日子', tone: 'purple', items: importantDates },
    { key: 'past-journal', label: '成长日记回顾', tone: 'default', items: pastJournals },
    { key: 'past-health', label: '往期医疗记录', tone: 'default', items: pastHealth },
  ].filter((g) => g.items.length > 0);
}

function renderAgendaView(container) {
  if (!container) return;
  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const groups = buildAgendaGroups(q);
  const totalCount = groups.reduce((s, g) => s + g.items.length, 0);
  const emptyMsg = qRaw
    ? `未找到与「${escapeHtml(qRaw)}」匹配的记录`
    : '当前筛选图层下暂无记录，可开启上方图层或新增日程。';

  const bodyHtml = groups.length ? groups.map((g) => `
    <section class="cal-agenda-group">
      <div class="cal-agenda-group-head">
        <h3 class="cal-agenda-group-title${g.tone === 'danger' ? ' is-danger' : ''}">${escapeHtml(g.label)}</h3>
        <span class="fam-badge">${g.items.length}</span>
      </div>
      <div class="cal-agenda-list">
        ${g.items.map((it) => {
          const rel = it.days === 0 ? '今天' : (it.days < 0 ? `逾期 ${-it.days} 天` : `${it.days} 天后`);
          const relCls = it.days < 0 && it.layer !== 'journal' && it.layer !== 'health'
            ? 'fam-badge-danger'
            : (it.days === 0 ? 'fam-badge-accent' : '');
          const dateBadge = (it.layer === 'journal' || it.layer === 'health') && it.days < 0
            ? it.iso
            : `${it.iso} · ${rel}`;
          return `
            <article class="cal-agenda-row tone-${escapeHtml(it.tone)}">
              <div class="cal-agenda-main">
                <div class="cal-agenda-meta">
                  <span class="fam-badge fam-mono ${relCls}">${escapeHtml(dateBadge)}</span>
                  <span class="fam-badge">${escapeHtml(it.badge)}</span>
                </div>
                <h4 class="cal-agenda-title">${escapeHtml(it.title)}</h4>
                ${it.note ? `<p class="cal-agenda-note">${escapeHtml(it.note)}</p>` : ''}
              </div>
              <div class="cal-agenda-actions">
                ${it.taskId ? `<button class="fam-btn fam-btn-sm" data-agenda-toggle="${escapeHtml(it.taskId)}" type="button">标记完成</button>` : ''}
                <button class="fam-btn fam-btn-sm" data-agenda-jump="${escapeHtml(it.iso)}" type="button">查看当天</button>
              </div>
            </article>`;
        }).join('')}
      </div>
    </section>`).join('') : `<div class="cal-detail-empty">${emptyMsg}</div>`;

  container.innerHTML = `
    <div class="cal-header">
      <div class="cal-title-group">
        <h2 class="cal-title">日程与任务清单</h2>
        <span class="cal-summary">共 ${totalCount} 条显示中</span>
      </div>
    </div>
    <div class="cal-agenda-wrap">${bodyHtml}</div>
  `;

  container.querySelectorAll('[data-agenda-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => toggleTaskById(btn.dataset.agendaToggle));
  });
  container.querySelectorAll('[data-agenda-jump]').forEach((btn) => {
    btn.addEventListener('click', () => jumpToDateInMonth(btn.dataset.agendaJump));
  });
}

function renderDatesManager() {
  const listEl = el('dates-list');
  if (!listEl || state.ctx.isChild) return;
  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const sorted = [...state.dates]
    .filter((d) => {
      if (!q) return true;
      const memberName = displayMemberName(d.member || 'family', state.ctx.contents);
      const kindLbl = KIND_LABELS[d.kind] || '其他';
      const hay = `${d.title || ''} ${d.note || ''} ${d.month_day || ''} ${d.start_year ?? ''} ${memberName} ${kindLbl}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (a.month_day || '').localeCompare(b.month_day || ''));
  if (!sorted.length) {
    const emptyText = qRaw
      ? `未找到与「${escapeHtml(qRaw)}」匹配的记录`
      : '尚未添加重要日子，点击右上角「+ 新增重要日子」开始记录。';
    listEl.innerHTML = `<div class="fam-card fam-empty">${emptyText}</div>`;
    return;
  }
  const curYear = NOW.getFullYear();
  listEl.innerHTML = sorted.map((d) => {
    const ms = milestoneLabelForYear(d, curYear);
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">
            <span>${escapeHtml(d.title)}</span>
            <span class="fam-badge fam-badge-accent">${escapeHtml(KIND_LABELS[d.kind] || '其他')}</span>
            ${ms ? `<span class="fam-badge fam-badge-success">今年 ${escapeHtml(ms)}</span>` : ''}
          </div>
          <div class="fam-row-meta">
            <span class="fam-mono">每年 ${escapeHtml(d.month_day)}</span>
            ${d.start_year ? `<span>起始 ${escapeHtml(d.start_year)} 年</span>` : ''}
            <span class="fam-badge">${escapeHtml(displayMemberName(d.member || 'family', state.ctx.contents))}</span>
            ${d.note ? `<span>${escapeHtml(d.note)}</span>` : ''}
          </div>
        </div>
        <div class="fam-row-actions">
          <button class="fam-btn fam-btn-sm" data-edit-date="${escapeHtml(d.id)}" type="button">编辑</button>
        </div>
      </div>`;
  }).join('');

  listEl.querySelectorAll('[data-edit-date]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const row = state.dates.find((x) => x.id === btn.dataset.editDate);
      if (row) openDateModal(row);
    });
  });
}

function render() {
  const isDates = !state.ctx.isChild && state.tab === 'dates';
  document.querySelectorAll('#cal-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.tab === state.tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) {
      b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });
  el('cal-month-view')?.classList.toggle('hidden', isDates);
  el('cal-dates-view')?.classList.toggle('hidden', !isDates);

  if (isDates) {
    renderDatesManager();
    return;
  }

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
  const q = qRaw.toLowerCase();

  if (state.view === 'week') {
    const weekDays = buildWeekDays(state.selectedDate);
    const eventsByDate = filterEventsMapBySearch(collectEventsByDate({
      cells: weekDays,
      layers: state.layers,
      dates: state.dates,
      journals: state.journals,
      tasks: state.tasks,
      vaults: state.vaults,
      medical: state.medical,
      isChild: state.ctx.isChild,
    }), q);
    const searchEmptyMsg = qRaw && countEventsInDays(eventsByDate, weekDays) === 0
      ? `未找到与「${qRaw}」匹配的记录`
      : '';
    renderWeekView(gridCard, {
      anchorDate: state.selectedDate,
      eventsByDate,
      searchEmptyMsg,
      onPrevWeek: () => {
        state.selectedDate = shiftIsoDays(state.selectedDate, -7);
        const d = parseIsoLocal(state.selectedDate);
        state.year = d.getFullYear();
        state.month = d.getMonth();
        render();
      },
      onNextWeek: () => {
        state.selectedDate = shiftIsoDays(state.selectedDate, 7);
        const d = parseIsoLocal(state.selectedDate);
        state.year = d.getFullYear();
        state.month = d.getMonth();
        render();
      },
      onThisWeek: () => {
        const now = new Date();
        state.selectedDate = todayIso(now);
        state.year = now.getFullYear();
        state.month = now.getMonth();
        render();
      },
      onOpenDate: (iso) => jumpToDateInMonth(iso),
    });
    return;
  }

  if (state.view === 'year') {
    const eventsByDate = filterEventsMapBySearch(collectEventsByDate({
      years: [state.year],
      layers: state.layers,
      dates: state.dates,
      journals: state.journals,
      tasks: state.tasks,
      vaults: state.vaults,
      medical: state.medical,
      isChild: state.ctx.isChild,
    }), q);
    const searchEmptyMsg = qRaw && countEventsInPrefix(eventsByDate, `${state.year}-`) === 0
      ? `未找到与「${qRaw}」匹配的记录`
      : '';
    renderYearView(gridCard, {
      year: state.year,
      selectedDate: state.selectedDate,
      eventsByDate,
      searchEmptyMsg,
      onPrevYear: () => { state.year -= 1; render(); },
      onNextYear: () => { state.year += 1; render(); },
      onThisYear: () => { state.year = new Date().getFullYear(); render(); },
      onSelectMonth: (m) => {
        state.month = m;
        state.view = 'month';
        render();
      },
      onSelectDate: (iso) => jumpToDateInMonth(iso),
    });
    return;
  }

  if (state.view === 'agenda') {
    renderAgendaView(gridCard);
    return;
  }

  const cells = buildMonthCells(state.year, state.month);
  const eventsByDate = filterEventsMapBySearch(collectEventsByDate({
    cells,
    layers: state.layers,
    dates: state.dates,
    journals: state.journals,
    tasks: state.tasks,
    vaults: state.vaults,
    medical: state.medical,
    isChild: state.ctx.isChild,
  }), q);
  const monthPrefix = `${state.year}-${String(state.month + 1).padStart(2, '0')}-`;
  const searchEmptyMsg = qRaw && countEventsInPrefix(eventsByDate, monthPrefix) === 0
    ? `未找到与「${qRaw}」匹配的记录`
    : '';

  renderCalendarGrid(gridCard, {
    year: state.year,
    month: state.month,
    selectedDate: state.selectedDate,
    eventsByDate,
    searchEmptyMsg,
    onPrevMonth: () => {
      const next = shiftMonth(state.year, state.month, -1);
      state.year = next.year;
      state.month = next.month;
      render();
    },
    onNextMonth: () => {
      const next = shiftMonth(state.year, state.month, 1);
      state.year = next.year;
      state.month = next.month;
      render();
    },
    onToday: () => {
      const now = new Date();
      state.year = now.getFullYear();
      state.month = now.getMonth();
      state.selectedDate = todayIso(now);
      render();
    },
    onSelectDate: (iso) => {
      state.selectedDate = iso;
      const [y, m] = iso.split('-').map(Number);
      state.year = y;
      state.month = m - 1;
      render();
    },
  });

  renderDetailPanel(eventsByDate);
}

function openDateModal(row = null, prefillMd = '', prefillYear = '') {
  if (state.ctx.isChild) return;
  state.editingDateId = row?.id || null;
  el('date-dlg-title').textContent = row ? '编辑重要日子' : '新增重要日子';
  const opts = memberOptions(state.ctx.contents, { includeFamily: true });
  el('f-date-member').innerHTML = opts.map((o) => (
    `<option value="${o.value}" ${(row?.member || 'family') === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`
  )).join('');
  el('f-date-title').value = row?.title || '';
  el('f-date-kind').value = row?.kind || 'birthday';
  el('f-date-md').value = row?.month_day || prefillMd || todayIso().slice(5, 10);
  el('f-date-year').value = row?.start_year != null ? String(row.start_year) : (prefillYear ? String(prefillYear) : '');
  el('f-date-note').value = row?.note || '';
  el('del-date-btn').classList.toggle('hidden', !row);
  openDialog(el('date-dialog'));
}

async function saveImportantDates(mutatorFn, okMsg) {
  if (!state.ctx?.hasToken) {
    toast('尚未配置同步令牌，无法保存，请前往「数据同步」配置', true);
    return false;
  }
  const form = el('date-form');
  setFormBusy(form, true);
  state.ctx.setSyncStatus('syncing', '保存中…');
  try {
    const updatedDoc = await state.ctx.store.updateJson(
      DATES_PATH,
      (cur) => {
        const curItems = Array.isArray(cur?.items) ? [...cur.items] : [];
        const nextItems = mutatorFn(curItems);
        return {
          version: Number(cur?.version || 1),
          updated_at: new Date().toISOString(),
          items: nextItems,
        };
      },
      'chore(calendar): update important dates',
    );
    state.dates = Array.isArray(updatedDoc?.items) ? updatedDoc.items : [];
    render();
    state.ctx.setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(okMsg);
    return true;
  } catch (err) {
    state.ctx.setSyncStatus('error', '保存失败');
    toast(err?.message || '保存失败，请重试', true);
    return false;
  } finally {
    setFormBusy(form, false);
  }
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

  if (!state.ctx.isChild) {
    el('calSubnav').hidden = false;
  }

  document.querySelectorAll('#cal-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      render();
    });
  });

  document.querySelectorAll('#cal-view-switch [data-cal-view]').forEach((b) => {
    b.addEventListener('click', () => {
      state.view = b.dataset.calView;
      render();
    });
  });

  el('add-date-btn')?.addEventListener('click', () => openDateModal(null));
  el('cancel-date-btn')?.addEventListener('click', () => closeDialog(el('date-dialog')));
  el('del-date-btn')?.addEventListener('click', async () => {
    if (!state.editingDateId || state.ctx.isChild || !confirm('确认删除该重要日子？')) return;
    const targetId = state.editingDateId;
    const ok = await saveImportantDates((items) => items.filter((x) => x.id !== targetId), '已删除');
    if (ok) closeDialog(el('date-dialog'));
  });

  el('date-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.ctx.isChild) return;
    const title = el('f-date-title').value.trim();
    const md = el('f-date-md').value.trim();
    const yearRaw = el('f-date-year').value.trim();
    if (!title) { toast('请填写名称', true); return; }
    if (!/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(md)) {
      toast('请填写正确的公历月日（格式 MM-DD，如 10-19）', true);
      return;
    }
    let startYear = null;
    if (yearRaw) {
      startYear = Number(yearRaw);
      if (!Number.isInteger(startYear) || startYear < 1900 || startYear > 2100) {
        toast('起始年份需为 1900–2100 的整数', true);
        return;
      }
    }
    const id = state.editingDateId || uid('cal');
    const nextItem = {
      id,
      title,
      kind: el('f-date-kind').value,
      member: el('f-date-member').value,
      month_day: md,
      start_year: startYear,
      note: el('f-date-note').value.trim(),
      updated_at: new Date().toISOString(),
      updated_by: state.ctx.member,
    };
    const ok = await saveImportantDates((items) => {
      const idx = items.findIndex((x) => x.id === id);
      if (idx >= 0) items[idx] = nextItem;
      else items.push(nextItem);
      return items;
    }, '重要日子已保存');
    if (ok) closeDialog(el('date-dialog'));
  });

  await loadCachedAll();
  render();
  const hasAny = state.dates.length > 0 || state.journals.length > 0 || state.tasks.length > 0;
  await syncAll(hasAny);
}

init();
