/**
 * Sharded finance/config/*.json loader & saver for Family Finance.
 */
import { parseJsonl } from '/family/family-db.js?v=1';

export const FINANCE_CONFIG_SHARDS = Object.freeze({
  meta: 'finance/config/meta.json',
  fx_rates: 'finance/config/fx_rates.json',
  accounts: 'finance/config/accounts.json',
  categories: 'finance/config/categories.json',
  recurring: 'finance/config/recurring.json',
  budgets: 'finance/config/budgets.json',
});

export function assembleFinanceConfig(docs) {
  const metaDoc = docs.meta || {};
  const fxDoc = docs.fx_rates || {};
  const accDoc = docs.accounts || {};
  const catDoc = docs.categories || {};
  const recDoc = docs.recurring || {};
  const budDoc = docs.budgets || {};

  const meta = { ...(metaDoc.meta || {}) };
  if (fxDoc.source) meta.fx_source = fxDoc.source;
  if (fxDoc.updated_at) meta.fx_auto_updated_at = fxDoc.updated_at;

  const timestamps = [metaDoc, fxDoc, accDoc, catDoc, recDoc, budDoc]
    .map((d) => String(d.updated_at || ''))
    .filter(Boolean)
    .sort();

  return {
    version: metaDoc.version || 1,
    updated_at: timestamps[timestamps.length - 1] || new Date().toISOString(),
    meta,
    fx_rates: fxDoc.rates || [],
    accounts: accDoc.items || [],
    categories: catDoc.items || [],
    recurring: recDoc.items || [],
    budgets: budDoc.items || [],
  };
}

export async function loadCachedFinance(store) {
  const cached = await store.readCachedPrefix('finance/');
  if (!cached.length) return null;
  const byPath = new Map(cached.map((f) => [f.path, f]));
  const docs = {};
  let found = false;
  for (const [k, p] of Object.entries(FINANCE_CONFIG_SHARDS)) {
    const hit = byPath.get(p);
    if (hit) { docs[k] = JSON.parse(hit.text); found = true; }
  }
  if (!found) return null;
  const events = [];
  for (const f of cached) {
    if (f.path.startsWith('finance/ledger/') && f.path.endsWith('.jsonl')) {
      events.push(...parseJsonl(f.text, f.path));
    }
  }
  return { config: assembleFinanceConfig(docs), events };
}

export async function loadRemoteFinance(store) {
  const entries = Object.entries(FINANCE_CONFIG_SHARDS);
  const [shardResults, events] = await Promise.all([
    Promise.all(entries.map(([, path]) => store.readFile(path))),
    store.loadDomainShards('finance/ledger'),
  ]);
  const docs = {};
  entries.forEach(([key], idx) => {
    docs[key] = shardResults[idx] ? JSON.parse(shardResults[idx].text) : {};
  });
  return { config: assembleFinanceConfig(docs), events };
}
