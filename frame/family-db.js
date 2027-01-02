/**
 * Shared Family SQLite (sql.js WASM) + Conflict-Free GitHub Sync Engine.
 */
import { FAMILY_OWNER, FAMILY_REPO, toBase64Utf8 } from './write-token.js?v=60';
import { FINANCE_SCHEMA_SQL } from './family-schema.js?v=60';

export const CACHE_DB_NAME = 'jz-family-meta-cache-v2';
export const DEFAULT_TS = '2026-12-14T13:15:00.000Z';
export const FINANCE_CONFIG_SHARDS = Object.freeze({
  meta: 'modules/finance/config/meta.json',
  fx_rates: 'modules/finance/config/fx_rates.json',
  accounts: 'modules/finance/config/accounts.json',
  categories: 'modules/finance/config/categories.json',
  recurring: 'modules/finance/config/recurring.json',
  budgets: 'modules/finance/config/budgets.json',
});

const LEGACY_CACHE_DB_NAME = 'jz-family-meta-cache-v1';
const API_BASE = `https://api.github.com/repos/${FAMILY_OWNER}/${FAMILY_REPO}/contents`;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

let sqlJsPromise = null;
let cacheDbPromise = null;
let cacheDbInstance = null;
let legacyCleaned = false;
let outboxFlushPromise = null;

function fromBase64Utf8(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return decoder.decode(bytes);
}

function openCacheDb() {
  if (cacheDbPromise) return cacheDbPromise;
  if (!legacyCleaned) {
    legacyCleaned = true;
    try { indexedDB.deleteDatabase(LEGACY_CACHE_DB_NAME); } catch {}
  }
  cacheDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(CACHE_DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'path' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'qid', autoIncrement: true });
    };
    req.onsuccess = () => {
      const db = req.result;
      cacheDbInstance = db;
      const reset = () => { cacheDbInstance = null; cacheDbPromise = null; };
      db.onversionchange = () => { db.close(); reset(); };
      db.onclose = reset;
      resolve(db);
    };
    req.onerror = () => { cacheDbInstance = null; cacheDbPromise = null; reject(req.error); };
  });
  return cacheDbPromise;
}

export function closeCacheDb() {
  if (cacheDbInstance) { try { cacheDbInstance.close(); } catch {} cacheDbInstance = null; }
  cacheDbPromise = null;
}

async function idbReq(storeNames, mode, run, fallback) {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeNames, mode);
      const req = run(tx);
      if (req && 'onsuccess' in req) {
        req.onsuccess = () => resolve(req.result ?? fallback);
        req.onerror = () => reject(req.error);
      } else {
        tx.oncomplete = () => resolve(true);
        tx.onabort = () => reject(tx.error);
      }
    });
  } catch { return fallback; }
}

const idbGet = (store, key) => idbReq(store, 'readonly', (tx) => tx.objectStore(store).get(key), null);
const idbPut = (store, value) => idbReq(store, 'readwrite', (tx) => { tx.objectStore(store).put(value); }, false);
const idbDeletePaths = (paths) => (paths.length
  ? idbReq('files', 'readwrite', (tx) => { const s = tx.objectStore('files'); paths.forEach((p) => s.delete(p)); }, false)
  : Promise.resolve(false));
const idbGetByPrefix = (prefix) => idbReq('files', 'readonly', (tx) => tx.objectStore('files').getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`)), []);
const idbGetAllOutbox = () => idbReq('outbox', 'readonly', (tx) => tx.objectStore('outbox').getAll(), []);
const idbAddOutbox = (entry) => idbReq('outbox', 'readwrite', (tx) => tx.objectStore('outbox').add(entry), null);
const idbDeleteOutbox = (qid) => idbReq('outbox', 'readwrite', (tx) => { tx.objectStore('outbox').delete(qid); }, false);

export async function getOutboxCount() {
  return idbReq('outbox', 'readonly', (tx) => tx.objectStore('outbox').count(), 0);
}

export function isNetworkError(err) {
  if (typeof err?.status === 'number' && err.status >= 400 && err.status < 500) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (!err) return false;
  if (err instanceof TypeError) return true;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  if (typeof err.status === 'number' && err.status >= 500) return true;
  return false;
}

function cleanOutboxEvent(ev) {
  const copy = { ...(ev || {}) };
  delete copy._source;
  delete copy._line;
  return JSON.parse(JSON.stringify(copy));
}

export async function getCacheStats() {
  const records = await idbReq('files', 'readonly', (tx) => tx.objectStore('files').getAll(), []);
  let totalBytes = 0;
  for (const item of records) totalBytes += encoder.encode(String(item?.text || '')).byteLength;
  return { count: records.length, totalBytes };
}

export const clearFamilyCache = () => idbReq(['files', 'meta'], 'readwrite', (tx) => {
  tx.objectStore('files').clear();
  tx.objectStore('meta').clear();
}, false);

export async function loadSqlJs() {
  if (sqlJsPromise) return sqlJsPromise;
  sqlJsPromise = new Promise((resolve, reject) => {
    const boot = () => {
      if (typeof window.initSqlJs !== 'function') { reject(new Error('SQLite WASM 运行时加载失败')); return; }
      window.initSqlJs({ locateFile: () => '/vendor/sql-wasm.wasm' }).then(resolve, reject);
    };
    if (typeof window.initSqlJs === 'function') { boot(); return; }
    const script = document.createElement('script');
    script.src = '/vendor/sql-wasm.js';
    script.async = true;
    script.onload = boot;
    script.onerror = () => { sqlJsPromise = null; reject(new Error('无法加载本地 SQLite 引擎 (/vendor/sql-wasm.js)')); };
    document.head.appendChild(script);
  });
  return sqlJsPromise;
}

export function parseTsMs(value) {
  if (!value || typeof value !== 'string') return 0;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? ms : 0;
}

function sourceBasename(source) {
  const s = String(source || '');
  const idx = s.lastIndexOf('/');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

export function parseJsonl(text, sourceName = '') {
  const out = [];
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line) out.push({ ...JSON.parse(line), _source: sourceName, _line: i + 1 });
  }
  return out;
}

export function serializeJsonl(records) {
  if (!records.length) return '';
  return records.map((r) => {
    const clean = { ...r };
    delete clean._source;
    delete clean._line;
    return JSON.stringify(clean);
  }).join('\n') + '\n';
}

export function sortEvents(events) {
  return [...events].sort((a, b) => {
    const ta = parseTsMs(a.updated_at);
    const tb = parseTsMs(b.updated_at);
    if (ta !== tb) return ta < tb ? -1 : 1;
    const sa = sourceBasename(a._source);
    const sb = sourceBasename(b._source);
    if (sa !== sb) return sa < sb ? -1 : 1;
    return (a._line || 0) - (b._line || 0);
  });
}

export function parseJsonlCacheFiles(cachedFiles, prefix) {
  const events = [];
  for (const f of cachedFiles) {
    if (f?.path?.startsWith(prefix) && f.path.endsWith('.jsonl')) events.push(...parseJsonl(f.text, f.path));
  }
  return sortEvents(events);
}

export function compactUserShard(existingRecords, newRecords, keyFn = (r) => `${r.entity || 'tx'}:${r.id}`) {
  const map = new Map();
  for (const r of [...existingRecords, ...newRecords]) {
    const k = keyFn(r);
    const prev = map.get(k);
    if (!prev || parseTsMs(r.updated_at) >= parseTsMs(prev.updated_at)) map.set(k, r);
  }
  return sortEvents([...map.values()]);
}

export class FamilyGitHubStore {
  constructor(pat, member) {
    this.pat = pat;
    this.member = member;
  }

  headers(extra = {}) {
    return {
      Authorization: `Bearer ${this.pat}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...extra,
    };
  }

  async listDir(dirPath) {
    const res = await fetch(`${API_BASE}/${dirPath}?ref=main&_=${Date.now()}`, { headers: this.headers(), cache: 'no-store', credentials: 'omit' });
    if (res.status === 404) return [];
    if (!res.ok) {
      const err = new Error(`读取目录 ${dirPath} 失败（HTTP ${res.status}）`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  }

  async readFile(filePath, { knownSha = null } = {}) {
    const cached = await idbGet('files', filePath);
    if (knownSha && cached && cached.sha === knownSha) return { path: filePath, sha: cached.sha, text: cached.text, fromCache: true };
    const res = await fetch(`${API_BASE}/${filePath}?ref=main&_=${Date.now()}`, { headers: this.headers(), cache: 'no-store', credentials: 'omit' });
    if (res.status === 404) return null;
    if (!res.ok) {
      const err = new Error(`读取文件失败（HTTP ${res.status}）`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const text = fromBase64Utf8(data.content || '');
    await idbPut('files', { path: filePath, sha: data.sha, text, updatedAt: Date.now() });
    return { path: filePath, sha: data.sha, text, fromCache: false };
  }

  async readCachedFile(filePath) {
    const cached = await idbGet('files', filePath);
    return cached ? { path: filePath, sha: cached.sha, text: cached.text, fromCache: true } : null;
  }

  readCachedPrefix(prefix) { return idbGetByPrefix(prefix); }

  async loadConfigDir(dirPath) {
    const jsonEntries = (await this.listDir(dirPath)).filter((e) => e.type === 'file' && e.name.endsWith('.json'));
    const loaded = await Promise.all(jsonEntries.map((e) => this.readFile(e.path, { knownSha: e.sha })));
    const out = {};
    for (const file of loaded) if (file) out[sourceBasename(file.path)] = JSON.parse(file.text);
    return out;
  }

  async writeFile(filePath, text, message, sha = null) {
    const res = await fetch(`${API_BASE}/${filePath}`, {
      method: 'PUT',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      credentials: 'omit',
      body: JSON.stringify({ message, content: toBase64Utf8(text), branch: 'main', ...(sha ? { sha } : {}) }),
    });
    if (res.status === 409 || res.status === 422) { const err = new Error('CONFLICT'); err.code = 'CONFLICT'; err.status = res.status; throw err; }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const err = new Error(`同步写入失败（HTTP ${res.status}）${detail ? `: ${detail.slice(0, 100)}` : ''}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const nextSha = data.content?.sha || null;
    if (nextSha) await idbPut('files', { path: filePath, sha: nextSha, text, updatedAt: Date.now() });
    return { sha: nextSha };
  }

  async deleteFile(filePath, message, sha = null) {
    let targetSha = sha;
    if (!targetSha) {
      const remote = await this.readFile(filePath);
      if (!remote) {
        await idbDeletePaths([filePath]);
        return { deleted: true };
      }
      targetSha = remote.sha;
    }
    const res = await fetch(`${API_BASE}/${filePath}`, {
      method: 'DELETE',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      credentials: 'omit',
      body: JSON.stringify({ message, sha: targetSha, branch: 'main' }),
    });
    if (res.status === 404) {
      await idbDeletePaths([filePath]);
      return { deleted: true };
    }
    if (res.status === 409 || res.status === 422) {
      const err = new Error('CONFLICT');
      err.code = 'CONFLICT';
      err.status = res.status;
      throw err;
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const err = new Error(`删除文件失败（HTTP ${res.status}）${detail ? `: ${detail.slice(0, 100)}` : ''}`);
      err.status = res.status;
      throw err;
    }
    await idbDeletePaths([filePath]);
    return { deleted: true };
  }

  async upsertShardEventsRaw(filePath, newEvents, commitMessage, keyFn) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const remote = await this.readFile(filePath);
      const merged = compactUserShard(remote ? parseJsonl(remote.text, filePath) : [], newEvents, keyFn);
      try { return await this.writeFile(filePath, serializeJsonl(merged), commitMessage, remote?.sha ?? null); }
      catch (err) { if (err.code !== 'CONFLICT' || attempt >= 2) throw err; }
    }
    throw new Error('同步写入发生多次冲突，请刷新后重试。');
  }

  async queueShardEvents(filePath, newEvents, commitMessage, keyFn) {
    const cached = await idbGet('files', filePath);
    const existing = cached?.text ? parseJsonl(cached.text, filePath) : [];
    const cleanedEvents = (newEvents || []).map(cleanOutboxEvent);
    const merged = compactUserShard(existing, cleanedEvents, keyFn);
    await idbPut('files', {
      path: filePath,
      sha: cached?.sha || null,
      text: serializeJsonl(merged),
      updatedAt: Date.now(),
    });
    await idbAddOutbox({
      filePath,
      events: cleanedEvents,
      commitMessage,
      createdAt: Date.now(),
    });
    const pendingCount = await getOutboxCount();
    return { queued: true, pendingCount };
  }

  async upsertShardEvents(filePath, newEvents, commitMessage, keyFnOrOpts = undefined, maybeOpts = {}) {
    let keyFn;
    let opts;
    if (typeof keyFnOrOpts === 'function') {
      keyFn = keyFnOrOpts;
      opts = maybeOpts || {};
    } else {
      keyFn = undefined;
      opts = keyFnOrOpts || {};
    }
    const { allowQueue = true } = opts;
    try {
      return await this.upsertShardEventsRaw(filePath, newEvents, commitMessage, keyFn);
    } catch (err) {
      if (allowQueue && isNetworkError(err)) {
        return await this.queueShardEvents(filePath, newEvents, commitMessage, keyFn);
      }
      throw err;
    }
  }

  async flushOutbox() {
    if (outboxFlushPromise) return outboxFlushPromise;
    outboxFlushPromise = (async () => {
      const items = (await idbGetAllOutbox()).sort((a, b) => (a.qid || 0) - (b.qid || 0));
      let flushed = 0;
      if (!items.length) return { flushed: 0, pending: 0 };
      if (!this.pat) {
        return { flushed: 0, pending: items.length, error: new Error('缺少同步令牌') };
      }
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        try {
          await this.upsertShardEventsRaw(
            item.filePath,
            item.events || [],
            item.commitMessage || 'chore(sync): flush outbox',
          );
          await idbDeleteOutbox(item.qid);
          flushed += 1;
        } catch (err) {
          const pending = await getOutboxCount();
          if (isNetworkError(err)) {
            return { flushed, pending, offline: true };
          }
          return { flushed, pending, error: err };
        }
      }
      const pending = await getOutboxCount();
      return { flushed, pending };
    })();
    try {
      return await outboxFlushPromise;
    } finally {
      outboxFlushPromise = null;
    }
  }

  async updateJson(filePath, updaterFn, commitMessage) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const remote = await this.readFile(filePath);
      const next = await updaterFn(remote ? JSON.parse(remote.text) : {});
      try {
        await this.writeFile(filePath, JSON.stringify(next, null, 2) + '\n', commitMessage, remote?.sha ?? null);
        return next;
      } catch (err) { if (err.code !== 'CONFLICT' || attempt >= 2) throw err; }
    }
    throw new Error('配置更新发生并发冲突，请重试。');
  }

  async loadDomainShards(dirPath) {
    const jsonlEntries = (await this.listDir(dirPath)).filter((e) => e.type === 'file' && e.name.endsWith('.jsonl'));
    const livePaths = new Set(jsonlEntries.map((e) => e.path));
    const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
    const pendingItems = (await idbGetAllOutbox())
      .filter((item) => typeof item?.filePath === 'string' && item.filePath.startsWith(prefix))
      .sort((a, b) => (a.qid || 0) - (b.qid || 0));
    const pendingPaths = new Set(pendingItems.map((item) => item.filePath));
    const stalePaths = (await idbGetByPrefix(prefix))
      .filter((x) => x.path.endsWith('.jsonl') && !livePaths.has(x.path) && !pendingPaths.has(x.path))
      .map((x) => x.path);
    if (stalePaths.length) await idbDeletePaths(stalePaths);
    const loaded = await Promise.all(jsonlEntries.map((e) => this.readFile(e.path, { knownSha: e.sha })));
    const events = [];
    const loadedByPath = new Map();
    for (const file of loaded) {
      if (!file) continue;
      loadedByPath.set(file.path, file);
      events.push(...parseJsonl(file.text, file.path));
    }
    if (pendingItems.length) {
      const pendingByPath = new Map();
      let seq = 0;
      for (const item of pendingItems) {
        const list = pendingByPath.get(item.filePath) || [];
        for (const ev of (item.events || [])) {
          seq += 1;
          events.push({ ...ev, _source: item.filePath, _line: 1e9 + seq });
          list.push(ev);
        }
        pendingByPath.set(item.filePath, list);
      }
      for (const [filePath, list] of pendingByPath.entries()) {
        const file = loadedByPath.get(filePath);
        const base = file ? parseJsonl(file.text, filePath) : [];
        const merged = compactUserShard(base, list);
        await idbPut('files', { path: filePath, sha: file?.sha || null, text: serializeJsonl(merged), updatedAt: Date.now() });
      }
    }
    return sortEvents(events);
  }
}

export function assembleFinanceConfig(docs = {}) {
  const metaDoc = docs['meta.json'] || docs.meta || {};
  const fxDoc = docs['fx_rates.json'] || docs.fx_rates || {};
  const accDoc = docs['accounts.json'] || docs.accounts || {};
  const catDoc = docs['categories.json'] || docs.categories || {};
  const recDoc = docs['recurring.json'] || docs.recurring || {};
  const budDoc = docs['budgets.json'] || docs.budgets || {};
  const meta = { ...(metaDoc.meta || {}) };
  if (fxDoc.source) meta.fx_source = fxDoc.source;
  if (fxDoc.updated_at) meta.fx_auto_updated_at = fxDoc.updated_at;
  const timestamps = [metaDoc, fxDoc, accDoc, catDoc, recDoc, budDoc].map((d) => String(d.updated_at || '')).filter(Boolean).sort();
  return {
    version: metaDoc.version || 2,
    updated_at: timestamps[timestamps.length - 1] || new Date().toISOString(),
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

export function loadCachedFinanceDocs(cachedFiles) {
  const byPath = new Map(cachedFiles.map((f) => [f.path, f]));
  const docs = {};
  let hasAny = false;
  for (const [key, path] of Object.entries(FINANCE_CONFIG_SHARDS)) {
    const hit = byPath.get(path);
    if (hit) { hasAny = true; docs[key] = JSON.parse(hit.text); } else docs[key] = {};
  }
  return { docs, hasAny };
}

export function queryRows(db, sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    if (params.length) stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally { stmt.free(); }
}

export function runBatch(db, sql, rows) {
  if (!rows.length) return;
  const stmt = db.prepare(sql);
  try { for (let i = 0; i < rows.length; i += 1) stmt.run(rows[i]); }
  finally { stmt.free(); }
}

export function replayFinanceTransactions(events) {
  const live = new Map();
  for (const ev of sortEvents(events || [])) {
    if (!ev?.id) continue;
    if (ev.op === 'delete') live.delete(ev.id);
    else live.set(ev.id, ev);
  }
  return [...live.values()];
}

export function insertFinanceIntoDb(db, fin, transactions) {
  const ts = fin?.updated_at || DEFAULT_TS;
  const metaTs = fin?.meta_ts || ts;
  const fxTs = fin?.fx_ts || ts;
  const accTs = fin?.accounts_ts || ts;
  const catTs = fin?.categories_ts || ts;
  const budTs = fin?.budgets_ts || ts;
  const recTs = fin?.recurring_ts || ts;

  runBatch(db, 'INSERT OR REPLACE INTO fin_meta (key, value, updated_at) VALUES (?, ?, ?)',
    Object.entries(fin?.meta || {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v), (k === 'fx_source' || k === 'fx_auto_updated_at') ? fxTs : metaTs]));
  runBatch(db, 'INSERT OR REPLACE INTO fin_fx_rates (currency, to_sgd, minor_scale, updated_at) VALUES (?, ?, ?, ?)',
    (fin?.fx_rates || []).map((fx) => [String(fx.currency).toUpperCase(), Number(fx.to_sgd), Number(fx.minor_scale || (fx.currency === 'JPY' ? 1 : 100)), fx.updated_at || fxTs]));
  runBatch(db, 'INSERT OR REPLACE INTO fin_accounts (id, name, owner, account_type, currency, sort_order, archived, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    (fin?.accounts || []).map((a) => [a.id, a.name, a.owner, a.account_type, String(a.currency || 'SGD').toUpperCase(), Math.trunc(Number(a.sort_order ?? 0)), Math.trunc(Number(a.archived ?? 0)), a.notes || '', a.updated_at || accTs]));
  runBatch(db, 'INSERT OR REPLACE INTO fin_categories (id, kind, group_name, name, sort_order, archived, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    (fin?.categories || []).map((c) => [c.id, c.kind, c.group_name, c.name, Math.trunc(Number(c.sort_order ?? 0)), Math.trunc(Number(c.archived ?? 0)), c.updated_at || catTs]));
  runBatch(db, 'INSERT OR REPLACE INTO fin_budgets (id, year_month, scope_type, scope_key, amount_sgd_minor, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    (fin?.budgets || []).map((b) => [b.id, b.year_month, b.scope_type, b.scope_key, Math.round(Number(b.amount_sgd_minor || 0)), b.updated_at || budTs]));
  runBatch(db, 'INSERT OR REPLACE INTO fin_recurring (id, name, group_name, kind, category_id, account_id, to_account_id, amount_minor, currency, to_amount_minor, to_currency, note, enabled, sort_order, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    (fin?.recurring || []).map((r) => [r.id, r.name, r.group_name || '', r.kind, r.category_id || null, r.account_id, r.to_account_id || null, Math.round(Number(r.amount_minor || 0)), String(r.currency || 'SGD').toUpperCase(), r.to_amount_minor != null ? Math.round(Number(r.to_amount_minor)) : null, r.to_currency ? String(r.to_currency).toUpperCase() : null, r.note || '', Math.trunc(Number(r.enabled ?? 1)), Math.trunc(Number(r.sort_order ?? 0)), r.updated_at || recTs]));
  runBatch(db, 'INSERT OR REPLACE INTO fin_transactions (id, tx_date, tx_time, kind, category_id, account_id, to_account_id, amount_minor, currency, fx_rate_to_sgd, to_amount_minor, to_currency, note, created_by, include_in_stats, include_in_budget, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    (transactions || []).map((tx) => [tx.id, tx.tx_date, tx.tx_time || '00:00', tx.kind, tx.category_id || null, tx.account_id, tx.to_account_id || null, Math.round(Number(tx.amount_minor)), String(tx.currency).toUpperCase(), tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : null, tx.to_amount_minor != null ? Math.round(Number(tx.to_amount_minor)) : null, tx.to_currency ? String(tx.to_currency).toUpperCase() : null, tx.note || '', tx.created_by || tx.updated_by || 'Jonathan', Math.trunc(Number(tx.include_in_stats ?? 1)), Math.trunc(Number(tx.include_in_budget ?? 1)), tx.updated_at, tx.updated_by || tx.created_by || 'Jonathan']));
  return { fin_accounts: (fin?.accounts || []).length, fin_categories: (fin?.categories || []).length, fin_transactions: (transactions || []).length };
}

export function hydrateFinanceDb(SQL, config, events) {
  const db = new SQL.Database();
  db.run(FINANCE_SCHEMA_SQL);
  db.run('PRAGMA foreign_keys = OFF');
  db.run('BEGIN TRANSACTION');
  try {
    insertFinanceIntoDb(db, config, replayFinanceTransactions(events));
    db.run('COMMIT');
  } catch (err) { db.run('ROLLBACK'); throw err; }
  return db;
}
