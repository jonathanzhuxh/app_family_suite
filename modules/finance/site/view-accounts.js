// Accounts & Net Worth view with drag-and-drop ordering, minor-unit precision,
// deduplicated currency labels, and human-readable member display names.
import { el } from '/frame/family-ui.js?v=68';
import {
  ACCOUNT_TYPES,
  formatMinorMoney,
  summarizeNetWorth,
} from './finance-model.js?v=68';
import { wireSimpleGridDrag } from './drag-reorder.js?v=68';
import {
  getAccountBalances,
  getAccountMap,
  getFxScaleMap,
  memberLabel,
  node,
  state,
  triggerSwitchTab,
  updateFinanceConfig,
} from './state-sync.js?v=68';

let onOpenAccount = null;
export function setAccountsOpenHandler(fn) {
  onOpenAccount = fn;
}

function buildNormalizedOrderDraft(accounts) {
  const sorted = [...(accounts || [])].sort(
    (a, b) => (Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
      || String(a.name || '').localeCompare(String(b.name || '')),
  );
  const draft = new Map();
  let prev = null;
  for (const acc of sorted) {
    let order = Math.trunc(Number(acc.sort_order ?? 0));
    if (prev !== null && order <= prev) {
      order = prev + 1;
    }
    draft.set(acc.id, order);
    prev = order;
  }
  return draft;
}

export function enterAccountReorderMode() {
  if (state.accountReorderMode) return;
  const accounts = state.config?.accounts || [];
  if (!accounts.length) return;
  state.accountOrderDraft = buildNormalizedOrderDraft(accounts);
  state.accountReorderMode = true;
  renderAccountsView();
}

export function cancelAccountReorderMode({ render = true } = {}) {
  if (!state.accountReorderMode && !state.accountOrderDraft) return;
  state.accountReorderMode = false;
  state.accountOrderDraft = null;
  if (render) renderAccountsView();
}

export async function saveAccountReorderMode() {
  if (!state.accountReorderMode || !state.accountOrderDraft) return;
  const draft = state.accountOrderDraft;
  const accounts = state.config?.accounts || [];
  const hasChanges = accounts.some((a) => {
    const nextOrder = draft.get(a.id);
    return nextOrder !== undefined && Number(a.sort_order ?? 0) !== nextOrder;
  });

  if (!hasChanges) {
    state.accountReorderMode = false;
    state.accountOrderDraft = null;
    renderAccountsView();
    return;
  }

  const saveBtn = el('saveAccountOrderBtn');
  const cancelBtn = el('cancelAccountOrderBtn');
  if (saveBtn) saveBtn.disabled = true;
  if (cancelBtn) cancelBtn.disabled = true;
  try {
    const nowIso = new Date().toISOString();
    const ok = await updateFinanceConfig(
      (cfg) => {
        for (const acc of cfg.accounts || []) {
          const nextOrder = draft.get(acc.id);
          if (nextOrder !== undefined && Number(acc.sort_order ?? 0) !== nextOrder) {
            acc.sort_order = nextOrder;
            acc.updated_at = nowIso;
          }
        }
      },
      'feat(finance): reorder accounts',
      '账户顺序已保存',
    );
    if (ok) {
      state.accountReorderMode = false;
      state.accountOrderDraft = null;
      renderAccountsView();
    }
  } finally {
    if (saveBtn) saveBtn.disabled = false;
    if (cancelBtn) cancelBtn.disabled = false;
  }
}

function renderOwnerTabs() {
  const root = el('accountOwnerTabs');
  if (!root) return;
  const defs = [
    { key: 'all', label: '家庭合计' },
    { key: 'Jonathan', label: memberLabel('Jonathan') },
    { key: 'ShinyRyo', label: memberLabel('ShinyRyo') },
  ];
  root.textContent = '';
  for (const def of defs) {
    const btn = node('button', `chip-btn${state.accountOwnerFilter === def.key ? ' active' : ''}`, def.label);
    btn.type = 'button';
    btn.dataset.owner = def.key;
    btn.disabled = Boolean(state.accountReorderMode);
    btn.addEventListener('click', () => {
      if (state.accountReorderMode) return;
      state.accountOwnerFilter = def.key;
      renderAccountsView();
    });
    root.appendChild(btn);
  }
}

function stripDupCurrency(name, currency) {
  const clean = String(name || '');
  const cur = String(currency || '').toUpperCase();
  if (!cur) return clean;
  return clean.replace(new RegExp(`\\s*\\(${cur}\\)\\s*$`, 'i'), '');
}

function applyDragToDraft(grid) {
  if (!state.accountReorderMode || !state.accountOrderDraft) return;
  const orderedIds = [...grid.querySelectorAll('.account-card')].map((c) => c.dataset.accountId).filter(Boolean);
  if (orderedIds.length < 2) return;

  const slots = orderedIds
    .map((id) => state.accountOrderDraft.get(id) ?? 0)
    .sort((a, b) => a - b);
  for (let i = 1; i < slots.length; i += 1) {
    if (slots[i] <= slots[i - 1]) slots[i] = slots[i - 1] + 1;
  }
  orderedIds.forEach((id, idx) => {
    state.accountOrderDraft.set(id, slots[idx]);
  });
  renderAccountsView();
}

function moveAccountInGroup(list, idx, delta) {
  if (!state.accountReorderMode || !state.accountOrderDraft) return;
  const swapIdx = idx + delta;
  if (swapIdx < 0 || swapIdx >= list.length) return;
  const aId = list[idx].id;
  const bId = list[swapIdx].id;
  const aOrder = state.accountOrderDraft.get(aId) ?? idx;
  const bOrder = state.accountOrderDraft.get(bId) ?? swapIdx;
  state.accountOrderDraft.set(aId, bOrder);
  state.accountOrderDraft.set(bId, aOrder);
  renderAccountsView();
}

export function renderAccountsView() {
  const isReordering = Boolean(state.accountReorderMode && state.accountOrderDraft);
  el('editAccountOrderBtn')?.classList.toggle('hidden', isReordering);
  el('addAccountBtn')?.classList.toggle('hidden', isReordering);
  el('cancelAccountOrderBtn')?.classList.toggle('hidden', !isReordering);
  el('saveAccountOrderBtn')?.classList.toggle('hidden', !isReordering);
  el('accountReorderHint')?.classList.toggle('hidden', !isReordering);
  const archivedInput = el('showArchivedAccounts');
  if (archivedInput) archivedInput.disabled = isReordering;

  renderOwnerTabs();
  const fxScaleMap = getFxScaleMap();
  const balances = getAccountBalances();
  const summary = summarizeNetWorth(balances, state.accountOwnerFilter, state.showArchivedAccounts);

  el('nwTotal').textContent = formatMinorMoney(summary.netWorthMinor, 'SGD');
  el('nwAssets').textContent = formatMinorMoney(summary.assetsMinor, 'SGD');
  el('nwLiabilities').textContent = formatMinorMoney(summary.liabilitiesMinor, 'SGD');

  const fxSummary = (state.config.fx_rates || [])
    .filter((r) => r.currency !== 'SGD')
    .map((r) => `1 ${r.currency} = ${Number(r.to_sgd).toFixed(4)} SGD`)
    .join(' · ');
  el('accountsFxNote').textContent = fxSummary ? `当前折算汇率：${fxSummary}` : '全部账户以 SGD 计价';

  const container = el('accountGroupsList');
  container.textContent = '';

  const grouped = new Map();
  for (const t of ACCOUNT_TYPES) grouped.set(t.key, []);
  for (const acc of summary.accounts) {
    const arr = grouped.get(acc.account_type) || [];
    arr.push(acc);
    grouped.set(acc.account_type, arr);
  }

  let renderedCount = 0;
  for (const typeInfo of ACCOUNT_TYPES) {
    const list = grouped.get(typeInfo.key) || [];
    if (!list.length) continue;
    if (isReordering) {
      list.sort(
        (a, b) => (state.accountOrderDraft.get(a.id) ?? Number(a.sort_order ?? 0))
          - (state.accountOrderDraft.get(b.id) ?? Number(b.sort_order ?? 0)),
      );
    }
    renderedCount += 1;

    const groupSumMinor = list.reduce((s, a) => s + Math.round(Number(a.balance_sgd_minor ?? 0)), 0);
    const section = node('section', 'account-group-card');
    const head = node('div', 'account-group-head');
    head.appendChild(node('h3', 'account-group-title', `${typeInfo.label}（${list.length}）`));
    head.appendChild(node('span', 'account-group-sum', formatMinorMoney(groupSumMinor, 'SGD')));
    section.appendChild(head);

    const grid = node('div', 'account-cards');
    grid.dataset.accountType = typeInfo.key;
    for (let idx = 0; idx < list.length; idx += 1) {
      const acc = list[idx];
      const cls = `account-card${Number(acc.archived) ? ' archived' : ''}${isReordering ? ' is-reordering' : ''}`;
      const card = node('article', cls);
      card.dataset.accountId = acc.id;
      card.draggable = isReordering;

      const top = node('div', 'account-card-top');
      const left = node('div', 'account-card-info');
      left.appendChild(node('div', 'account-name', stripDupCurrency(acc.name, acc.currency)));
      const tags = node('div', 'account-tags');
      tags.appendChild(node('span', `tx-badge ${acc.owner === 'ShinyRyo' ? 'tx-badge-shinyryo' : acc.owner === 'Jonathan' ? 'tx-badge-jonathan' : 'tx-badge-muted'}`, memberLabel(acc.owner)));
      tags.appendChild(node('span', 'tx-badge tx-badge-muted', acc.currency));
      if (Number(acc.archived)) tags.appendChild(node('span', 'tx-badge tx-badge-muted', '已归档'));
      left.appendChild(tags);
      top.appendChild(left);

      if (isReordering) {
        const controls = node('div', 'account-reorder-controls');
        const upBtn = node('button', 'fam-btn fam-btn-sm account-move-btn', '↑');
        upBtn.type = 'button';
        upBtn.disabled = idx === 0;
        upBtn.title = '上移';
        upBtn.setAttribute('aria-label', `将 ${acc.name} 上移`);
        upBtn.addEventListener('click', () => moveAccountInGroup(list, idx, -1));
        controls.appendChild(upBtn);

        const downBtn = node('button', 'fam-btn fam-btn-sm account-move-btn', '↓');
        downBtn.type = 'button';
        downBtn.disabled = idx === list.length - 1;
        downBtn.title = '下移';
        downBtn.setAttribute('aria-label', `将 ${acc.name} 下移`);
        downBtn.addEventListener('click', () => moveAccountInGroup(list, idx, 1));
        controls.appendChild(downBtn);

        const handle = node('button', 'drag-handle', '⋮⋮');
        handle.type = 'button';
        handle.title = '按住拖动调整账户顺序';
        handle.setAttribute('aria-label', `拖动调整 ${acc.name} 顺序`);
        controls.appendChild(handle);
        top.appendChild(controls);
      }
      card.appendChild(top);

      const balMinor = Math.round(Number(acc.balance_minor ?? 0));
      const balEl = node('div', `account-balance${balMinor < 0 ? ' negative' : ''}`, formatMinorMoney(balMinor, acc.currency, { fxScaleMap }));
      card.appendChild(balEl);

      const subParts = [];
      if (acc.currency !== 'SGD' && acc.balance_sgd_minor != null) {
        subParts.push(`折合 ${formatMinorMoney(acc.balance_sgd_minor, 'SGD')}`);
      }
      subParts.push(acc.last_calibrated_date ? `校准于 ${acc.last_calibrated_date}` : '未校准初始余额');
      card.appendChild(node('div', 'account-balance-sub', subParts.join(' · ')));

      if (!isReordering) {
        const actions = node('div', 'account-card-actions');
        const editBtn = node('button', 'fam-btn fam-btn-sm', '编辑 / 校准');
        editBtn.type = 'button';
        editBtn.addEventListener('click', () => onOpenAccount?.(getAccountMap().get(acc.id), acc));
        actions.appendChild(editBtn);

        const ledgerBtn = node('button', 'fam-btn fam-btn-sm', '看流水');
        ledgerBtn.type = 'button';
        ledgerBtn.addEventListener('click', () => {
          state.filters.account = acc.id;
          state.ledgerAllMonths = true;
          state.ledgerLimit = 100;
          triggerSwitchTab('ledger');
        });
        actions.appendChild(ledgerBtn);

        card.appendChild(actions);
      }
      grid.appendChild(card);
    }
    if (isReordering) {
      wireSimpleGridDrag(grid, {
        itemSelector: '.account-card',
        handleSelector: '.drag-handle',
        onReorder: applyDragToDraft,
      });
    }
    section.appendChild(grid);
    container.appendChild(section);
  }

  if (!renderedCount) {
    container.appendChild(node('div', 'empty-state', '当前筛选下没有账户。'));
  }
}
