/**
 * Shared lightweight UI helpers for Family Suite (app_family_suite).
 * Zero external dependencies, safe escaping, top-layer toast/dialog utilities,
 * and shared shell header renderer.
 */

export function el(id) {
  return document.getElementById(id);
}

export function isDesktopPointer() {
  return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(hover: hover) and (pointer: fine)').matches);
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function matchesSearch(fields, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  const list = Array.isArray(fields) ? fields : [fields];
  const hay = list.filter((v) => v !== null && v !== undefined).join(' ').toLowerCase();
  return hay.includes(q);
}

export function emptyStateHtml(query, fallbackText = '暂无记录') {
  const q = String(query ?? '').trim();
  return q ? `未找到与「${escapeHtml(q)}」匹配的记录` : escapeHtml(fallbackText);
}

export function todayIso(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function nowTimeHm(date = new Date()) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function daysUntil(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(String(isoDate))) return null;
  const target = new Date(`${String(isoDate).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - now.getTime()) / 86400000);
}

export function createToastController(elementId = 'toast') {
  let timer = null;
  return function showToast(message, isError = false, durationMs = 3000) {
    const node = typeof elementId === 'string' ? document.getElementById(elementId) : elementId;
    if (!node) return;
    // Mount inside any open modal <dialog> so native top-layer never obscures error feedback.
    const openDialogEl = document.querySelector('dialog[open]');
    const desiredParent = openDialogEl || document.body;
    if (desiredParent && node.parentNode !== desiredParent) {
      desiredParent.appendChild(node);
    }
    node.textContent = String(message ?? '');
    node.classList.toggle('is-error', Boolean(isError));
    node.classList.remove('hidden', 'fam-hidden');
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      node.classList.add('hidden', 'fam-hidden');
      if (node.parentNode !== document.body && document.body) {
        document.body.appendChild(node);
      }
    }, durationMs);
  };
}

const dialogStack = [];
let dialogAutoSeq = 0;
let popstateBound = false;
let ignoreBackPopstate = false;
let ignoreBackTimer = null;

function getDialogToken(dialog) {
  if (dialog.id) return dialog.id;
  if (!dialog.dataset.famDialogToken) {
    dialogAutoSeq += 1;
    dialog.dataset.famDialogToken = `fam-dialog-${dialogAutoSeq}`;
  }
  return dialog.dataset.famDialogToken;
}

function isDialogOpen(dialog) {
  return Boolean(dialog?.open || dialog?.hasAttribute?.('open'));
}

function handleDialogClosed(dialog) {
  if (!dialog || isDialogOpen(dialog)) return;
  const idx = dialogStack.findIndex((entry) => entry.dialog === dialog);
  if (idx < 0) return;
  const [entry] = dialogStack.splice(idx, 1);
  if (entry.closedByPopstate) return;
  if (
    typeof history !== 'undefined'
    && history.state?.__famDialog === entry.token
    && typeof history.back === 'function'
  ) {
    ignoreBackPopstate = true;
    clearTimeout(ignoreBackTimer);
    ignoreBackTimer = setTimeout(() => { ignoreBackPopstate = false; }, 250);
    history.back();
  }
}

function ensurePopstateListener() {
  if (popstateBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  popstateBound = true;
  window.addEventListener('popstate', () => {
    if (ignoreBackPopstate) {
      ignoreBackPopstate = false;
      clearTimeout(ignoreBackTimer);
      return;
    }
    while (dialogStack.length) {
      const top = dialogStack[dialogStack.length - 1];
      if (!isDialogOpen(top.dialog)) {
        dialogStack.pop();
        continue;
      }
      top.closedByPopstate = true;
      closeDialog(top.dialog);
      break;
    }
  });
}

export function openDialog(dialog) {
  if (!dialog) return;
  if (!dialog.dataset.backdropBound) {
    let downOnBackdrop = false;
    dialog.addEventListener('pointerdown', (e) => {
      downOnBackdrop = e.target === dialog;
    });
    dialog.addEventListener('click', (e) => {
      if (downOnBackdrop && e.target === dialog) closeDialog(dialog);
      downOnBackdrop = false;
    });
    dialog.dataset.backdropBound = '1';
  }
  if (!dialog.dataset.closeBound) {
    dialog.addEventListener('close', () => handleDialogClosed(dialog));
    dialog.dataset.closeBound = '1';
  }
  const alreadyTracked = isDialogOpen(dialog) || dialogStack.some((entry) => entry.dialog === dialog);
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
  if (!alreadyTracked) {
    ensurePopstateListener();
    const token = getDialogToken(dialog);
    dialogStack.push({ dialog, token, closedByPopstate: false });
    if (typeof history !== 'undefined' && typeof history.pushState === 'function') {
      const baseState = history.state && typeof history.state === 'object' ? history.state : {};
      history.pushState({ ...baseState, __famDialog: token }, '');
    }
  }
}

export function closeDialog(dialog) {
  if (!dialog) return;
  if (typeof dialog.close === 'function' && dialog.open) {
    dialog.close();
  } else {
    dialog.removeAttribute?.('open');
  }
  handleDialogClosed(dialog);
}

export async function copyText(text) {
  const value = String(text ?? '');
  if (!value) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fallback below.
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.className = 'fam-sr-copy';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

import { renderAvatarHtml } from './avatars.js?v=67';

const ROLE_LABELS = Object.freeze({ Jonathan: '家长 · 管理员', ShinyRyo: '家长', Jerry: '小朋友' });

function syncShellHeightVar(container) {
  if (!container || typeof document === 'undefined') return;
  const h = Math.round(container.getBoundingClientRect().height || 0);
  if (h > 0) {
    document.documentElement.style.setProperty('--project-shell-height', `${h}px`);
  }
}

function formatSyncMeta(kind, text) {
  const state = ['idle', 'ok', 'syncing', 'error'].includes(kind) ? kind : 'idle';
  const cleanText = String(text || '').trim();
  let sub;
  if (state === 'syncing') sub = cleanText || '同步中…';
  else if (state === 'error') sub = cleanText || '同步失败';
  else if (state === 'ok') sub = cleanText || '已同步';
  else sub = cleanText || '就绪';
  return { state, sub };
}

function buildUserMenuHtml({ member = '', displayName = '', avatarUrl = '', hasSync = false, settingsHref = '/modules/settings/' }) {
  const label = String(displayName || member || '成员').trim();
  const roleLabel = ROLE_LABELS[member] || '家庭成员';
  return `
    <div class="suite-user-wrap">
      <button
        id="suite-user-btn"
        class="suite-user-btn"
        type="button"
        aria-haspopup="menu"
        aria-expanded="false"
        aria-controls="suite-user-menu"
        aria-label="${escapeHtml(label)} · 账号与同步菜单"
        title="${escapeHtml(label)}"
      >
        <span class="suite-user-avatar-slot">${renderAvatarHtml(member, label, avatarUrl, 'suite-avatar-sm')}</span>
        <span id="suite-user-sync-dot" class="suite-user-sync-dot" data-state="idle" aria-hidden="true"></span>
      </button>
      <div id="suite-user-menu" class="suite-user-menu" role="menu" aria-labelledby="suite-user-btn" hidden>
        <div class="suite-menu-head">
          <span class="suite-menu-avatar-slot">${renderAvatarHtml(member, label, avatarUrl, 'suite-avatar-md')}</span>
          <div class="suite-menu-user-meta">
            <strong class="suite-menu-name">${escapeHtml(label)}</strong>
            <span class="suite-menu-role">${escapeHtml(roleLabel)}</span>
          </div>
        </div>
        <div class="suite-menu-sep" role="separator"></div>
        ${hasSync ? `
          <button id="suite-menu-sync" class="suite-menu-item" type="button" role="menuitem" data-state="idle">
            <svg class="suite-menu-sync-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
              <path d="M3 3v5h5"/>
              <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/>
              <path d="M16 16h5v5"/>
            </svg>
            <span class="suite-menu-item-body">
              <span class="suite-menu-item-label">刷新同步</span>
              <span id="suite-menu-sync-sub" class="suite-menu-item-sub">就绪</span>
            </span>
          </button>
        ` : ''}
        <a id="suite-menu-settings" class="suite-menu-item" href="${escapeHtml(settingsHref)}" role="menuitem">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3"/>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>
          </svg>
          <span class="suite-menu-item-body">
            <span class="suite-menu-item-label">系统设置</span>
          </span>
        </a>
        <div class="suite-menu-sep" role="separator"></div>
        <button id="suite-menu-lock" class="suite-menu-item suite-menu-lock" type="button" role="menuitem">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
            <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
          </svg>
          <span class="suite-menu-item-body">
            <span class="suite-menu-item-label">锁定设备</span>
          </span>
        </button>
      </div>
    </div>`;
}

function bindUserMenuEvents(container, { onSync = null, onLock = null, settingsHref = '/modules/settings/' }, signal) {
  const wrap = container.querySelector('.suite-user-wrap');
  const userBtn = container.querySelector('#suite-user-btn');
  const menu = container.querySelector('#suite-user-menu');
  if (!wrap || !userBtn || !menu) return;

  const setOpen = (open) => {
    menu.hidden = !open;
    userBtn.setAttribute('aria-expanded', String(open));
  };

  userBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const nextOpen = menu.hidden;
    if (nextOpen) {
      const shellBar = container.closest('.project-shell-bar') || container;
      const searchDrawer = shellBar.querySelector('#suite-header-search');
      if (searchDrawer && !searchDrawer.hidden) {
        searchDrawer.hidden = true;
        shellBar.classList.remove('has-search-open');
        shellBar.querySelector('#suite-search-toggle')?.setAttribute('aria-expanded', 'false');
        syncShellHeightVar(shellBar);
      }
    }
    setOpen(nextOpen);
  }, { signal });

  container.querySelector('#suite-menu-sync')?.addEventListener('click', () => {
    setOpen(false);
    if (typeof onSync === 'function') onSync();
  }, { signal });

  container.querySelector('#suite-menu-settings')?.addEventListener('click', (e) => {
    setOpen(false);
    const curNorm = location.pathname.replace(/\/index\.html$/, '/');
    const targetNorm = String(settingsHref || '/modules/settings/').split('?')[0];
    if (curNorm === targetNorm) {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, { signal });

  container.querySelector('#suite-menu-lock')?.addEventListener('click', () => {
    setOpen(false);
    if (typeof onLock === 'function') onLock();
  }, { signal });

  document.addEventListener('click', (e) => {
    if (!menu.hidden && !wrap.contains(e.target)) setOpen(false);
  }, { signal });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      e.stopPropagation();
      setOpen(false);
      userBtn.focus();
    }
  }, { signal });
}

export function renderSuiteUserMenu(container, opts = {}) {
  if (!container) return;
  container._suiteMenuAbort?.abort();
  const ac = new AbortController();
  container._suiteMenuAbort = ac;
  const {
    member = '',
    displayName = '',
    avatarUrl = '',
    onSync = null,
    onLock = null,
    settingsHref = '/modules/settings/',
  } = opts;
  container.innerHTML = buildUserMenuHtml({
    member,
    displayName,
    avatarUrl,
    hasSync: typeof onSync === 'function',
    settingsHref,
  });
  bindUserMenuEvents(container, { onSync, onLock, settingsHref }, ac.signal);
}

export function updateSuiteShellAvatar(container, member, displayName, avatarUrl = '') {
  const root = container || document;
  const label = String(displayName || member || '成员').trim();
  const btnSlot = root.querySelector('.suite-user-avatar-slot');
  if (btnSlot) btnSlot.innerHTML = renderAvatarHtml(member, label, avatarUrl, 'suite-avatar-sm');
  const menuSlot = root.querySelector('.suite-menu-avatar-slot');
  if (menuSlot) menuSlot.innerHTML = renderAvatarHtml(member, label, avatarUrl, 'suite-avatar-md');
  const nameEl = root.querySelector('.suite-menu-name');
  if (nameEl) nameEl.textContent = label;
  const userBtn = root.querySelector('#suite-user-btn');
  if (userBtn) {
    userBtn.title = label;
    userBtn.setAttribute('aria-label', `${label} · 账号与同步菜单`);
  }
}

export function syncSuiteHeaderSearch(value = '') {
  const clean = String(value ?? '');
  const input = document.getElementById('suite-search-input');
  const clearBtn = document.getElementById('suite-search-clear');
  const toggleBtn = document.getElementById('suite-search-toggle');
  const dot = toggleBtn?.querySelector('.suite-search-dot');
  if (input && input.value !== clean) input.value = clean;
  const hasVal = clean.trim().length > 0;
  if (clearBtn) clearBtn.hidden = !clean.length;
  if (dot) dot.hidden = !hasVal;
  toggleBtn?.classList.toggle('has-value', hasVal);
}

export function setSuiteHeaderSearch(container, search = null) {
  const header = container || document.getElementById('suite-header');
  if (!header) return;
  if (!search) {
    header._suiteSearchCfg = null;
    const toggle = header.querySelector('#suite-search-toggle');
    const drawer = header.querySelector('#suite-header-search');
    if (toggle) {
      toggle.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
    }
    if (drawer) drawer.hidden = true;
    header.classList.remove('has-search-open');
    syncShellHeightVar(header);
    return;
  }

  header._suiteSearchCfg = search;
  const tools = header.querySelector('.project-shell-tools');
  if (!tools) return;

  let toggle = header.querySelector('#suite-search-toggle');
  let drawer = header.querySelector('#suite-header-search');
  if (!toggle || !drawer) {
    header._suiteSearchAbort?.abort();
    const ac = new AbortController();
    header._suiteSearchAbort = ac;

    const btnWrap = document.createElement('div');
    btnWrap.innerHTML = `
      <button
        id="suite-search-toggle"
        class="suite-shell-icon-btn"
        type="button"
        aria-expanded="false"
        aria-controls="suite-header-search"
        aria-label="${escapeHtml(search.ariaLabel || '搜索')}"
        title="${escapeHtml(search.ariaLabel || '搜索')}"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7"/>
          <path d="m20 20-3.5-3.5"/>
        </svg>
        <span class="suite-search-dot" aria-hidden="true" hidden></span>
      </button>`;
    toggle = btnWrap.firstElementChild;
    tools.insertBefore(toggle, tools.firstElementChild);

    const drawerWrap = document.createElement('div');
    drawerWrap.innerHTML = `
      <div id="suite-header-search" class="suite-header-search" hidden>
        <label class="suite-header-search-box" for="suite-search-input">
          <svg class="suite-header-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7"/>
            <path d="m20 20-3.5-3.5"/>
          </svg>
          <input id="suite-search-input" type="search" autocomplete="off">
          <button id="suite-search-clear" class="suite-search-action" type="button" aria-label="清空搜索" title="清空" hidden>清空</button>
        </label>
        <button id="suite-search-close" class="suite-search-close" type="button" aria-label="收起搜索" title="收起搜索">关闭</button>
      </div>`;
    drawer = drawerWrap.firstElementChild;
    header.appendChild(drawer);

    const input = drawer.querySelector('#suite-search-input');
    const clearBtn = drawer.querySelector('#suite-search-clear');
    const closeBtn = drawer.querySelector('#suite-search-close');

    const setSearchOpen = (open) => {
      drawer.hidden = !open;
      header.classList.toggle('has-search-open', open);
      toggle.setAttribute('aria-expanded', String(open));
      if (open) {
        const menu = header.querySelector('#suite-user-menu');
        const userBtn = header.querySelector('#suite-user-btn');
        if (menu && !menu.hidden) {
          menu.hidden = true;
          userBtn?.setAttribute('aria-expanded', 'false');
        }
      }
      syncShellHeightVar(header);
      if (open) requestAnimationFrame(() => input.focus());
    };

    toggle.addEventListener('click', () => setSearchOpen(drawer.hidden), { signal: ac.signal });
    closeBtn.addEventListener('click', () => {
      setSearchOpen(false);
      toggle.focus();
    }, { signal: ac.signal });
    clearBtn.addEventListener('click', () => {
      input.value = '';
      syncSuiteHeaderSearch('');
      input.focus();
      const cfg = header._suiteSearchCfg;
      if (cfg?.onClear) cfg.onClear();
      else cfg?.onInput?.('');
    }, { signal: ac.signal });
    input.addEventListener('input', (e) => {
      syncSuiteHeaderSearch(input.value);
      if (e.isComposing) return;
      header._suiteSearchCfg?.onInput?.(input.value, e);
    }, { signal: ac.signal });
    input.addEventListener('compositionend', (e) => {
      syncSuiteHeaderSearch(input.value);
      header._suiteSearchCfg?.onInput?.(input.value, e);
    }, { signal: ac.signal });
    drawer.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen(false);
        toggle.focus();
      }
    }, { signal: ac.signal });
  }

  toggle.hidden = false;
  const label = search.ariaLabel || '搜索';
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
  const input = drawer.querySelector('#suite-search-input');
  if (input) {
    input.placeholder = search.placeholder || '搜索…';
    input.setAttribute('aria-label', label);
    if (typeof search.value === 'string' && document.activeElement !== input) {
      syncSuiteHeaderSearch(search.value);
    }
  }
}

export function renderSuiteShellHeader(container, {
  title,
  homeHref = '/',
  onSync = null,
  member = '',
  displayName = '',
  avatarUrl = '',
  onLock = null,
  settingsHref = '/modules/settings/',
  search = null,
} = {}) {
  if (!container) return;
  container._suiteShellAbort?.abort();
  const ac = new AbortController();
  container._suiteShellAbort = ac;

  container.className = 'project-shell-bar';
  container.innerHTML = `
    <div class="project-shell-identity">
      <a class="project-shell-home project-shell-action" href="${escapeHtml(homeHref)}" title="返回 Family Suite" aria-label="返回 Family Suite">
        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>
          <path d="M9 21v-7h6v7"/>
        </svg>
      </a>
      <h1 class="project-shell-title"><b>${escapeHtml(title)}</b></h1>
    </div>
    <div class="project-shell-tools"></div>
  `;

  const toolsEl = container.querySelector('.project-shell-tools');
  renderSuiteUserMenu(toolsEl, { member, displayName, avatarUrl, onSync, onLock, settingsHref });
  setSuiteHeaderSearch(container, search);

  if (typeof ResizeObserver === 'function') {
    container._suiteResizeObserver?.disconnect();
    const ro = new ResizeObserver(() => syncShellHeightVar(container));
    ro.observe(container);
    container._suiteResizeObserver = ro;
  }
  requestAnimationFrame(() => syncShellHeightVar(container));
}

export function updateShellSyncButton(target = 'suite-sync-btn', kind = 'idle', text = '') {
  const { state, sub } = formatSyncMeta(kind, text);
  const dot = document.getElementById('suite-user-sync-dot');
  if (dot) dot.dataset.state = state;

  const menuSync = document.getElementById('suite-menu-sync');
  if (menuSync) {
    menuSync.dataset.state = state;
    if (state === 'syncing') menuSync.setAttribute('aria-busy', 'true');
    else menuSync.removeAttribute('aria-busy');
  }
  const menuSub = document.getElementById('suite-menu-sync-sub');
  if (menuSub) menuSub.textContent = sub;

  const userBtn = document.getElementById('suite-user-btn');
  if (userBtn) {
    const name = document.querySelector('.suite-menu-name')?.textContent?.trim() || '成员';
    const desc = `${name} · 同步状态：${sub}`;
    userBtn.title = desc;
    userBtn.setAttribute('aria-label', `${desc} · 打开菜单`);
  }

  const directBtn = typeof target === 'string' ? document.getElementById(target) : target;
  if (directBtn && directBtn !== userBtn && directBtn !== menuSync) {
    directBtn.dataset.state = state;
    if (state === 'syncing') directBtn.setAttribute('aria-busy', 'true');
    else directBtn.removeAttribute('aria-busy');
    directBtn.title = sub;
    directBtn.setAttribute('aria-label', sub);
  }
}
