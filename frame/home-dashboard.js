import { parseJsonl, sortEvents } from './family-db.js?v=67';
import { daysUntil } from './family-ui.js?v=67';
import { replayEventsByEntity } from './suite-bootstrap.js?v=67';

const RAIN_WEIGHTS = Object.freeze({
  rainy: 1,
  moderate_rain: 2,
  heavy_rain: 3,
});

function countSunnyStars(events, member = 'Jerry') {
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

export function createHomeDashboard({ container, store, hasToken, isChild, onSyncState = null }) {
  if (!container) return { load: async () => {}, refresh: async () => {}, destroy: () => {} };

  let destroyed = false;
  let syncing = false;

  const model = {
    weather: [],
    wishlist: [],
    tasks: [],
  };

  async function readCacheSnapshot() {
    const basePromises = [
      store.readCachedPrefix('modules/weather/events/'),
      store.readCachedPrefix('modules/wishlist/events/'),
    ];
    if (!isChild) {
      basePromises.push(store.readCachedPrefix('modules/tasks/events/'));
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
    if (syncing || destroyed) return;
    if (!hasToken) {
      onSyncState?.('idle', '未配置同步令牌');
      return;
    }
    syncing = true;
    onSyncState?.('syncing', '同步中…');
    try {
      const reqs = [
        store.loadDomainShards('modules/weather/events'),
        store.loadDomainShards('modules/wishlist/events'),
      ];
      if (!isChild) {
        reqs.push(store.loadDomainShards('modules/tasks/events'));
      }
      const res = await Promise.all(reqs);
      if (destroyed) return;
      const [weatherEvs, wishEvs, taskEvs = []] = res;
      model.weather = replayEventsByEntity(weatherEvs, 'weather');
      model.wishlist = replayEventsByEntity(wishEvs, 'wish');
      if (!isChild) {
        model.tasks = replayEventsByEntity(taskEvs, 'task');
      }
      onSyncState?.('ok', '已同步');
    } catch {
      onSyncState?.('error', '同步失败');
    } finally {
      syncing = false;
      if (!destroyed) render();
    }
  }

  function renderChildCards() {
    const jWeather = model.weather.filter((w) => w.member === 'Jerry');
    const stars = countSunnyStars(jWeather, 'Jerry');
    const drops = countRainDrops(jWeather);
    const jOpenWishes = model.wishlist.filter((w) => w.member === 'Jerry' && w.status !== 'done').length;

    return `
      <div class="dash-kpi-grid is-child">
        <a class="dash-kpi-card" href="/modules/wishlist/">
          <span class="dash-metric-lbl">心愿单</span>
          <strong class="dash-metric-val">${jOpenWishes}</strong>
          <span class="dash-metric-sub">待实现心愿</span>
        </a>
        <a class="dash-kpi-card" href="/modules/weather/">
          <span class="dash-metric-lbl">星星</span>
          <strong class="dash-metric-val is-accent">${stars}</strong>
          <span class="dash-metric-sub">累计星星</span>
        </a>
        <a class="dash-kpi-card" href="/modules/weather/" title="未销案雨天按权重统计：小雨 1、中雨 2、大雨 3">
          <span class="dash-metric-lbl">雨滴</span>
          <strong class="dash-metric-val${drops > 0 ? ' is-warn' : ''}">${drops}</strong>
          <span class="dash-metric-sub">雨还在下</span>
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
    const jStars = countSunnyStars(model.weather, 'Jerry');
    const rainDrops = countRainDrops(model.weather);

    return `
      <div class="dash-kpi-grid">
        <a class="dash-kpi-card" href="/modules/tasks/">
          <span class="dash-metric-lbl">临近任务</span>
          <strong class="dash-metric-val${soonTasks > 0 ? ' is-accent' : ''}">${soonTasks}</strong>
          <span class="dash-metric-sub">未来 7 天到期</span>
        </a>
        <a class="dash-kpi-card" href="/modules/wishlist/">
          <span class="dash-metric-lbl">心愿单</span>
          <strong class="dash-metric-val">${openWishes}</strong>
          <span class="dash-metric-sub">待实现心愿</span>
        </a>
        <a class="dash-kpi-card" href="/modules/weather/">
          <span class="dash-metric-lbl">星星</span>
          <strong class="dash-metric-val is-accent">${jStars}</strong>
          <span class="dash-metric-sub">累计星星</span>
        </a>
        <a class="dash-kpi-card" href="/modules/weather/" title="未销案雨天按权重统计：小雨 1、中雨 2、大雨 3">
          <span class="dash-metric-lbl">雨滴</span>
          <strong class="dash-metric-val${rainDrops > 0 ? ' is-warn' : ''}">${rainDrops}</strong>
          <span class="dash-metric-sub">雨还在下</span>
        </a>
      </div>`;
  }

  function render() {
    if (destroyed) return;
    const bodyHtml = isChild ? renderChildCards() : renderParentCards();
    container.innerHTML = `
      <div class="dash-shell">
        <div class="dash-bar">
          <h2 class="group-label">今日概览</h2>
        </div>
        <div class="dash-body">${bodyHtml}</div>
      </div>`;
  }

  return {
    async load() {
      await readCacheSnapshot();
      render();
      if (hasToken) syncRemote();
    },
    async refresh() {
      await syncRemote();
    },
    destroy() {
      destroyed = true;
    },
  };
}
