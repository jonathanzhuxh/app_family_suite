import { parseJsonl, sortEvents } from './family-db.js?v=39';
import { fromMinor } from './family-enums.js?v=39';
import { daysUntil, escapeHtml, nowTimeHm, todayIso } from './family-ui.js?v=39';
import { replayEventsByEntity } from './suite-bootstrap.js?v=39';

const HIDE_FINANCE_KEY = 'jz-family-hide-finance';
const DASH_COLLAPSED_KEY = 'jz-family-dash-collapsed';

const RAIN_WEIGHTS = Object.freeze({
  rainy: 1,
  moderate_rain: 2,
  heavy_rain: 3,
});

const EYE_OPEN_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.06 12.35a1 1 0 0 1 0-.7C3.73 7.61 7.52 5 12 5s8.27 2.61 9.94 6.65a1 1 0 0 1 0 .7C20.27 16.39 16.48 19 12 19s-8.27-2.61-9.94-6.65Z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_CLOSED_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 2 20 20"/><path d="M6.71 6.71C4.68 8.03 3.1 9.98 2.06 12.35a1 1 0 0 0 0 .7C3.73 17.09 7.52 19.7 12 19.7c1.99 0 3.84-.52 5.42-1.43"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c4.48 0 8.27 2.61 9.94 6.65a1 1 0 0 1 0 .7 15.9 15.9 0 0 1-2.5 4.02"/><path d="M14.12 14.12a3 3 0 0 1-4.24-4.24"/></svg>';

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
  }

  let totalBudget = null;
  for (const b of budgetsDoc?.items || []) {
    if (b.scope_type !== 'total') continue;
    if (b.year_month !== 'default' && b.year_month !== ym) continue;
    if (!totalBudget || b.year_month === ym) totalBudget = b;
  }
  const budgetLimitMinor = totalBudget ? Math.round(Number(totalBudget.amount_sgd_minor || 0)) : 0;
  return { expenseMinor, incomeMinor, budgetSpentMinor, budgetLimitMinor };
}

function formatWholeSgd(minor) {
  const whole = Math.round(Number(minor || 0) / 100);
  const abs = Math.abs(whole).toLocaleString('en-US');
  return whole < 0 ? `-S$${abs}` : `S$${abs}`;
}

function countSunnyStars(events, member = 'J') {
  let total = 0;
  for (const w of events || []) {
    if (!w || w.member !== member || w.kind !== 'sunny') continue;
    total += Number(w.points || 1);
  }
  return total;
}

function countRainDrops(events) {
  let total = 0;
  for (const w of events || []) {
    if (!w || w.resolved) continue;
    total += RAIN_WEIGHTS[w.kind] || 0;
  }
  return total;
}

export function createHomeDashboard({ container, store, hasToken, isChild }) {
  if (!container) return { load: async () => {}, destroy: () => {} };

  let destroyed = false;
  let syncing = false;
  let syncText = '缓存就绪';
  let hideFinance = readBoolPref(HIDE_FINANCE_KEY, false);
  let collapsed = readBoolPref(DASH_COLLAPSED_KEY, false);

  const model = {
    weather: [],
    wishlist: [],
    tasks: [],
    finance: { expenseMinor: 0, incomeMinor: 0, budgetSpentMinor: 0, budgetLimitMinor: 0 },
  };

  async function readCacheSnapshot() {
    const ym = todayIso().slice(0, 7);
    const basePromises = [
      store.readCachedPrefix('weather/events/'),
      store.readCachedPrefix('wishlist/events/'),
    ];
    if (!isChild) {
      basePromises.push(
        store.readCachedPrefix('tasks/events/'),
        store.readCachedFile('finance/config/fx_rates.json'),
        store.readCachedFile('finance/config/budgets.json'),
        store.readCachedPrefix(`finance/ledger/${ym}.`),
      );
    }
    const res = await Promise.all(basePromises);
    if (destroyed) return false;
    const [weatherFs, wishFs, taskFs = [], fxF, budF, ledgerFs = []] = res;
    const replay = (files, ent) => replayEventsByEntity(
      sortEvents(files.filter((f) => f.path.endsWith('.jsonl')).flatMap((f) => parseJsonl(f.text, f.path))),
      ent,
    );
    model.weather = replay(weatherFs, 'weather');
    model.wishlist = replay(wishFs, 'wish');
    if (!isChild) {
      model.tasks = replay(taskFs, 'task');
      const ledgerEvs = sortEvents(ledgerFs.filter((f) => f.path.endsWith('.jsonl')).flatMap((f) => parseJsonl(f.text, f.path)));
      model.finance = computeMonthlyFinance(
        fxF ? parseJsonSafe(fxF.text, {}) : {},
        budF ? parseJsonSafe(budF.text, {}) : {},
        ledgerEvs,
        ym,
      );
    }
    return Boolean(weatherFs.length || wishFs.length || taskFs.length || ledgerFs.length);
  }

  async function syncRemote() {
    if (!hasToken || syncing || destroyed) return;
    syncing = true;
    render();
    const ym = todayIso().slice(0, 7);
    try {
      const reqs = [
        store.loadDomainShards('weather/events'),
        store.loadDomainShards('wishlist/events'),
      ];
      if (!isChild) {
        reqs.push(
          store.loadDomainShards('tasks/events'),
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
      const [weatherEvs, wishEvs, taskEvs = [], fxF, budF, ledgerFiles = []] = res;
      model.weather = replayEventsByEntity(weatherEvs, 'weather');
      model.wishlist = replayEventsByEntity(wishEvs, 'wish');
      if (!isChild) {
        model.tasks = replayEventsByEntity(taskEvs, 'task');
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
    const stars = countSunnyStars(jWeather, 'J');
    const drops = countRainDrops(jWeather);
    const jOpenWishes = model.wishlist.filter((w) => w.member === 'J' && w.status !== 'done');

    return `
      <div class="dash-pair-grid">
        <a class="dash-card dash-card-link" href="/weather/">
          <div class="dash-card-head">
            <span class="dash-card-title">我的晴雨表</span>
            <span class="dash-card-hint">前往查看 →</span>
          </div>
          <div class="dash-child-stats">
            <div class="dash-metric-box">
              <span class="dash-metric-lbl">星星数</span>
              <strong class="dash-metric-val is-accent">${stars}</strong>
              <span class="dash-metric-sub">艳阳高照累计</span>
            </div>
            <div class="dash-metric-box" title="未销案雨天按权重统计：小雨 1、中雨 2、大雨 3">
              <span class="dash-metric-lbl">雨滴数</span>
              <strong class="dash-metric-val${drops > 0 ? ' is-warn' : ''}">${drops}</strong>
              <span class="dash-metric-sub">未销案（小1/中2/大3）</span>
            </div>
          </div>
        </a>
        <a class="dash-card dash-card-link" href="/wishlist/">
          <div class="dash-card-head">
            <span class="dash-card-title">我的心愿单</span>
            <span class="dash-card-hint">前往查看 →</span>
          </div>
          <div class="dash-child-wish-body">
            <div class="dash-metric-box">
              <span class="dash-metric-lbl">心愿单数</span>
              <strong class="dash-metric-val">${jOpenWishes.length}</strong>
              <span class="dash-metric-sub">${jOpenWishes[0] ? `最新：${escapeHtml(jOpenWishes[0].title)}` : '待实现心愿'}</span>
            </div>
          </div>
        </a>
      </div>`;
  }

  function renderParentDashboard() {
    const fin = model.finance;
    const expStr = hideFinance ? 'S$ ••••' : formatWholeSgd(fin.expenseMinor);
    const incStr = hideFinance ? '••••' : formatWholeSgd(fin.incomeMinor);
    const hasBudget = fin.budgetLimitMinor > 0;
    const rawPct = hasBudget ? Math.round((fin.budgetSpentMinor / fin.budgetLimitMinor) * 100) : 0;
    const barPct = Math.min(100, Math.max(0, rawPct));
    const overBudget = hasBudget && fin.budgetSpentMinor > fin.budgetLimitMinor;

    const soonTasks = model.tasks.filter((t) => {
      if (t.status === 'done' || !t.target_date) return false;
      const d = daysUntil(t.target_date);
      return d !== null && d >= 0 && d <= 7;
    }).length;
    const openWishes = model.wishlist.filter((w) => w.status !== 'done').length;
    const jStars = countSunnyStars(model.weather, 'J');
    const rainDrops = countRainDrops(model.weather);

    return `
      <div class="dash-pair-grid">
        <section class="dash-card dash-fin-card" aria-label="本月收支">
          <div class="dash-card-head">
            <a class="dash-card-title dash-title-link" href="/finance/">本月收支（SGD）</a>
            <button
              id="dash-toggle-fin"
              class="dash-eye-btn"
              type="button"
              aria-pressed="${String(hideFinance)}"
              aria-label="${hideFinance ? '显示本月收支金额' : '隐藏本月收支金额'}"
              title="${hideFinance ? '显示金额' : '隐藏金额'}">
              ${hideFinance ? EYE_CLOSED_SVG : EYE_OPEN_SVG}
              <span>${hideFinance ? '显示' : '隐藏'}</span>
            </button>
          </div>
          <a class="dash-fin-body" href="/finance/">
            <div class="dash-fin-main">
              <div class="dash-fin-col">
                <span class="dash-fin-lbl">本月支出</span>
                <strong class="dash-fin-val">${escapeHtml(expStr)}</strong>
              </div>
              <div class="dash-fin-col is-right">
                <span class="dash-fin-lbl">本月收入</span>
                <span class="dash-fin-inc">${escapeHtml(incStr)}</span>
              </div>
            </div>
            ${hasBudget ? `
              <div class="dash-budget-wrap">
                <div class="dash-budget-bar" aria-label="总预算进度">
                  <span class="${overBudget ? 'is-over' : ''}" style="width:${barPct}%"></span>
                </div>
                <div class="dash-budget-meta">
                  <span>${hideFinance ? '预算进度' : `预算 ${escapeHtml(formatWholeSgd(fin.budgetLimitMinor))}`}</span>
                  <span class="${overBudget ? 'is-over' : ''}">已用 ${rawPct}%</span>
                </div>
              </div>` : ''}
          </a>
        </section>

        <section class="dash-card dash-dyn-card" aria-label="家庭动态">
          <div class="dash-card-head">
            <span class="dash-card-title">家庭动态</span>
          </div>
          <div class="dash-metrics-2x2">
            <a class="dash-metric-tile" href="/tasks/">
              <span class="dash-metric-lbl">临近任务</span>
              <strong class="dash-metric-val${soonTasks > 0 ? ' is-accent' : ''}">${soonTasks}</strong>
              <span class="dash-metric-sub">未来 7 天到期</span>
            </a>
            <a class="dash-metric-tile" href="/wishlist/">
              <span class="dash-metric-lbl">心愿单</span>
              <strong class="dash-metric-val">${openWishes}</strong>
              <span class="dash-metric-sub">待实现心愿</span>
            </a>
            <a class="dash-metric-tile" href="/weather/">
              <span class="dash-metric-lbl">星星数</span>
              <strong class="dash-metric-val is-accent">${jStars}</strong>
              <span class="dash-metric-sub">J 累计星星</span>
            </a>
            <a class="dash-metric-tile" href="/weather/" title="未销案雨天按权重统计：小雨 1、中雨 2、大雨 3">
              <span class="dash-metric-lbl">雨滴数</span>
              <strong class="dash-metric-val${rainDrops > 0 ? ' is-warn' : ''}">${rainDrops}</strong>
              <span class="dash-metric-sub">未销案（小1/中2/大3）</span>
            </a>
          </div>
        </section>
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
