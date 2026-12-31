import { parseJsonl, sortEvents } from './family-db.js?v=41';
import { daysUntil, escapeHtml, nowTimeHm } from './family-ui.js?v=41';
import { replayEventsByEntity } from './suite-bootstrap.js?v=41';

const DASH_COLLAPSED_KEY = 'jz-family-dash-collapsed';

const RAIN_WEIGHTS = Object.freeze({
  rainy: 1,
  moderate_rain: 2,
  heavy_rain: 3,
});

function readBoolPref(key, fallback = false) {
  try { return localStorage.getItem(key) === '1'; } catch { return fallback; }
}

function writeBoolPref(key, val) {
  try { localStorage.setItem(key, val ? '1' : '0'); } catch {}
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
  let collapsed = readBoolPref(DASH_COLLAPSED_KEY, false);

  const model = {
    weather: [],
    wishlist: [],
    tasks: [],
  };

  async function readCacheSnapshot() {
    const basePromises = [
      store.readCachedPrefix('weather/events/'),
      store.readCachedPrefix('wishlist/events/'),
    ];
    if (!isChild) {
      basePromises.push(store.readCachedPrefix('tasks/events/'));
    }
    const res = await Promise.all(basePromises);
    if (destroyed) return false;
    const [weatherFs, wishFs, taskFs = []] = res;
    const replay = (files, ent) => replayEventsByEntity(
      sortEvents(files.filter((f) => f.path.endsWith('.jsonl')).flatMap((f) => parseJsonl(f.text, f.path))),
      ent,
    );
    model.weather = replay(weatherFs, 'weather');
    model.wishlist = replay(wishFs, 'wish');
    if (!isChild) {
      model.tasks = replay(taskFs, 'task');
    }
    return Boolean(weatherFs.length || wishFs.length || taskFs.length);
  }

  async function syncRemote() {
    if (!hasToken || syncing || destroyed) return;
    syncing = true;
    render();
    try {
      const reqs = [
        store.loadDomainShards('weather/events'),
        store.loadDomainShards('wishlist/events'),
      ];
      if (!isChild) {
        reqs.push(store.loadDomainShards('tasks/events'));
      }
      const res = await Promise.all(reqs);
      if (destroyed) return;
      const [weatherEvs, wishEvs, taskEvs = []] = res;
      model.weather = replayEventsByEntity(weatherEvs, 'weather');
      model.wishlist = replayEventsByEntity(wishEvs, 'wish');
      if (!isChild) {
        model.tasks = replayEventsByEntity(taskEvs, 'task');
      }
      syncText = `已同步 ${nowTimeHm()}`;
    } catch {
      syncText = '同步失败（显示缓存）';
    } finally {
      syncing = false;
      if (!destroyed) render();
    }
  }

  function renderChildCards() {
    const jWeather = model.weather.filter((w) => w.member === 'J');
    const stars = countSunnyStars(jWeather, 'J');
    const drops = countRainDrops(jWeather);
    const jOpenWishes = model.wishlist.filter((w) => w.member === 'J' && w.status !== 'done').length;

    return `
      <div class="dash-kpi-grid is-child">
        <a class="dash-kpi-card" href="/wishlist/">
          <span class="dash-metric-lbl">心愿单</span>
          <strong class="dash-metric-val">${jOpenWishes}</strong>
          <span class="dash-metric-sub">待实现心愿</span>
        </a>
        <a class="dash-kpi-card" href="/weather/">
          <span class="dash-metric-lbl">星星</span>
          <strong class="dash-metric-val is-accent">${stars}</strong>
          <span class="dash-metric-sub">艳阳高照累计</span>
        </a>
        <a class="dash-kpi-card" href="/weather/" title="未销案雨天按权重统计：小雨 1、中雨 2、大雨 3">
          <span class="dash-metric-lbl">雨滴</span>
          <strong class="dash-metric-val${drops > 0 ? ' is-warn' : ''}">${drops}</strong>
          <span class="dash-metric-sub">未销案（小1/中2/大3）</span>
        </a>
      </div>`;
  }

  function renderParentCards() {
    const soonTasks = model.tasks.filter((t) => {
      if (t.status === 'done' || !t.target_date) return false;
      const d = daysUntil(t.target_date);
      return d !== null && d >= 0 && d <= 7;
    }).length;
    const openWishes = model.wishlist.filter((w) => w.status !== 'done').length;
    const jStars = countSunnyStars(model.weather, 'J');
    const rainDrops = countRainDrops(model.weather);

    return `
      <div class="dash-kpi-grid">
        <a class="dash-kpi-card" href="/tasks/">
          <span class="dash-metric-lbl">临近任务</span>
          <strong class="dash-metric-val${soonTasks > 0 ? ' is-accent' : ''}">${soonTasks}</strong>
          <span class="dash-metric-sub">未来 7 天到期</span>
        </a>
        <a class="dash-kpi-card" href="/wishlist/">
          <span class="dash-metric-lbl">心愿单</span>
          <strong class="dash-metric-val">${openWishes}</strong>
          <span class="dash-metric-sub">待实现心愿</span>
        </a>
        <a class="dash-kpi-card" href="/weather/">
          <span class="dash-metric-lbl">星星</span>
          <strong class="dash-metric-val is-accent">${jStars}</strong>
          <span class="dash-metric-sub">J 累计星星</span>
        </a>
        <a class="dash-kpi-card" href="/weather/" title="未销案雨天按权重统计：小雨 1、中雨 2、大雨 3">
          <span class="dash-metric-lbl">雨滴</span>
          <strong class="dash-metric-val${rainDrops > 0 ? ' is-warn' : ''}">${rainDrops}</strong>
          <span class="dash-metric-sub">未销案（小1/中2/大3）</span>
        </a>
      </div>`;
  }

  function render() {
    if (destroyed) return;
    const bodyHtml = isChild ? renderChildCards() : renderParentCards();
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
