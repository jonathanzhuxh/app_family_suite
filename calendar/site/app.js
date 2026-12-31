import {
  bootstrapSuiteModule, displayMemberName, memberOptions, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=38';
import { applyEventToList, createDomainController, setFormBusy } from '/shared/suite-domain.js?v=38';
import { HEALTH_RECORD_TYPE_LABELS, VAULT_CATEGORY_LABELS, labelFor } from '/shared/family-enums.js?v=38';
import {
  closeDialog, createToastController, daysUntil, el, escapeHtml, nowTimeHm, openDialog, todayIso,
} from '/shared/family-ui.js?v=38';
import {
  buildMonthCells, collectEventsByDate, milestoneLabelForYear, renderCalendarGrid, shiftMonth,
} from './grid.js?v=38';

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
  year: NOW.getFullYear(),
  month: NOW.getMonth(),
  selectedDate: todayIso(),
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

function renderDetailPanel(eventsByDate) {
  const card = el('cal-detail-card');
  if (!card) return;
  const iso = state.selectedDate || todayIso();
  const [y, m, d] = iso.split('-').map(Number);
  const rel = formatDayRel(iso);
  const list = eventsByDate.get(iso) || [];

  card.innerHTML = `
    <div class="cal-detail-head">
      <div>
        <h3 class="cal-detail-title">${y}年${m}月${d}日</h3>
        <p class="cal-detail-sub">${rel ? `${escapeHtml(rel)} · ` : ''}${list.length ? `共 ${list.length} 条记录` : '暂无日程或记录'}</p>
      </div>
    </div>
    <div class="cal-detail-list">
      ${list.length ? list.map(renderDetailItem).join('') : '<div class="cal-detail-empty">这一天还没有安排，可以顺手写一篇日记或规划任务。</div>'}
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
    btn.addEventListener('click', async () => {
      const t = state.tasks.find((x) => x.id === btn.dataset.toggleTask);
      if (!t) return;
      const nextStatus = t.status === 'done' ? 'todo' : 'done';
      await taskToggleDomain.saveEvent(t.id, {
        ...t,
        doc_path: t.doc_path || '',
        status: nextStatus,
        completed_date: nextStatus === 'done' ? todayIso() : '',
      });
    });
  });
}

function renderDatesManager() {
  const listEl = el('dates-list');
  if (!listEl || state.ctx.isChild) return;
  const sorted = [...state.dates].sort((a, b) => (a.month_day || '').localeCompare(b.month_day || ''));
  if (!sorted.length) {
    listEl.innerHTML = '<div class="fam-card fam-empty">尚未添加重要日子，点击右上角「+ 新增重要日子」开始记录。</div>';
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

  renderLayerChips();
  const cells = buildMonthCells(state.year, state.month);
  const eventsByDate = collectEventsByDate({
    cells,
    layers: state.layers,
    dates: state.dates,
    journals: state.journals,
    tasks: state.tasks,
    vaults: state.vaults,
    medical: state.medical,
    isChild: state.ctx.isChild,
  });

  renderCalendarGrid(el('cal-grid-card'), {
    year: state.year,
    month: state.month,
    selectedDate: state.selectedDate,
    eventsByDate,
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
