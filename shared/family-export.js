/**
 * Full-domain (9 modules) read-only SQLite exporter & shared bundle loader for Family Suite.
 * Matches meta_family/schema.sql v2 and build_sqlite.py 100%.
 * Vault identifiers are masked by default unless includeRawVaultIds=true with vaultFieldKey.
 */
import { loadSqlJs, parseJsonl, queryRows, sortEvents } from './family-db.js?v=10';
import { SCHEMA_DDL } from './family-schema.js?v=10';
import { decryptVaultField, maskSensitiveIdentifier } from './vault-crypto.js?v=10';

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
  finance: 'Finance（家庭账本与资产报表）',
  storage: 'Storage（家庭库存）',
  weather: 'Weather（家庭晴雨表）',
  tasks: 'Tasks（家庭待办与联动）',
  wishlist: 'Wishlist（心愿单）',
  journal: 'Journal（家庭日志）',
  health: 'Health（身高体重与疫苗就医）',
  orbit: 'Orbit（双城升学预案）',
});

const FINANCE_CONFIG_SHARDS = Object.freeze({
  meta: 'finance/config/meta.json',
  fx_rates: 'finance/config/fx_rates.json',
  accounts: 'finance/config/accounts.json',
  categories: 'finance/config/categories.json',
  recurring: 'finance/config/recurring.json',
  budgets: 'finance/config/budgets.json',
});

const DEFAULT_TS = '2026-12-14T13:15:00.000Z';

export function resolveDomains(scope) {
  if (!scope || scope === 'all') return [...EXPORT_DOMAIN_ORDER];
  if (!EXPORT_DOMAIN_ORDER.includes(scope)) {
    throw new Error(`不支持的导出范围：${scope}`);
  }
  return [scope];
}

export function buildFilename(scope, ext) {
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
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
  return {
    version: metaDoc.version || 1,
    meta_ts: metaDoc.updated_at || DEFAULT_TS,
    fx_ts: fxDoc.updated_at || DEFAULT_TS,
    accounts_ts: accDoc.updated_at || DEFAULT_TS,
    categories_ts: catDoc.updated_at || DEFAULT_TS,
    recurring_ts: recDoc.updated_at || DEFAULT_TS,
    budgets_ts: budDoc.updated_at || DEFAULT_TS,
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
  if (store?.pat) {
    try {
      const [docsMap, events] = await Promise.all([
        store.loadConfigDir('finance/config'),
        store.loadDomainShards('finance/ledger'),
      ]);
      const docs = {
        meta: docsMap['meta.json'] || {},
        fx_rates: docsMap['fx_rates.json'] || {},
        accounts: docsMap['accounts.json'] || {},
        categories: docsMap['categories.json'] || {},
        recurring: docsMap['recurring.json'] || {},
        budgets: docsMap['budgets.json'] || {},
      };
      return { config: assembleFinanceConfig(docs), events, fromCache: false };
    } catch {
      // Fallback to cache.
    }
  }
  const cached = await store.readCachedPrefix('finance/');
  const byPath = new Map(cached.map((f) => [f.path, f]));
  const docs = {};
  for (const [key, path] of Object.entries(FINANCE_CONFIG_SHARDS)) {
    const hit = byPath.get(path);
    docs[key] = hit ? JSON.parse(hit.text) : {};
  }
  return {
    config: assembleFinanceConfig(docs),
    events: parseJsonlCacheFiles(cached, 'finance/ledger/'),
    fromCache: true,
  };
}

async function loadStorageDomain(store) {
  if (store?.pat) {
    try {
      const [cfgFile, events] = await Promise.all([
        store.readFile('storage/config.json'),
        store.loadDomainShards('storage/events'),
      ]);
      return { config: cfgFile ? JSON.parse(cfgFile.text) : {}, events, fromCache: false };
    } catch {
      // Fallback to cache.
    }
  }
  const cached = await store.readCachedPrefix('storage/');
  const cfgFile = cached.find((f) => f.path === 'storage/config.json');
  return {
    config: cfgFile ? JSON.parse(cfgFile.text) : {},
    events: parseJsonlCacheFiles(cached, 'storage/events/'),
    fromCache: true,
  };
}

async function loadEventShardsDomain(store, domain) {
  const dir = `${domain}/events`;
  if (store?.pat) {
    try {
      return { events: await store.loadDomainShards(dir), fromCache: false };
    } catch {
      // Fallback to cache.
    }
  }
  const cached = await store.readCachedPrefix(`${dir}/`);
  return { events: parseJsonlCacheFiles(cached, `${dir}/`), fromCache: true };
}

export async function fetchDomainBundle(store, domains, onProgress) {
  const data = {};
  const fallbackDomains = [];
  for (let i = 0; i < domains.length; i += 1) {
    const domain = domains[i];
    onProgress?.(`正在读取 ${EXPORT_DOMAIN_LABELS[domain] || domain}（${i + 1}/${domains.length}）…`);
    if (domain === 'finance') data.finance = await loadFinanceDomain(store);
    else if (domain === 'storage') data.storage = await loadStorageDomain(store);
    else data[domain] = await loadEventShardsDomain(store, domain);
    if (data[domain].fromCache) fallbackDomains.push(domain);
  }
  const source = fallbackDomains.length === 0
    ? 'remote'
    : (fallbackDomains.length === domains.length ? 'cache' : 'mixed');
  return { data, source, fallbackDomains };
}

export function replayEntityBuckets(events, allowedEntities = null) {
  const buckets = {};
  for (const ev of sortEvents(events || [])) {
    const entity = ev?.entity;
    if (allowedEntities && !allowedEntities.has(entity)) continue;
    const id = ev?.id;
    if (!id) continue;
    if (!buckets[entity]) buckets[entity] = new Map();
    if (ev.op === 'delete') buckets[entity].delete(id);
    else {
      buckets[entity].set(id, {
        ...(ev.data || {}),
        id,
        updated_at: ev.updated_at || DEFAULT_TS,
        updated_by: ev.updated_by || 'Z',
      });
    }
  }
  return buckets;
}

export function replayFinance(config, events) {
  const live = new Map();
  for (const ev of sortEvents(events || [])) {
    if (!ev?.id) continue;
    if (ev.op === 'delete') live.delete(ev.id);
    else live.set(ev.id, ev);
  }
  return {
    meta_ts: config?.meta_ts || DEFAULT_TS,
    fx_ts: config?.fx_ts || DEFAULT_TS,
    accounts_ts: config?.accounts_ts || DEFAULT_TS,
    categories_ts: config?.categories_ts || DEFAULT_TS,
    recurring_ts: config?.recurring_ts || DEFAULT_TS,
    budgets_ts: config?.budgets_ts || DEFAULT_TS,
    meta: config?.meta || {},
    fx_rates: config?.fx_rates || [],
    accounts: config?.accounts || [],
    categories: config?.categories || [],
    budgets: config?.budgets || [],
    recurring: config?.recurring || [],
    transactions: [...live.values()],
  };
}

export function replayStorage(config, events) {
  let categories = [...(config?.categories || [])];
  const items = new Map();
  for (const ev of sortEvents(events || [])) {
    if (ev.entity === 'categories') {
      if ((ev.op || 'upsert') === 'upsert') categories = [...(ev.data?.categories || [])];
      else if (ev.op === 'delete') categories = [];
    } else if (ev.entity === 'item' && ev.id) {
      if (ev.op === 'delete') items.delete(ev.id);
      else {
        items.set(ev.id, {
          ...(ev.data || {}),
          id: ev.id,
          updated_at: ev.updated_at || DEFAULT_TS,
          updated_by: ev.updated_by || 'Z',
        });
      }
    }
  }
  const seen = new Set();
  const uniqueCats = [];
  for (const c of categories) {
    const clean = String(c || '').trim();
    if (clean && !seen.has(clean)) { seen.add(clean); uniqueCats.push(clean); }
  }
  return { categories: uniqueCats, items: [...items.values()] };
}

export async function formatVaultIdentifierForExport(stored, { includeRawVaultIds = false, vaultFieldKey = null } = {}) {
  const value = String(stored || '');
  if (!value) return '';
  if (includeRawVaultIds) {
    const { plaintext, encrypted, error } = await decryptVaultField(vaultFieldKey, value);
    if (error) return '[无法解密]';
    return plaintext || (encrypted ? '[无法解密]' : '');
  }
  const { plaintext, error } = await decryptVaultField(vaultFieldKey, value);
  if (error) return maskSensitiveIdentifier(value);
  return maskSensitiveIdentifier(plaintext);
}

function runBatch(db, sql, rows) {
  if (!rows.length) return;
  const stmt = db.prepare(sql);
  try {
    for (let i = 0; i < rows.length; i += 1) stmt.run(rows[i]);
  } finally {
    stmt.free();
  }
}

function insertFinanceIntoDb(db, fin) {
  runBatch(
    db,
    'INSERT OR REPLACE INTO fin_meta (key, value, updated_at) VALUES (?, ?, ?)',
    Object.entries(fin.meta).map(([k, v]) => [
      k,
      typeof v === 'string' ? v : JSON.stringify(v),
      (k === 'fx_source' || k === 'fx_auto_updated_at') ? fin.fx_ts : fin.meta_ts,
    ]),
  );
  runBatch(
    db,
    'INSERT OR REPLACE INTO fin_fx_rates (currency, to_sgd, minor_scale, updated_at) VALUES (?, ?, ?, ?)',
    fin.fx_rates.map((fx) => [
      String(fx.currency).toUpperCase(),
      Number(fx.to_sgd),
      Number(fx.minor_scale || (fx.currency === 'JPY' ? 1 : 100)),
      fx.updated_at || fin.fx_ts,
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO fin_accounts
      (id, name, owner, account_type, currency, sort_order, archived, notes, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    fin.accounts.map((a) => [
      a.id, a.name, a.owner, a.account_type, String(a.currency || 'SGD').toUpperCase(),
      Math.trunc(Number(a.sort_order ?? 0)), Math.trunc(Number(a.archived ?? 0)),
      a.notes || '', a.updated_at || fin.accounts_ts,
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO fin_categories
      (id, kind, group_name, name, sort_order, archived, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    fin.categories.map((c) => [
      c.id, c.kind, c.group_name, c.name,
      Math.trunc(Number(c.sort_order ?? 0)), Math.trunc(Number(c.archived ?? 0)),
      c.updated_at || fin.categories_ts,
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO fin_budgets
      (id, year_month, scope_type, scope_key, amount_sgd_minor, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    fin.budgets.map((b) => [
      b.id, b.year_month, b.scope_type, b.scope_key,
      Math.round(Number(b.amount_sgd_minor || 0)), b.updated_at || fin.budgets_ts,
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO fin_recurring
      (id, name, group_name, kind, category_id, account_id, to_account_id,
       amount_minor, currency, to_amount_minor, to_currency, note, enabled, sort_order, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    fin.recurring.map((r) => [
      r.id, r.name, r.group_name || '', r.kind, r.category_id || null,
      r.account_id, r.to_account_id || null,
      Math.round(Number(r.amount_minor || 0)), String(r.currency || 'SGD').toUpperCase(),
      r.to_amount_minor != null ? Math.round(Number(r.to_amount_minor)) : null,
      r.to_currency ? String(r.to_currency).toUpperCase() : null,
      r.note || '', Math.trunc(Number(r.enabled ?? 1)), Math.trunc(Number(r.sort_order ?? 0)),
      r.updated_at || fin.recurring_ts,
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO fin_transactions
      (id, tx_date, tx_time, kind, category_id, account_id, to_account_id,
       amount_minor, currency, fx_rate_to_sgd, to_amount_minor, to_currency, note, created_by,
       include_in_stats, include_in_budget, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    fin.transactions.map((tx) => [
      tx.id, tx.tx_date, tx.tx_time || '00:00', tx.kind, tx.category_id || null,
      tx.account_id, tx.to_account_id || null,
      Math.round(Number(tx.amount_minor)), String(tx.currency).toUpperCase(),
      tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : null,
      tx.to_amount_minor != null ? Math.round(Number(tx.to_amount_minor)) : null,
      tx.to_currency ? String(tx.to_currency).toUpperCase() : null,
      tx.note || '', tx.created_by || tx.updated_by || 'Z',
      Math.trunc(Number(tx.include_in_stats ?? 1)), Math.trunc(Number(tx.include_in_budget ?? 1)),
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
    'INSERT OR REPLACE INTO storage_categories (name, sort_order) VALUES (?, ?)',
    st.categories.map((name, idx) => [name, idx + 1]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO storage_items
      (id, name, category, stock, stock_note, opened, opened_note, unit, low_threshold, note, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    st.items.map((it) => [
      it.id, it.name || '', it.category || '',
      Math.trunc(Number(it.stock ?? 0)), it.stock_note || '',
      Math.trunc(Number(it.opened ?? 0)), it.opened_note || '',
      it.unit || '', Math.trunc(Number(it.low_threshold ?? 1)),
      it.note || '', it.updated_at || DEFAULT_TS, it.updated_by || 'Z',
    ]),
  );
  return { storage_categories: st.categories.length, storage_items: st.items.length };
}

function insertHealthIntoDb(db, events) {
  const buckets = replayEntityBuckets(events, new Set(['health_profile', 'measurement', 'medical']));
  const profileMap = new Map();
  for (const row of (buckets.health_profile?.values() || [])) {
    const parts = String(row.id || '').split(':');
    const member = row.member || (['Z', 'S', 'J'].includes(parts[0]) ? parts[0] : 'J');
    const key = row.key || parts.slice(1).join(':') || row.id;
    profileMap.set(`${member}:${key}`, { ...row, member, key });
  }
  const profiles = [...profileMap.values()];
  const measurements = [...(buckets.measurement?.values() || [])];
  const medical = [...(buckets.medical?.values() || [])];

  runBatch(
    db,
    'INSERT OR REPLACE INTO health_profile (member, key, value, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)',
    profiles.map((r) => [r.member, r.key, String(r.value ?? ''), r.updated_at, r.updated_by || 'Z']),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO health_measurements
      (id, member, record_date, height_cm, weight_kg, note, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    measurements.map((r) => [
      r.id, r.member || 'J', r.record_date || '',
      r.height_cm != null && r.height_cm !== '' ? Number(r.height_cm) : null,
      r.weight_kg != null && r.weight_kg !== '' ? Number(r.weight_kg) : null,
      r.note || '', r.updated_at, r.updated_by || 'Z',
    ]),
  );
  runBatch(
    db,
    `INSERT OR REPLACE INTO health_medical
      (id, member, record_date, record_type, item, clinic, note, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    medical.map((r) => [
      r.id, r.member || 'J', r.record_date || '', r.record_type || 'other',
      r.item || '', r.clinic || '', r.note || '', r.updated_at, r.updated_by || 'Z',
    ]),
  );
  return { health_profile: profiles.length, health_measurements: measurements.length, health_medical: medical.length };
}

function insertSimpleDomains(db, domains, bundleData, vaultRows) {
  const stats = {};
  for (const domain of domains) {
    if (domain === 'journal') {
      const rows = [...(replayEntityBuckets(bundleData.journal.events, new Set(['journal'])).journal?.values() || [])];
      runBatch(db, `INSERT OR REPLACE INTO journal_entries (id, member, record_date, title, content, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        rows.map((r) => [r.id, r.member || 'family', r.record_date || '', r.title || '', r.content || '', r.created_by || r.updated_by || 'Z', r.updated_at, r.updated_by || 'Z']));
      stats.journal_entries = rows.length;
    } else if (domain === 'tasks') {
      const rows = [...(replayEntityBuckets(bundleData.tasks.events, new Set(['task'])).task?.values() || [])];
      runBatch(db, `INSERT OR REPLACE INTO family_tasks (id, title, category, target_date, status, completed_date, doc_path, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        rows.map((r) => [r.id, r.title || '', r.category || 'household', r.target_date || '', r.status || 'todo', r.completed_date || '', r.doc_path || '', r.note || '', r.updated_at, r.updated_by || 'Z']));
      stats.family_tasks = rows.length;
    } else if (domain === 'vault') {
      runBatch(db, `INSERT OR REPLACE INTO vault_items (id, member, category, title, identifier, expiry_date, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        vaultRows.map((r) => [r.id, r.member || 'family', r.category || 'id_doc', r.title || '', r.exportIdentifier, r.expiry_date || '', r.note || '', r.updated_at, r.updated_by || 'Z']));
      stats.vault_items = vaultRows.length;
    } else if (domain === 'orbit') {
      const buckets = replayEntityBuckets(bundleData.orbit.events, new Set(['education_meta', 'school']));
      const edu = [...(buckets.education_meta?.entries() || [])];
      const schools = [...(buckets.school?.values() || [])];
      runBatch(db, 'INSERT OR REPLACE INTO orbit_education_meta (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)',
        edu.map(([k, r]) => [k, String(r.value ?? ''), r.updated_at, r.updated_by || 'Z']));
      runBatch(db, `INSERT OR REPLACE INTO orbit_schools (id, city, name, school_type, stage, area, status, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        schools.map((r) => [r.id, r.city || 'sg', r.name || '', r.school_type || 'other', r.stage || '', r.area || '', r.status || 'researching', r.note || '', r.updated_at, r.updated_by || 'Z']));
      stats.orbit_education_meta = edu.length;
      stats.orbit_schools = schools.length;
    } else if (domain === 'weather') {
      const rows = [...(replayEntityBuckets(bundleData.weather.events, new Set(['weather'])).weather?.values() || [])];
      runBatch(db, `INSERT OR REPLACE INTO weather_events (id, member, kind, points, title, note, record_date, resolved, resolve_note, resolved_date, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        rows.map((r) => [r.id, r.member || 'J', r.kind || 'sunny', Math.trunc(Number(r.points ?? 1)), r.title || '', r.note || '', r.record_date || '', r.resolved ? 1 : 0, r.resolve_note || '', r.resolved_date || '', r.created_by || r.updated_by || 'Z', r.updated_at, r.updated_by || 'Z']));
      stats.weather_events = rows.length;
    } else if (domain === 'wishlist') {
      const rows = [...(replayEntityBuckets(bundleData.wishlist.events, new Set(['wish'])).wish?.values() || [])];
      runBatch(db, `INSERT OR REPLACE INTO wishlist_items (id, member, category, title, location_url, status, note, completed_date, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        rows.map((r) => [r.id, r.member || 'family', r.category || 'eat', r.title || '', r.location_url || '', r.status || 'open', r.note || '', r.completed_date || '', r.created_by || r.updated_by || 'Z', r.updated_at, r.updated_by || 'Z']));
      stats.wishlist_items = rows.length;
    }
  }
  return stats;
}

export async function exportFamilySqlite(store, scope = 'all', {
  onProgress,
  SQL: providedSql,
  includeRawVaultIds = false,
  vaultFieldKey = null,
} = {}) {
  const domains = resolveDomains(scope);
  const bundle = await fetchDomainBundle(store, domains, onProgress);

  let vaultRows = [];
  if (domains.includes('vault')) {
    const rawVault = [...(replayEntityBuckets(bundle.data.vault.events, new Set(['vault_item'])).vault_item?.values() || [])];
    vaultRows = await Promise.all(rawVault.map(async (r) => ({
      ...r,
      exportIdentifier: await formatVaultIdentifierForExport(r.identifier, { includeRawVaultIds, vaultFieldKey }),
    })));
  }

  onProgress?.('正在加载本地 SQLite 引擎并生成数据库…');
  const SQL = providedSql || await loadSqlJs();
  const db = new SQL.Database();
  const stats = {};
  let bytes;

  try {
    db.run('PRAGMA foreign_keys = ON;');
    db.run('PRAGMA user_version = 2;');
    for (const domain of domains) db.run(SCHEMA_DDL[domain]);

    db.run('BEGIN TRANSACTION');
    try {
      if (domains.includes('finance')) {
        Object.assign(stats, insertFinanceIntoDb(db, replayFinance(bundle.data.finance.config, bundle.data.finance.events)));
      }
      if (domains.includes('storage')) {
        Object.assign(stats, insertStorageIntoDb(db, replayStorage(bundle.data.storage.config, bundle.data.storage.events)));
      }
      if (domains.includes('health')) {
        Object.assign(stats, insertHealthIntoDb(db, bundle.data.health.events));
      }
      Object.assign(stats, insertSimpleDomains(db, domains, bundle.data, vaultRows));
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    }

    const integrity = queryRows(db, 'PRAGMA integrity_check')[0]?.integrity_check;
    if (integrity !== 'ok') throw new Error(`SQLite 完整性校验失败：${integrity}`);
    const fkRows = queryRows(db, 'PRAGMA foreign_key_check');
    if (fkRows.length > 0) throw new Error(`SQLite 外键约束校验失败（${fkRows.length} 处）`);
    if (domains.includes('finance')) {
      queryRows(db, 'SELECT * FROM v_fin_account_balances');
      queryRows(db, 'SELECT * FROM v_fin_monthly_summary');
    }
    bytes = db.export();
  } finally {
    db.close();
  }

  return {
    filename: buildFilename(scope, 'sqlite'),
    blob: new Blob([bytes], { type: 'application/x-sqlite3' }),
    summary: { scope, domains, source: bundle.source, fallbackDomains: bundle.fallbackDomains, stats },
  };
}
