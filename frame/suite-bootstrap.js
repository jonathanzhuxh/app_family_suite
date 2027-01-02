/**
 * Shared bootstrap module for all 9 app_family_suite modules.
 * Handles session verification, role guard, FamilyGitHubStore initialization,
 * header rendering, SW registration, pre-auth flash concealment, and lock/pagehide cleanup.
 */
import { clearSession, readSession } from './session.js?v=71';
import { DEFAULT_USERNAMES, isChildMember, memberDisplayName, unlockWithContentKey } from './vault.js?v=71';
import { accessPath } from './routes.js?v=71';
import { fingerprint, readLocalVault, readPublishedVault, saveLocalVault } from './vault-store.js?v=71';
import { FamilyGitHubStore, getOutboxCount, parseJsonl, sortEvents } from './family-db.js?v=71';
import { deriveFamilyTokenKey, loadFamilyWriteToken } from './write-token.js?v=71';
import { deriveVaultFieldKey } from './vault-crypto.js?v=71';
import { loadAvatars, readCachedAvatars } from './avatars.js?v=71';
import {
  createToastController, nowTimeHm, renderSuiteShellHeader, setSuiteHeaderSearch,
  syncSuiteHeaderSearch, updateShellSyncButton, updateSuiteShellAvatar,
} from './family-ui.js?v=71';

export { createToastController };

let activeOnlineHandler = null;

export function displayMemberName(code, contents = null) {
  if (code === 'family') return '全家';
  if (code === 'import') return '导入';
  return memberDisplayName(contents, code);
}

export function memberOptions(contents = null, { includeFamily = false, includeChild = true } = {}) {
  const list = [];
  if (includeFamily) list.push({ value: 'family', label: '全家' });
  const codes = includeChild ? ['Jerry', 'Jonathan', 'ShinyRyo'] : ['Jonathan', 'ShinyRyo'];
  for (const code of codes) {
    list.push({
      value: code,
      label: contents?.members?.[code]?.username || DEFAULT_USERNAMES[code] || code,
    });
  }
  return list;
}

export function uid(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function replayEventsByEntity(events, entityName) {
  const map = new Map();
  for (const ev of sortEvents(events || [])) {
    if (entityName && ev.entity !== entityName) continue;
    if (!ev.id) continue;
    if (ev.op === 'delete') {
      map.delete(ev.id);
    } else {
      map.set(ev.id, {
        ...(ev.data || {}),
        id: ev.id,
        entity: ev.entity,
        updated_at: ev.updated_at || '',
        updated_by: ev.updated_by || 'Jonathan',
      });
    }
  }
  return [...map.values()];
}

export async function readCachedDomainEvents(store, dirPrefix) {
  const prefix = dirPrefix.endsWith('/') ? dirPrefix : `${dirPrefix}/`;
  const files = await store.readCachedPrefix(prefix);
  const out = [];
  for (const f of files) {
    if (f.path.endsWith('.jsonl')) {
      out.push(...parseJsonl(f.text, f.path));
    }
  }
  return sortEvents(out);
}

export function setSuiteSyncStatus(kind, text) {
  updateShellSyncButton('suite-sync-btn', kind, text);
}

let swUpdateBound = false;
let swReloading = false;
let swHadController = false;
let runtimeHardeningBound = false;
let storagePersistChecked = false;
let lastErrorNoticeAt = 0;
let errorNoticeTimer = null;
let preOfflineSyncState = null;

const STORAGE_PERSIST_KEY = 'jz_family_storage_persist_checked';
const ERROR_NOTICE_COOLDOWN_MS = 12000;

function showRuntimeNotice(message) {
  if (!document.body) return;
  const toastEl = document.getElementById('toast');
  if (toastEl) {
    createToastController(toastEl)(message, true, 5000);
    return;
  }
  let bar = document.getElementById('suite-error-toast');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'suite-error-toast';
    bar.className = 'sw-update-toast is-error';
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-live', 'polite');
    document.body.appendChild(bar);
  }
  bar.textContent = String(message || '');
  bar.hidden = false;
  if (errorNoticeTimer) clearTimeout(errorNoticeTimer);
  errorNoticeTimer = setTimeout(() => {
    if (bar) bar.hidden = true;
  }, 5000);
}

function handleGlobalRuntimeFailure(errLike, fallbackMessage = '') {
  try {
    const name = String(errLike?.name || '');
    const msg = String(errLike?.message || fallbackMessage || (typeof errLike === 'string' ? errLike : '') || '');
    const code = Number(errLike?.code || 0);
    if (name === 'AbortError' || /\bAbortError\b/i.test(msg)) return;
    if (/ResizeObserver loop/i.test(msg)) return;
    const now = Date.now();
    if (now - lastErrorNoticeAt < ERROR_NOTICE_COOLDOWN_MS) return;
    lastErrorNoticeAt = now;

    let notice = '页面运行出现异常，如操作无响应请刷新';
    if (name === 'QuotaExceededError' || code === 22 || /QuotaExceededError|exceeded the quota|storage quota/i.test(msg)) {
      notice = '存储空间不足，请清理旧缓存或导出备份';
    } else if (
      name === 'ChunkLoadError'
      || /ChunkLoadError|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(msg)
    ) {
      notice = '模块资源加载失败，请检查网络后刷新页面';
    }
    showRuntimeNotice(notice);
  } catch {
    // Keep error boundary fail-safe.
  }
}

function readCurrentSyncState() {
  const dot = document.getElementById('suite-user-sync-dot');
  const sub = document.getElementById('suite-menu-sync-sub');
  return {
    kind: dot?.dataset.state || 'idle',
    text: sub?.textContent?.trim() || '',
  };
}

function applyOfflineIndicator() {
  if (navigator.onLine !== false) return;
  const sub = document.getElementById('suite-menu-sync-sub');
  const dot = document.getElementById('suite-user-sync-dot');
  if (!sub && !dot) return;
  const cur = readCurrentSyncState();
  if (cur.text !== '离线中') {
    preOfflineSyncState = cur.kind === 'syncing' ? { kind: 'idle', text: '' } : cur;
  }
  setSuiteSyncStatus('idle', '离线中');
}

function clearOfflineIndicator() {
  if (navigator.onLine === false) return;
  const cur = readCurrentSyncState();
  if (cur.text === '离线中') {
    const prev = preOfflineSyncState;
    preOfflineSyncState = null;
    setSuiteSyncStatus(prev?.kind || 'idle', prev?.text || '');
  } else {
    preOfflineSyncState = null;
  }
}

async function ensurePersistentStorage() {
  if (storagePersistChecked) return;
  storagePersistChecked = true;
  try {
    if (sessionStorage.getItem(STORAGE_PERSIST_KEY)) return;
    sessionStorage.setItem(STORAGE_PERSIST_KEY, '1');
  } catch {
    // Ignore restricted sessionStorage.
  }
  try {
    if (!navigator.storage?.persisted) return;
    const persisted = await navigator.storage.persisted();
    if (!persisted && typeof navigator.storage.persist === 'function') {
      await navigator.storage.persist();
    }
  } catch {
    // Ignore StorageManager failures.
  }
}

function initRuntimeHardening() {
  if (!runtimeHardeningBound) {
    runtimeHardeningBound = true;
    window.addEventListener('error', (event) => {
      handleGlobalRuntimeFailure(event.error, event.message);
    });
    window.addEventListener('unhandledrejection', (event) => {
      handleGlobalRuntimeFailure(event.reason);
    });
    window.addEventListener('offline', applyOfflineIndicator);
    window.addEventListener('online', clearOfflineIndicator);
  }
  ensurePersistentStorage();
}

function showSwUpdateToast(worker) {
  if (!worker) return;
  const mount = () => {
    const existing = document.getElementById('sw-update-toast');
    if (existing) {
      existing._waitingWorker = worker;
      return;
    }
    if (!document.body) return;
    const bar = document.createElement('div');
    bar.id = 'sw-update-toast';
    bar.className = 'sw-update-toast';
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-live', 'polite');
    bar._waitingWorker = worker;
    const label = document.createElement('span');
    label.textContent = '发现新版本';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sw-update-btn';
    btn.textContent = '立即刷新';
    btn.addEventListener('click', () => {
      btn.disabled = true;
      const target = bar._waitingWorker;
      if (!target || target.state === 'redundant' || target.state === 'activated') {
        if (!swReloading) {
          swReloading = true;
          location.reload();
        }
        return;
      }
      target.postMessage({ type: 'SKIP_WAITING' });
    });
    bar.append(label, btn);
    document.body.appendChild(bar);
  };
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });
}

export function registerServiceWorker() {
  initRuntimeHardening();
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  if (swUpdateBound) return;
  swUpdateBound = true;
  swHadController = Boolean(navigator.serviceWorker.controller);

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!swHadController) {
      swHadController = true;
      return;
    }
    if (swReloading) return;
    swReloading = true;
    location.reload();
  });

  navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then((reg) => {
      if (reg.waiting && navigator.serviceWorker.controller) {
        showSwUpdateToast(reg.waiting);
      }
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            showSwUpdateToast(reg.waiting || installing);
          }
        });
      });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) reg.update().catch(() => {});
      });
    })
    .catch(() => {});
}

export async function bootstrapSuiteModule({
  route,
  title,
  parentOnly = false,
  needVaultKey = false,
  onSync = null,
  onBeforeHide = null,
  search = null,
}) {
  registerServiceWorker();

  const saved = await readSession();
  if (!saved) {
    location.replace(accessPath(route));
    return null;
  }

  const local = readLocalVault();
  let session = null;
  let usedLocal = false;

  if (local?.vault) {
    const localKey = saved.rawKey.slice();
    try {
      const opened = await unlockWithContentKey(local.vault, localKey, saved.member);
      opened.rawKey.fill(0);
      session = { contents: opened.contents, rawKey: saved.rawKey, member: opened.member };
      usedLocal = true;
    } catch {
      localKey.fill(0);
    }
  }

  if (!session) {
    let published = null;
    try {
      published = await readPublishedVault();
    } catch {
      published = null;
    }
    if (!published) {
      saved.rawKey.fill(0);
      clearSession();
      location.replace(accessPath(route));
      return null;
    }
    try {
      session = await unlockWithContentKey(published, saved.rawKey, saved.member);
      saveLocalVault(published, fingerprint(published));
    } catch {
      saved.rawKey.fill(0);
      clearSession();
      location.replace(accessPath(route));
      return null;
    }
  }

  const child = isChildMember(session.member);
  if (parentOnly && child) {
    session.rawKey.fill(0);
    location.replace('/');
    return null;
  }

  let writeToken = '';
  let vaultFieldKey = null;
  try {
    const tokenKey = await deriveFamilyTokenKey(session.rawKey);
    const loaded = await loadFamilyWriteToken(tokenKey);
    writeToken = loaded.token || '';
  } catch {
    // Allow read-from-cache mode if token unavailable.
  }

  if (needVaultKey) {
    try {
      vaultFieldKey = await deriveVaultFieldKey(session.rawKey);
    } catch {
      vaultFieldKey = null;
    }
  }

  const store = new FamilyGitHubStore(writeToken, session.member);
  const hasToken = Boolean(writeToken);
  const displayName = memberDisplayName(session.contents, session.member);
  let locked = false;

  const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
  let idleTimer = null;
  let expiryTimer = null;
  let lastActivityAt = Date.now();
  const IDLE_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'scroll'];

  const cleanupTimers = () => {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }
    for (const evt of IDLE_EVENTS) window.removeEventListener(evt, onUserActivity);
    document.removeEventListener('visibilitychange', onVisibilityCheck);
  };

  const lock = () => {
    if (locked) return;
    locked = true;
    cleanupTimers();
    if (activeOnlineHandler) {
      window.removeEventListener('online', activeOnlineHandler);
      activeOnlineHandler = null;
    }
    try { onBeforeHide?.(); } catch {}
    clearSession();
    session?.rawKey.fill(0);
    location.replace(accessPath(route));
  };

  const scheduleIdleLock = () => {
    if (locked) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (Date.now() - lastActivityAt >= IDLE_TIMEOUT_MS) lock();
      else scheduleIdleLock();
    }, IDLE_TIMEOUT_MS);
  };

  function onUserActivity() {
    if (locked) return;
    lastActivityAt = Date.now();
    scheduleIdleLock();
  }

  function onVisibilityCheck() {
    if (locked || document.hidden) return;
    if (Date.now() - lastActivityAt >= IDLE_TIMEOUT_MS) lock();
  }

  if (usedLocal) {
    const bgKey = session.rawKey.slice();
    const localFp = fingerprint(local.vault);
    (async () => {
      try {
        let latest = null;
        try {
          latest = await readPublishedVault();
        } catch {
          return;
        }
        if (!latest || locked) return;
        try {
          const opened = await unlockWithContentKey(latest, bgKey, session.member);
          opened.rawKey.fill(0);
        } catch {
          if (!locked) lock();
          return;
        }
        const nextFp = fingerprint(latest);
        if (nextFp !== localFp) {
          saveLocalVault(latest, nextFp);
        }
      } finally {
        bgKey.fill(0);
      }
    })();
  }

  const remaining = Math.max(0, saved.expires - Date.now());
  if (remaining < 2147483647) {
    expiryTimer = setTimeout(lock, remaining);
  }
  for (const evt of IDLE_EVENTS) {
    window.addEventListener(evt, onUserActivity, { passive: true });
  }
  document.addEventListener('visibilitychange', onVisibilityCheck);
  scheduleIdleLock();

  window.addEventListener('pagehide', () => {
    cleanupTimers();
    try { onBeforeHide?.(); } catch {}
    session?.rawKey.fill(0);
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && locked) location.reload();
  });

  const cachedAvatars = readCachedAvatars();
  const headerEl = document.getElementById('suite-header');
  renderSuiteShellHeader(headerEl, {
    title,
    homeHref: '/',
    onSync,
    member: session.member,
    displayName,
    avatarUrl: cachedAvatars[session.member] || '',
    onLock: lock,
    settingsHref: '/modules/settings/',
    search,
  });
  if (navigator.onLine === false) applyOfflineIndicator();

  if (hasToken) {
    loadAvatars(store, hasToken).then((avatars) => {
      if (!locked) {
        updateSuiteShellAvatar(headerEl, session.member, displayName, avatars[session.member] || '');
      }
    }).catch(() => {});
  }

  const loadingEl = document.getElementById('suite-loading');
  if (loadingEl) loadingEl.hidden = true;
  if (headerEl) headerEl.hidden = false;
  const mainEl = document.getElementById('suite-main');
  if (mainEl) mainEl.hidden = false;

  if (hasToken) {
    const outboxToast = createToastController('toast');
    const trySilentOutboxFlush = async () => {
      if (!hasToken || locked) return;
      try {
        const count = await getOutboxCount();
        if (!count || locked) return;
        setSuiteSyncStatus('syncing', `正在同步 ${count} 条离线记录…`);
        const res = await store.flushOutbox();
        if (locked) return;
        if (res?.flushed > 0 && !res?.pending) {
          setSuiteSyncStatus('ok', `已同步 ${nowTimeHm()}`);
          outboxToast(`已自动同步 ${res.flushed} 条离线记录`);
        } else if (res?.offline) {
          setSuiteSyncStatus('idle', `待同步 ${res.pending} 条`);
        } else if (res?.error) {
          setSuiteSyncStatus('error', '离线同步失败');
        } else if (res?.flushed > 0) {
          setSuiteSyncStatus('idle', `待同步 ${res.pending} 条`);
          outboxToast(`已自动同步 ${res.flushed} 条，剩余 ${res.pending} 条待同步`);
        }
      } catch {
        // Silent background flush should never throw unhandled rejections.
      }
    };
    if (activeOnlineHandler) window.removeEventListener('online', activeOnlineHandler);
    activeOnlineHandler = () => { trySilentOutboxFlush(); };
    window.addEventListener('online', activeOnlineHandler);
    trySilentOutboxFlush();
  }

  return {
    member: session.member,
    role: child ? 'child' : 'parent',
    isChild: child,
    displayName,
    contents: session.contents,
    store,
    hasToken,
    vaultFieldKey,
    lock,
    setSyncStatus: setSuiteSyncStatus,
    setHeaderSearch: (nextSearch) => setSuiteHeaderSearch(headerEl, nextSearch),
    syncHeaderSearch: (val) => syncSuiteHeaderSearch(val),
  };
}
