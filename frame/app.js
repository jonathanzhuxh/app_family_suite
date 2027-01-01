import { isChildMember, memberDisplayName, unlockWithContentKey } from './vault.js?v=54';
import { accessPath, FAMILY_APPS, FAMILY_MODULE_GROUPS, FAMILY_MODULES, safeRoute } from './routes.js?v=54';
import { clearSession, readSession } from './session.js?v=54';
import { fingerprint as archiveFingerprint, readLocalVault, readPublishedVault, saveLocalVault } from './vault-store.js?v=54';
import { escapeHtml, renderSuiteUserMenu, updateShellSyncButton, updateSuiteShellAvatar } from './family-ui.js?v=54';
import { loadAvatars, readCachedAvatars } from './avatars.js?v=54';
import { FamilyGitHubStore } from './family-db.js?v=54';
import { deriveFamilyTokenKey, loadFamilyWriteToken } from './write-token.js?v=54';
import { createHomeDashboard } from './home-dashboard.js?v=54';
import { maybePlaySeasonalFx, stopSeasonalFx } from '../assets/seasonal-fx.js?v=54';

const el = (id) => document.getElementById(id);
let vault = null;
let publishedVault = null;
let vaultBase = null;
let checkingPublication = false;
let session = null;
let expiryTimer = null;
let ready = false;
let generation = 0;
let dashboardCtrl = null;

const CARD_ICONS = Object.freeze({
  finance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5"/><path d="M16 14h2"/></svg>',
  storage: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  weather: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
  wishlist: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 2.65 5.36 5.91.86-4.28 4.17 1.01 5.89L12 16.5l-5.29 2.78 1.01-5.89L3.44 9.22l5.91-.86Z"/></svg>',
  outings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>',
  tasks: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4"/><path d="M16 2v4"/><path d="m9 14 2 2 4-4"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M8 2v4"/><path d="M16 2v4"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/></svg>',
  boards: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
  journal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/><path d="M8 7h8"/><path d="M8 11h6"/></svg>',
  health: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M8 11h2l1.5-2.5L13 13l1.5-2H16"/></svg>',
  vault: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/><path d="M7 15h4"/></svg>',
  contact: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="10" r="2.5"/><path d="M8.5 16.5a3.5 3.5 0 0 1 7 0"/><path d="M2 8h2"/><path d="M2 12h2"/><path d="M2 16h2"/></svg>',
  guide: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>',
  feedback: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v4"/><path d="M12 14h.01"/></svg>',
});

function legacyRoute() {
  return safeRoute(location.hash.slice(1));
}

function hasLocalChanges() {
  return Boolean(vault && archiveFingerprint(vault) !== vaultBase);
}

function renderCard(item) {
  const iconSvg = CARD_ICONS[item.slug] || '';
  return `
    <a class="proj-card fam-compact-card" href="${escapeHtml(item.path)}">
      <div class="fam-card-head">
        <span class="fam-card-icon fam-icon-${escapeHtml(item.slug)}" aria-hidden="true">${iconSvg}</span>
        <h3 class="proj-title">${escapeHtml(item.title)}</h3>
      </div>
      <p class="proj-desc">${escapeHtml(item.subtitle)}</p>
    </a>`;
}

function renderModules() {
  const container = el('module-groups');
  if (!container || !session) return;
  const child = isChildMember(session.member);
  const allowed = child ? FAMILY_MODULES.filter((m) => m.childAllowed) : FAMILY_MODULES;
  container.innerHTML = FAMILY_MODULE_GROUPS.map((group) => {
    const items = allowed.filter((m) => m.group === group.id);
    if (!items.length) return '';
    const gridClass = group.cols === 4 ? 'home-grid-4' : 'home-grid-3';
    return `
      <section class="section-group" data-group="${escapeHtml(group.id)}">
        <div class="group-header">
          <h2 class="group-label">${escapeHtml(group.title)}</h2>
        </div>
        <div class="grid family-card-grid ${gridClass}">${items.map((m) => renderCard(m)).join('')}</div>
      </section>`;
  }).filter(Boolean).join('');
}

function render() {
  const unlocked = Boolean(session);
  el('space-loading').hidden = unlocked;
  el('space-header').hidden = !unlocked;
  el('family-nav').hidden = !unlocked;
  el('dashboard').hidden = !unlocked;
  el('pending-changes').hidden = !unlocked || !hasLocalChanges();
  if (unlocked) {
    const displayName = memberDisplayName(session.contents, session.member);
    const cachedAvatars = readCachedAvatars();
    renderSuiteUserMenu(el('family-nav'), {
      member: session.member,
      displayName,
      avatarUrl: cachedAvatars[session.member] || '',
      onSync: () => dashboardCtrl?.refresh(),
      onLock: lock,
      settingsHref: '/settings/',
    });
    const pendingLink = el('pending-changes')?.querySelector('a');
    if (pendingLink) {
      pendingLink.href = session.member === 'Z' ? '/settings/?tab=admin' : '/settings/?tab=profile';
    }
    renderModules();
  }
}

function conceal() {
  dashboardCtrl?.destroy();
  dashboardCtrl = null;
  stopSeasonalFx();
  clearTimeout(expiryTimer);
  generation += 1;
  session?.rawKey.fill(0);
  session = null;
  render();
}

function lock() {
  clearSession();
  conceal();
  location.replace(accessPath(''));
}

async function checkPublication() {
  if (!ready || checkingPublication || document.hidden) return;
  checkingPublication = true;
  try {
    const latest = await readPublishedVault();
    if (!latest) return;
    const fp = archiveFingerprint(latest);
    if (fp === archiveFingerprint(publishedVault)) return;
    publishedVault = latest;
    if (fp === archiveFingerprint(vault)) {
      vaultBase = fp;
      saveLocalVault(vault, vaultBase);
      render();
    }
  } catch {
    // Keep current state until next check succeeds.
  } finally {
    checkingPublication = false;
  }
}

async function startDashboard(opened) {
  let writeToken = '';
  try {
    const tokenKey = await deriveFamilyTokenKey(opened.rawKey);
    const loaded = await loadFamilyWriteToken(tokenKey);
    writeToken = loaded.token || '';
  } catch {
    writeToken = '';
  }
  if (!session) return;
  const hasToken = Boolean(writeToken);
  const store = new FamilyGitHubStore(writeToken, opened.member);
  if (hasToken) {
    loadAvatars(store, true).then((avatars) => {
      if (session) {
        updateSuiteShellAvatar(
          el('family-nav'),
          opened.member,
          memberDisplayName(opened.contents, opened.member),
          avatars[opened.member] || '',
        );
      }
    }).catch(() => {});
  }
  dashboardCtrl?.destroy();
  dashboardCtrl = createHomeDashboard({
    container: el('home-dashboard'),
    store,
    hasToken,
    isChild: isChildMember(opened.member),
    contents: opened.contents,
    onSyncState: (kind, text) => updateShellSyncButton('suite-user-sync', kind, text),
  });
  await dashboardCtrl.load();
}

async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }
  const route = legacyRoute();
  if (route === 'settings') {
    location.replace('/settings/');
    return;
  }
  const saved = await readSession();
  if (!saved) {
    location.replace(accessPath(route));
    return;
  }
  if (FAMILY_APPS.has(route)) {
    saved.rawKey.fill(0);
    location.replace(FAMILY_APPS.get(route));
    return;
  }
  const local = readLocalVault();
  try {
    publishedVault = await readPublishedVault();
    ready = true;
    vaultBase = archiveFingerprint(publishedVault);
    vault = local && local.base === vaultBase ? local.vault : publishedVault;
  } catch {
    vault = local?.vault ?? null;
    vaultBase = local?.base ?? null;
  }
  const started = generation;
  try {
    if (!vault) throw new Error('Missing family vault');
    const opened = await unlockWithContentKey(vault, saved.rawKey, saved.member);
    if (started !== generation) {
      opened.rawKey.fill(0);
      return;
    }
    session = opened;
    const remaining = Math.max(0, saved.expires - Date.now());
    if (remaining < 2147483647) {
      expiryTimer = setTimeout(lock, remaining);
    }
    render();
    startDashboard(opened);
    maybePlaySeasonalFx();
  } catch {
    saved.rawKey.fill(0);
    clearSession();
    location.replace(accessPath(''));
  }
}

window.addEventListener('hashchange', () => {
  const route = legacyRoute();
  if (route === 'settings') location.replace('/settings/');
  else if (FAMILY_APPS.has(route)) location.replace(FAMILY_APPS.get(route));
});
window.addEventListener('pagehide', conceal);
window.addEventListener('pageshow', (event) => {
  if (event.persisted && !session) location.reload();
});
window.addEventListener('focus', checkPublication);
document.addEventListener('visibilitychange', checkPublication);

init();
