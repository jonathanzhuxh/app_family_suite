/**
 * Shared lightweight UI helpers for Family Suite (app_family_suite).
 * Zero external dependencies, safe escaping, top-layer toast/dialog utilities,
 * and shared shell header renderer.
 */

export function el(id) {
  return document.getElementById(id);
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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

export function renderSuiteShellHeader(container, { title, homeHref = '/', onSync = null }) {
  if (!container) return;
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
    <div class="project-shell-tools">
      <button id="suite-sync-btn" class="project-shell-sync" type="button" data-state="idle" title="同步状态：就绪 · 点击立即同步" aria-label="同步数据">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
          <path d="M3 3v5h5"/>
          <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/>
          <path d="M16 16h5v5"/>
        </svg>
      </button>
    </div>
  `;
  if (typeof onSync === 'function') {
    container.querySelector('#suite-sync-btn')?.addEventListener('click', onSync);
  }
}

export function updateShellSyncButton(target = 'suite-sync-btn', kind = 'idle', text = '') {
  const btn = typeof target === 'string' ? document.getElementById(target) : target;
  if (!btn) return;
  const state = ['idle', 'ok', 'syncing', 'error'].includes(kind) ? kind : 'idle';
  btn.dataset.state = state;
  if (state === 'syncing') {
    btn.setAttribute('aria-busy', 'true');
  } else {
    btn.removeAttribute('aria-busy');
  }
  const cleanText = String(text || '').trim();
  let title;
  if (state === 'syncing') {
    title = cleanText || '同步中…';
  } else if (state === 'error') {
    title = cleanText ? `${cleanText} · 点击重试` : '同步失败 · 点击重试';
  } else if (state === 'ok') {
    title = cleanText ? `${cleanText} · 点击立即同步` : '已同步 · 点击立即同步';
  } else {
    title = cleanText ? `${cleanText} · 点击立即同步` : '同步状态：就绪 · 点击立即同步';
  }
  btn.title = title;
  btn.setAttribute('aria-label', title);
}
