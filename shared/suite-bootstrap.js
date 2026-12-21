/**
 * Shared bootstrap module for all 9 app_family_suite modules.
 * Handles session verification, role guard, FamilyGitHubStore initialization,
 * header rendering, sync badge updates, LWW shard replay, and lock/pagehide cleanup.
 */
import { clearSession, readSession } from '/family/session.js?v=2';
import { DEFAULT_USERNAMES, isChildMember, memberDisplayName, unlockWithContentKey } from '/family/vault.js?v=1';
import { accessPath } from '/family/routes.js?v=1';
import { readLocalVault, readPublishedVault } from '/family/vault-store.js?v=1';
import { FamilyGitHubStore, parseJsonl, sortEvents } from '/family/family-db.js?v=1';
import { deriveFamilyTokenKey, loadFamilyWriteToken } from '/family/write-token.js?v=1';
import { createToastController, renderSettingsTab, renderSuiteShellHeader } from '/family/family-ui.js?v=2';

export { createToastController, parseJsonl, renderSettingsTab, sortEvents };

export function displayMemberName(code, contents = null) {
  if (code === 'family') return '全家';
  if (code === 'import') return '导入';
  return memberDisplayName(contents, code);
}

export function memberOptions(contents = null, { includeFamily = false } = {}) {
  const list = [];
  if (includeFamily) list.push({ value: 'family', label: '全家' });
  for (const code of ['J', 'Z', 'S']) {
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
  const files = await store.readCachedPrefix(`${dirPrefix}/`);
  const out = [];
  for (const f of files) {
    if (f.path.endsWith('.jsonl')) {
      out.push(...parseJsonl(f.text, f.path));
    }
  }
  return out;
}

let lastSyncText = '就绪';
let lastSyncKind = 'idle';

export function getLastSyncText() {
  return lastSyncText;
}

export function setSuiteSyncStatus(kind, text) {
  lastSyncKind = kind;
  lastSyncText = text;
  const badge = document.getElementById('settings-sync-status');
  if (!badge) return;
  badge.textContent = text;
  badge.className = 'fam-badge';
  if (kind === 'ok') badge.classList.add('fam-badge-success');
  else if (kind === 'syncing') badge.classList.add('fam-badge-accent');
  else if (kind === 'error') badge.classList.add('fam-badge-danger');
}

export async function bootstrapSuiteModule({
  route,
  title,
  parentOnly = false,
  onSync = null,
}) {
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
    location.replace('/family/');
    return null;
  }

  let writeToken = '';
  try {
    const tokenKey = await deriveFamilyTokenKey(session.rawKey);
    const loaded = await loadFamilyWriteToken(tokenKey);
    writeToken = loaded.token || '';
  } catch {
    // Allow read-from-cache mode if token unavailable.
  }

  const store = new FamilyGitHubStore(writeToken, session.member);
  const displayName = memberDisplayName(session.contents, session.member);

  const lock = () => {
    clearSession();
    session?.rawKey.fill(0);
    location.replace(accessPath(route));
  };

  const remaining = Math.max(0, saved.expires - Date.now());
  if (remaining < 2147483647) {
    setTimeout(lock, remaining);
  }
  window.addEventListener('pagehide', () => {
    session?.rawKey.fill(0);
  });

  const headerEl = document.getElementById('suite-header');
  renderSuiteShellHeader(headerEl, {
    title,
    displayName,
    homeHref: '/family/',
  });

  return {
    member: session.member,
    role: child ? 'child' : 'parent',
    isChild: child,
    displayName,
    contents: session.contents,
    store,
    hasToken: Boolean(writeToken),
    lock,
    onSync,
    setSyncStatus: setSuiteSyncStatus,
    renderSettings(container) {
      renderSettingsTab(container, {
        moduleName: title,
        syncText: lastSyncText,
        onSync,
        onLock: lock,
      });
      setSuiteSyncStatus(lastSyncKind, lastSyncText);
    },
  };
}
