import {
  bootstrapSuiteModule, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=48';
import { applyEventToList, createDomainController } from '/shared/suite-domain.js?v=48';
import {
  closeDialog, createToastController, el, escapeHtml, openDialog, todayIso,
} from '/shared/family-ui.js?v=48';
import { WEATHER_KIND_LABELS } from '/shared/family-enums.js?v=48';

const VALID_KINDS = new Set(['sunny', 'rainy', 'moderate_rain', 'heavy_rain']);
const isRainyKind = (kind) => kind === 'rainy' || kind === 'moderate_rain' || kind === 'heavy_rain';
const recordCreator = (r) => r?.created_by || r?.updated_by || '';
const canEditRecord = (r) => !state.ctx.isChild && (!r || !isRainyKind(r.kind) || recordCreator(r) === state.ctx.member);
const isPendingResolve = (r) => r && isRainyKind(r.kind) && !r.resolved && r.resolve_status === 'pending';
const isRejectedResolve = (r) => r && isRainyKind(r.kind) && !r.resolved && r.resolve_status === 'rejected';

function kindBadge(r) {
  if (r.kind === 'sunny') {
    return `<span class="fam-badge fam-badge-accent">+${Number(r.points || 1)} 星</span>`;
  }
  const label = WEATHER_KIND_LABELS[r.kind] || '滴答小雨';
  if (r.resolved) {
    return `<span class="fam-badge fam-badge-success">已销案 · ${escapeHtml(label)}</span>`;
  }
  if (isPendingResolve(r)) {
    return `<span class="fam-badge fam-badge-accent">待批准销案 · ${escapeHtml(label)}</span>`;
  }
  if (isRejectedResolve(r)) {
    return `<span class="fam-badge fam-badge-danger">销案已驳回 · ${escapeHtml(label)}</span>`;
  }
  const cls = r.kind === 'heavy_rain' ? 'fam-badge-danger' : 'fam-badge-warn';
  return `<span class="fam-badge ${cls}">${escapeHtml(label)}</span>`;
}

const toast = createToastController('toast');
const state = {
  ctx: null,
  events: [],
  initialSyncPending: false,
  filter: 'all',
  kindFilter: 'all',
  period: 'all',
  search: '',
  editingId: null,
  resolvingId: null,
};

const domain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'weather/events',
  shardPrefix: 'weather',
  entity: 'weather',
  label: '晴雨表',
  toast,
  onSyncSuccess: (evs) => {
    state.initialSyncPending = false;
    state.events = replayEventsByEntity(evs, 'weather');
    render();
  },
  onWriteSuccess: (ev) => {
    state.events = applyEventToList(state.events, ev);
    render();
  },
});

function periodBounds(period) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const today = todayIso(d);
  if (period === 'week') {
    const diff = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - diff);
    return { start: todayIso(d), end: today };
  }
  if (period === 'month') {
    return { start: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`, end: today };
  }
  return { start: '0000-01-01', end: '9999-12-31' };
}

function renderActions(r) {
  if (state.ctx.isChild) return '';
  const isSunny = r.kind === 'sunny';
  const editable = canEditRecord(r);
  const pending = isPendingResolve(r);
  const creator = recordCreator(r);
  const creatorName = displayMemberName(creator, state.ctx.contents);
  const btns = [];

  if (!isSunny && !r.resolved) {
    if (pending) {
      if (editable) {
        btns.push(`<button class="fam-btn fam-btn-sm fam-btn-primary" data-approve="${escapeHtml(r.id)}" type="button">批准销案</button>`);
        btns.push(`<button class="fam-btn fam-btn-sm" data-reject="${escapeHtml(r.id)}" type="button">驳回</button>`);
      } else {
        btns.push(`<span class="fam-muted">待${escapeHtml(creatorName)}批准</span>`);
      }
    } else {
      btns.push(`<button class="fam-btn fam-btn-sm" data-resolve="${escapeHtml(r.id)}" type="button">雨过天晴</button>`);
    }
  }
  if (editable) {
    btns.push(`<button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(r.id)}" type="button">编辑</button>`);
  }
  return btns.length ? `<div class="fam-row-actions">${btns.join('')}</div>` : '';
}

function render() {
  const { start, end } = periodBounds(state.period);
  const memberScoped = state.events.filter((e) => {
    const rd = e.record_date || '';
    if (rd < start || rd > end) return false;
    if (state.ctx.isChild && e.member !== 'J') return false;
    if (state.filter !== 'all' && e.member !== state.filter) return false;
    return true;
  });

  const sunnyCount = memberScoped.filter((e) => e.kind === 'sunny').length;
  const lightRainCount = memberScoped.filter((e) => e.kind === 'rainy' && !e.resolved).length;
  const moderateRainCount = memberScoped.filter((e) => e.kind === 'moderate_rain' && !e.resolved).length;
  const heavyRainCount = memberScoped.filter((e) => e.kind === 'heavy_rain' && !e.resolved).length;

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">艳阳高照</div><div class="fam-kpi-value fam-text-accent">${sunnyCount}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">滴答小雨</div><div class="fam-kpi-value">${lightRainCount}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">绵绵中雨</div><div class="fam-kpi-value">${moderateRainCount}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">倾盆大雨</div><div class="fam-kpi-value fam-text-danger">${heavyRainCount}</div></div>
  `;

  const subnavEl = el('weatherSubnav');
  const tabsEl = el('member-tabs');
  if (state.ctx.isChild) {
    if (subnavEl) subnavEl.hidden = true;
    tabsEl.classList.add('hidden');
  } else {
    if (subnavEl) subnavEl.hidden = false;
    tabsEl.classList.remove('hidden');
    const tabs = [{ value: 'all', label: '全家' }, ...memberOptions(state.ctx.contents)];
    tabsEl.innerHTML = tabs
      .map((t) => {
        const active = state.filter === t.value;
        return `<button class="fam-tab ${active ? 'active' : ''}" data-f="${t.value}" role="tab" aria-selected="${active}" type="button">${escapeHtml(t.label)}</button>`;
      })
      .join('');
    tabsEl.querySelectorAll('[data-f]').forEach((b) => {
      if (b.dataset.f === state.filter && window.innerWidth <= 820) {
        b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
      }
      b.addEventListener('click', () => { state.filter = b.dataset.f; render(); });
    });
  }

  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const scoped = memberScoped
    .filter((e) => {
      if (state.kindFilter === 'sunny') return e.kind === 'sunny';
      if (state.kindFilter === 'rainy_all') return isRainyKind(e.kind);
      if (state.kindFilter === 'rainy') return e.kind === 'rainy';
      if (state.kindFilter === 'moderate_rain') return e.kind === 'moderate_rain';
      if (state.kindFilter === 'heavy_rain') return e.kind === 'heavy_rain';
      if (state.kindFilter === 'rainy_open') return isRainyKind(e.kind) && !e.resolved;
      return true;
    })
    .filter((e) => {
      if (!q) return true;
      const memberName = displayMemberName(e.member, state.ctx.contents);
      const hay = `${e.title || ''} ${e.note || ''} ${e.resolve_note || ''} ${memberName} ${e.record_date || ''} ${e.resolved_date || ''}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (b.record_date || '').localeCompare(a.record_date || '') || (b.updated_at || '').localeCompare(a.updated_at || ''));

  if (!scoped.length) {
    const emptyText = state.initialSyncPending && !state.events.length
      ? '正在同步数据…'
      : (q ? `未找到与「${escapeHtml(qRaw)}」匹配的记录` : '当前筛选下还没有晴雨记录');
    el('weather-list').innerHTML = `<div class="fam-card fam-empty">${emptyText}</div>`;
    return;
  }

  el('weather-list').innerHTML = scoped.map((r) => {
    const badge = kindBadge(r);
    const reqName = r.resolve_requested_by ? displayMemberName(r.resolve_requested_by, state.ctx.contents) : '';
    const resolveMeta = r.resolved && r.resolve_note
      ? `<span>销案：${escapeHtml(r.resolve_note)}${r.resolved_date ? `（${escapeHtml(r.resolved_date)}）` : ''}</span>`
      : isPendingResolve(r)
        ? `<span>销案申请${reqName ? `（${escapeHtml(reqName)}${r.resolve_requested_date ? ` · ${escapeHtml(r.resolve_requested_date)}` : ''}）` : ''}：${escapeHtml(r.resolve_note || '')}</span>`
        : isRejectedResolve(r) && r.resolve_note
          ? `<span>已驳回申请：${escapeHtml(r.resolve_note)}</span>`
          : '';
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(r.title)} ${badge}</div>
          <div class="fam-row-meta">
            <span class="fam-badge">${escapeHtml(displayMemberName(r.member, state.ctx.contents))}</span>
            <span>${escapeHtml(r.record_date)}</span>
            ${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}
            ${resolveMeta}
          </div>
        </div>
        ${renderActions(r)}
      </div>`;
  }).join('');

  if (!state.ctx.isChild) {
    el('weather-list').querySelectorAll('[data-resolve]').forEach((b) => {
      b.addEventListener('click', () => {
        const row = state.events.find((x) => x.id === b.dataset.resolve);
        if (!row) return;
        const needApproval = isRainyKind(row.kind) && !canEditRecord(row);
        const creatorName = displayMemberName(recordCreator(row), state.ctx.contents);
        state.resolvingId = row.id;
        el('resolve-title').textContent = needApproval ? `申请雨过天晴（需${creatorName}批准）` : '雨过天晴（销案改过）';
        el('resolve-submit').textContent = needApproval ? '提交申请' : '确认销案';
        el('resolve-target').textContent = `「${row.title}」（${displayMemberName(row.member, state.ctx.contents)}）`;
        el('f-resolve-note').value = '';
        openDialog(el('resolve-dialog'));
      });
    });
    el('weather-list').querySelectorAll('[data-approve]').forEach((b) => {
      b.addEventListener('click', async () => {
        const row = state.events.find((x) => x.id === b.dataset.approve);
        if (!row || !canEditRecord(row)) return;
        const ok = await domain.saveEvent(row.id, {
          ...row,
          resolved: 1,
          resolve_status: '',
          resolved_date: todayIso(),
          created_by: recordCreator(row),
        }, { busyTarget: b });
        if (ok) toast('已批准销案');
      });
    });
    el('weather-list').querySelectorAll('[data-reject]').forEach((b) => {
      b.addEventListener('click', async () => {
        const row = state.events.find((x) => x.id === b.dataset.reject);
        if (!row || !canEditRecord(row)) return;
        const ok = await domain.saveEvent(row.id, {
          ...row,
          resolved: 0,
          resolve_status: 'rejected',
          resolved_date: '',
          created_by: recordCreator(row),
        }, { busyTarget: b });
        if (ok) toast('已驳回销案申请');
      });
    });
    el('weather-list').querySelectorAll('[data-edit]').forEach((b) => {
      b.addEventListener('click', () => {
        const row = state.events.find((x) => x.id === b.dataset.edit);
        if (!canEditRecord(row)) return;
        openModal(row);
      });
    });
  }
}

function syncKindFields() {
  const kind = el('f-kind').value;
  const isSunny = kind === 'sunny';
  el('points-wrap').classList.toggle('hidden', !isSunny);
  if (!state.editingId) {
    const label = WEATHER_KIND_LABELS[kind] || '艳阳高照';
    el('dlg-title').textContent = `记一条${label}`;
  }
}

function openModal(row = null) {
  if (state.ctx.isChild) return;
  if (row && !canEditRecord(row)) {
    toast('仅记录提交人可编辑此雨天记录', true);
    return;
  }
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑晴雨记录' : '记一条艳阳高照';
  el('f-kind').value = row?.kind || 'sunny';
  const opts = memberOptions(state.ctx.contents);
  el('f-member').innerHTML = opts.map((o) => `<option value="${o.value}" ${(row?.member || 'J') === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
  el('f-date').value = row?.record_date || todayIso();
  el('f-points').value = String(Math.min(10, Math.max(1, Math.trunc(Number(row?.points || 1)))));
  el('f-title').value = row?.title || '';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  syncKindFields();
  openDialog(el('weather-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'weather',
    title: 'Weather',
    parentOnly: false,
    onSync: () => domain.syncRemote(false),
    search: {
      placeholder: '搜索标题、备注、销案说明、成员或日期…',
      ariaLabel: '搜索晴雨记录',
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

  if (state.ctx.isChild) {
    state.filter = 'J';
    el('add-btn').hidden = true;
  } else {
    el('add-btn').hidden = false;
  }

  el('kind-filter').addEventListener('change', (e) => { state.kindFilter = e.target.value; render(); });
  el('period-select').addEventListener('change', (e) => { state.period = e.target.value; render(); });
  el('f-kind').addEventListener('change', syncKindFields);
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('weather-dialog')));
  el('resolve-cancel').addEventListener('click', () => closeDialog(el('resolve-dialog')));

  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || state.ctx.isChild) return;
    const existing = state.events.find((x) => x.id === state.editingId);
    if (!canEditRecord(existing)) { toast('仅记录提交人可删除此雨天记录', true); return; }
    if (!confirm('确认删除该记录？')) return;
    const ok = await domain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('weather-form') });
    if (ok) closeDialog(el('weather-dialog'));
  });

  el('weather-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.ctx.isChild) return;
    const existing = state.editingId ? state.events.find((x) => x.id === state.editingId) : null;
    if (existing && !canEditRecord(existing)) {
      toast('仅记录提交人可编辑此雨天记录', true);
      return;
    }
    const title = el('f-title').value.trim();
    if (!title) { toast('请填写事件描述', true); return; }
    const rawKind = el('f-kind').value;
    const kind = VALID_KINDS.has(rawKind) ? rawKind : 'sunny';
    const rainy = isRainyKind(kind);
    const rawPts = Number(el('f-points').value || 1);
    const points = kind === 'sunny' ? Math.min(10, Math.max(1, Math.trunc(Number.isFinite(rawPts) ? rawPts : 1))) : 1;
    const ok = await domain.saveEvent(state.editingId || uid('wtr'), {
      kind,
      member: el('f-member').value,
      record_date: el('f-date').value,
      points,
      title,
      note: el('f-note').value.trim(),
      resolved: rainy ? (existing?.resolved ? 1 : 0) : 0,
      resolve_note: rainy ? (existing?.resolve_note || '') : '',
      resolved_date: rainy ? (existing?.resolved_date || '') : '',
      resolve_status: rainy ? (existing?.resolve_status || '') : '',
      resolve_requested_by: rainy ? (existing?.resolve_requested_by || '') : '',
      resolve_requested_date: rainy ? (existing?.resolve_requested_date || '') : '',
      created_by: existing ? recordCreator(existing) : state.ctx.member,
    }, { busyTarget: el('weather-form') });
    if (ok) closeDialog(el('weather-dialog'));
  });

  el('resolve-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.ctx.isChild) return;
    const row = state.events.find((x) => x.id === state.resolvingId);
    if (!row) return;
    const note = el('f-resolve-note').value.trim();
    if (!note) { toast('请填写改过或补偿动作', true); return; }
    const needApproval = isRainyKind(row.kind) && !canEditRecord(row);
    const ok = await domain.saveEvent(row.id, needApproval ? {
      ...row,
      resolved: 0,
      resolve_status: 'pending',
      resolve_note: note,
      resolve_requested_by: state.ctx.member,
      resolve_requested_date: todayIso(),
      resolved_date: '',
      created_by: recordCreator(row),
    } : {
      ...row,
      resolved: 1,
      resolve_status: '',
      resolve_note: note,
      resolved_date: todayIso(),
      created_by: recordCreator(row),
    }, { busyTarget: el('resolve-form') });
    if (ok) {
      toast(needApproval ? '已提交销案申请，等待提交人批准' : '已销案');
      closeDialog(el('resolve-dialog'));
    }
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'weather/events');
  state.events = replayEventsByEntity(cached, 'weather');
  state.initialSyncPending = cached.length === 0;
  render();
  try {
    await domain.syncRemote(cached.length > 0);
  } finally {
    if (state.initialSyncPending) {
      state.initialSyncPending = false;
      render();
    }
  }
}

init();
