/**
 * Shared bootstrap module for all 9 app_family_suite modules.
 * Handles session verification, role guard, FamilyGitHubStore initialization,
 * header rendering, SW registration, pre-auth flash concealment, and lock/pagehide cleanup.
 */
import { clearSession, readSession } from './session.js?v=61';
import { DEFAULT_USERNAMES, isChildMember, memberDisplayName, unlockWithContentKey } from './vault.js?v=61';
import { accessPath } from './routes.js?v=61';
import { fingerprint, readLocalVault, readPublishedVault, saveLocalVault } from './vault-store.js?v=61';
import { FamilyGitHubStore, getOutboxCount, parseJsonl, sortEvents } from './family-db.js?v=61';
import { deriveFamilyTokenKey, loadFamilyWriteToken } from './write-token.js?v=61';
import { deriveVaultFieldKey } from './vault-crypto.js?v=61';
import { loadAvatars, readCachedAvatars } from './avatars.js?v=61';
import {
  createToastController, nowTimeHm, renderSuiteShellHeader, setSuiteHeaderSearch,
  syncSuiteHeaderSearch, updateShellSyncButton, updateSuiteShellAvatar,
} from './family-ui.js?v=61';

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

function showSwUpdateToast() {
  if (document.getElementById('sw-update-toast') || !document.body) return;
  const bar = document.createElement('div');
  bar.id = 'sw-update-toast';
  bar.className = 'sw-update-toast';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');
  const label = document.createElement('span');
  label.textContent = '已更新到新版';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sw-update-btn';
  btn.textContent = '立即刷新';
  btn.addEventListener('click', () => location.reload());
  bar.append(label, btn);
  document.body.appendChild(bar);
}

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  if (!swUpdateBound) {
    swUpdateBound = true;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) showSwUpdateToast();
    });
  }
  navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then((reg) => {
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
