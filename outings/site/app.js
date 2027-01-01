import {
  bootstrapSuiteModule, readCachedDomainEvents, replayEventsByEntity, uid,
} from '/frame/suite-bootstrap.js?v=53';
import { applyEventToList, createDomainController } from '/frame/suite-domain.js?v=53';
import {
  labelFor, OUTING_COST_LABELS, OUTING_COST_OPTIONS, OUTING_ENV_LABELS, OUTING_ENV_OPTIONS,
} from '/frame/family-enums.js?v=53';
import {
  closeDialog, createToastController, el, emptyStateHtml, escapeHtml, matchesSearch, openDialog, todayIso,
} from '/frame/family-ui.js?v=53';

const toast = createToastController('toast');
const state = {
  ctx: null,
  places: [],
  env: 'all',
  cost: 'all',
  sort: 'rating',
  search: '',
  editingId: null,
};

const domain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'outings/events',
  shardPrefix: 'outings',
  entity: 'outing',
  label: '周末去哪玩',
  toast,
  onSyncSuccess: (evs) => {
    state.places = replayEventsByEntity(evs, 'outing');
    render();
  },
  onWriteSuccess: (ev) => {
    state.places = applyEventToList(state.places, ev);
    render();
  },
});

function safeMapUrl(raw) {
  const s = String(raw || '').trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

function clampRating(val) {
  const n = Math.round(Number(val ?? 4));
  if (!Number.isFinite(n)) return 4;
  return Math.max(1, Math.min(5, n));
}

function renderStars(rating) {
  const r = clampRating(rating);
  const full = '★'.repeat(r);
  const empty = '☆'.repeat(5 - r);
  return `<span class="outings-stars" aria-label="${r} 星推荐">${full}${empty ? `<span class="outings-stars-dim">${empty}</span>` : ''}</span>`;
}

function renderSelectOptions(selectId, options) {
  const node = el(selectId);
  if (!node) return;
  node.innerHTML = options
    .map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`)
    .join('');
}

function sortPlaces(rows) {
  return [...rows].sort((a, b) => {
    if (state.sort === 'recent') {
      const cmp = (b.last_visited || '').localeCompare(a.last_visited || '');
      if (cmp !== 0) return cmp;
      return clampRating(b.rating) - clampRating(a.rating);
    }
    if (state.sort === 'visits') {
      const cmp = Number(b.visit_count ?? 0) - Number(a.visit_count ?? 0);
      if (cmp !== 0) return cmp;
      return clampRating(b.rating) - clampRating(a.rating);
    }
    const rCmp = clampRating(b.rating) - clampRating(a.rating);
    if (rCmp !== 0) return rCmp;
    const vCmp = Number(b.visit_count ?? 0) - Number(a.visit_count ?? 0);
    if (vCmp !== 0) return vCmp;
    return (b.last_visited || '').localeCompare(a.last_visited || '');
  });
}

function render() {
  document.querySelectorAll('#env-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.env === state.env;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) {
      b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });

  const filtered = sortPlaces(state.places.filter((p) => {
    const env = p.environment || 'outdoor';
    const cost = p.cost_type || 'free';
    if (state.env === 'rain') {
      if (!p.rain_friendly) return false;
    } else if (state.env !== 'all' && env !== state.env) {
      return false;
    }
    if (state.cost !== 'all' && cost !== state.cost) return false;
    return matchesSearch([
      p.name,
      p.area,
      p.note,
      labelFor(OUTING_ENV_LABELS, env),
      labelFor(OUTING_COST_LABELS, cost),
      p.rain_friendly ? '雨天友好' : '',
    ], state.search);
  }));

  el('outings-summary').textContent = `共 ${filtered.length} 个去处`;

  const listEl = el('outings-list');
  if (!filtered.length) {
    const fallback = state.env === 'rain' ? '暂无雨天友好的去处记录' : '暂无符合条件的溜娃去处';
    listEl.innerHTML = `<div class="fam-card fam-empty">${emptyStateHtml(state.search, fallback)}</div>`;
    return;
  }

  listEl.innerHTML = filtered.map((p) => {
    const env = p.environment || 'outdoor';
    const cost = p.cost_type || 'free';
    const visits = Math.max(0, Math.trunc(Number(p.visit_count ?? 1)));
    const mapHref = safeMapUrl(p.map_url);
    return `
      <div class="fam-row-card fam-row-card-top">
        <div class="fam-row-main">
          <div class="fam-row-title">
            <span>${escapeHtml(p.name)}</span>
            ${renderStars(p.rating)}
            <span class="fam-badge fam-badge-accent">${escapeHtml(labelFor(OUTING_ENV_LABELS, env))}</span>
            ${p.rain_friendly ? '<span class="fam-badge outings-badge-rain">雨天友好</span>' : ''}
            <span class="fam-badge ${cost === 'free' ? 'outings-badge-free' : 'outings-badge-paid'}">${escapeHtml(labelFor(OUTING_COST_LABELS, cost))}</span>
          </div>
          <div class="fam-row-meta">
            ${p.area ? `<span>${escapeHtml(p.area)}</span>` : ''}
            <span>去过 ${visits} 次</span>
            ${p.last_visited ? `<span>最近 ${escapeHtml(p.last_visited)}</span>` : ''}
            ${mapHref ? `<a class="outings-map-link" href="${escapeHtml(mapHref)}" target="_blank" rel="noopener noreferrer">打开地图 ↗</a>` : ''}
          </div>
          ${p.note ? `<p class="outings-note">${escapeHtml(p.note)}</p>` : ''}
        </div>
        ${state.ctx.isChild ? '' : `
          <div class="fam-row-actions">
            <button class="fam-btn fam-btn-sm outings-visit-btn" data-visit="${escapeHtml(p.id)}" type="button">+1 去过</button>
            <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(p.id)}" type="button">编辑</button>
          </div>
        `}
      </div>`;
  }).join('');

  if (!state.ctx.isChild) {
    listEl.querySelectorAll('[data-visit]').forEach((b) => {
      b.addEventListener('click', () => bumpVisit(b.dataset.visit, b));
    });
    listEl.querySelectorAll('[data-edit]').forEach((b) => {
      b.addEventListener('click', () => openModal(state.places.find((x) => x.id === b.dataset.edit)));
    });
  }
}

async function bumpVisit(id, btnEl = null) {
  if (state.ctx.isChild) return;
  const it = state.places.find((x) => x.id === id);
  if (!it) return;
  const nextCount = Math.max(0, Math.trunc(Number(it.visit_count ?? 0))) + 1;
  await domain.saveEvent(id, {
    ...it,
    visit_count: nextCount,
    last_visited: todayIso(),
  }, { busyTarget: btnEl });
}

function openModal(row = null) {
  if (state.ctx.isChild) return;
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑溜娃去处' : '新增溜娃去处';
  el('f-name').value = row?.name || '';
  el('f-env').value = OUTING_ENV_LABELS[row?.environment]
    ? row.environment
    : (OUTING_ENV_LABELS[state.env] ? state.env : 'outdoor');
  el('f-cost').value = OUTING_COST_LABELS[row?.cost_type]
    ? row.cost_type
    : (OUTING_COST_LABELS[state.cost] ? state.cost : 'free');
  el('f-rating').value = String(clampRating(row?.rating ?? 4));
  el('f-area').value = row?.area || '';
  el('f-visits').value = String(Math.max(0, Math.trunc(Number(row?.visit_count ?? 1))));
  el('f-last-visited').value = row?.last_visited || (row ? '' : todayIso());
  el('f-rain').checked = Boolean(row ? row.rain_friendly : state.env === 'rain');
  el('f-url').value = row?.map_url || '';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('outing-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'outings',
    title: 'Outings',
    parentOnly: false,
    onSync: () => domain.syncRemote(false),
    search: {
      placeholder: '搜索地点名称、区域、贴士或雨天友好…',
      ariaLabel: '搜索溜娃去处',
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

  renderSelectOptions('f-env', OUTING_ENV_OPTIONS);
  renderSelectOptions('f-cost', OUTING_COST_OPTIONS);
  el('outingsSubnav').hidden = false;
  el('add-btn').hidden = state.ctx.isChild;

  document.querySelectorAll('#env-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => {
      state.env = b.dataset.env;
      render();
    });
  });
  el('filter-cost').addEventListener('change', (e) => {
    state.cost = e.target.value;
    render();
  });
  el('sort-by').addEventListener('change', (e) => {
    state.sort = e.target.value;
    render();
  });

  if (!state.ctx.isChild) {
    el('add-btn').addEventListener('click', () => openModal(null));
    el('cancel-btn').addEventListener('click', () => closeDialog(el('outing-dialog')));
    el('del-btn').addEventListener('click', async () => {
      if (!state.editingId || !confirm('确认删除该溜娃去处？')) return;
      const ok = await domain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('outing-form') });
      if (ok) closeDialog(el('outing-dialog'));
    });
    el('outing-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = el('f-name').value.trim();
      if (!name) { toast('请填写地点名称', true); return; }
      const rawUrl = el('f-url').value.trim();
      if (rawUrl && !safeMapUrl(rawUrl)) {
        toast('地图链接需以 http:// 或 https:// 开头', true);
        return;
      }
      const visitRaw = Number(el('f-visits').value);
      const visitCount = Number.isFinite(visitRaw) ? Math.max(0, Math.trunc(visitRaw)) : 1;
      const existing = state.editingId ? state.places.find((x) => x.id === state.editingId) : null;
      const ok = await domain.saveEvent(state.editingId || uid('out'), {
        name,
        environment: OUTING_ENV_LABELS[el('f-env').value] ? el('f-env').value : 'outdoor',
        area: el('f-area').value.trim(),
        rain_friendly: el('f-rain').checked ? 1 : 0,
        cost_type: OUTING_COST_LABELS[el('f-cost').value] ? el('f-cost').value : 'free',
        rating: clampRating(el('f-rating').value),
        visit_count: visitCount,
        last_visited: el('f-last-visited').value.trim(),
        map_url: rawUrl,
        note: el('f-note').value.trim(),
        created_by: existing?.created_by || state.ctx.member,
      }, { busyTarget: el('outing-form') });
      if (ok) closeDialog(el('outing-dialog'));
    });
  }

  const cached = await readCachedDomainEvents(state.ctx.store, 'outings/events');
  state.places = replayEventsByEntity(cached, 'outing');
  render();
  await domain.syncRemote(cached.length > 0);
}

init();
