// Shared mutable state, SQLite hydration, safe shard sync, config updater,
// and cascading dropdown helpers for Finance v2.
import { createToastController, displayMemberName } from '/frame/suite-bootstrap.js?v=68';
import {
  FINANCE_CONFIG_SHARDS, assembleFinanceConfig, hydrateFinanceDb,
  loadCachedFinanceDocs, parseJsonlCacheFiles, queryRows,
} from '/frame/family-db.js?v=68';
import { nowTimeHm } from '/frame/family-ui.js?v=68';
import { buildFxMap, buildFxScaleMap, getCurrentYm } from './finance-model.js?v=68';

export const UNGROUPED_TEMPLATE_KEY = '__ungrouped__';
export const PREFERRED_CURRENCY_ORDER = ['SGD', 'CNY', 'USD', 'MYR', 'JPY'];
export { FINANCE_CONFIG_SHARDS };

export const toast = createToastController('toast');

export function setFormError(errEl, msg = '') {
  if (!errEl) return;
  errEl.textContent = msg;
  errEl.classList.toggle('hidden', !msg);
}

export function node(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

const initYm = getCurrentYm();

export const state = {
  ctx: null,
  member: 'Jonathan',
  store: null,
  contents: null,
  SQL: null,
  db: null,
  config: null,
  events: [],
  activeTab: 'ledger',
  ledgerMonth: initYm,
  ledgerAllMonths: false,
  ledgerLimit: 100,
  filters: { search: '', kind: 'all', account: 'all', category: 'all', member: 'all' },
  accountOwnerFilter: 'all',
  showArchivedAccounts: false,
  reportMode: 'month',
  reportMonth: initYm,
  reportYear: initYm.slice(0, 4),
  matrixKind: 'expense',
  matrixExcludeFixed: true,
  budgetMonth: initYm,
  settingsCatKind: 'expense',
  templateGroupFilter: 'all',
  txTemplateGroupFilter: '',
  defaultExpenseCatId: '',
  editingTxId: null,
  editingTxOrigShard: null,
  txKind: 'template',
  editingAccountId: null,
  editingAccountBalanceMinor: null,
  editingCategoryId: null,
  editingBudgetId: null,
  editingRecurringId: null,
  accountReorderMode: false,
  accountOrderDraft: null,
  syncing: false,
};

let renderCallback = null;
let switchTabCallback = null;
export function setRenderCallback(fn) {
  renderCallback = fn;
}

export function triggerRenderAll() {
  renderCallback?.();
}

export function setSwitchTabCallback(fn) {
  switchTabCallback = fn;
}

export function triggerSwitchTab(tab) {
  switchTabCallback?.(tab);
}

export function setSyncStatus(mode, text) {
  state.ctx?.setSyncStatus(mode || 'idle', text);
}

export function memberLabel(code) {
  return displayMemberName(code, state.contents);
}

export function upsertEventsIntoState(events) {
  const incoming = (events || []).filter((ev) => ev?.id);
  if (!incoming.length) return;
  const byId = new Map();
  for (const ev of incoming) byId.set(ev.id, ev);
  const seen = new Set();
  const next = [];
  for (const ev of state.events) {
    if (ev?.id && byId.has(ev.id)) {
      if (!seen.has(ev.id)) {
        seen.add(ev.id);
        next.push(byId.get(ev.id));
      }
    } else {
      next.push(ev);
    }
  }
  for (const [id, ev] of byId.entries()) {
    if (!seen.has(id)) next.push(ev);
  }
  state.events = next;
}

export function rehydrateDb() {
  if (!state.SQL || !state.config) return;
  if (state.db) {
    try { state.db.close(); } catch {}
  }
  const pendingById = new Map();
  for (const bucket of pendingTxByShard.values()) {
    for (const ev of bucket.events.values()) {
      if (!ev?.id) continue;
      const prev = pendingById.get(ev.id);
      if (!prev || (Date.parse(ev.updated_at || '') || 0) >= (Date.parse(prev.updated_at || '') || 0)) {
        pendingById.set(ev.id, ev);
      }
    }
  }
  const merged = pendingById.size
    ? [...state.events.filter((ev) => !ev?.id || !pendingById.has(ev.id)), ...pendingById.values()]
    : [...state.events];
  state.db = hydrateFinanceDb(state.SQL, state.config, merged);
}

export function getFxMap() {
  return buildFxMap(state.config?.fx_rates || []);
}

export function getFxScaleMap() {
  return buildFxScaleMap(state.config?.fx_rates || []);
}

export function getAccountMap() {
  return new Map((state.config?.accounts || []).map((a) => [a.id, a]));
}

export function getCategoryMap() {
  return new Map((state.config?.categories || []).map((c) => [c.id, c]));
}

export function getAllTransactions() {
  if (!state.db) return [];
  return queryRows(
    state.db,
    'SELECT * FROM fin_transactions ORDER BY tx_date DESC, tx_time DESC, updated_at DESC, id DESC',
  );
}

export function getAccountBalances() {
  if (!state.db) return [];
  return queryRows(
    state.db,
    'SELECT * FROM v_fin_account_balances ORDER BY sort_order ASC, name ASC',
  );
}

export function getMonthlySummary() {
  if (!state.db) return [];
  return queryRows(state.db, 'SELECT * FROM v_fin_monthly_summary');
}

export function getTemplateGroups() {
  const seen = new Set();
  const groups = [];
  for (const raw of (state.config?.meta?.template_groups || [])) {
    const g = String(raw || '').trim();
    if (g && !seen.has(g)) {
      seen.add(g);
      groups.push(g);
    }
  }
  for (const rec of (state.config?.recurring || [])) {
    const g = String(rec.group_name || '').trim();
    if (g && !seen.has(g)) {
      seen.add(g);
      groups.push(g);
    }
  }
  return groups;
}

function stripFxMeta(meta) {
  const clean = { ...(meta || {}) };
  delete clean.fx_source;
  delete clean.fx_auto_updated_at;
  return clean;
}

// ============================================================================
// Pending Transaction Flush Queue
// ============================================================================

const pendingTxByShard = new Map();
let txFlushTimer = null;
let txFlushPromise = null;

export function hasPendingTx() {
  return pendingTxByShard.size > 0;
}

export function evictQueuedTx(txId) {
  for (const [shardPath, bucket] of pendingTxByShard.entries()) {
    if (bucket.events.delete(txId) && bucket.events.size === 0) {
      pendingTxByShard.delete(shardPath);
    }
  }
}

export function queueTxShardFlush(shardPath, event, commitMsg) {
  let bucket = pendingTxByShard.get(shardPath);
  if (!bucket) {
    bucket = { events: new Map(), msg: commitMsg };
    pendingTxByShard.set(shardPath, bucket);
  }
  bucket.events.set(event.id, event);
  bucket.msg = bucket.events.size > 1
    ? `feat(finance): ${state.member} batch sync ${bucket.events.size} transactions`
    : commitMsg;
  setSyncStatus('syncing', `待同步 (${pendingTxByShard.size})…`);
  clearTimeout(txFlushTimer);
  txFlushTimer = setTimeout(() => { flushPendingTxShards(); }, 900);
}

export function clearTxFlushTimer() {
  clearTimeout(txFlushTimer);
  txFlushTimer = null;
}

export function flushPendingTxShards() {
  clearTxFlushTimer();
  if (txFlushPromise) return txFlushPromise;
  if (!pendingTxByShard.size || !state.store || !state.ctx?.hasToken) return Promise.resolve(false);
  txFlushPromise = (async () => {
    try {
      while (pendingTxByShard.size) {
        const [shardPath, bucket] = pendingTxByShard.entries().next().value;
        pendingTxByShard.delete(shardPath);
        const batch = [...bucket.events.values()];
        setSyncStatus('syncing', `同步中 (${batch.length})…`);
        try {
          await state.store.upsertShardEvents(shardPath, batch, bucket.msg, (r) => r.id);
          upsertEventsIntoState(batch);
        } catch (err) {
          const existingBucket = pendingTxByShard.get(shardPath) || { events: new Map(), msg: bucket.msg };
          for (const ev of batch) {
            if (!existingBucket.events.has(ev.id)) existingBucket.events.set(ev.id, ev);
          }
          if (existingBucket.events.size > 1) {
            existingBucket.msg = `feat(finance): ${state.member} batch sync ${existingBucket.events.size} transactions`;
          }
          pendingTxByShard.set(shardPath, existingBucket);
          setSyncStatus('error', '同步失败，稍后重试');
          toast(`云端同步失败：${err?.message || err}`, true);
          return false;
        }
      }
      setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
      return true;
    } finally {
      txFlushPromise = null;
    }
  })();
  return txFlushPromise;
}

// ============================================================================
// Remote & Cache Sync
// ============================================================================

export async function loadFromCacheFirst() {
  const cached = await state.store.readCachedPrefix('modules/finance/');
  if (!cached.length) return false;
  try {
    const { docs, hasAny } = loadCachedFinanceDocs(cached);
    if (!hasAny) return false;
    state.config = assembleFinanceConfig(docs);
    state.events = parseJsonlCacheFiles(cached, 'modules/finance/ledger/');
    rehydrateDb();
    return true;
  } catch {
    return false;
  }
}

export async function syncFromRemote({ silent = false } = {}) {
  if (state.syncing || !state.store) return;
  if (!state.ctx?.hasToken) {
    setSyncStatus('idle', '未连接同步令牌');
    if (!silent) toast('尚未配置同步令牌，请前往系统管理「数据同步」配置', true);
    return;
  }
  state.syncing = true;
  try {
    if (pendingTxByShard.size) {
      await flushPendingTxShards();
    }
    setSyncStatus('syncing', '同步中…');
    const [configDocs, events] = await Promise.all([
      state.store.loadConfigDir('modules/finance/config'),
      state.store.loadDomainShards('modules/finance/ledger'),
    ]);
    if (!Object.keys(configDocs).length) {
      throw new Error('云端缺少账本配置目录，请先初始化账本数据。');
    }
    state.config = assembleFinanceConfig(configDocs);
    state.events = events;
    rehydrateDb();
    triggerRenderAll();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('账本已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent || !state.config) {
      toast(err?.message || '同步失败，请稍后重试', true);
    }
  } finally {
    state.syncing = false;
  }
}

export async function updateFinanceConfig(mutator, commitMsg, successMsg) {
  if (!state.ctx?.hasToken) {
    toast('尚未配置同步令牌，无法保存更改，请前往「数据同步」配置', true);
    return false;
  }
  setSyncStatus('syncing', '保存配置…');
  try {
    const before = structuredClone(state.config || {});
    const preview = structuredClone(before);
    const nowIso = new Date().toISOString();
    preview.updated_at = nowIso;
    mutator(preview);

    const changedKeys = [];
    if (JSON.stringify(stripFxMeta(before.meta)) !== JSON.stringify(stripFxMeta(preview.meta))) {
      changedKeys.push('meta');
    }
    if (
      JSON.stringify(before.fx_rates || []) !== JSON.stringify(preview.fx_rates || [])
      || before.meta?.fx_source !== preview.meta?.fx_source
    ) {
      changedKeys.push('fx_rates');
    }
    for (const key of ['accounts', 'categories', 'recurring', 'budgets']) {
      if (JSON.stringify(before[key] || []) !== JSON.stringify(preview[key] || [])) {
        changedKeys.push(key);
      }
    }

    const updatedDocs = {};
    for (const key of changedKeys) {
      const path = FINANCE_CONFIG_SHARDS[key];
      updatedDocs[key] = await state.store.updateJson(
        path,
        (currentDoc) => {
          const baseCfg = structuredClone(state.config || {});
          if (key === 'meta') {
            baseCfg.meta = {
              ...(currentDoc?.meta || {}),
              fx_source: baseCfg.meta?.fx_source,
              fx_auto_updated_at: baseCfg.meta?.fx_auto_updated_at,
            };
          } else if (key === 'fx_rates') {
            baseCfg.fx_rates = currentDoc?.rates || [];
          } else {
            baseCfg[key] = currentDoc?.items || [];
          }
          mutator(baseCfg);
          if (key === 'meta') {
            return {
              version: currentDoc?.version || baseCfg.version || 2,
              updated_at: nowIso,
              meta: stripFxMeta(baseCfg.meta),
            };
          }
          if (key === 'fx_rates') {
            return {
              updated_at: nowIso,
              source: baseCfg.meta?.fx_source || currentDoc?.source || 'manual',
              rates: baseCfg.fx_rates || [],
            };
          }
          return {
            updated_at: nowIso,
            items: baseCfg[key] || [],
          };
        },
        commitMsg,
      );
    }

    const nextCfg = structuredClone(state.config || {});
    if (updatedDocs.meta) {
      nextCfg.meta = {
        ...(updatedDocs.meta.meta || {}),
        fx_source: nextCfg.meta?.fx_source,
        fx_auto_updated_at: nextCfg.meta?.fx_auto_updated_at,
      };
    }
    if (updatedDocs.fx_rates) {
      nextCfg.fx_rates = updatedDocs.fx_rates.rates || [];
      nextCfg.meta = {
        ...(nextCfg.meta || {}),
        fx_source: updatedDocs.fx_rates.source,
        fx_auto_updated_at: updatedDocs.fx_rates.updated_at,
      };
    }
    for (const key of ['accounts', 'categories', 'recurring', 'budgets']) {
      if (updatedDocs[key]) nextCfg[key] = updatedDocs[key].items || [];
    }
    state.config = nextCfg;
    rehydrateDb();
    triggerRenderAll();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (successMsg) toast(successMsg);
    return true;
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err?.message || '配置保存失败', true);
    return false;
  }
}

// ============================================================================
// Cascading Account & Category Select Helpers
// ============================================================================

export function populateMemberSelect(sel, { includeAll = false, includeImport = false, allLabel = '全部成员' } = {}) {
  if (!sel) return;
  const prev = sel.value;
  sel.textContent = '';
  if (includeAll) sel.appendChild(new Option(allLabel, 'all'));
  sel.appendChild(new Option(memberLabel('Jonathan'), 'Jonathan'));
  sel.appendChild(new Option(memberLabel('ShinyRyo'), 'ShinyRyo'));
  if (includeImport) sel.appendChild(new Option(memberLabel('import'), 'import'));
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

export function formatAccountOption(acc) {
  const name = String(acc.name || '');
  const cur = String(acc.currency || 'SGD').toUpperCase();
  const suffix = new RegExp(`\\b${cur}\\b`, 'i').test(name) ? '' : ` (${cur})`;
  const archived = Number(acc.archived) ? '（已归档）' : '';
  return `${name}${suffix}${archived}`;
}

export function populateCurrencyFilter(sel, preferred = 'all') {
  const curSet = new Set();
  for (const a of (state.config?.accounts || [])) {
    if (!Number(a.archived) && a.currency) {
      curSet.add(String(a.currency).toUpperCase());
    }
  }
  const prefUpper = preferred && preferred !== 'all' ? String(preferred).toUpperCase() : 'all';
  if (prefUpper !== 'all') curSet.add(prefUpper);

  const ordered = [
    ...PREFERRED_CURRENCY_ORDER.filter((c) => curSet.has(c)),
    ...[...curSet].filter((c) => !PREFERRED_CURRENCY_ORDER.includes(c)).sort(),
  ];

  sel.textContent = '';
  sel.appendChild(new Option('全部币种', 'all'));
  for (const c of ordered) sel.appendChild(new Option(c, c));
  sel.value = ordered.includes(prefUpper) ? prefUpper : 'all';
}

export function populateFilteredAccounts(
  sel,
  { owner = 'all', currency = 'all', accountType = 'all', includeAccountId = null, preferredId = '' } = {},
) {
  const filtered = (state.config?.accounts || [])
    .filter((a) => {
      if (Number(a.archived) && a.id !== includeAccountId) return false;
      if (owner && owner !== 'all' && a.owner !== owner) return false;
      if (currency && currency !== 'all' && String(a.currency || '').toUpperCase() !== currency) return false;
      if (accountType && accountType !== 'all' && a.account_type !== accountType) return false;
      return true;
    })
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  sel.textContent = '';
  if (!filtered.length) {
    const emptyOpt = new Option('当前筛选下无匹配账户', '');
    emptyOpt.disabled = true;
    sel.appendChild(emptyOpt);
    sel.value = '';
    return;
  }

  for (const a of filtered) {
    sel.appendChild(new Option(formatAccountOption(a), a.id));
  }
  sel.value = preferredId && filtered.some((a) => a.id === preferredId) ? preferredId : filtered[0].id;
}

export function populateCascadingCategories(
  groupSel,
  subSel,
  kind,
  { preferredCatId = '', preferredGroup = '', includeCategoryId = null } = {},
) {
  const cats = (state.config?.categories || [])
    .filter((c) => c.kind === kind && (!Number(c.archived) || (includeCategoryId && c.id === includeCategoryId)))
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  const byGroup = new Map();
  for (const c of cats) {
    const g = c.group_name || '未分组';
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(c);
  }

  groupSel.textContent = '';
  subSel.textContent = '';

  if (!byGroup.size) {
    const gOpt = new Option('暂无大类', '');
    gOpt.disabled = true;
    groupSel.appendChild(gOpt);
    const sOpt = new Option('暂无二级分类', '');
    sOpt.disabled = true;
    subSel.appendChild(sOpt);
    return;
  }

  const groups = [...byGroup.keys()];
  for (const g of groups) groupSel.appendChild(new Option(g, g));

  let targetGroup = '';
  if (preferredCatId) {
    const matched = cats.find((c) => c.id === preferredCatId);
    if (matched) targetGroup = matched.group_name || '未分组';
  }
  if (!targetGroup && preferredGroup && byGroup.has(preferredGroup)) targetGroup = preferredGroup;
  if (!targetGroup) targetGroup = groups[0];
  groupSel.value = targetGroup;

  const subItems = byGroup.get(targetGroup) || [];
  for (const c of subItems) subSel.appendChild(new Option(c.name, c.id));
  if (preferredCatId && subItems.some((c) => c.id === preferredCatId)) subSel.value = preferredCatId;
  else if (subItems.length) subSel.value = subItems[0].id;
}

export function applyAccountFiltersFor(memberSel, currencySel, typeSel, accId, fallbackMember) {
  const acc = accId ? getAccountMap().get(accId) : null;
  if (acc) {
    memberSel.value = (acc.owner === 'Jonathan' || acc.owner === 'ShinyRyo') ? acc.owner : fallbackMember;
    populateCurrencyFilter(currencySel, acc.currency || 'all');
    typeSel.value = acc.account_type || 'all';
  } else {
    memberSel.value = fallbackMember;
    populateCurrencyFilter(currencySel, 'all');
    typeSel.value = 'all';
  }
}

export function populateToAccountSelect(sel, accounts, preferredToId = '', excludeAccId = '') {
  sel.textContent = '';
  for (const a of accounts) sel.appendChild(new Option(formatAccountOption(a), a.id));
  if (preferredToId) sel.value = preferredToId;
  else if (accounts.length > 1) sel.value = accounts.find((a) => a.id !== excludeAccId)?.id || accounts[0].id;
  else sel.value = accounts[0]?.id || '';
}
