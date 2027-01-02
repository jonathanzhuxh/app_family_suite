/**
 * Full-domain read-only SQLite exporter & shared bundle loader for Family Suite.
 * Vault identifiers are masked by default unless includeRawVaultIds=true with vaultFieldKey.
 */
import {
  assembleFinanceConfig, DEFAULT_TS, insertFinanceIntoDb, loadCachedFinanceDocs,
  loadSqlJs, parseJsonlCacheFiles, queryRows, replayFinanceTransactions, runBatch, sortEvents,
} from './family-db.js?v=62';
import { SCHEMA_DDL } from './family-schema.js?v=62';
import { decryptVaultField, maskSensitiveIdentifier } from './vault-crypto.js?v=62';

export const EXPORT_DOMAIN_ORDER = Object.freeze(['vault', 'finance', 'storage', 'weather', 'tasks', 'wishlist', 'outings', 'journal', 'health']);
export const EXPORT_DOMAIN_LABELS = Object.freeze({
  all: '全部数据模块',
  vault: 'Vault & Contact（证件、银行卡与联系信息）',
  finance: 'Finance（家庭账本与资产报表）',
  storage: 'Storage（家庭库存）',
  weather: 'Weather（家庭晴雨表）',
  tasks: 'Tasks（家庭待办与联动）',
  wishlist: 'Wishlist（心愿单）',
  outings: 'Outings（周末溜娃去处）',
  journal: 'Journal（家庭日志）',
  health: 'Health（身高体重与疫苗就医）',
});

export function resolveDomains(scope) {
  if (!scope || scope === 'all') return [...EXPORT_DOMAIN_ORDER];
  if (!EXPORT_DOMAIN_ORDER.includes(scope)) throw new Error(`不支持的导出范围：${scope}`);
  return [scope];
}

export function buildFilename(scope, ext) {
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return scope === 'all' ? `family-backup-${stamp}.${ext}` : `family-${scope}-${stamp}.${ext}`;
}

async function loadDomainData(store, domain) {
  const prefix = `modules/${domain}/`;
  if (store?.pat) {
    try {
      if (domain === 'finance') {
        const [docs, events] = await Promise.all([store.loadConfigDir('modules/finance/config'), store.loadDomainShards('modules/finance/ledger')]);
        return { config: assembleFinanceConfig(docs), events, fromCache: false };
      }
      if (domain === 'storage') {
        const [cfgFile, events] = await Promise.all([store.readFile('modules/storage/config.json'), store.loadDomainShards('modules/storage/events')]);
        return { config: cfgFile ? JSON.parse(cfgFile.text) : {}, events, fromCache: false };
      }
      return { events: await store.loadDomainShards(`modules/${domain}/events`), fromCache: false };
    } catch {}
  }
  const cached = await store.readCachedPrefix(prefix);
  if (domain === 'finance') {
    return { config: assembleFinanceConfig(loadCachedFinanceDocs(cached).docs), events: parseJsonlCacheFiles(cached, 'modules/finance/ledger/'), fromCache: true };
  }
  if (domain === 'storage') {
    const cfgFile = cached.find((f) => f.path === 'modules/storage/config.json');
    return { config: cfgFile ? JSON.parse(cfgFile.text) : {}, events: parseJsonlCacheFiles(cached, 'modules/storage/events/'), fromCache: true };
  }
  return { events: parseJsonlCacheFiles(cached, `modules/${domain}/events/`), fromCache: true };
}

export async function fetchDomainBundle(store, domains, onProgress) {
  const data = {}, fallbackDomains = [];
  for (let i = 0; i < domains.length; i += 1) {
    const domain = domains[i];
    onProgress?.(`正在读取 ${EXPORT_DOMAIN_LABELS[domain] || domain}（${i + 1}/${domains.length}）…`);
    data[domain] = await loadDomainData(store, domain);
    if (data[domain].fromCache) fallbackDomains.push(domain);
  }
  const source = !fallbackDomains.length ? 'remote' : (fallbackDomains.length === domains.length ? 'cache' : 'mixed');
  return { data, source, fallbackDomains };
}

export function replayEntityBuckets(events, allowedEntities = null) {
  const buckets = {};
  for (const ev of sortEvents(events || [])) {
    const entity = ev?.entity, id = ev?.id;
    if (!id || (allowedEntities && !allowedEntities.has(entity))) continue;
    const map = (buckets[entity] ||= new Map());
    if (ev.op === 'delete') map.delete(id);
    else map.set(id, { ...(ev.data || {}), id, updated_at: ev.updated_at || DEFAULT_TS, updated_by: ev.updated_by || 'Jonathan' });
  }
  return buckets;
}

export function replayFinance(config, events) {
  return {
    ...(config || {}), meta: config?.meta || {}, fx_rates: config?.fx_rates || [], accounts: config?.accounts || [],
    categories: config?.categories || [], budgets: config?.budgets || [], recurring: config?.recurring || [],
    transactions: replayFinanceTransactions(events),
  };
}

export function replayStorage(config, events) {
  let categories = [...(config?.categories || [])];
  const items = new Map();
  for (const ev of sortEvents(events || [])) {
    if (ev.entity === 'categories') {
      categories = (ev.op || 'upsert') === 'upsert' ? [...(ev.data?.categories || [])] : [];
    } else if (ev.entity === 'item' && ev.id) {
      if (ev.op === 'delete') items.delete(ev.id);
      else items.set(ev.id, { ...(ev.data || {}), id: ev.id, updated_at: ev.updated_at || DEFAULT_TS, updated_by: ev.updated_by || 'Jonathan' });
    }
  }
  const uniqueCats = [...new Set(categories.map((c) => String(c || '').trim()).filter(Boolean))];
  return { categories: uniqueCats, items: [...items.values()] };
}

export async function formatVaultIdentifierForExport(stored, { includeRawVaultIds = false, vaultFieldKey = null } = {}) {
  const value = String(stored || '');
  if (!value) return '';
  const { plaintext, encrypted, error } = await decryptVaultField(vaultFieldKey, value);
  if (includeRawVaultIds) return error ? '[无法解密]' : (plaintext || (encrypted ? '[无法解密]' : ''));
  return error ? maskSensitiveIdentifier(value) : maskSensitiveIdentifier(plaintext);
}

export async function resolveVaultExportRows(bundle, domains, opts) {
  if (!domains.includes('vault')) return [];
  const raw = [...(replayEntityBuckets(bundle.data.vault.events, new Set(['vault_item'])).vault_item?.values() || [])];
  return Promise.all(raw.map(async (r) => ({ ...r, exportIdentifier: await formatVaultIdentifierForExport(r.identifier, opts) })));
}

function insertStorageIntoDb(db, st) {
  runBatch(db, 'INSERT OR REPLACE INTO storage_categories (name, sort_order) VALUES (?, ?)', st.categories.map((n, i) => [n, i + 1]));
  runBatch(db, 'INSERT OR REPLACE INTO storage_items (id, name, category, stock, stock_note, opened, opened_note, unit, low_threshold, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    st.items.map((it) => [it.id, it.name || '', it.category || '', Math.trunc(Number(it.stock ?? 0)), it.stock_note || '', Math.trunc(Number(it.opened ?? 0)), it.opened_note || '', it.unit || '', Math.trunc(Number(it.low_threshold ?? 1)), it.note || '', it.updated_at || DEFAULT_TS, it.updated_by || 'Jonathan']));
  return { storage_categories: st.categories.length, storage_items: st.items.length };
}

function insertHealthIntoDb(db, events) {
  const buckets = replayEntityBuckets(events, new Set(['health_profile', 'measurement', 'medical']));
  const profileMap = new Map();
  for (const row of (buckets.health_profile?.values() || [])) {
    const parts = String(row.id || '').split(':');
    const member = row.member || (['Jonathan', 'ShinyRyo', 'Jerry'].includes(parts[0]) ? parts[0] : 'Jerry');
    const key = row.key || parts.slice(1).join(':') || row.id;
    profileMap.set(`${member}:${key}`, { ...row, member, key });
  }
  const profiles = [...profileMap.values()];
  const measurements = [...(buckets.measurement?.values() || [])];
  const medical = [...(buckets.medical?.values() || [])];
  runBatch(db, 'INSERT OR REPLACE INTO health_profile (member, key, value, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)',
    profiles.map((r) => [r.member, r.key, String(r.value ?? ''), r.updated_at, r.updated_by || 'Jonathan']));
  runBatch(db, 'INSERT OR REPLACE INTO health_measurements (id, member, record_date, height_cm, weight_kg, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    measurements.map((r) => [r.id, r.member || 'Jerry', r.record_date || '', r.height_cm != null && r.height_cm !== '' ? Number(r.height_cm) : null, r.weight_kg != null && r.weight_kg !== '' ? Number(r.weight_kg) : null, r.note || '', r.updated_at, r.updated_by || 'Jonathan']));
  runBatch(db, 'INSERT OR REPLACE INTO health_medical (id, member, record_date, record_type, item, clinic, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    medical.map((r) => [r.id, r.member || 'Jerry', r.record_date || '', r.record_type || 'other', r.item || '', r.clinic || '', r.note || '', r.updated_at, r.updated_by || 'Jonathan']));
  return { health_profile: profiles.length, health_measurements: measurements.length, health_medical: medical.length };
}

const SIMPLE_DOMAIN_SPECS = {
  journal: ['journal', 'journal_entries', 'INSERT OR REPLACE INTO journal_entries (id, member, record_date, title, content, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', (r) => [r.id, r.member || 'family', r.record_date || '', r.title || '', r.content || '', r.created_by || r.updated_by || 'Jonathan', r.updated_at, r.updated_by || 'Jonathan']],
  tasks: ['task', 'family_tasks', 'INSERT OR REPLACE INTO family_tasks (id, title, category, target_date, status, completed_date, doc_path, doc_paths, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', (r) => {
    const rawList = Array.isArray(r.doc_paths) ? r.doc_paths : [];
    const seen = new Set();
    const list = [];
    for (const item of [...rawList, r.doc_path]) {
      const s = String(item || '').trim().replace(/^(?:tasks\/docs\/|modules\/boards\/|boards\/)/, '');
      if (s && !seen.has(s)) { seen.add(s); list.push(s); }
    }
    const primary = String(r.doc_path || '').trim().replace(/^(?:tasks\/docs\/|modules\/boards\/|boards\/)/, '') || list[0] || '';
    return [r.id, r.title || '', r.category || 'household', r.target_date || '', r.status || 'todo', r.completed_date || '', primary, JSON.stringify(list), r.note || '', r.updated_at, r.updated_by || 'Jonathan'];
  }],
  weather: ['weather', 'weather_events', 'INSERT OR REPLACE INTO weather_events (id, member, kind, points, title, note, record_date, resolved, resolve_note, resolved_date, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', (r) => [r.id, r.member || 'Jerry', r.kind || 'sunny', Math.trunc(Number(r.points ?? 1)), r.title || '', r.note || '', r.record_date || '', r.resolved ? 1 : 0, r.resolve_note || '', r.resolved_date || '', r.created_by || r.updated_by || 'Jonathan', r.updated_at, r.updated_by || 'Jonathan']],
  wishlist: ['wish', 'wishlist_items', 'INSERT OR REPLACE INTO wishlist_items (id, member, category, title, location_url, status, note, completed_date, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', (r) => [r.id, r.member || 'family', r.category || 'eat', r.title || '', r.location_url || '', r.status || 'open', r.note || '', r.completed_date || '', r.created_by || r.updated_by || 'Jonathan', r.updated_at, r.updated_by || 'Jonathan']],
  outings: ['outing', 'outings_places', 'INSERT OR REPLACE INTO outings_places (id, name, environment, rain_friendly, cost_type, rating, visit_count, last_visited, dining_note, note, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', (r) => [r.id, r.name || '', r.environment || 'outdoor', r.rain_friendly ? 1 : 0, r.cost_type || 'free', Math.trunc(Number(r.rating ?? 4)), Math.trunc(Number(r.visit_count ?? 1)), r.last_visited || '', r.dining_note || '', r.note || '', r.created_by || r.updated_by || 'Jonathan', r.updated_at, r.updated_by || 'Jonathan']],
};

export async function exportFamilySqlite(store, scope = 'all', { onProgress, SQL: providedSql, includeRawVaultIds = false, vaultFieldKey = null } = {}) {
  const domains = resolveDomains(scope);
  const bundle = await fetchDomainBundle(store, domains, onProgress);
  const vaultRows = await resolveVaultExportRows(bundle, domains, { includeRawVaultIds, vaultFieldKey });
  onProgress?.('正在加载本地 SQLite 引擎并生成数据库…');
  const SQL = providedSql || await loadSqlJs();
  const db = new SQL.Database();
  const stats = {};
  let bytes;
  try {
    db.run('PRAGMA foreign_keys = ON;');
    db.run('PRAGMA user_version = 2;');
    domains.forEach((d) => db.run(SCHEMA_DDL[d]));
    db.run('BEGIN TRANSACTION');
    try {
      if (domains.includes('finance')) {
        const fin = replayFinance(bundle.data.finance.config, bundle.data.finance.events);
        Object.assign(stats, insertFinanceIntoDb(db, fin, fin.transactions));
      }
      if (domains.includes('storage')) Object.assign(stats, insertStorageIntoDb(db, replayStorage(bundle.data.storage.config, bundle.data.storage.events)));
      if (domains.includes('health')) Object.assign(stats, insertHealthIntoDb(db, bundle.data.health.events));
      if (domains.includes('vault')) {
        runBatch(db, 'INSERT OR REPLACE INTO vault_items (id, member, category, title, identifier, expiry_date, note, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          vaultRows.map((r) => [r.id, r.member || 'family', r.category || 'id_doc', r.title || '', r.exportIdentifier, r.expiry_date || '', r.note || '', r.updated_at, r.updated_by || 'Jonathan']));
        stats.vault_items = vaultRows.length;
      }
      for (const domain of domains) {
        const spec = SIMPLE_DOMAIN_SPECS[domain];
        if (!spec) continue;
        const [entity, statKey, sql, mapFn] = spec;
        const rows = [...(replayEntityBuckets(bundle.data[domain].events, new Set([entity]))[entity]?.values() || [])];
        runBatch(db, sql, rows.map(mapFn));
        stats[statKey] = rows.length;
      }
      db.run('COMMIT');
    } catch (err) { db.run('ROLLBACK'); throw err; }
    const integrity = queryRows(db, 'PRAGMA integrity_check')[0]?.integrity_check;
    if (integrity !== 'ok') throw new Error(`SQLite 完整性校验失败：${integrity}`);
    const fkRows = queryRows(db, 'PRAGMA foreign_key_check');
    if (fkRows.length > 0) throw new Error(`SQLite 外键约束校验失败（${fkRows.length} 处）`);
    if (domains.includes('finance')) { queryRows(db, 'SELECT * FROM v_fin_account_balances'); queryRows(db, 'SELECT * FROM v_fin_monthly_summary'); }
    bytes = db.export();
  } finally { db.close(); }
  return {
    filename: buildFilename(scope, 'sqlite'),
    blob: new Blob([bytes], { type: 'application/x-sqlite3' }),
    summary: { scope, domains, source: bundle.source, fallbackDomains: bundle.fallbackDomains, stats },
  };
}
