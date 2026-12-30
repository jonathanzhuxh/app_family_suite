import { daysUntil, escapeHtml, todayIso } from '/shared/family-ui.js?v=35';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;

export function toIsoDate(year, monthIndex, day) {
  const y = String(year);
  const m = String(monthIndex + 1).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function shiftMonth(year, monthIndex, delta) {
  const total = year * 12 + monthIndex + delta;
  return {
    year: Math.floor(total / 12),
    month: ((total % 12) + 12) % 12,
  };
}

export function taskCalendarDate(task) {
  const raw = task?.status === 'done'
    ? (task?.target_date || task?.completed_date || '')
    : (task?.target_date || '');
  const str = String(raw);
  return ISO_DATE_RE.test(str) ? str.slice(0, 10) : '';
}

function getTaskTone(task, today) {
  if (task?.status === 'done') return 'done';
  const iso = taskCalendarDate(task);
  if (!iso) return 'upcoming';
  if (iso === today) return 'today';
  const diff = daysUntil(iso);
  return diff !== null && diff < 0 ? 'overdue' : 'upcoming';
}

function sortDayTasks(a, b, today) {
  const rank = { overdue: 0, today: 1, upcoming: 2, done: 3 };
  const ra = rank[getTaskTone(a, today)] ?? 4;
  const rb = rank[getTaskTone(b, today)] ?? 4;
  if (ra !== rb) return ra - rb;
  return String(a?.title || '').localeCompare(String(b?.title || ''), 'zh-Hans-CN');
}

export function groupTasksByDate(tasks, today = todayIso()) {
  const map = new Map();
  for (const t of tasks || []) {
    const iso = taskCalendarDate(t);
    if (!iso) continue;
    let bucket = map.get(iso);
    if (!bucket) {
      bucket = [];
      map.set(iso, bucket);
    }
    bucket.push(t);
  }
  for (const bucket of map.values()) {
    bucket.sort((a, b) => sortDayTasks(a, b, today));
  }
  return map;
}

export function buildMonthCells(year, monthIndex) {
  const firstOfMonth = new Date(year, monthIndex, 1);
  // Convert JS Sunday=0..Saturday=6 into Monday=0..Sunday=6.
  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  const prev = shiftMonth(year, monthIndex, -1);
  const daysInPrev = new Date(prev.year, prev.month + 1, 0).getDate();
  const next = shiftMonth(year, monthIndex, 1);

  const cells = [];
  for (let i = 0; i < totalCells; i += 1) {
    const col = i % 7;
    const isWeekend = col >= 5;
    if (i < startOffset) {
      const day = daysInPrev - startOffset + i + 1;
      cells.push({
        iso: toIsoDate(prev.year, prev.month, day),
        day,
        inMonth: false,
        isWeekend,
      });
    } else if (i < startOffset + daysInMonth) {
      const day = i - startOffset + 1;
      cells.push({
        iso: toIsoDate(year, monthIndex, day),
        day,
        inMonth: true,
        isWeekend,
      });
    } else {
      const day = i - startOffset - daysInMonth + 1;
      cells.push({
        iso: toIsoDate(next.year, next.month, day),
        day,
        inMonth: false,
        isWeekend,
      });
    }
  }
  return cells;
}

function buildDayAriaLabel(iso, dayTasks) {
  const [y, m, d] = iso.split('-').map(Number);
  if (!dayTasks.length) return `${y}年${m}月${d}日，无任务`;
  const todoCount = dayTasks.filter((t) => t.status !== 'done').length;
  const doneCount = dayTasks.length - todoCount;
  const parts = [];
  if (todoCount) parts.push(`${todoCount} 项待办`);
  if (doneCount) parts.push(`${doneCount} 项已完成`);
  return `${y}年${m}月${d}日，${parts.join('，')}`;
}

export function renderTaskCalendar(container, {
  tasks,
  year,
  month,
  selectedDate,
  collapsed,
  onPrevMonth,
  onNextMonth,
  onToday,
  onToggleCollapse,
  onSelectDate,
  onClearDate,
  onCreateForDate,
}) {
  if (!container) return;
  const today = todayIso();
  const byDate = groupTasksByDate(tasks, today);
  const cells = buildMonthCells(year, month);
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;

  let monthTodo = 0;
  let monthDone = 0;
  let monthOverdue = 0;
  let undatedTodo = 0;
  for (const t of tasks || []) {
    const iso = taskCalendarDate(t);
    if (!iso) {
      if (t.status !== 'done') undatedTodo += 1;
      continue;
    }
    if (!iso.startsWith(monthPrefix)) continue;
    if (t.status === 'done') {
      monthDone += 1;
    } else {
      monthTodo += 1;
      const diff = daysUntil(iso);
      if (diff !== null && diff < 0) monthOverdue += 1;
    }
  }

  const summaryParts = [];
  if (monthTodo) summaryParts.push(`${monthTodo} 待办`);
  if (monthDone) summaryParts.push(`${monthDone} 已完成`);
  const summaryText = summaryParts.length ? `本月 ${summaryParts.join(' · ')}` : '本月无排期任务';

  const weekdaysHtml = WEEKDAYS.map((w, idx) => (
    `<div class="cal-weekday${idx >= 5 ? ' is-weekend' : ''}" role="columnheader">${w}</div>`
  )).join('');

  const cellsHtml = cells.map((cell) => {
    const dayTasks = byDate.get(cell.iso) || [];
    const isToday = cell.iso === today;
    const isSelected = cell.iso === selectedDate;
    const cls = ['cal-cell'];
    if (!cell.inMonth) cls.push('is-outside');
    if (cell.isWeekend) cls.push('is-weekend');
    if (isToday) cls.push('is-today');
    if (isSelected) cls.push('is-selected');
    if (dayTasks.length) cls.push('has-tasks');

    const visibleChips = dayTasks.slice(0, 2);
    const overflowCount = dayTasks.length - visibleChips.length;
    const chipsHtml = visibleChips.map((t) => {
      const tone = getTaskTone(t, today);
      return `<span class="cal-chip is-${tone}">${escapeHtml(t.title)}</span>`;
    }).join('');
    const moreHtml = overflowCount > 0 ? `<span class="cal-more">+${overflowCount} 项</span>` : '';

    const visibleDots = dayTasks.slice(0, 4);
    const dotsHtml = visibleDots.map((t) => {
      const tone = getTaskTone(t, today);
      return `<span class="cal-dot is-${tone}" aria-hidden="true"></span>`;
    }).join('') + (dayTasks.length > 4 ? '<span class="cal-dot-more" aria-hidden="true">+</span>' : '');

    return `
      <button
        class="${cls.join(' ')}"
        type="button"
        data-cal-date="${cell.iso}"
        aria-pressed="${String(isSelected)}"
        aria-label="${escapeHtml(buildDayAriaLabel(cell.iso, dayTasks))}">
        <span class="cal-cell-top">
          <span class="cal-day-num">${cell.day}</span>
        </span>
        ${dayTasks.length ? `<span class="cal-chips">${chipsHtml}${moreHtml}</span><span class="cal-dots">${dotsHtml}</span>` : ''}
      </button>`;
  }).join('');

  let filterBarHtml = '';
  if (selectedDate) {
    const dayTasks = byDate.get(selectedDate) || [];
    const todoCount = dayTasks.filter((t) => t.status !== 'done').length;
    const doneCount = dayTasks.length - todoCount;
    const countLabel = dayTasks.length
      ? `${[todoCount ? `${todoCount} 待办` : '', doneCount ? `${doneCount} 已完成` : ''].filter(Boolean).join(' · ')}`
      : '当日暂无任务';
    filterBarHtml = `
      <div class="cal-filter-bar">
        <div class="cal-filter-info">
          <span class="fam-badge fam-badge-accent">已筛选 ${escapeHtml(selectedDate)}</span>
          <span class="cal-filter-count">${escapeHtml(countLabel)}</span>
        </div>
        <div class="cal-filter-actions">
          <button class="fam-btn fam-btn-sm" data-cal-create="${escapeHtml(selectedDate)}" type="button">新建当日任务</button>
          <button class="fam-btn fam-btn-sm" data-cal-clear type="button">清除筛选</button>
        </div>
      </div>`;
  }

  container.innerHTML = `
    <div class="cal-header">
      <div class="cal-title-group">
        <h2 class="cal-title">${year}年${month + 1}月</h2>
        <span class="cal-summary">${escapeHtml(summaryText)}${monthOverdue ? ` · <strong class="cal-summary-overdue">${monthOverdue} 逾期</strong>` : ''}</span>
      </div>
      <div class="cal-controls">
        <button class="fam-btn fam-btn-sm cal-nav-btn" data-cal-prev type="button" aria-label="上一月" title="上一月">‹</button>
        <button class="fam-btn fam-btn-sm cal-today-btn" data-cal-today type="button">今天</button>
        <button class="fam-btn fam-btn-sm cal-nav-btn" data-cal-next type="button" aria-label="下一月" title="下一月">›</button>
        <button class="fam-btn fam-btn-sm cal-collapse-btn" data-cal-toggle type="button" aria-expanded="${String(!collapsed)}">${collapsed ? '展开月历' : '收起'}</button>
      </div>
    </div>
    ${collapsed ? '' : `
      <div class="cal-weekdays" role="row">${weekdaysHtml}</div>
      <div class="cal-grid" role="grid" aria-label="${year}年${month + 1}月任务分布">${cellsHtml}</div>
      <div class="cal-legend" aria-hidden="true">
        <span class="cal-legend-item"><span class="cal-dot is-overdue"></span>逾期</span>
        <span class="cal-legend-item"><span class="cal-dot is-today"></span>今日</span>
        <span class="cal-legend-item"><span class="cal-dot is-upcoming"></span>待办</span>
        <span class="cal-legend-item"><span class="cal-dot is-done"></span>已完成</span>
        ${undatedTodo ? `<span class="cal-legend-undated">未排期待办 ${undatedTodo} 项</span>` : ''}
      </div>
    `}
    ${filterBarHtml}
  `;

  container.querySelector('[data-cal-prev]')?.addEventListener('click', onPrevMonth);
  container.querySelector('[data-cal-next]')?.addEventListener('click', onNextMonth);
  container.querySelector('[data-cal-today]')?.addEventListener('click', onToday);
  container.querySelector('[data-cal-toggle]')?.addEventListener('click', onToggleCollapse);
  container.querySelector('[data-cal-clear]')?.addEventListener('click', onClearDate);
  container.querySelector('[data-cal-create]')?.addEventListener('click', (e) => {
    onCreateForDate(e.currentTarget.dataset.calCreate);
  });
  container.querySelectorAll('[data-cal-date]').forEach((btn) => {
    btn.addEventListener('click', () => onSelectDate(btn.dataset.calDate));
  });
}
