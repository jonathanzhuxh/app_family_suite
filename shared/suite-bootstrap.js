/**
 * Shared bootstrap module for all 9 app_family_suite modules.
 * Handles session verification, role guard, FamilyGitHubStore initialization,
 * header rendering, SW registration, pre-auth flash concealment, and lock/pagehide cleanup.
 */
import { clearSession, readSession } from './session.js?v=10';
import { DEFAULT_USERNAMES, isChildMember, memberDisplayName, unlockWithContentKey } from './vault.js?v=10';
import { accessPath } from './routes.js?v=16';
import { readLocalVault, readPublishedVault } from './vault-store.js?v=10';
import { FamilyGitHubStore, parseJsonl, sortEvents } from './family-db.js?v=10';
import { deriveFamilyTokenKey, loadFamilyWriteToken } from './write-token.js?v=10';
import { deriveVaultFieldKey } from './vault-crypto.js?v=10';
import { createToastController, renderSuiteShellHeader, updateShellSyncButton } from './family-ui.js?v=10';

export { createToastController };

export function displayMemberName(code, contents = null) {
  if (code === 'family') return '全家';
  if (code === 'import') return '导入';
  return memberDisplayName(contents, code);
}

export function memberOptions(contents = null, { includeFamily = false, includeChild = true } = {}) {
  const list = [];
  if (includeFamily) list.push({ value: 'family', label: '全家' });
  const codes = includeChild ? ['J', 'Z', 'S'] : ['Z', 'S'];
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
        updated_by: ev.updated_by || 'Z',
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

export async function bootstrapSuiteModule({
  route,
  title,
  parentOnly = false,
  needVaultKey = false,
  onSync = null,
  onBeforeHide = null,
}) {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }

  const saved = await readSession();
  if (!saved) {
    location.replace(accessPath(route));
    return null;
  }

  let vault = null;
  const local = readLocalVault();
  try {
    vault = await readPublishedVault();
  } catch {
    vault = local?.vault ?? null;
  }
  if (!vault) {
    saved.rawKey.fill(0);
    clearSession();
    location.replace(accessPath(route));
    return null;
  }

  let session;
  try {
    session = await unlockWithContentKey(vault, saved.rawKey, saved.member);
  } catch {
    saved.rawKey.fill(0);
    clearSession();
    location.replace(accessPath(route));
    return null;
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
  const displayName = memberDisplayName(session.contents, session.member);
  let locked = false;

  const lock = () => {
    locked = true;
    try { onBeforeHide?.(); } catch {}
    clearSession();
    session?.rawKey.fill(0);
    location.replace(accessPath(route));
  };

  const remaining = Math.max(0, saved.expires - Date.now());
  if (remaining < 2147483647) {
    setTimeout(lock, remaining);
  }
  window.addEventListener('pagehide', () => {
    try { onBeforeHide?.(); } catch {}
    session?.rawKey.fill(0);
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && locked) location.reload();
  });

  const headerEl = document.getElementById('suite-header');
  renderSuiteShellHeader(headerEl, {
    title,
    displayName,
    homeHref: '/',
    onSync,
  });

  const loadingEl = document.getElementById('suite-loading');
  if (loadingEl) loadingEl.hidden = true;
  if (headerEl) headerEl.hidden = false;
  const mainEl = document.getElementById('suite-main');
  if (mainEl) mainEl.hidden = false;

  return {
    member: session.member,
    role: child ? 'child' : 'parent',
    isChild: child,
    displayName,
    contents: session.contents,
    store,
    hasToken: Boolean(writeToken),
    vaultFieldKey,
    lock,
    setSyncStatus: setSuiteSyncStatus,
  };
}
