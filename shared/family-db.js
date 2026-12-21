/**
 * Shared Family SQLite (sql.js WASM) + Conflict-Free GitHub (meta_family) Sync Engine.
 *
 * Design guarantees:
 * 1. Z, S, and J write to separate per-user JSONL shards (zero merge conflicts on concurrent edits).
 * 2. IndexedDB (v2) caches file contents by SHA/path and prunes removed shards on remote sync.
 * 3. Canonical DDL imported from ./family-schema.js matches meta_family/schema.sql v2 100%.
 */
import { FAMILY_OWNER, FAMILY_REPO, toBase64Utf8 } from './write-token.js?v=10';
import { FINANCE_SCHEMA_SQL } from './family-schema.js?v=10';

export const CACHE_DB_NAME = 'jz-family-meta-cache-v2';
const LEGACY_CACHE_DB_NAME = 'jz-family-meta-cache-v1';
const API_BASE = `https://api.github.com/repos/${FAMILY_OWNER}/${FAMILY_REPO}/contents`;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

let sqlJsPromise = null;
let cacheDbPromise = null;
let cacheDbInstance = null;

function fromBase64Utf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return decoder.decode(bytes);
}

// ============================================================================
// IndexedDB local cache for meta_family files
// ============================================================================

function openCacheDb() {
  if (cacheDbPromise) return cacheDbPromise;
  try { indexedDB.deleteDatabase(LEGACY_CACHE_DB_NAME); } catch {}
  cacheDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(CACHE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'path' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      cacheDbInstance = db;
      db.onversionchange = () => {
        db.close();
        cacheDbInstance = null;
        cacheDbPromise = null;
      };
      db.onclose = () => {
        cacheDbInstance = null;
        cacheDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      cacheDbInstance = null;
      cacheDbPromise = null;
      reject(req.error);
    };
  });
  return cacheDbPromise;
}

export function closeCacheDb() {
  if (cacheDbInstance) {
    try { cacheDbInstance.close(); } catch {}
    cacheDbInstance = null;
  }
  cacheDbPromise = null;
}

async function idbGet(storeName, key) {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbPut(storeName, value) {
  try {
    const db = await openCacheDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // Cache failure is non-fatal.
  }
}

async function idbDeletePaths(paths) {
  if (!paths.length) return;
  try {
    const db = await openCacheDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readwrite');
      const store = tx.objectStore('files');
      for (const p of paths) store.delete(p);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // Non-fatal.
  }
}

async function idbGetByPrefix(prefix) {
  try {
    const db = await openCacheDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readonly');
      const req = tx.objectStore('files').getAll();
      req.onsuccess = () => resolve((req.result || []).filter((item) => item.path.startsWith(prefix)));
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function getCacheStats() {
  try {
    const db = await openCacheDb();
    const records = await new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readonly');
      const req = tx.objectStore('files').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    let totalBytes = 0;
    for (const item of records) {
      totalBytes += encoder.encode(String(item?.text || '')).byteLength;
    }
    return { count: records.length, totalBytes };
  } catch {
    return { count: 0, totalBytes: 0 };
  }
}

export async function clearFamilyCache() {
  try {
    const db = await openCacheDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['files', 'meta'], 'readwrite');
      tx.objectStore('files').clear();
      tx.objectStore('meta').clear();
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// Vendored SQLite WASM loader (/vendor/sql-wasm.js + .wasm)
// ============================================================================

export async function loadSqlJs() {
  if (sqlJsPromise) return sqlJsPromise;
  sqlJsPromise = new Promise((resolve, reject) => {
    const boot = () => {
      if (typeof window.initSqlJs !== 'function') {
        reject(new Error('SQLite WASM 运行时加载失败'));
        return;
      }
      window.initSqlJs({ locateFile: () => '/vendor/sql-wasm.wasm' })
        .then(resolve)
        .catch(reject);
    };
    if (typeof window.initSqlJs === 'function') {
      boot();
      return;
    }
    const script = document.createElement('script');
    script.src = '/vendor/sql-wasm.js';
    script.async = true;
    script.onload = boot;
    script.onerror = () => {
      sqlJsPromise = null;
      reject(new Error('无法加载本地 SQLite 引擎 (/vendor/sql-wasm.js)'));
    };
    document.head.appendChild(script);
  });
  return sqlJsPromise;
}

// ============================================================================
// JSONL & deterministic LWW helpers (identical semantics to build_sqlite.py)
// ============================================================================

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
    if (!line) continue;
    const obj = JSON.parse(line);
    out.push({ ...obj, _source: sourceName, _line: i + 1 });
  }
  return out;
}

export function serializeJsonl(records) {
  return records
    .map((r) => {
      const clean = { ...r };
      delete clean._source;
      delete clean._line;
      return JSON.stringify(clean);
    })
    .join('\n') + (records.length ? '\n' : '');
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

export function compactUserShard(existingRecords, newRecords, keyFn = (r) => `${r.entity || 'tx'}:${r.id}`) {
  const map = new Map();
  for (const r of [...existingRecords, ...newRecords]) {
    const k = keyFn(r);
    const prev = map.get(k);
    if (!prev || parseTsMs(r.updated_at) >= parseTsMs(prev.updated_at)) {
      map.set(k, r);
    }
  }
  return sortEvents([...map.values()]);
}

// ============================================================================
// GitHub Contents API client for meta_family
// ============================================================================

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
    const url = `${API_BASE}/${dirPath}?ref=main&_=${Date.now()}`;
    const res = await fetch(url, { headers: this.headers(), cache: 'no-store', credentials: 'omit' });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`读取目录 ${dirPath} 失败（HTTP ${res.status}）`);
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  }

  async readFile(filePath, { knownSha = null } = {}) {
    const cached = await idbGet('files', filePath);
    if (knownSha && cached && cached.sha === knownSha) {
      return { path: filePath, sha: cached.sha, text: cached.text, fromCache: true };
    }
    const url = `${API_BASE}/${filePath}?ref=main&_=${Date.now()}`;
    const res = await fetch(url, { headers: this.headers(), cache: 'no-store', credentials: 'omit' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`读取文件失败（HTTP ${res.status}）`);
    const data = await res.json();
    const text = fromBase64Utf8(data.content || '');
    await idbPut('files', { path: filePath, sha: data.sha, text, updatedAt: Date.now() });
    return { path: filePath, sha: data.sha, text, fromCache: false };
  }

  async readCachedFile(filePath) {
    const cached = await idbGet('files', filePath);
    return cached ? { path: filePath, sha: cached.sha, text: cached.text, fromCache: true } : null;
  }

  async readCachedPrefix(prefix) {
    return idbGetByPrefix(prefix);
  }

  async loadConfigDir(dirPath) {
    const entries = await this.listDir(dirPath);
    const jsonEntries = entries.filter((e) => e.type === 'file' && e.name.endsWith('.json'));
    const loaded = await Promise.all(
      jsonEntries.map((e) => this.readFile(e.path, { knownSha: e.sha })),
    );
    const out = {};
    for (const file of loaded) {
      if (!file) continue;
      out[sourceBasename(file.path)] = JSON.parse(file.text);
    }
    return out;
  }

  async writeFile(filePath, text, message, sha = null) {
    const url = `${API_BASE}/${filePath}`;
    const body = {
      message,
      content: toBase64Utf8(text),
      branch: 'main',
      ...(sha ? { sha } : {}),
    };
    const res = await fetch(url, {
      method: 'PUT',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      credentials: 'omit',
      body: JSON.stringify(body),
    });
    if (res.status === 409 || res.status === 422) {
      const err = new Error('CONFLICT');
      err.code = 'CONFLICT';
      throw err;
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`同步写入失败（HTTP ${res.status}）${detail ? `: ${detail.slice(0, 100)}` : ''}`);
    }
    const data = await res.json();
    const nextSha = data.content?.sha || null;
    if (nextSha) {
      await idbPut('files', { path: filePath, sha: nextSha, text, updatedAt: Date.now() });
    }
    return { sha: nextSha };
  }

  async upsertShardEvents(filePath, newEvents, commitMessage, keyFn) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const remote = await this.readFile(filePath);
      const existing = remote ? parseJsonl(remote.text, filePath) : [];
      const merged = compactUserShard(existing, newEvents, keyFn);
      const nextText = serializeJsonl(merged);
      try {
        return await this.writeFile(filePath, nextText, commitMessage, remote?.sha ?? null);
      } catch (err) {
        if (err.code === 'CONFLICT' && attempt < 2) continue;
        throw err;
      }
    }
    throw new Error('同步写入发生多次冲突，请刷新后重试。');
  }

  async updateJson(filePath, updaterFn, commitMessage) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const remote = await this.readFile(filePath);
      const current = remote ? JSON.parse(remote.text) : {};
      const next = await updaterFn(current);
      const nextText = JSON.stringify(next, null, 2) + '\n';
      try {
        await this.writeFile(filePath, nextText, commitMessage, remote?.sha ?? null);
        return next;
      } catch (err) {
        if (err.code === 'CONFLICT' && attempt < 2) continue;
        throw err;
      }
    }
    throw new Error('配置更新发生并发冲突，请重试。');
  }

  async loadDomainShards(dirPath) {
    const entries = await this.listDir(dirPath);
    const jsonlEntries = entries.filter((e) => e.type === 'file' && e.name.endsWith('.jsonl'));
    const livePaths = new Set(jsonlEntries.map((e) => e.path));

    // Prune stale cached shards that no longer exist remotely.
    const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
    const cached = await idbGetByPrefix(prefix);
    const stalePaths = cached
      .filter((item) => item.path.endsWith('.jsonl') && !livePaths.has(item.path))
      .map((item) => item.path);
    if (stalePaths.length) {
      await idbDeletePaths(stalePaths);
    }

    const loaded = await Promise.all(
      jsonlEntries.map((e) => this.readFile(e.path, { knownSha: e.sha })),
    );
    const events = [];
    for (const file of loaded) {
      if (!file) continue;
      events.push(...parseJsonl(file.text, file.path));
    }
    return sortEvents(events);
  }
}

// ============================================================================
// In-Browser SQLite helpers (Finance v2)
// ============================================================================

export function queryRows(db, sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    if (params.length) stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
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

export function hydrateFinanceDb(SQL, config, events) {
  const db = new SQL.Database();
  db.run(FINANCE_SCHEMA_SQL);
  db.run('PRAGMA foreign_keys = OFF');
  const ts = config?.updated_at || new Date().toISOString();

  const live = new Map();
  for (const ev of sortEvents(events || [])) {
    if (!ev?.id) continue;
    if (ev.op === 'delete') live.delete(ev.id);
    else live.set(ev.id, ev);
  }

  db.run('BEGIN TRANSACTION');
  try {
    runBatch(
      db,
      'INSERT OR REPLACE INTO fin_meta (key, value, updated_at) VALUES (?, ?, ?)',
      Object.entries(config?.meta || {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v), ts]),
    );
    runBatch(
      db,
      'INSERT OR REPLACE INTO fin_fx_rates (currency, to_sgd, minor_scale, updated_at) VALUES (?, ?, ?, ?)',
      (config?.fx_rates || []).map((fx) => [
        String(fx.currency).toUpperCase(),
        Number(fx.to_sgd),
        Number(fx.minor_scale || (fx.currency === 'JPY' ? 1 : 100)),
        fx.updated_at || ts,
      ]),
    );
    runBatch(
      db,
      `INSERT OR REPLACE INTO fin_accounts
        (id, name, owner, account_type, currency, sort_order, archived, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      (config?.accounts || []).map((a) => [
        a.id, a.name, a.owner, a.account_type, String(a.currency || 'SGD').toUpperCase(),
        Number(a.sort_order || 0), Number(a.archived || 0), a.notes || '', a.updated_at || ts,
      ]),
    );
    runBatch(
      db,
      `INSERT OR REPLACE INTO fin_categories
        (id, kind, group_name, name, sort_order, archived, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      (config?.categories || []).map((c) => [
        c.id, c.kind, c.group_name, c.name, Number(c.sort_order || 0), Number(c.archived || 0), c.updated_at || ts,
      ]),
    );
    runBatch(
      db,
      `INSERT OR REPLACE INTO fin_budgets
        (id, year_month, scope_type, scope_key, amount_sgd_minor, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      (config?.budgets || []).map((b) => [
        b.id, b.year_month, b.scope_type, b.scope_key, Math.round(Number(b.amount_sgd_minor || 0)), b.updated_at || ts,
      ]),
    );
    runBatch(
      db,
      `INSERT OR REPLACE INTO fin_recurring
        (id, name, group_name, kind, category_id, account_id, to_account_id, amount_minor, currency,
         to_amount_minor, to_currency, note, enabled, sort_order, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      (config?.recurring || []).map((r) => [
        r.id, r.name, r.group_name || '', r.kind, r.category_id || null,
        r.account_id, r.to_account_id || null,
        Math.round(Number(r.amount_minor || 0)), String(r.currency || 'SGD').toUpperCase(),
        r.to_amount_minor != null ? Math.round(Number(r.to_amount_minor)) : null,
        r.to_currency ? String(r.to_currency).toUpperCase() : null,
        r.note || '', Number(r.enabled ?? 1), Number(r.sort_order || 0), r.updated_at || ts,
      ]),
    );
    runBatch(
      db,
      `INSERT OR REPLACE INTO fin_transactions
        (id, tx_date, tx_time, kind, category_id, account_id, to_account_id,
         amount_minor, currency, fx_rate_to_sgd, to_amount_minor, to_currency, note, created_by,
         include_in_stats, include_in_budget, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...live.values()].map((tx) => [
        tx.id, tx.tx_date, tx.tx_time || '00:00', tx.kind, tx.category_id || null,
        tx.account_id, tx.to_account_id || null,
        Math.round(Number(tx.amount_minor)), String(tx.currency).toUpperCase(),
        tx.fx_rate_to_sgd != null ? Number(tx.fx_rate_to_sgd) : null,
        tx.to_amount_minor != null ? Math.round(Number(tx.to_amount_minor)) : null,
        tx.to_currency ? String(tx.to_currency).toUpperCase() : null,
        tx.note || '', tx.created_by || tx.updated_by || 'Z',
        Number(tx.include_in_stats ?? 1), Number(tx.include_in_budget ?? 1),
        tx.updated_at, tx.updated_by || tx.created_by || 'Z',
      ]),
    );
    db.run('COMMIT');
  } catch (err) {
    db.run('ROLLBACK');
    throw err;
  }
  return db;
}
