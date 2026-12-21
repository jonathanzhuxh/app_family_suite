// Full-domain (9 modules) read-only SQLite & Markdown exporter for Family Space.
// Aligns 100% with meta_family/schema.sql and meta_family/.github/scripts/build_sqlite.py.
// Never performs any write operations to meta_family.

import { loadSqlJs, parseJsonl, queryRows, sortEvents } from './family-db.js?v=2';

export const EXPORT_DOMAIN_ORDER = Object.freeze([
  'vault',
  'finance',
  'storage',
  'weather',
  'tasks',
  'wishlist',
  'journal',
  'health',
  'orbit',
]);

export const EXPORT_DOMAIN_LABELS = Object.freeze({
  all: '全部 9 个模块',
  vault: 'Vault（证件与银行卡）',
  finance: 'Finance（家庭账本）',
  storage: 'Storage（家庭库存）',
  weather: 'Weather（家庭晴雨表）',
  tasks: 'Tasks（家庭待办与联动）',
  wishlist: 'Wishlist（心愿单）',
  journal: 'Journal（家庭日志）',
  health: 'Health（身高体重与疫苗就医）',
  orbit: 'Orbit（双城备份预案）',
});

const FINANCE_CONFIG_SHARDS = Object.freeze({
  meta: 'finance/config/meta.json',
  fx_rates: 'finance/config/fx_rates.json',
  accounts: 'finance/config/accounts.json',
  categories: 'finance/config/categories.json',
  recurring: 'finance/config/recurring.json',
  budgets: 'finance/config/budgets.json',
});

// Exact DDL blocks from meta_family/schema.sql
const SCHEMA_DDL = Object.freeze({
  finance: `
CREATE TABLE IF NOT EXISTS fin_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fin_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner TEXT NOT NULL CHECK (owner IN ('Z', 'S', 'J')),
  account_type TEXT NOT NULL CHECK (account_type IN ('cash', 'debit', 'credit', 'asset')),
  currency TEXT NOT NULL DEFAULT 'SGD',
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fin_categories (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income')),
  group_name TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fin_transactions (
  id TEXT PRIMARY KEY,
  tx_date TEXT NOT NULL,
  tx_time TEXT NOT NULL DEFAULT '00:00',
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'transfer', 'balance_update')),
  category_id TEXT REFERENCES fin_categories(id),
  account_id TEXT NOT NULL REFERENCES fin_accounts(id),
  to_account_id TEXT REFERENCES fin_accounts(id),
  amount REAL NOT NULL,
  currency TEXT NOT NULL,
  fx_rate_to_sgd REAL,
  to_amount REAL,
  to_currency TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL CHECK (created_by IN ('Z', 'S', 'J', 'import')),
  include_in_stats INTEGER NOT NULL DEFAULT 1,
  include_in_budget INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fin_tx_date ON fin_transactions(tx_date DESC, tx_time DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_fin_tx_account ON fin_transactions(account_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_fin_tx_to_account ON fin_transactions(to_account_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_fin_tx_category ON fin_transactions(category_id);
CREATE TABLE IF NOT EXISTS fin_fx_rates (
  currency TEXT PRIMARY KEY,
  to_sgd REAL NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fin_budgets (
  id TEXT PRIMARY KEY,
  year_month TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('total', 'group', 'category')),
  scope_key TEXT NOT NULL,
  amount_sgd REAL NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fin_recurring (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'income', 'transfer')),
  category_id TEXT REFERENCES fin_categories(id),
  account_id TEXT NOT NULL REFERENCES fin_accounts(id),
  to_account_id TEXT REFERENCES fin_accounts(id),
  amount REAL NOT NULL,
  currency TEXT NOT NULL,
  to_amount REAL,
  to_currency TEXT,
  day_of_month INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE VIEW IF NOT EXISTS v_fin_account_balances AS
WITH latest_cp AS (
  SELECT
    account_id,
    amount AS cp_amount,
    tx_date AS cp_date,
    tx_time AS cp_time,
    id AS cp_id,
    ROW_NUMBER() OVER (
      PARTITION BY account_id
      ORDER BY tx_date DESC, tx_time DESC, updated_at DESC, id DESC
    ) AS rn
  FROM fin_transactions
  WHERE kind = 'balance_update'
),
cp AS (
  SELECT account_id, cp_amount, cp_date, cp_time, cp_id
  FROM latest_cp
  WHERE rn = 1
),
deltas AS (
  SELECT
    a.id AS account_id,
    COALESCE(SUM(
      CASE
        WHEN t.kind = 'income' AND t.account_id = a.id THEN t.amount
        WHEN t.kind = 'expense' AND t.account_id = a.id THEN -t.amount
        WHEN t.kind = 'transfer' AND t.account_id = a.id THEN -t.amount
        WHEN t.kind = 'transfer' AND t.to_account_id = a.id THEN COALESCE(t.to_amount, t.amount)
        ELSE 0
      END
    ), 0) AS delta_amount
  FROM fin_accounts a
  LEFT JOIN cp ON cp.account_id = a.id
  LEFT JOIN fin_transactions t
    ON t.kind IN ('income', 'expense', 'transfer')
   AND (t.account_id = a.id OR t.to_account_id = a.id)
   AND (
     cp.cp_date IS NULL
     OR (t.tx_date > cp.cp_date)
     OR (t.tx_date = cp.cp_date AND t.tx_time > cp.cp_time)
     OR (t.tx_date = cp.cp_date AND t.tx_time = cp.cp_time AND t.id > cp.cp_id)
   )
  GROUP BY a.id
)
SELECT
  a.id,
  a.name,
  a.owner,
  a.account_type,
  a.currency,
  a.sort_order,
  a.archived,
  ROUND(COALESCE(cp.cp_amount, 0) + COALESCE(d.delta_amount, 0), 2) AS balance,
  COALESCE(fx.to_sgd, 1.0) AS to_sgd,
  ROUND((COALESCE(cp.cp_amount, 0) + COALESCE(d.delta_amount, 0)) * COALESCE(fx.to_sgd, 1.0), 2) AS balance_sgd,
  cp.cp_date AS last_calibrated_date
FROM fin_accounts a
LEFT JOIN cp ON cp.account_id = a.id
LEFT JOIN deltas d ON d.account_id = a.id
LEFT JOIN fin_fx_rates fx ON fx.currency = a.currency;
CREATE VIEW IF NOT EXISTS v_fin_monthly_summary AS
SELECT
  substr(t.tx_date, 1, 7) AS year_month,
  ROUND(SUM(CASE WHEN t.kind = 'income' THEN t.amount * COALESCE(t.fx_rate_to_sgd, fx.to_sgd, 1.0) ELSE 0 END), 2) AS income_sgd,
  ROUND(SUM(CASE WHEN t.kind = 'expense' THEN t.amount * COALESCE(t.fx_rate_to_sgd, fx.to_sgd, 1.0) ELSE 0 END), 2) AS expense_sgd,
  ROUND(
    SUM(CASE WHEN t.kind = 'income' THEN t.amount * COALESCE(t.fx_rate_to_sgd, fx.to_sgd, 1.0) ELSE 0 END) -
    SUM(CASE WHEN t.kind = 'expense' THEN t.amount * COALESCE(t.fx_rate_to_sgd, fx.to_sgd, 1.0) ELSE 0 END),
    2
  ) AS net_sgd,
  COUNT(*) AS tx_count
FROM fin_transactions t
LEFT JOIN fin_fx_rates fx ON fx.currency = t.currency
WHERE t.kind IN ('income', 'expense') AND t.include_in_stats = 1
GROUP BY substr(t.tx_date, 1, 7)
ORDER BY year_month DESC;
`,
  storage: `
CREATE TABLE IF NOT EXISTS storage_categories (
  name TEXT PRIMARY KEY,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS storage_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  stock REAL NOT NULL DEFAULT 0,
  stock_note TEXT NOT NULL DEFAULT '',
  opened REAL NOT NULL DEFAULT 0,
  opened_note TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '',
  low_threshold REAL NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_storage_category ON storage_items(category, name);
`,
  health: `
CREATE TABLE IF NOT EXISTS health_profile (
  member TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (member, key)
);
CREATE TABLE IF NOT EXISTS health_measurements (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL DEFAULT 'J',
  record_date TEXT NOT NULL,
  height_cm REAL,
  weight_kg REAL,
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS health_medical (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL DEFAULT 'J',
  record_date TEXT NOT NULL,
  record_type TEXT NOT NULL,
  item TEXT NOT NULL,
  clinic TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
`,
  journal: `
CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL DEFAULT 'family',
  record_date TEXT NOT NULL,
  entry_type TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'Z'
);
`,
  tasks: `
CREATE TABLE IF NOT EXISTS family_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  mode TEXT NOT NULL,
  category TEXT NOT NULL,
  target_date TEXT NOT NULL DEFAULT '',
  repeat_cycle TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '待办',
  last_completed TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'Z'
);
`,
  vault: `
CREATE TABLE IF NOT EXISTS vault_items (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL DEFAULT 'family',
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  identifier TEXT NOT NULL DEFAULT '',
  expiry_date TEXT NOT NULL DEFAULT '',
  annual_fee_date TEXT NOT NULL DEFAULT '',
  issuer TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'Z'
);
`,
  orbit: `
CREATE TABLE IF NOT EXISTS orbit_education_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS orbit_schools (
  id TEXT PRIMARY KEY,
  city TEXT NOT NULL,
  name TEXT NOT NULL,
  school_type TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
`,
  weather: `
CREATE TABLE IF NOT EXISTS weather_events (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('sunny', 'rainy')),
  points INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  record_date TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolve_note TEXT NOT NULL DEFAULT '',
  resolved_at TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  wishlist: `
CREATE TABLE IF NOT EXISTS wishlist_items (
  id TEXT PRIMARY KEY,
  member TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  location_url TEXT NOT NULL DEFAULT '',
  star_cost INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  note TEXT NOT NULL DEFAULT '',
  completed_at TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
});

function resolveDomains(scope) {
  if (!scope || scope === 'all') return [...EXPORT_DOMAIN_ORDER];
  if (!EXPORT_DOMAIN_ORDER.includes(scope)) {
    throw new Error(`不支持的导出范围：${scope}`);
  }
  return [scope];
}

function todayStamp() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildFilename(scope, ext) {
  const stamp = todayStamp();
  return scope === 'all' ? `family-backup-${stamp}.${ext}` : `family-${scope}-${stamp}.${ext}`;
}

function assembleFinanceConfig(docs) {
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
    updated_at: timestamps[timestamps.length - 1] || '2026-12-14T00:00:00Z',
    meta,
    fx_rates: fxDoc.rates || [],
    accounts: accDoc.items || [],
    categories: catDoc.items || [],
    recurring: recDoc.items || [],
    budgets: budDoc.items || [],
  };
}

function parseJsonlCacheFiles(cachedFiles, prefix) {
  const events = [];
  for (const f of cachedFiles) {
    if (f?.path?.startsWith(prefix) && f.path.endsWith('.jsonl')) {
      events.push(...parseJsonl(f.text, f.path));
    }
  }
  return sortEvents(events);
}

async function loadFinanceDomain(store) {
  const tryRemote = Boolean(store?.pat);
  if (tryRemote) {
    try {
      const shardEntries = Object.entries(FINANCE_CONFIG_SHARDS);
      const [shardResults, events] = await Promise.all([
        Promise.all(shardEntries.map(([, path]) => store.readFile(path))),
        store.loadDomainShards('finance/ledger'),
      ]);
      let config;
      if (shardResults.some(Boolean)) {
        const docs = {};
        shardEntries.forEach(([key], idx) => {
          docs[key] = shardResults[idx] ? JSON.parse(shardResults[idx].text) : {};
        });
        config = assembleFinanceConfig(docs);
      } else {
        const legacy = await store.readFile('finance/config.json');
        config = legacy ? JSON.parse(legacy.text) : {};
      }
      return { config, events, fromCache: false };
    } catch {
      // Fall back to IndexedDB cache below.
    }
  }

  const cached = await store.readCachedPrefix('finance/');
  const byPath = new Map(cached.map((f) => [f.path, f]));
  let config = {};
  const hasShards = Object.values(FINANCE_CONFIG_SHARDS).some((p) => byPath.has(p));
  if (hasShards) {
    const docs = {};
    for (const [key, path] of Object.entries(FINANCE_CONFIG_SHARDS)) {
      const hit = byPath.get(path);
      docs[key] = hit ? JSON.parse(hit.text) : {};
    }
    config = assembleFinanceConfig(docs);
  } else if (byPath.has('finance/config.json')) {
    config = JSON.parse(byPath.get('finance/config.json').text);
  }
  const events = parseJsonlCacheFiles(cached, 'finance/ledger/');
  return { config, events, fromCache: true };
}

async function loadStorageDomain(store) {
  if (store?.pat) {
    try {
      const [cfgFile, events] = await Promise.all([
        store.readFile('storage/config.json'),
        store.loadDomainShards('storage/events'),
      ]);
      const config = cfgFile ? JSON.parse(cfgFile.text) : {};
      return { config, events, fromCache: false };
    } catch {
      // Fall back to cache.
    }
  }
  const cached = await store.readCachedPrefix('storage/');
  const cfgFile = cached.find((f) => f.path === 'storage/config.json');
  const config = cfgFile ? JSON.parse(cfgFile.text) : {};
  const events = parseJsonlCacheFiles(cached, 'storage/events/');
  return { config, events, fromCache: true };
}

async function loadEventShardsDomain(store, domain) {
  const dir = `${domain}/events`;
  if (store?.pat) {
    try {
      const events = await store.loadDomainShards(dir);
      return { events, fromCache: false };
    } catch {
      // Fall back to cache.
    }
  }
  const cached = await store.readCachedPrefix(`${dir}/`);
  return { events: parseJsonlCacheFiles(cached, `${dir}/`), fromCache: true };
}

async function fetchDomainBundle(store, domains, onProgress) {
  const data = {};
  const fallbackDomains = [];
  for (let i = 0; i < domains.length; i += 1) {
    const domain = domains[i];
    onProgress?.(`正在读取 ${EXPORT_DOMAIN_LABELS[domain] || domain}（${i + 1}/${domains.length}）…`);
    if (domain === 'finance') {
      data.finance = await loadFinanceDomain(store);
    } else if (domain === 'storage') {
      data.storage = await loadStorageDomain(store);
    } else {
      data[domain] = await loadEventShardsDomain(store, domain);
    }
    if (data[domain].fromCache) fallbackDomains.push(domain);
  }
  const source = fallbackDomains.length === 0
    ? 'remote'
    : (fallbackDomains.length === domains.length ? 'cache' : 'mixed');
  return { data, source, fallbackDomains };
}

function replayEntityBuckets(events, allowedEntities = null) {
  const buckets = {};
  for (const ev of sortEvents(events || [])) {
    const entity = ev?.entity;
    if (allowedEntities && !allowedEntities.has(entity)) continue;
    const id = ev?.id;
    if (!id) continue;
    if (!buckets[entity]) buckets[entity] = new Map();
    if (ev.op === 'delete') {
      buckets[entity].delete(id);
    } else {
      buckets[entity].set(id, {
        ...(ev.data || {}),
        id,
        updated_at: ev.updated_at || '',
        updated_by: ev.updated_by || 'Z',
      });
    }
  }
  return buckets;
}

function replayFinance(config, events) {
  const defaultTs = config?.updated_at || '2026-12-14T00:00:00Z';
  const live = new Map();
  for (const ev of sortEvents(events || [])) {
    if (!ev?.id) continue;
    if (ev.op === 'delete') live.delete(ev.id);
    else live.set(ev.id, ev);
  }
  return {
    defaultTs,
    meta: config?.meta || {},
    fx_rates: config?.fx_rates || [],
    accounts: config?.accounts || [],
    categories: config?.categories || [],
    budgets: config?.budgets || [],
    recurring: config?.recurring || [],
    transactions: [...live.values()],
  };
}

function replayStorage(config, events) {
  let categories = [...(config?.categories || [])];
  const items = new Map();
  for (const ev of sortEvents(events || [])) {
    if (ev.entity === 'categories') {
      if ((ev.op || 'upsert') === 'upsert') {
        categories = [...(ev.data?.categories || [])];
      }
    } else if (ev.entity === 'item' && ev.id) {
      if (ev.op === 'delete') {
        items.delete(ev.id);
      } else {
        items.set(ev.id, {
          ...(ev.data || {}),
          id: ev.id,
          updated_at: ev.updated_at || '',
          updated_by: ev.updated_by || 'Z',
        });
      }
    }
  }
  return { categories, items: [...items.values()] };
}

function runBatch(db, sql, rows) {
  if (!rows.length) return;
  const stmt = db.prepare(sql);
  try {
    for (let i = 0; i < rows.length; i += 1) {
      stmt.run(rows[i]);
    }
  } finally {
    stmt.free();
  }
}

function insertFinanceIntoDb(db, fin) {
  const ts = fin.defaultTs;
  runBatch(
    db,
    'INSERT OR REPLACE INTO fin_meta(key, value, updated_at) VALUES (?, ?, ?)',
    Object.entries(fin.meta).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v), ts]),
  );
  runBatch(
    db,
    'INSERT OR REPLACE INTO fin_fx_rates(currency, to_sgd, updated_at) VALUES (?, ?, ?)',
    fin.fx_rates.map((fx) => [fx.currency, Number(fx.to_sgd), fx.updated_at || ts]),
  );
  runBatch(
    db,
    'INSERT OR REPLACE INTO fin_accounts(id, name, owner, account_type, currency, sort_order, archived, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    fin.accounts.map((a) => [
      a.id, a.name, a.owner, a.account_type, a.currency || 'SGD',
      Math.trunc(Number(a.sort_order ?? 0)), Math.trunc(Number(a.archived ?? 0)),
      a.notes || '', a.updated_at || ts,
    ]),
  );
  runBatch(
    db,
    'INSERT OR REPLACE INTO fin_categories(id, kind, group_name, name, sort_order, archived, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    fin.categories.map((c) => [
      c.id, c.kind, c.group_name, c.name,
      Math.trunc(Number(c.sort_order ?? 0)), Math.trunc(Number(c.archived ?? 0)),
      c.updated_at || ts,
    ]),
  );
  runBatch(
    db,
    'INSERT OR REPLACE INTO fin_budgets(id, year_month, scope_type, scope_key, amount_sgd, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    fin.budgets.map((b) => [
      b.id, b.year_month, b.scope_type, b.scope_key, Number(b.amount_sgd), b.updated_at || ts,
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO fin_recurring
      (id, name, kind, category_id, account_id, to_account_id, amount, currency,
       to_amount, to_currency, day_of_month, note, enabled, sort_order, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    fin.recurring.map((r) => [
      r.id, r.name, r.kind, r.category_id || null, r.account_id, r.to_account_id || null,
      Number(r.amount), r.currency || 'SGD',
      r.to_amount != null ? Number(r.to_amount) : null, r.to_currency || null,
      Math.trunc(Number(r.day_of_month ?? 1)), r.note || '',
      Math.trunc(Number(r.enabled ?? 1)), Math.trunc(Number(r.sort_order ?? 0)),
      r.updated_at || ts,
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO fin_transactions
      (id, tx_date, tx_time, kind, category_id, account_id, to_account_id,
       amount, currency, fx_rate_to_sgd, to_amount, to_currency, note, created_by,
       include_in_stats, include_in_budget, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    fin.transactions.map((tx) => [
      tx.id, tx.tx_date, tx.tx_time || '00:00', tx.kind, tx.category_id || null,
      tx.account_id, tx.to_account_id || null, Number(tx.amount), tx.currency,
      tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : null,
      tx.to_amount != null ? Number(tx.to_amount) : null,
      tx.to_currency || null, tx.note || '',
      tx.created_by || tx.updated_by || 'Z',
      Math.trunc(Number(tx.include_in_stats ?? 1)),
      Math.trunc(Number(tx.include_in_budget ?? 1)),
      tx.updated_at, tx.updated_by || tx.created_by || 'Z',
    ]),
  );
  return {
    fin_accounts: fin.accounts.length,
    fin_categories: fin.categories.length,
    fin_transactions: fin.transactions.length,
  };
}

function insertStorageIntoDb(db, st) {
  runBatch(
    db,
    'INSERT OR REPLACE INTO storage_categories(name, sort_order) VALUES (?, ?)',
    st.categories.map((name, idx) => [name, idx + 1]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO storage_items
      (id, name, category, stock, stock_note, opened, opened_note,
       unit, low_threshold, note, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    st.items.map((it) => [
      it.id, it.name || '', it.category || '', Number(it.stock ?? 0), it.stock_note || '',
      Number(it.opened ?? 0), it.opened_note || '', it.unit || '',
      Number(it.low_threshold ?? 1), it.note || '', it.updated_at || '', it.updated_by || 'Z',
    ]),
  );
  return {
    storage_categories: st.categories.length,
    storage_items: st.items.length,
  };
}

function insertHealthIntoDb(db, events) {
  const buckets = replayEntityBuckets(events, new Set(['health_profile', 'measurement', 'medical']));
  const profiles = [...(buckets.health_profile?.values() || [])];
  const measurements = [...(buckets.measurement?.values() || [])];
  const medical = [...(buckets.medical?.values() || [])];

  runBatch(
    db,
    'INSERT OR REPLACE INTO health_profile(member, key, value, updated_at) VALUES (?, ?, ?, ?)',
    profiles.map((row) => [
      row.member || 'J',
      row.key || String(row.id).split(':').pop(),
      String(row.value ?? ''),
      row.updated_at,
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO health_measurements
      (id, member, record_date, height_cm, weight_kg, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    measurements.map((row) => [
      row.id,
      row.member || 'J',
      row.record_date || '',
      row.height_cm !== null && row.height_cm !== undefined && row.height_cm !== '' ? Number(row.height_cm) : null,
      row.weight_kg !== null && row.weight_kg !== undefined && row.weight_kg !== '' ? Number(row.weight_kg) : null,
      row.note || '',
      row.updated_at,
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO health_medical
      (id, member, record_date, record_type, item, clinic, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    medical.map((row) => [
      row.id, row.member || 'J', row.record_date || '', row.record_type || '',
      row.item || '', row.clinic || '', row.note || '', row.updated_at,
    ]),
  );
  return {
    health_profile: profiles.length,
    health_measurements: measurements.length,
    health_medical: medical.length,
  };
}

function insertJournalIntoDb(db, events) {
  const rows = [...(replayEntityBuckets(events, new Set(['journal'])).journal?.values() || [])];
  runBatch(
    db,
    `INSERT OR REPLACE INTO journal_entries
      (id, member, record_date, entry_type, title, content, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    rows.map((row) => [
      row.id, row.member || 'family', row.record_date || '', row.entry_type || '里程碑',
      row.title || '', row.content || '', row.updated_at, row.updated_by || 'Z',
    ]),
  );
  return { journal_entries: rows.length };
}

function insertTasksIntoDb(db, events) {
  const rows = [...(replayEntityBuckets(events, new Set(['task'])).task?.values() || [])];
  runBatch(
    db,
    `INSERT OR REPLACE INTO family_tasks
      (id, title, mode, category, target_date, repeat_cycle, stage, status, last_completed, note, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    rows.map((row) => [
      row.id, row.title || '', row.mode || '一次性', row.category || '',
      row.target_date || '', row.repeat_cycle || '', row.stage || '',
      row.status || '待办', row.last_completed || '', row.note || '',
      row.updated_at, row.updated_by || 'Z',
    ]),
  );
  return { family_tasks: rows.length };
}

function insertVaultIntoDb(db, events) {
  const rows = [...(replayEntityBuckets(events, new Set(['vault_item'])).vault_item?.values() || [])];
  runBatch(
    db,
    `INSERT OR REPLACE INTO vault_items
      (id, member, category, title, identifier, expiry_date, annual_fee_date, issuer, note, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    rows.map((row) => [
      row.id, row.member || 'family', row.category || '证件', row.title || '',
      row.identifier || '', row.expiry_date || '', row.annual_fee_date || '',
      row.issuer || '', row.note || '', row.updated_at, row.updated_by || 'Z',
    ]),
  );
  return { vault_items: rows.length };
}

function insertOrbitIntoDb(db, events) {
  const buckets = replayEntityBuckets(events, new Set(['education_meta', 'school']));
  const eduEntries = [...(buckets.education_meta?.entries() || [])];
  const schools = [...(buckets.school?.values() || [])];
  runBatch(
    db,
    'INSERT OR REPLACE INTO orbit_education_meta(key, value, updated_at) VALUES (?, ?, ?)',
    eduEntries.map(([k, row]) => [k, String(row.value ?? ''), row.updated_at]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO orbit_schools
      (id, city, name, school_type, stage, area, status, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    schools.map((row) => [
      row.id, row.city || '', row.name || '', row.school_type || '',
      row.stage || '', row.area || '', row.status || '', row.note || '', row.updated_at,
    ]),
  );
  return {
    orbit_education_meta: eduEntries.length,
    orbit_schools: schools.length,
  };
}

function insertWeatherIntoDb(db, events) {
  const rows = [...(replayEntityBuckets(events, new Set(['weather'])).weather?.values() || [])];
  runBatch(
    db,
    `INSERT OR REPLACE INTO weather_events
      (id, member, kind, points, title, note, record_date, resolved, resolve_note, resolved_at, created_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    rows.map((row) => [
      row.id, row.member || 'J', row.kind || 'sunny', Math.trunc(Number(row.points ?? 1)),
      row.title || '', row.note || '', row.record_date || '',
      row.resolved ? 1 : 0, row.resolve_note || '', row.resolved_at || '',
      row.created_by || row.updated_by || 'Z', row.updated_at,
    ]),
  );
  return { weather_events: rows.length };
}

function insertWishlistIntoDb(db, events) {
  const rows = [...(replayEntityBuckets(events, new Set(['wish'])).wish?.values() || [])];
  runBatch(
    db,
    `INSERT OR REPLACE INTO wishlist_items
      (id, member, category, title, location_url, star_cost, status, note, completed_at, created_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    rows.map((row) => [
      row.id, row.member || 'family', row.category || '想吃', row.title || '',
      row.location_url || '',
      row.star_cost !== null && row.star_cost !== undefined && row.star_cost !== '' ? Math.trunc(Number(row.star_cost)) : null,
      row.status || 'open', row.note || '', row.completed_at || '',
      row.created_by || row.updated_by || 'Z', row.updated_at,
    ]),
  );
  return { wishlist_items: rows.length };
}

export async function exportFamilySqlite(store, scope = 'all', { onProgress, SQL: providedSql } = {}) {
  const domains = resolveDomains(scope);
  const bundle = await fetchDomainBundle(store, domains, onProgress);

  onProgress?.('正在加载 SQLite WASM 引擎并水合数据库…');
  const SQL = providedSql || await loadSqlJs();
  const db = new SQL.Database();
  const stats = {};
  let bytes;

  try {
    db.run('PRAGMA foreign_keys = ON;');
    for (const domain of domains) {
      db.run(SCHEMA_DDL[domain]);
    }

    db.run('BEGIN TRANSACTION');
    try {
      for (const domain of domains) {
        if (domain === 'finance') {
          const fin = replayFinance(bundle.data.finance.config, bundle.data.finance.events);
          Object.assign(stats, insertFinanceIntoDb(db, fin));
        } else if (domain === 'storage') {
          const st = replayStorage(bundle.data.storage.config, bundle.data.storage.events);
          Object.assign(stats, insertStorageIntoDb(db, st));
        } else if (domain === 'health') {
          Object.assign(stats, insertHealthIntoDb(db, bundle.data.health.events));
        } else if (domain === 'journal') {
          Object.assign(stats, insertJournalIntoDb(db, bundle.data.journal.events));
        } else if (domain === 'tasks') {
          Object.assign(stats, insertTasksIntoDb(db, bundle.data.tasks.events));
        } else if (domain === 'vault') {
          Object.assign(stats, insertVaultIntoDb(db, bundle.data.vault.events));
        } else if (domain === 'orbit') {
          Object.assign(stats, insertOrbitIntoDb(db, bundle.data.orbit.events));
        } else if (domain === 'weather') {
          Object.assign(stats, insertWeatherIntoDb(db, bundle.data.weather.events));
        } else if (domain === 'wishlist') {
          Object.assign(stats, insertWishlistIntoDb(db, bundle.data.wishlist.events));
        }
      }
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    }

    const integrityRows = queryRows(db, 'PRAGMA integrity_check');
    const integrity = integrityRows[0]?.integrity_check;
    if (integrity !== 'ok') {
      throw new Error(`SQLite 完整性校验失败：${integrity}`);
    }
    const fkRows = queryRows(db, 'PRAGMA foreign_key_check');
    if (fkRows.length > 0) {
      throw new Error(`SQLite 外键约束校验失败（${fkRows.length} 处）`);
    }
    if (domains.includes('finance')) {
      queryRows(db, 'SELECT COUNT(*) AS cnt FROM v_fin_account_balances');
      queryRows(db, 'SELECT COUNT(*) AS cnt FROM v_fin_monthly_summary');
    }

    bytes = db.export();
  } finally {
    db.close();
  }

  return {
    filename: buildFilename(scope, 'sqlite'),
    blob: new Blob([bytes], { type: 'application/x-sqlite3' }),
    summary: {
      scope,
      domains,
      source: bundle.source,
      fallbackDomains: bundle.fallbackDomains,
      stats,
    },
  };
}

// ============================================================================
// Markdown Export Helpers
// ============================================================================

function mdCell(val) {
  if (val === null || val === undefined) return '';
  const s = String(val).replace(/\|/g, '／').replace(/\r?\n/g, ' ').trim();
  return s;
}

function fmtNum(val, decimals = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0.00';
  return n.toFixed(decimals);
}

function memberLabel(code, contents) {
  if (!code) return '';
  if (code === 'family') return '全家';
  if (code === 'import') return '历史导入';
  const name = contents?.members?.[code]?.username;
  return name || code;
}

function makeTable(headers, rows) {
  if (!rows.length) return '';
  const head = `| ${headers.map(mdCell).join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`);
  return [head, sep, ...body].join('\n');
}

function computeFinanceSummary(fin) {
  const fxMap = new Map(fin.fx_rates.map((fx) => [fx.currency, Number(fx.to_sgd || 1)]));
  const catMap = new Map(fin.categories.map((c) => [c.id, c]));
  const accMap = new Map(fin.accounts.map((a) => [a.id, a]));

  // Match v_fin_account_balances checkpoint + delta semantics
  const latestCp = new Map();
  for (const tx of fin.transactions) {
    if (tx.kind !== 'balance_update') continue;
    const prev = latestCp.get(tx.account_id);
    const key = `${tx.tx_date || ''}\t${tx.tx_time || '00:00'}\t${tx.updated_at || ''}\t${tx.id}`;
    if (!prev || key > prev.key) {
      latestCp.set(tx.account_id, {
        key,
        cp_amount: Number(tx.amount || 0),
        cp_date: tx.tx_date || '',
        cp_time: tx.tx_time || '00:00',
        cp_id: tx.id,
      });
    }
  }

  const deltas = new Map();
  for (const a of fin.accounts) deltas.set(a.id, 0);

  const afterCp = (tx, cp) => {
    if (!cp) return true;
    const td = tx.tx_date || '';
    const tt = tx.tx_time || '00:00';
    if (td > cp.cp_date) return true;
    if (td < cp.cp_date) return false;
    if (tt > cp.cp_time) return true;
    if (tt < cp.cp_time) return false;
    return String(tx.id) > String(cp.cp_id);
  };

  for (const tx of fin.transactions) {
    if (!['income', 'expense', 'transfer'].includes(tx.kind)) continue;
    const amt = Number(tx.amount || 0);
    if (deltas.has(tx.account_id) && afterCp(tx, latestCp.get(tx.account_id))) {
      const sign = tx.kind === 'income' ? 1 : -1;
      deltas.set(tx.account_id, deltas.get(tx.account_id) + sign * amt);
    }
    if (tx.kind === 'transfer' && tx.to_account_id && deltas.has(tx.to_account_id) && afterCp(tx, latestCp.get(tx.to_account_id))) {
      const toAmt = tx.to_amount != null ? Number(tx.to_amount) : amt;
      deltas.set(tx.to_account_id, deltas.get(tx.to_account_id) + toAmt);
    }
  }

  const balances = [...fin.accounts]
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0) || String(a.name).localeCompare(String(b.name)))
    .map((a) => {
      const cp = latestCp.get(a.id);
      const balance = Math.round(((cp ? cp.cp_amount : 0) + (deltas.get(a.id) || 0)) * 100) / 100;
      const toSgd = fxMap.get(a.currency) ?? 1.0;
      const balanceSgd = Math.round(balance * toSgd * 100) / 100;
      return {
        ...a,
        balance,
        to_sgd: toSgd,
        balance_sgd: balanceSgd,
        last_calibrated_date: cp ? cp.cp_date : '',
      };
    });

  // Match v_fin_monthly_summary
  const monthlyMap = new Map();
  for (const tx of fin.transactions) {
    if (!['income', 'expense'].includes(tx.kind)) continue;
    if (Number(tx.include_in_stats ?? 1) !== 1) continue;
    const ym = String(tx.tx_date || '').slice(0, 7);
    if (!ym) continue;
    const cur = monthlyMap.get(ym) || { year_month: ym, income_sgd: 0, expense_sgd: 0, tx_count: 0 };
    const rate = tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : (fxMap.get(tx.currency) ?? 1.0);
    const sgd = Number(tx.amount || 0) * rate;
    if (tx.kind === 'income') cur.income_sgd += sgd;
    else cur.expense_sgd += sgd;
    cur.tx_count += 1;
    monthlyMap.set(ym, cur);
  }
  const monthly = [...monthlyMap.values()]
    .map((m) => ({
      year_month: m.year_month,
      income_sgd: Math.round(m.income_sgd * 100) / 100,
      expense_sgd: Math.round(m.expense_sgd * 100) / 100,
      net_sgd: Math.round((m.income_sgd - m.expense_sgd) * 100) / 100,
      tx_count: m.tx_count,
    }))
    .sort((a, b) => b.year_month.localeCompare(a.year_month));

  return { balances, monthly, catMap, accMap, fxMap };
}

function renderFinanceMarkdown(fin, contents, secNo = 2) {
  const { balances, monthly, catMap, accMap, fxMap } = computeFinanceSummary(fin);
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.finance}`, ''];
  const activeBalances = balances.filter((b) => !b.archived);
  const netWorthSgd = activeBalances.reduce((s, b) => s + b.balance_sgd, 0);
  lines.push(`- 活跃账户数：${activeBalances.length}（总账户 ${balances.length}），折合净资产：**SGD ${fmtNum(netWorthSgd)}**`);
  lines.push(`- 分类数：${fin.categories.length}，流水记录数：${fin.transactions.length}`, '');

  lines.push('### 账户实时余额汇总', '');
  if (balances.length) {
    lines.push(makeTable(
      ['账户', '归属', '类型', '币种', '原币余额', '折合 SGD', '状态', '最近校准日'],
      balances.map((b) => [
        b.name,
        memberLabel(b.owner, contents),
        b.account_type,
        b.currency,
        fmtNum(b.balance),
        fmtNum(b.balance_sgd),
        b.archived ? '已归档' : '启用',
        b.last_calibrated_date || '—',
      ]),
    ));
  } else {
    lines.push('暂无账户记录。');
  }

  lines.push('', '### 月度收支概览（SGD）', '');
  if (monthly.length) {
    lines.push(makeTable(
      ['月份', '收入（SGD）', '支出（SGD）', '净结余（SGD）', '笔数'],
      monthly.map((m) => [m.year_month, fmtNum(m.income_sgd), fmtNum(m.expense_sgd), fmtNum(m.net_sgd), String(m.tx_count)]),
    ));
  } else {
    lines.push('暂无月度收支统计。');
  }

  lines.push('', '### 交易明细', '');
  const txs = [...fin.transactions].sort((a, b) =>
    `${b.tx_date || ''} ${b.tx_time || '00:00'} ${b.id}`.localeCompare(`${a.tx_date || ''} ${a.tx_time || '00:00'} ${a.id}`),
  );
  if (txs.length) {
    lines.push(makeTable(
      ['日期', '时间', '类型', '分类', '账户', '转入账户', '金额', '币种', '折合 SGD', '成员', '备注'],
      txs.map((tx) => {
        const cat = tx.category_id ? catMap.get(tx.category_id) : null;
        const acc = accMap.get(tx.account_id);
        const toAcc = tx.to_account_id ? accMap.get(tx.to_account_id) : null;
        const rate = tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : (fxMap.get(tx.currency) ?? 1.0);
        const sgd = Number(tx.amount || 0) * rate;
        return [
          tx.tx_date || '',
          tx.tx_time || '00:00',
          tx.kind,
          cat ? `${cat.group_name}/${cat.name}` : '',
          acc ? acc.name : tx.account_id,
          toAcc ? toAcc.name : (tx.to_account_id || ''),
          fmtNum(tx.amount),
          tx.currency || '',
          fmtNum(sgd),
          memberLabel(tx.created_by || tx.updated_by, contents),
          tx.note || '',
        ];
      }),
    ));
  } else {
    lines.push('暂无交易流水。');
  }

  return { section: lines.join('\n'), count: fin.transactions.length };
}

function renderStorageMarkdown(st, secNo = 3) {
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.storage}`, ''];
  const lowItems = st.items.filter((it) => {
    const low = Number(it.low_threshold ?? 1);
    const total = Number(it.stock ?? 0) + Number(it.opened ?? 0);
    return Number.isFinite(low) && low > 0 && total <= low;
  });
  lines.push(`- 物品总数：${st.items.length}，分类数：${st.categories.length}，待补货：${lowItems.length}`, '');

  if (lowItems.length) {
    lines.push('### 待补货清单', '');
    lines.push(makeTable(
      ['物品名称', '分类', '库存', '拆封', '单位', '低库存阈值', '备注'],
      lowItems.map((it) => [
        it.name,
        it.category || '',
        String(Number(it.stock ?? 0)),
        String(Number(it.opened ?? 0)),
        it.unit || '',
        String(Number(it.low_threshold ?? 1)),
        it.note || '',
      ]),
    ), '');
  }

  const orderedCats = [...st.categories];
  for (const it of st.items) {
    if (it.category && !orderedCats.includes(it.category)) orderedCats.push(it.category);
  }
  const byCat = new Map();
  for (const c of orderedCats) byCat.set(c, []);
  for (const it of st.items) {
    const key = it.category || '未分类';
    if (!byCat.has(key)) byCat.set(key, []);
    byCat.get(key).push(it);
  }

  if (!st.items.length) {
    lines.push('暂无库存物品。');
  } else {
    for (const [cat, list] of byCat.entries()) {
      if (!list.length) continue;
      list.sort((a, b) => String(a.name).localeCompare(String(b.name)));
      lines.push(`### ${mdCell(cat)}（${list.length}）`, '');
      lines.push(makeTable(
        ['物品名称', '库存', '库存补充', '拆封', '拆封补充', '单位', '阈值', '备注'],
        list.map((it) => [
          it.name || '',
          String(Number(it.stock ?? 0)),
          it.stock_note || '',
          String(Number(it.opened ?? 0)),
          it.opened_note || '',
          it.unit || '',
          String(Number(it.low_threshold ?? 1)),
          it.note || '',
        ]),
      ), '');
    }
  }
  return { section: lines.join('\n').trimEnd(), count: st.items.length };
}

function renderWeatherMarkdown(events, contents, secNo = 4) {
  const rows = [...(replayEntityBuckets(events, new Set(['weather'])).weather?.values() || [])]
    .sort((a, b) => (b.record_date || '').localeCompare(a.record_date || '') || (b.updated_at || '').localeCompare(a.updated_at || ''));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.weather}`, ''];
  if (!rows.length) {
    lines.push('暂无晴雨记录。');
  } else {
    lines.push(makeTable(
      ['日期', '成员', '类型', '星星', '标题', '状态', '改过/销案说明', '备注'],
      rows.map((r) => [
        r.record_date || '',
        memberLabel(r.member || 'J', contents),
        r.kind === 'sunny' ? '晴天' : '小雨',
        String(Number(r.points ?? 1)),
        r.title || '',
        r.kind === 'sunny' ? '已记录' : (r.resolved ? '已销案' : '待销案'),
        r.resolve_note || '',
        r.note || '',
      ]),
    ));
  }
  return { section: lines.join('\n'), count: rows.length };
}

function renderWishlistMarkdown(events, contents, secNo = 6) {
  const rows = [...(replayEntityBuckets(events, new Set(['wish'])).wish?.values() || [])]
    .sort((a, b) => (a.status || 'open').localeCompare(b.status || 'open') || (b.updated_at || '').localeCompare(a.updated_at || ''));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.wishlist}`, ''];
  if (!rows.length) {
    lines.push('暂无心愿记录。');
  } else {
    lines.push(makeTable(
      ['状态', '分类', '提出人', '心愿内容', '所需星星', '完成日期', '地点/链接', '备注'],
      rows.map((r) => [
        r.status === 'done' ? '已拔草' : '待实现',
        r.category || '',
        memberLabel(r.member || 'family', contents),
        r.title || '',
        r.star_cost != null ? String(r.star_cost) : '',
        r.completed_at || '',
        r.location_url || '',
        r.note || '',
      ]),
    ));
  }
  return { section: lines.join('\n'), count: rows.length };
}

function renderTasksMarkdown(events, secNo = 5) {
  const rows = [...(replayEntityBuckets(events, new Set(['task'])).task?.values() || [])]
    .sort((a, b) => (a.status === '已完成' ? 1 : 0) - (b.status === '已完成' ? 1 : 0) || (a.target_date || '9999').localeCompare(b.target_date || '9999'));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.tasks}`, ''];
  if (!rows.length) {
    lines.push('暂无任务记录。');
  } else {
    lines.push(makeTable(
      ['状态', '标题', '分类', '模式', '目标日期', '周期', '阶段', '最近完成', '备注'],
      rows.map((r) => [
        r.status || '待办',
        r.title || '',
        r.category || '',
        r.mode || '',
        r.target_date || '',
        r.repeat_cycle || '',
        r.stage || '',
        r.last_completed || '',
        r.note || '',
      ]),
    ));
  }
  return { section: lines.join('\n'), count: rows.length };
}

function renderJournalMarkdown(events, contents, secNo = 7) {
  const rows = [...(replayEntityBuckets(events, new Set(['journal'])).journal?.values() || [])]
    .sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.journal}`, ''];
  if (!rows.length) {
    lines.push('暂无日志记录。');
  } else {
    lines.push(makeTable(
      ['日期', '归属', '类型', '标题', '内容'],
      rows.map((r) => [
        r.record_date || '',
        memberLabel(r.member || 'family', contents),
        r.entry_type || '',
        r.title || '',
        r.content || '',
      ]),
    ));
  }
  return { section: lines.join('\n'), count: rows.length };
}

function renderHealthMarkdown(events, contents, secNo = 8) {
  const buckets = replayEntityBuckets(events, new Set(['health_profile', 'measurement', 'medical']));
  const profiles = [...(buckets.health_profile?.values() || [])];
  const measurements = [...(buckets.measurement?.values() || [])]
    .sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));
  const medical = [...(buckets.medical?.values() || [])]
    .sort((a, b) => (b.record_date || '').localeCompare(a.record_date || ''));

  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.health}`, ''];
  if (profiles.length) {
    lines.push('### 健康档案', '');
    lines.push(makeTable(
      ['成员', '键', '值'],
      profiles.map((p) => [
        memberLabel(p.member || 'J', contents),
        p.key || String(p.id).split(':').pop(),
        String(p.value ?? ''),
      ]),
    ), '');
  }
  lines.push('### 身高体重记录', '');
  if (measurements.length) {
    lines.push(makeTable(
      ['日期', '成员', '身高 (cm)', '体重 (kg)', '备注'],
      measurements.map((m) => [
        m.record_date || '',
        memberLabel(m.member || 'J', contents),
        m.height_cm != null ? String(m.height_cm) : '',
        m.weight_kg != null ? String(m.weight_kg) : '',
        m.note || '',
      ]),
    ), '');
  } else {
    lines.push('暂无身高体重记录。', '');
  }
  lines.push('### 就医与疫苗记录', '');
  if (medical.length) {
    lines.push(makeTable(
      ['日期', '成员', '类型', '项目', '诊所/医院', '备注'],
      medical.map((m) => [
        m.record_date || '',
        memberLabel(m.member || 'J', contents),
        m.record_type || '',
        m.item || '',
        m.clinic || '',
        m.note || '',
      ]),
    ));
  } else {
    lines.push('暂无就医或疫苗记录。');
  }
  return { section: lines.join('\n').trimEnd(), count: profiles.length + measurements.length + medical.length };
}

function renderVaultMarkdown(events, contents, secNo = 1) {
  const rows = [...(replayEntityBuckets(events, new Set(['vault_item'])).vault_item?.values() || [])]
    .sort((a, b) => (a.category || '').localeCompare(b.category || '') || (a.expiry_date || '9999').localeCompare(b.expiry_date || '9999'));
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.vault}`, ''];
  if (!rows.length) {
    lines.push('暂无证件或银行卡记录。');
  } else {
    lines.push(makeTable(
      ['分类', '成员', '名称', '号码', '到期日', '年费日', '机构/银行', '备注'],
      rows.map((r) => [
        r.category || '',
        memberLabel(r.member || 'family', contents),
        r.title || '',
        r.identifier || '',
        r.expiry_date || '',
        r.annual_fee_date || '',
        r.issuer || '',
        r.note || '',
      ]),
    ));
  }
  return { section: lines.join('\n'), count: rows.length };
}

function renderOrbitMarkdown(events, secNo = 9) {
  const buckets = replayEntityBuckets(events, new Set(['education_meta', 'school']));
  const eduEntries = [...(buckets.education_meta?.entries() || [])];
  const schools = [...(buckets.school?.values() || [])];
  const lines = [`## ${secNo}. ${EXPORT_DOMAIN_LABELS.orbit}`, ''];
  if (eduEntries.length) {
    lines.push('### 核心现状与底牌', '');
    lines.push(makeTable(
      ['项目', '说明'],
      eduEntries.map(([k, row]) => [k, String(row.value ?? '')]),
    ), '');
  }
  lines.push('### 双城备选与保底学校', '');
  if (schools.length) {
    lines.push(makeTable(
      ['城市', '学校名称', '类型', '阶段', '区域', '状态', '备注'],
      schools.map((s) => [
        s.city || '',
        s.name || '',
        s.school_type || '',
        s.stage || '',
        s.area || '',
        s.status || '',
        s.note || '',
      ]),
    ));
  } else {
    lines.push('暂无学校调研记录。');
  }
  return { section: lines.join('\n').trimEnd(), count: eduEntries.length + schools.length };
}

export async function exportFamilyMarkdown(store, scope = 'all', { contents = null, onProgress } = {}) {
  const domains = resolveDomains(scope);
  const bundle = await fetchDomainBundle(store, domains, onProgress);

  onProgress?.('正在生成 Markdown 备份文档…');
  const exportedAt = new Date().toISOString();
  const title = scope === 'all' ? 'Family Space 全量数据备份' : `${EXPORT_DOMAIN_LABELS[scope] || scope} 数据备份`;
  const frontmatter = [
    '---',
    `title: ${title}`,
    `scope: ${scope}`,
    `exported_at: ${exportedAt}`,
    `source: ${bundle.source}`,
    '---',
    '',
    `# ${title}`,
    '',
    `> 导出时间：${exportedAt} · 数据来源：${bundle.source === 'remote' ? 'meta_family 远端最新' : (bundle.source === 'cache' ? '本机离线缓存' : '远端与本机缓存混合')}`,
    '',
  ];

  const sections = [];
  const counts = {};
  for (let idx = 0; idx < domains.length; idx += 1) {
    const domain = domains[idx];
    const secNo = idx + 1;
    let res;
    if (domain === 'finance') {
      res = renderFinanceMarkdown(replayFinance(bundle.data.finance.config, bundle.data.finance.events), contents, secNo);
    } else if (domain === 'storage') {
      res = renderStorageMarkdown(replayStorage(bundle.data.storage.config, bundle.data.storage.events), secNo);
    } else if (domain === 'weather') {
      res = renderWeatherMarkdown(bundle.data.weather.events, contents, secNo);
    } else if (domain === 'wishlist') {
      res = renderWishlistMarkdown(bundle.data.wishlist.events, contents, secNo);
    } else if (domain === 'tasks') {
      res = renderTasksMarkdown(bundle.data.tasks.events, secNo);
    } else if (domain === 'journal') {
      res = renderJournalMarkdown(bundle.data.journal.events, contents, secNo);
    } else if (domain === 'health') {
      res = renderHealthMarkdown(bundle.data.health.events, contents, secNo);
    } else if (domain === 'vault') {
      res = renderVaultMarkdown(bundle.data.vault.events, contents, secNo);
    } else if (domain === 'orbit') {
      res = renderOrbitMarkdown(bundle.data.orbit.events, secNo);
    }
    if (res) {
      sections.push(res.section);
      counts[domain] = res.count;
    }
  }

  const markdown = [...frontmatter, sections.join('\n\n'), ''].join('\n');
  return {
    filename: buildFilename(scope, 'md'),
    blob: new Blob([markdown], { type: 'text/markdown;charset=utf-8' }),
    summary: {
      scope,
      domains,
      source: bundle.source,
      fallbackDomains: bundle.fallbackDomains,
      counts,
    },
  };
}
