import {
  bootstrapSuiteModule, createToastController, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=1';
import { closeDialog, el, escapeHtml, nowTimeHm, openDialog, todayIso } from '/family/family-ui.js?v=1';

const toast = createToastController('toast');
const state = { ctx: null, events: [], filter: 'all', period: 'week', resolvingId: null };

function periodStartIso(period) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (period === 'week') {
    const diff = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - diff);
    return todayIso(d);
  }
  if (period === 'month') {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  }
  return '0000-01-01';
}

function render() {
  const startIso = periodStartIso(state.period);
  const inPeriod = state.events.filter((e) => (e.record_date || '') >= startIso);
  const scoped = inPeriod.filter((e) => {
    if (state.ctx.isChild && e.member !== 'J') return false;
    if (state.filter !== 'all' && e.member !== state.filter) return false;
    return true;
  }).sort((a, b) => (b.record_date || '').localeCompare(a.record_date || '') || (b.updated_at || '').localeCompare(a.updated_at || ''));

  const sunny = scoped.filter((e) => e.kind === 'sunny');
  const sunnyStars = sunny.reduce((s, e) => s + Number(e.points || 1), 0);
  const rainyOpen = scoped.filter((e) => e.kind === 'rainy' && !e.resolved);
  const rainyCleared = scoped.filter((e) => e.kind === 'rainy' && e.resolved);

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">☀️ 晴天星星</div><div class="fam-kpi-value fam-text-accent">${sunnyStars}</div><div class="fam-kpi-sub">${sunny.length} 条好事</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">🌧️ 待销案小雨</div><div class="fam-kpi-value">${rainyOpen.length}</div><div class="fam-kpi-sub">改过后即可雨过天晴</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">🌈 雨过天晴</div><div class="fam-kpi-value fam-text-success">${rainyCleared.length}</div><div class="fam-kpi-sub">已完成销案</div></div>
  `;

  const tabs = state.ctx.isChild
    ? [{ value: 'J', label: displayMemberName('J', state.ctx.contents) }, { value: 'settings', label: '设置' }]
    : [{ value: 'all', label: '全家' }, ...memberOptions(state.ctx.contents), { value: 'settings', label: '设置' }];
  el('member-tabs').innerHTML = tabs
    .map((t) => `<button class="fam-tab ${state.filter === t.value ? 'active' : ''}" data-f="${t.value}" type="button">${escapeHtml(t.label)}</button>`)
    .join('');
  el('member-tabs').querySelectorAll('[data-f]').forEach((b) => {
    b.addEventListener('click', () => { state.filter = b.dataset.f; render(); });
  });
  el('add-btn').classList.toggle('hidden', state.filter === 'settings');
  if (state.filter === 'settings') { state.ctx.renderSettings(el('weather-list')); return; }

  if (!scoped.length) {
    el('weather-list').innerHTML = '<div class="fam-card fam-empty">当前周期还没有晴雨记录</div>';
    return;
  }

  el('weather-list').innerHTML = scoped.map((r) => {
    const isSunny = r.kind === 'sunny';
    const badge = isSunny
      ? `<span class="fam-badge fam-badge-accent">☀️ +${Number(r.points || 1)} 星</span>`
      : (r.resolved ? '<span class="fam-badge fam-badge-success">🌈 已销案</span>' : '<span class="fam-badge fam-badge-warn">🌧️ 小雨</span>');
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(r.title)} ${badge}</div>
          <div class="fam-row-meta">
            <span class="fam-badge">${escapeHtml(displayMemberName(r.member, state.ctx.contents))}</span>
            <span>${escapeHtml(r.record_date)}</span>
            ${r.note ? `<span>${escapeHtml(r.note)}</span>` : ''}
            ${r.resolved && r.resolve_note ? `<span>销案：${escapeHtml(r.resolve_note)}</span>` : ''}
          </div>
        </div>
        <div class="fam-row-actions">
          ${!isSunny && !r.resolved && !state.ctx.isChild ? `<button class="fam-btn fam-btn-sm" data-resolve="${escapeHtml(r.id)}" type="button">🌈 雨过天晴</button>` : ''}
          ${!state.ctx.isChild || (isSunny && r.created_by === state.ctx.member) ? `<button class="fam-btn fam-btn-sm fam-btn-danger" data-del="${escapeHtml(r.id)}" type="button">删除</button>` : ''}
        </div>
      </div>`;
  }).join('');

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
  el('weather-list').querySelectorAll('[data-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      if (!confirm('确认删除该记录？')) return;
      await upsertWeather(b.dataset.del, {}, 'delete');
    });
  });
}

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '同步中…');
  try {
    const evs = await store.loadDomainShards('weather/events');
    state.events = replayEventsByEntity(evs, 'weather');
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('晴雨表已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err.message || '同步失败', true);
  }
}

async function upsertWeather(id, data, op = 'upsert') {
  const { store, member, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '保存中…');
  const ev = { entity: 'weather', id, op, updated_at: new Date().toISOString(), updated_by: member, data };
  try {
    await store.upsertShardEvents(`weather/events/weather.${member}.jsonl`, [ev], `chore(weather): ${op} ${id}`);
    if (op === 'delete') state.events = state.events.filter((x) => x.id !== id);
    else {
      const idx = state.events.findIndex((x) => x.id === id);
      const next = { ...data, id, updated_at: ev.updated_at, updated_by: member };
      if (idx >= 0) state.events[idx] = next; else state.events.push(next);
    }
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(op === 'delete' ? '已删除' : '已保存');
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err.message || '保存失败', true);
  }
}

function openAdd(kind) {
  el('f-kind').value = state.ctx.isChild ? 'sunny' : kind;
  el('f-kind').disabled = state.ctx.isChild;
  const opts = state.ctx.isChild ? [{ value: 'J', label: displayMemberName('J', state.ctx.contents) }] : memberOptions(state.ctx.contents);
  el('f-member').innerHTML = opts.map((o) => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('');
  el('f-date').value = todayIso();
  el('f-points').value = 1;
  el('f-title').value = '';
  el('f-note').value = '';
  el('dlg-title').textContent = kind === 'rainy' ? '🌧️ 记一条小雨' : '☀️ 记一条晴天';
  openDialog(el('weather-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'weather', title: 'Weather', parentOnly: false, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;
  if (state.ctx.isChild) state.filter = 'J';

  el('period-select').addEventListener('change', (e) => { state.period = e.target.value; render(); });
  el('add-btn').addEventListener('click', () => openAdd('sunny'));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('weather-dialog')));
  el('resolve-cancel').addEventListener('click', () => closeDialog(el('resolve-dialog')));

  el('weather-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await upsertWeather(uid('wtr'), {
      kind: state.ctx.isChild ? 'sunny' : el('f-kind').value,
      member: el('f-member').value,
      record_date: el('f-date').value,
      points: Math.max(1, Number(el('f-points').value || 1)),
      title: el('f-title').value.trim(),
      note: el('f-note').value.trim(),
      resolved: 0,
      resolve_note: '',
      resolved_at: '',
      created_by: state.ctx.member,
    });
    closeDialog(el('weather-dialog'));
  });

  el('resolve-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const row = state.events.find((x) => x.id === state.resolvingId);
    if (!row) return;
    await upsertWeather(row.id, { ...row, resolved: 1, resolve_note: el('f-resolve-note').value.trim(), resolved_at: todayIso() });
    closeDialog(el('resolve-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'weather/events');
  if (cached.length) { state.events = replayEventsByEntity(cached, 'weather'); render(); }
  await syncRemote(cached.length > 0);
}

init();
