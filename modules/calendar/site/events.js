import { displayMemberName } from '/frame/suite-bootstrap.js?v=69';
import { HEALTH_RECORD_TYPE_LABELS, VAULT_CATEGORY_LABELS, labelFor } from '/frame/family-enums.js?v=69';
import { daysUntil, matchesSearch } from '/frame/family-ui.js?v=69';

export const KIND_LABELS = Object.freeze({
  birthday: '生日',
  anniversary: '纪念日',
  holiday: '节日',
  other: '其他',
});

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;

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

export function milestoneLabelForYear(item, year) {
  const startYear = Number(item?.start_year);
  if (!Number.isInteger(startYear) || startYear <= 0 || year < startYear) return '';
  const diff = year - startYear;
  if (item.kind === 'birthday') return diff === 0 ? '出生' : `${diff} 岁`;
  if (item.kind === 'anniversary' || item.kind === 'other') return diff === 0 ? '起始年' : `${diff} 周年`;
  return '';
}

export function formatDayRel(iso) {
  const diff = daysUntil(iso);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === -1) return '昨天';
  if (diff !== null && diff > 1) return `${diff} 天后`;
  if (diff !== null && diff < -1) return `${-diff} 天前`;
  return '';
}

export function nextAnnualOccurrence(monthDay) {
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

export function collectEventsByDate({
  cells = [],
  years = [],
  layers,
  dates,
  journals,
  tasks,
  vaults,
  medical,
  isChild,
}) {
  const map = new Map();
  const yearsInView = new Set([
    ...cells.map((c) => Number(c.iso.slice(0, 4))),
    ...years.filter((y) => Number.isInteger(y)),
  ]);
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

export function eventMemberText(ev, contents) {
  const { layer, item } = ev;
  if (layer === 'dates' || layer === 'vault') {
    return displayMemberName(item?.member || 'family', contents);
  }
  if (layer === 'journal') {
    return displayMemberName(item?.created_by || item?.updated_by || 'Jonathan', contents);
  }
  if (layer === 'health') {
    return displayMemberName(item?.member || 'Jerry', contents);
  }
  if (layer === 'tasks' && item?.member) {
    return displayMemberName(item.member, contents);
  }
  return '';
}

export function filterEventsMapBySearch(eventsByDate, query, contents) {
  if (!String(query ?? '').trim()) return eventsByDate;
  const out = new Map();
  for (const [iso, list] of eventsByDate.entries()) {
    const matched = list.filter((ev) => {
      const item = ev.item || {};
      const noteFields = ev.layer === 'journal'
        ? [item.content]
        : (ev.layer === 'health' ? [item.clinic, item.note] : [item.note]);
      return matchesSearch([
        ev.title,
        ...noteFields,
        iso,
        item.record_date,
        item.target_date,
        item.completed_date,
        item.expiry_date,
        item.month_day,
        item.start_year,
        eventMemberText(ev, contents),
      ], query);
    });
    if (matched.length) out.set(iso, matched);
  }
  return out;
}

export function countEventsInPrefix(eventsByDate, prefix) {
  let n = 0;
  for (const [iso, list] of eventsByDate.entries()) {
    if (iso.startsWith(prefix)) n += list.length;
  }
  return n;
}

export function countEventsInDays(eventsByDate, days) {
  let n = 0;
  for (const d of days) n += (eventsByDate.get(d.iso) || []).length;
  return n;
}

export function buildAgendaGroups({
  layers,
  dates,
  journals,
  tasks,
  vaults,
  medical,
  isChild,
  contents,
  query = '',
}) {
  const overdue = [];
  const todayList = [];
  const next30 = [];
  const later = [];
  const importantDates = [];
  const pastJournals = [];
  const pastHealth = [];

  const matchesAgenda = (entry) => matchesSearch(
    [entry.title, entry.searchNote ?? entry.note, entry.iso, entry.dateText, entry.member],
    query,
  );

  const pushTimed = (entry) => {
    if (!matchesAgenda(entry)) return;
    if (entry.days < 0) overdue.push(entry);
    else if (entry.days === 0) todayList.push(entry);
    else if (entry.days <= 30) next30.push(entry);
    else later.push(entry);
  };

  if (layers.dates) {
    for (const d of dates) {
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
        member: displayMemberName(d.member || 'family', contents),
        href: null,
      };
      if (!matchesAgenda(entry)) continue;
      importantDates.push(entry);
      if (occ.days === 0) todayList.push(entry);
    }
  }

  if (layers.journal) {
    for (const j of journals) {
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
        member: displayMemberName(j.created_by || j.updated_by || 'Jonathan', contents),
        href: '/modules/journal/',
      };
      if (diff < 0) {
        if (matchesAgenda(entry)) pastJournals.push(entry);
      } else {
        pushTimed(entry);
      }
    }
  }

  if (!isChild && layers.tasks) {
    for (const t of tasks) {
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
        member: t.member ? displayMemberName(t.member, contents) : '',
        href: '/modules/tasks/',
      });
    }
  }

  if (!isChild && layers.vault) {
    for (const v of vaults) {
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
        member: displayMemberName(v.member || 'family', contents),
        href: '/modules/vault/',
      });
    }
  }

  if (!isChild && layers.health) {
    for (const h of medical) {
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
        member: displayMemberName(h.member || 'Jerry', contents),
        href: '/modules/health/',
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
