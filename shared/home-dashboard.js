import {
  FamilyGitHubStore, parseJsonl, parseTsMs, sortEvents,
} from './family-db.js?v=38';
import { formatMinorMoney, fromMinor } from './family-enums.js?v=38';
import { daysUntil, escapeHtml, nowTimeHm, todayIso } from './family-ui.js?v=38';
import { replayEventsByEntity } from './suite-bootstrap.js?v=38';

const HIDE_FINANCE_KEY = 'jz-family-hide-finance';
const DASH_COLLAPSED_KEY = 'jz-family-dash-collapsed';

function readBoolPref(key, fallback = false) {
  try { return localStorage.getItem(key) === '1'; } catch { return fallback; }
}

function writeBoolPref(key, val) {
  try { localStorage.setItem(key, val ? '1' : '0'); } catch {}
}

function parseJsonSafe(text, fallback) {
  try { return JSON.parse(text || ''); } catch { return fallback; }
}

function replayFinanceLedger(events) {
  const live = new Map();
  for (const ev of sortEvents(events || [])) {
    if (!ev?.id) continue;
    if (ev.op === 'delete') live.delete(ev.id);
    else live.set(ev.id, ev);
  }
  return [...live.values()];
}

function computeMonthlyFinance(fxDoc, budgetsDoc, ledgerEvents, ym) {
  const fxMap = new Map([['SGD', 1.0]]);
  const fxScaleMap = new Map();
  for (const r of fxDoc?.rates || []) {
    if (!r?.currency) continue;
    const code = String(r.currency).toUpperCase();
    const rate = Number(r.to_sgd);
    if (Number.isFinite(rate) && rate > 0) fxMap.set(code, rate);
    const scale = Number(r.minor_scale);
    if (scale === 1 || scale === 100 || scale === 1000) fxScaleMap.set(code, scale);
  }

  let expenseMinor = 0;
  let incomeMinor = 0;
  let budgetSpentMinor = 0;
  let txCount = 0;
  for (const tx of replayFinanceLedger(ledgerEvents)) {
    if (!String(tx.tx_date || '').startsWith(ym)) continue;
    if (tx.kind !== 'expense' && tx.kind !== 'income') continue;
    if (Number(tx.include_in_stats ?? 1) !== 1) continue;
    const code = String(tx.currency || 'SGD').toUpperCase();
    const locked = Number(tx.fx_rate_to_sgd);
    const rate = Number.isFinite(locked) && locked > 0 ? locked : (fxMap.get(code) ?? 0);
    const sgdMinor = rate > 0 ? Math.round(fromMinor(tx.amount_minor, code, fxScaleMap) * rate * 100) : 0;
    if (tx.kind === 'expense') {
      expenseMinor += sgdMinor;
      if (Number(tx.include_in_budget ?? 1) === 1) budgetSpentMinor += sgdMinor;
    } else {
      incomeMinor += sgdMinor;
    }
    txCount += 1;
  }

  let totalBudget = null;
  for (const b of budgetsDoc?.items || []) {
    if (b.scope_type !== 'total') continue;
    if (b.year_month !== 'default' && b.year_month !== ym) continue;
    if (!totalBudget || b.year_month === ym) totalBudget = b;
  }
  const budgetLimitMinor = totalBudget ? Math.round(Number(totalBudget.amount_sgd_minor || 0)) : 0;
  return { expenseMinor, incomeMinor, budgetSpentMinor, budgetLimitMinor, txCount };
}

function nextAnnualOccurrence(monthDay) {
  if (!/^\d{2}-\d{2}$/.test(String(monthDay || ''))) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const yr = now.getFullYear();
  let candidate = new Date(`${yr}-${monthDay}T00:00:00`);
  if (Number.isNaN(candidate.getTime())) return null;
  if (candidate.getTime() < now.getTime()) {
    candidate = new Date(`${yr + 1}-${monthDay}T00:00:00`);
  }
  const iso = `${candidate.getFullYear()}-${monthDay}`;
  const diff = Math.round((candidate.getTime() - now.getTime()) / 86400000);
  return { iso, days: diff, year: candidate.getFullYear() };
}

function buildUpcomingSchedule(dates, tasks, vaults, maxDays = 14) {
  const items = [];
  for (const d of dates || []) {
    const occ = nextAnnualOccurrence(d.month_day);
    if (!occ || occ.days > maxDays) continue;
    const yr = Number(d.start_year);
    const milestone = Number.isInteger(yr) && yr > 0 && occ.year >= yr
      ? (d.kind === 'birthday' ? `${occ.year - yr} 岁` : `${occ.year - yr} 周年`)
      : '';
    items.push({
      days: occ.days,
      date: occ.iso,
      kind: d.kind === 'birthday' ? '生日' : '纪念日',
      tone: 'purple',
      title: milestone ? `${d.title}（${milestone}）` : d.title,
      href: '/calendar/',
    });
  }
  for (const t of tasks || []) {
    if (t.status === 'done' || !t.target_date) continue;
    const diff = daysUntil(t.target_date);
    if (diff === null || diff > maxDays) continue;
    items.push({
      days: diff,
      date: t.target_date,
      kind: diff < 0 ? '逾期' : '任务',
      tone: diff < 0 ? 'danger' : 'blue',
      title: t.title,
      href: '/tasks/',
    });
  }
  for (const v of vaults || []) {
    if (!['id_doc', 'bank_card', 'contract'].includes(v.category) || !v.expiry_date) continue;
    const diff = daysUntil(v.expiry_date);
    if (diff === null || diff > maxDays) continue;
    items.push({
      days: diff,
      date: v.expiry_date,
      kind: '到期',
      tone: diff <= 7 ? 'danger' : 'warn',
      title: v.title,
      href: '/vault/',
    });
  }
  return items.sort((a, b) => a.days - b.days || String(a.date).localeCompare(String(b.date)));
}

function daysBadgeText(days) {
  if (days < 0) return `逾期 ${-days} 天`;
  if (days === 0) return '今天';
  if (days === 1) return '明天';
  return `${days} 天后`;
}

export function createHomeDashboard({ container, store, hasToken, isChild, contents }) {
  if (!container) return { load: async () => {}, destroy: () => {} };

  let destroyed = false;
  let syncing = false;
  let syncText = '缓存就绪';
  let hideFinance = readBoolPref(HIDE_FINANCE_KEY, false);
  let collapsed = readBoolPref(DASH_COLLAPSED_KEY, false);

  const model = {
    dates: [],
    weather: [],
    wishlist: [],
    tasks: [],
    storage: [],
    vaults: [],
    finance: { expenseMinor: 0, incomeMinor: 0, budgetSpentMinor: 0, budgetLimitMinor: 0, txCount: 0 },
  };

  async function readCacheSnapshot() {
    const ym = todayIso().slice(0, 7);
    const basePromises = [
      store.readCachedFile('calendar/dates.json'),
      store.readCachedPrefix('weather/events/'),
      store.readCachedPrefix('wishlist/events/'),
    ];
    if (!isChild) {
      basePromises.push(
        store.readCachedPrefix('tasks/events/'),
        store.readCachedPrefix('storage/events/'),
        store.readCachedPrefix('vault/events/'),
        store.readCachedFile('finance/config/fx_rates.json'),
        store.readCachedFile('finance/config/budgets.json'),
        store.readCachedPrefix(`finance/ledger/${ym}.`),
      );
    }
    const res = await Promise.all(basePromises);
    if (destroyed) return false;
    const [datesF, weatherFs, wishFs, taskFs = [], storageFs = [], vaultFs = [], fxF, budF, ledgerFs = []] = res;
    if (datesF) model.dates = parseJsonSafe(datesF.text, {})?.items || [];
    const replay = (files, ent) => replayEventsByEntity(
      sortEvents(files.filter((f) => f.path.endsWith('.jsonl')).flatMap((f) => parseJsonl(f.text, f.path))),
      ent,
    );
    model.weather = replay(weatherFs, 'weather');
    model.wishlist = replay(wishFs, 'wish');
    if (!isChild) {
      model.tasks = replay(taskFs, 'task');
      model.storage = replay(storageFs, 'item');
      model.vaults = replay(vaultFs, 'vault_item');
      const ledgerEvs = sortEvents(ledgerFs.filter((f) => f.path.endsWith('.jsonl')).flatMap((f) => parseJsonl(f.text, f.path)));
      model.finance = computeMonthlyFinance(
        fxF ? parseJsonSafe(fxF.text, {}) : {},
        budF ? parseJsonSafe(budF.text, {}) : {},
        ledgerEvs,
        ym,
      );
    }
    return Boolean(datesF || weatherFs.length || wishFs.length || taskFs.length || ledgerFs.length);
  }

  async function syncRemote() {
    if (!hasToken || syncing || destroyed) return;
    syncing = true;
    render();
    const ym = todayIso().slice(0, 7);
    try {
      const reqs = [
        store.readFile('calendar/dates.json').catch(() => null),
        store.loadDomainShards('weather/events'),
        store.loadDomainShards('wishlist/events'),
      ];
      if (!isChild) {
        reqs.push(
          store.loadDomainShards('tasks/events'),
          store.loadDomainShards('storage/events'),
          store.loadDomainShards('vault/events'),
          store.readFile('finance/config/fx_rates.json').catch(() => null),
          store.readFile('finance/config/budgets.json').catch(() => null),
          store.listDir('finance/ledger').then((entries) => {
            const monthFiles = entries.filter((e) => e.type === 'file' && e.name.startsWith(`${ym}.`) && e.name.endsWith('.jsonl'));
            return Promise.all(monthFiles.map((e) => store.readFile(e.path, { knownSha: e.sha })));
          }),
        );
      }
      const res = await Promise.all(reqs);
      if (destroyed) return;
      const [datesF, weatherEvs, wishEvs, taskEvs = [], storageEvs = [], vaultEvs = [], fxF, budF, ledgerFiles = []] = res;
      if (datesF) model.dates = parseJsonSafe(datesF.text, {})?.items || [];
      model.weather = replayEventsByEntity(weatherEvs, 'weather');
      model.wishlist = replayEventsByEntity(wishEvs, 'wish');
      if (!isChild) {
        model.tasks = replayEventsByEntity(taskEvs, 'task');
        model.storage = replayEventsByEntity(storageEvs, 'item');
        model.vaults = replayEventsByEntity(vaultEvs, 'vault_item');
        const ledgerEvs = sortEvents(ledgerFiles.filter(Boolean).flatMap((f) => parseJsonl(f.text, f.path)));
        model.finance = computeMonthlyFinance(
          fxF ? parseJsonSafe(fxF.text, {}) : {},
          budF ? parseJsonSafe(budF.text, {}) : {},
          ledgerEvs,
          ym,
        );
      }
      syncText = `已同步 ${nowTimeHm()}`;
    } catch {
      syncText = '同步失败（显示缓存）';
    } finally {
      syncing = false;
      if (!destroyed) render();
    }
  }

  function renderChildDashboard() {
    const jWeather = model.weather.filter((w) => w.member === 'J');
    const stars = jWeather.filter((w) => w.kind === 'sunny').reduce((s, w) => s + Number(w.points || 1), 0);
    const openRain = jWeather.filter((w) => w.kind !== 'sunny' && !w.resolved);
    const jWishes = model.wishlist.filter((w) => w.member === 'J' && w.status !== 'done');

    let nextEvent = null;
    for (const d of model.dates) {
      const occ = nextAnnualOccurrence(d.month_day);
      if (occ && (!nextEvent || occ.days < nextEvent.days)) nextEvent = { ...occ, title: d.title };
    }

    return `
      <div class="dash-cards-child">
        <a class="dash-card" href="/weather/">
          <div class="dash-card-head">
            <span class="dash-card-title">我的晴雨表</span>
            <span class="dash-badge dash-badge-accent">${stars} 颗星星</span>
          </div>
          <p class="dash-card-main">艳阳高照累计 <strong>${stars}</strong> 星 · 待销案雨天 <strong>${openRain.length}</strong> 项</p>
          ${openRain[0] ? `<p class="dash-card-sub">最近待销案：${escapeHtml(openRain[0].title)}</p>` : '<p class="dash-card-sub">表现很棒，继续保持！</p>'}
        </a>
        <div class="dash-card">
          <div class="dash-card-head">
            <span class="dash-card-title">倒计时 &amp; 心愿</span>
            <a class="dash-inline-link" href="/wishlist/">心愿单 →</a>
          </div>
          ${nextEvent ? `<p class="dash-card-main"><a class="dash-inline-link" href="/calendar/">${escapeHtml(nextEvent.title)}：<strong>${daysBadgeText(nextEvent.days)}</strong></a></p>` : '<p class="dash-card-main">暂无近期倒计时</p>'}
          <p class="dash-card-sub">待实现心愿 ${jWishes.length} 个${jWishes[0] ? ` · ${escapeHtml(jWishes[0].title)}` : ''}</p>
        </div>
      </div>`;
  }

  function renderParentDashboard() {
    const fin = model.finance;
    const expStr = hideFinance ? 'S$ ••••' : formatMinorMoney(fin.expenseMinor, 'SGD');
    const incStr = hideFinance ? '••••' : formatMinorMoney(fin.incomeMinor, 'SGD');
    const hasBudget = fin.budgetLimitMinor > 0;
    const budgetPct = hasBudget ? Math.min(100, Math.round((fin.budgetSpentMinor / fin.budgetLimitMinor) * 100)) : 0;

    const overdueTasks = model.tasks.filter((t) => t.status !== 'done' && t.target_date && (daysUntil(t.target_date) ?? 99) < 0).length;
    const soonTasks = model.tasks.filter((t) => {
      if (t.status === 'done' || !t.target_date) return false;
      const d = daysUntil(t.target_date);
      return d !== null && d >= 0 && d <= 7;
    }).length;
    const lowStock = model.storage.filter((it) => {
      const min = Number(it.low_threshold ?? 1);
      return Number.isFinite(min) && min > 0 && (Number(it.stock || 0) + Number(it.opened || 0)) <= min;
    }).length;
    const expiringVault = model.vaults.filter((v) => {
      if (!['id_doc', 'bank_card', 'contract'].includes(v.category) || !v.expiry_date) return false;
      const d = daysUntil(v.expiry_date);
      return d !== null && d <= 60;
    }).length;
    const alertTotal = overdueTasks + soonTasks + lowStock + expiringVault;

    const openWishes = model.wishlist.filter((w) => w.status !== 'done');
    const schedule = buildUpcomingSchedule(model.dates, model.tasks, model.vaults, 14);

    const sunnyStars = model.weather.filter((w) => w.kind === 'sunny').reduce((s, w) => s + Number(w.points || 1), 0);
    const pendingRain = model.weather.filter((w) => w.kind !== 'sunny' && !w.resolved);

    const scheduleHtml = schedule.length
      ? `<ul class="dash-mini-list">${schedule.slice(0, 5).map((s) => `
          <li>
            <a class="dash-mini-row" href="${escapeHtml(s.href)}">
              <span class="dash-mini-title">${escapeHtml(s.title)}</span>
              <span class="dash-pill tone-${escapeHtml(s.tone)}">${escapeHtml(daysBadgeText(s.days))}</span>
            </a>
          </li>`).join('')}</ul>`
      : '<p class="dash-card-sub">未来 14 天暂无待办或到期提醒</p>';

    const weatherHtml = pendingRain.length
      ? `<ul class="dash-mini-list">${pendingRain.slice(0, 3).map((w) => {
          const name = contents?.members?.[w.member]?.username || w.member;
          return `
            <li>
              <a class="dash-mini-row" href="/weather/">
                <span class="dash-mini-title">${escapeHtml(name)} · ${escapeHtml(w.title)}</span>
                <span class="dash-pill tone-${w.resolve_status === 'pending' ? 'warn' : 'danger'}">${w.resolve_status === 'pending' ? '待批准' : '待销案'}</span>
              </a>
            </li>`;
        }).join('')}</ul>`
      : '<p class="dash-card-sub">全员晴天，暂无待销案雨天</p>';

    return `
      <div class="dash-parent-grid">
        <div class="dash-card dash-fin-card">
          <div class="dash-card-head">
            <a class="dash-card-title dash-title-link" href="/finance/">本月收支（SGD）</a>
            <button id="dash-toggle-fin" class="dash-eye-btn" type="button" aria-pressed="${String(hideFinance)}">${hideFinance ? '显示' : '隐藏'}</button>
          </div>
          <div class="dash-fin-row">
            <strong class="dash-fin-val">${escapeHtml(expStr)}</strong>
            <span class="dash-fin-inc">收入 ${escapeHtml(incStr)} · ${fin.txCount} 笔</span>
          </div>
          ${hasBudget ? `<div class="dash-budget-bar" aria-label="总预算进度"><span style="width:${budgetPct}%"></span></div>` : ''}
        </div>

        <div class="dash-kpi-strip">
          <a class="dash-kpi-tile dash-kpi-fin-compact" href="/finance/">
            <span class="dash-kpi-lbl">本月支出</span>
            <strong class="dash-kpi-num">${escapeHtml(expStr)}</strong>
          </a>
          <a class="dash-kpi-tile" href="/tasks/">
            <span class="dash-kpi-lbl">家务预警</span>
            <strong class="dash-kpi-num${alertTotal > 0 ? ' is-warn' : ''}">${alertTotal}</strong>
            <span class="dash-kpi-hint">任务 ${overdueTasks + soonTasks} · 补货 ${lowStock} · 证件 ${expiringVault}</span>
          </a>
          <a class="dash-kpi-tile" href="/wishlist/">
            <span class="dash-kpi-lbl">心愿单</span>
            <strong class="dash-kpi-num">${openWishes.length}</strong>
            <span class="dash-kpi-hint">${openWishes[0] ? escapeHtml(openWishes[0].title) : '暂无待实现'}</span>
          </a>
        </div>

        <div class="dash-focus-pair">
          <section class="dash-card dash-focus-card">
            <div class="dash-card-head">
              <a class="dash-card-title dash-title-link" href="/calendar/">近期日程（14 天）</a>
              <span class="dash-badge">${schedule.length} 项</span>
            </div>
            ${scheduleHtml}
          </section>

          <section class="dash-card dash-focus-card">
            <div class="dash-card-head">
              <a class="dash-card-title dash-title-link" href="/weather/">晴雨表动态</a>
              <span class="dash-badge dash-badge-accent">累计 ${sunnyStars} 星</span>
            </div>
            ${weatherHtml}
          </section>
        </div>
      </div>`;
  }

  function render() {
    if (destroyed) return;
    const bodyHtml = isChild ? renderChildDashboard() : renderParentDashboard();
    container.innerHTML = `
      <div class="dash-shell${collapsed ? ' is-collapsed' : ''}">
        <div class="dash-bar">
          <div class="dash-bar-left">
            <h2 class="group-label">今日概览</h2>
            <span class="dash-sync-meta">${syncing ? '同步中…' : escapeHtml(syncText)}</span>
          </div>
          <div class="dash-bar-actions">
            ${hasToken ? `<button id="dash-refresh-btn" class="dash-bar-btn" type="button"${syncing ? ' disabled' : ''}>刷新</button>` : ''}
            <button id="dash-collapse-btn" class="dash-bar-btn dash-collapse-only" type="button" aria-expanded="${String(!collapsed)}">${collapsed ? '展开' : '收起'}</button>
          </div>
        </div>
        <div class="dash-body">${bodyHtml}</div>
      </div>`;

    container.querySelector('#dash-refresh-btn')?.addEventListener('click', () => syncRemote());
    container.querySelector('#dash-collapse-btn')?.addEventListener('click', () => {
      collapsed = !collapsed;
      writeBoolPref(DASH_COLLAPSED_KEY, collapsed);
      render();
    });
    container.querySelector('#dash-toggle-fin')?.addEventListener('click', () => {
      hideFinance = !hideFinance;
      writeBoolPref(HIDE_FINANCE_KEY, hideFinance);
      render();
    });
  }

  return {
    async load() {
      await readCacheSnapshot();
      render();
      syncRemote();
    },
    destroy() {
      destroyed = true;
    },
  };
}
