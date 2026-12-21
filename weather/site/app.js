import {
  bootstrapSuiteModule, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=10';
import { createDomainController } from '/shared/suite-domain.js?v=10';
import {
  closeDialog, createToastController, el, escapeHtml, openDialog, todayIso,
} from '/shared/family-ui.js?v=10';

const toast = createToastController('toast');
const state = {
  ctx: null,
  events: [],
  filter: 'all',
  kindFilter: 'all',
  period: 'week',
  editingId: null,
  resolvingId: null,
};

function applyEventLocal(ev) {
  if (ev.op === 'delete') {
    state.events = state.events.filter((x) => x.id !== ev.id);
  } else {
    const next = { ...ev.data, id: ev.id, updated_at: ev.updated_at, updated_by: ev.updated_by };
    const idx = state.events.findIndex((x) => x.id === ev.id);
    if (idx >= 0) state.events[idx] = next;
    else state.events.push(next);
  }
}

const domain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'weather/events',
  shardPrefix: 'weather',
  entity: 'weather',
  label: '晴雨表',
  toast,
  onSyncSuccess: (evs) => {
    state.events = replayEventsByEntity(evs, 'weather');
    render();
  },
  onWriteSuccess: (ev) => {
    applyEventLocal(ev);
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

function render() {
  const { start, end } = periodBounds(state.period);
  const memberScoped = state.events.filter((e) => {
    const rd = e.record_date || '';
    if (rd < start || rd > end) return false;
    if (state.ctx.isChild && e.member !== 'J') return false;
    if (state.filter !== 'all' && e.member !== state.filter) return false;
    return true;
  });

  const sunny = memberScoped.filter((e) => e.kind === 'sunny');
  const sunnyStars = sunny.reduce((s, e) => s + Number(e.points || 1), 0);
  const rainyOpen = memberScoped.filter((e) => e.kind === 'rainy' && !e.resolved);
  const rainyCleared = memberScoped.filter((e) => e.kind === 'rainy' && e.resolved);

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">晴天星星</div><div class="fam-kpi-value fam-text-accent">${sunnyStars}</div><div class="fam-kpi-sub">${sunny.length} 条好评</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">待销案小雨</div><div class="fam-kpi-value">${rainyOpen.length}</div><div class="fam-kpi-sub">改过后即可雨过天晴</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">雨过天晴</div><div class="fam-kpi-value fam-text-success">${rainyCleared.length}</div><div class="fam-kpi-sub">已完成销案</div></div>
  `;

  const tabsEl = el('member-tabs');
  if (state.ctx.isChild) {
    tabsEl.classList.add('hidden');
  } else {
    tabsEl.classList.remove('hidden');
    const tabs = [{ value: 'all', label: '全家' }, ...memberOptions(state.ctx.contents)];
    tabsEl.innerHTML = tabs
      .map((t) => {
        const active = state.filter === t.value;
        return `<button class="fam-tab ${active ? 'active' : ''}" data-f="${t.value}" role="tab" aria-selected="${active}" type="button">${escapeHtml(t.label)}</button>`;
      })
      .join('');
    tabsEl.querySelectorAll('[data-f]').forEach((b) => {
      b.addEventListener('click', () => { state.filter = b.dataset.f; render(); });
    });
  }

  const scoped = memberScoped
    .filter((e) => {
      if (state.kindFilter === 'sunny') return e.kind === 'sunny';
      if (state.kindFilter === 'rainy') return e.kind === 'rainy';
      if (state.kindFilter === 'rainy_open') return e.kind === 'rainy' && !e.resolved;
      return true;
    })
    .sort((a, b) => (b.record_date || '').localeCompare(a.record_date || '') || (b.updated_at || '').localeCompare(a.updated_at || ''));

  if (!scoped.length) {
    el('weather-list').innerHTML = '<div class="fam-card fam-empty">当前筛选下还没有晴雨记录</div>';
    return;
  }

  el('weather-list').innerHTML = scoped.map((r) => {
    const isSunny = r.kind === 'sunny';
    const badge = isSunny
      ? `<span class="fam-badge fam-badge-accent">+${Number(r.points || 1)} 星</span>`
      : (r.resolved ? '<span class="fam-badge fam-badge-success">已销案</span>' : '<span class="fam-badge fam-badge-warn">小雨</span>');
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(r.title)} ${badge}</div>
          <div class="fam-row-meta">
            <span class="fam-badge">${escapeHtml(displayMemberName(r.member, state.ctx.contents))}</span>
            <span>${escapeHtml(r.record_date)}</span>
            ${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}
            ${r.resolved && r.resolve_note ? `<span>销案：${escapeHtml(r.resolve_note)}${r.resolved_date ? `（${escapeHtml(r.resolved_date)}）` : ''}</span>` : ''}
          </div>
        </div>
        ${state.ctx.isChild ? '' : `
          <div class="fam-row-actions">
            ${!isSunny && !r.resolved ? `<button class="fam-btn fam-btn-sm" data-resolve="${escapeHtml(r.id)}" type="button">雨过天晴</button>` : ''}
            <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(r.id)}" type="button">编辑</button>
          </div>
        `}
      </div>`;
  }).join('');

  if (!state.ctx.isChild) {
    el('weather-list').querySelectorAll('[data-resolve]').forEach((b) => {
      b.addEventListener('click', () => {
        const row = state.events.find((x) => x.id === b.dataset.resolve);
        if (!row) return;
        state.resolvingId = row.id;
        el('resolve-target').textContent = `「${row.title}」（${displayMemberName(row.member, state.ctx.contents)}）`;
        el('f-resolve-note').value = '';
        openDialog(el('resolve-dialog'));
      });
    });
    el('weather-list').querySelectorAll('[data-edit]').forEach((b) => {
      b.addEventListener('click', () => openModal(state.events.find((x) => x.id === b.dataset.edit)));
    });
  }
}

function syncKindFields() {
  const isSunny = el('f-kind').value === 'sunny';
  el('points-wrap').classList.toggle('hidden', !isSunny);
  if (!state.editingId) {
    el('dlg-title').textContent = isSunny ? '记一条晴天' : '记一条小雨';
  }
}

function openModal(row = null) {
  if (state.ctx.isChild) return;
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑晴雨记录' : '记一条晴天';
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
    if (!state.editingId || state.ctx.isChild || !confirm('确认删除该记录？')) return;
    const ok = await domain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('weather-form') });
    if (ok) closeDialog(el('weather-dialog'));
  });

  el('weather-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.ctx.isChild) return;
    const title = el('f-title').value.trim();
    if (!title) { toast('请填写事件描述', true); return; }
    const kind = el('f-kind').value === 'rainy' ? 'rainy' : 'sunny';
    const rawPts = Number(el('f-points').value || 1);
    const points = kind === 'sunny' ? Math.min(10, Math.max(1, Math.trunc(Number.isFinite(rawPts) ? rawPts : 1))) : 1;
    const existing = state.editingId ? state.events.find((x) => x.id === state.editingId) : null;
    const ok = await domain.saveEvent(state.editingId || uid('wtr'), {
      kind,
      member: el('f-member').value,
      record_date: el('f-date').value,
      points,
      title,
      note: el('f-note').value.trim(),
      resolved: kind === 'rainy' ? (existing?.resolved ? 1 : 0) : 0,
      resolve_note: kind === 'rainy' ? (existing?.resolve_note || '') : '',
      resolved_date: kind === 'rainy' ? (existing?.resolved_date || '') : '',
      created_by: existing?.created_by || state.ctx.member,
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
    const ok = await domain.saveEvent(row.id, {
      ...row,
      resolved: 1,
      resolve_note: note,
      resolved_date: todayIso(),
    }, { busyTarget: el('resolve-form') });
    if (ok) closeDialog(el('resolve-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'weather/events');
  state.events = replayEventsByEntity(cached, 'weather');
  render();
  await domain.syncRemote(cached.length > 0);
}

init();
