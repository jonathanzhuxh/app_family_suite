import { daysUntil, escapeHtml, todayIso } from '/shared/family-ui.js?v=38';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;

export function toIsoDate(year, monthIndex, day) {
  return `${String(year)}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function shiftMonth(year, monthIndex, delta) {
  const total = year * 12 + monthIndex + delta;
  return {
    year: Math.floor(total / 12),
    month: ((total % 12) + 12) % 12,
  };
}

export function cleanIsoDate(raw) {
  const s = String(raw || '').trim();
  return ISO_DATE_RE.test(s) ? s.slice(0, 10) : '';
}

export function taskCalendarDate(task) {
  const raw = task?.status === 'done'
    ? (task?.target_date || task?.completed_date || '')
    : (task?.target_date || '');
  return cleanIsoDate(raw);
}

export function buildMonthCells(year, monthIndex) {
  const firstOfMonth = new Date(year, monthIndex, 1);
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
      cells.push({ iso: toIsoDate(prev.year, prev.month, day), day, inMonth: false, isWeekend });
    } else if (i < startOffset + daysInMonth) {
      const day = i - startOffset + 1;
      cells.push({ iso: toIsoDate(year, monthIndex, day), day, inMonth: true, isWeekend });
    } else {
      const day = i - startOffset - daysInMonth + 1;
      cells.push({ iso: toIsoDate(next.year, next.month, day), day, inMonth: false, isWeekend });
    }
  }
  return cells;
}

export function milestoneLabelForYear(item, year) {
  const startYear = Number(item?.start_year);
  if (!Number.isInteger(startYear) || startYear <= 0 || year < startYear) return '';
  const diff = year - startYear;
  if (item.kind === 'birthday') return diff === 0 ? '出生' : `${diff} 岁`;
  if (item.kind === 'anniversary' || item.kind === 'other') return diff === 0 ? '起始年' : `${diff} 周年`;
  return '';
}

export function collectEventsByDate({
  cells,
  layers,
  dates,
  journals,
  tasks,
  vaults,
  medical,
  isChild,
}) {
  const map = new Map();
  const yearsInView = new Set(cells.map((c) => Number(c.iso.slice(0, 4))));
  const push = (iso, ev) => {
    if (!iso) return;
    let list = map.get(iso);
    if (!list) { list = []; map.set(iso, list); }
    list.push(ev);
  };

  if (layers.dates) {
    for (const d of dates || []) {
      const md = String(d?.month_day || '').trim();
      if (!/^\d{2}-\d{2}$/.test(md)) continue;
      for (const yr of yearsInView) {
        const iso = `${yr}-${md}`;
        const ms = milestoneLabelForYear(d, yr);
        push(iso, {
          layer: 'dates',
          tone: d.kind === 'birthday' ? 'birthday' : 'date',
          title: ms ? `${d.title}（${ms}）` : d.title,
          rawTitle: d.title,
          milestone: ms,
          item: d,
        });
      }
    }
  }

  if (layers.journal) {
    for (const j of journals || []) {
      const iso = cleanIsoDate(j?.record_date);
      if (!iso) continue;
      push(iso, {
        layer: 'journal',
        tone: 'journal',
        title: j.title || '成长日志',
        item: j,
      });
    }
  }

  if (!isChild && layers.tasks) {
    for (const t of tasks || []) {
      const iso = taskCalendarDate(t);
      if (!iso) continue;
      let tone = 'task';
      if (t.status === 'done') tone = 'task-done';
      else {
        const diff = daysUntil(iso);
        if (diff !== null && diff < 0) tone = 'task-overdue';
      }
      push(iso, {
        layer: 'tasks',
        tone,
        title: t.title || '未命名任务',
        item: t,
      });
    }
  }

  if (!isChild && layers.vault) {
    for (const v of vaults || []) {
      if (!['id_doc', 'bank_card', 'contract'].includes(v?.category)) continue;
      const iso = cleanIsoDate(v?.expiry_date);
      if (!iso) continue;
      push(iso, {
        layer: 'vault',
        tone: 'vault',
        title: `${v.title} 到期`,
        item: v,
      });
    }
  }

  if (!isChild && layers.health) {
    for (const h of medical || []) {
      const iso = cleanIsoDate(h?.record_date);
      if (!iso) continue;
      push(iso, {
        layer: 'health',
        tone: 'health',
        title: h.item || '医疗记录',
        item: h,
      });
    }
  }

  const order = { birthday: 0, date: 1, 'task-overdue': 2, task: 3, vault: 4, health: 5, journal: 6, 'task-done': 7 };
  for (const list of map.values()) {
    list.sort((a, b) => (order[a.tone] ?? 9) - (order[b.tone] ?? 9));
  }
  return map;
}

export function renderCalendarGrid(container, {
  year,
  month,
  selectedDate,
  eventsByDate,
  onPrevMonth,
  onNextMonth,
  onToday,
  onSelectDate,
}) {
  if (!container) return;
  const today = todayIso();
  const cells = buildMonthCells(year, month);
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`;

  let monthCount = 0;
  for (const [iso, list] of eventsByDate.entries()) {
    if (iso.startsWith(monthPrefix)) monthCount += list.length;
  }

  const weekdaysHtml = WEEKDAYS.map((w, idx) => (
    `<div class="cal-weekday${idx >= 5 ? ' is-weekend' : ''}" role="columnheader">${w}</div>`
  )).join('');

  const cellsHtml = cells.map((cell) => {
    const dayEvents = eventsByDate.get(cell.iso) || [];
    const isToday = cell.iso === today;
    const isSelected = cell.iso === selectedDate;
    const cls = ['cal-cell'];
    if (!cell.inMonth) cls.push('is-outside');
    if (cell.isWeekend) cls.push('is-weekend');
    if (isToday) cls.push('is-today');
    if (isSelected) cls.push('is-selected');
    if (dayEvents.length) cls.push('has-events');

    const visibleChips = dayEvents.slice(0, 2);
    const overflowCount = dayEvents.length - visibleChips.length;
    const chipsHtml = visibleChips.map((ev) => (
      `<span class="cal-chip tone-${escapeHtml(ev.tone)}">${escapeHtml(ev.title)}</span>`
    )).join('');
    const moreHtml = overflowCount > 0 ? `<span class="cal-more">+${overflowCount} 项</span>` : '';

    const visibleDots = dayEvents.slice(0, 4);
    const dotsHtml = visibleDots.map((ev) => (
      `<span class="cal-dot tone-${escapeHtml(ev.tone)}" aria-hidden="true"></span>`
    )).join('') + (dayEvents.length > 4 ? '<span class="cal-dot-more" aria-hidden="true">+</span>' : '');

    const [y, m, d] = cell.iso.split('-').map(Number);
    const aria = dayEvents.length
      ? `${y}年${m}月${d}日，${dayEvents.length} 条记录`
      : `${y}年${m}月${d}日`;

    return `
      <button
        class="${cls.join(' ')}"
        type="button"
        data-cal-date="${cell.iso}"
        aria-pressed="${String(isSelected)}"
        aria-label="${escapeHtml(aria)}">
        <span class="cal-cell-top">
          <span class="cal-day-num">${cell.day}</span>
        </span>
        ${dayEvents.length ? `<span class="cal-chips">${chipsHtml}${moreHtml}</span><span class="cal-dots">${dotsHtml}</span>` : ''}
      </button>`;
  }).join('');

  container.innerHTML = `
    <div class="cal-header">
      <div class="cal-title-group">
        <h2 class="cal-title">${year}年${month + 1}月</h2>
        <span class="cal-summary">本月 ${monthCount} 项记录</span>
      </div>
      <div class="cal-controls">
        <button class="fam-btn fam-btn-sm cal-nav-btn" data-cal-prev type="button" aria-label="上一月" title="上一月">‹</button>
        <button class="fam-btn fam-btn-sm" data-cal-today type="button">今天</button>
        <button class="fam-btn fam-btn-sm cal-nav-btn" data-cal-next type="button" aria-label="下一月" title="下一月">›</button>
      </div>
    </div>
    <div class="cal-weekdays" role="row">${weekdaysHtml}</div>
    <div class="cal-grid" role="grid" aria-label="${year}年${month + 1}月家庭日历">${cellsHtml}</div>
  `;

  container.querySelector('[data-cal-prev]')?.addEventListener('click', onPrevMonth);
  container.querySelector('[data-cal-next]')?.addEventListener('click', onNextMonth);
  container.querySelector('[data-cal-today]')?.addEventListener('click', onToday);
  container.querySelectorAll('[data-cal-date]').forEach((btn) => {
    btn.addEventListener('click', () => onSelectDate(btn.dataset.calDate));
  });
}
