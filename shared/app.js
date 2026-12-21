import { isChildMember, memberDisplayName, unlockWithContentKey } from './vault.js?v=1';
import { accessPath, FAMILY_APPS, FAMILY_MODULES, FAMILY_SYSTEM_CARDS, safeRoute } from './routes.js?v=4';
import { clearSession, readSession } from './session.js?v=2';
import { fingerprint as archiveFingerprint, readLocalVault, readPublishedVault, saveLocalVault } from './vault-store.js?v=1';
import { escapeHtml } from './family-ui.js?v=3';

const el = (id) => document.getElementById(id);
let vault = null;
let publishedVault = null;
let vaultBase = null;
let checkingPublication = false;
let session = null;
let expiryTimer = null;
let ready = false;
let generation = 0;

const CARD_ICONS = Object.freeze({
  finance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5"/><path d="M16 14h2"/></svg>',
  storage: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  weather: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
  wishlist: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 2.65 5.36 5.91.86-4.28 4.17 1.01 5.89L12 16.5l-5.29 2.78 1.01-5.89L3.44 9.22l5.91-.86Z"/></svg>',
  tasks: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4"/><path d="M16 2v4"/><path d="m9 14 2 2 4-4"/></svg>',
  journal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/><path d="M8 7h8"/><path d="M8 11h6"/></svg>',
  health: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M8 11h2l1.5-2.5L13 13l1.5-2H16"/></svg>',
  vault: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/><path d="M7 15h4"/></svg>',
  orbit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m14.8 9.2-1.9 5.7-5.7 1.9 1.9-5.7Z"/></svg>',
  account: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M3 19a6 6 0 0 1 12 0"/><path d="M17 11a2.5 2.5 0 1 0 0-5"/><path d="M21 19a4.5 4.5 0 0 0-4-4.47"/></svg>',
  security: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9.5 12 1.8 1.8 3.7-3.8"/></svg>',
  sync: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>',
});

function legacyRoute() {
  return safeRoute(location.hash.slice(1));
}

function hasLocalChanges() {
  return Boolean(vault && archiveFingerprint(vault) !== vaultBase);
}

function renderCard(item, subtitleOverride = null) {
  const subtitle = subtitleOverride ?? item.subtitle;
  const iconSvg = CARD_ICONS[item.slug] || '';
  return `
    <a class="proj-card fam-compact-card" href="${escapeHtml(item.path)}">
      <div class="fam-card-head">
        <span class="fam-card-icon fam-icon-${escapeHtml(item.slug)}" aria-hidden="true">${iconSvg}</span>
        <h3 class="proj-title">${escapeHtml(item.title)}</h3>
      </div>
      <p class="proj-desc">${escapeHtml(subtitle)}</p>
    </a>`;
}

function renderModules() {
  const grid = el('module-grid');
  if (!grid || !session) return;
  const child = isChildMember(session.member);
  const modules = child ? FAMILY_MODULES.filter((m) => m.childAllowed) : FAMILY_MODULES;
  grid.innerHTML = modules
    .map((m) => renderCard(m, child && m.slug === 'finance' ? '我的小小存钱罐' : m.subtitle))
    .join('');
}

function renderSystemCards() {
  const grid = el('system-grid');
  if (!grid || !session) return;
  const child = isChildMember(session.member);
  const cards = child ? FAMILY_SYSTEM_CARDS.filter((c) => c.childAllowed) : FAMILY_SYSTEM_CARDS;
  grid.innerHTML = cards.map((c) => renderCard(c)).join('');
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
    if (el('member-badge')) {
      el('member-badge').textContent = `当前成员：${displayName}`;
    }
    renderModules();
    renderSystemCards();
  }
}

function conceal() {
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
  } catch {
    saved.rawKey.fill(0);
    clearSession();
    location.replace(accessPath(''));
  }
}

el('lock')?.addEventListener('click', lock);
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
