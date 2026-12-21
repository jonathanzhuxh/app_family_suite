// Accounts & Net Worth view with drag-and-drop ordering, minor-unit precision,
// deduplicated currency labels, and human-readable member display names.
import { el } from '/shared/family-ui.js?v=10';
import {
  ACCOUNT_TYPES,
  formatMinorMoney,
  summarizeNetWorth,
} from './finance-model.js?v=10';
import { wireSimpleGridDrag } from './drag-reorder.js?v=10';
import {
  getAccountBalances,
  getAccountMap,
  getFxScaleMap,
  memberLabel,
  node,
  state,
  triggerSwitchTab,
  updateFinanceConfig,
} from './state-sync.js?v=10';

let onOpenAccount = null;
export function setAccountsOpenHandler(fn) {
  onOpenAccount = fn;
}

function renderOwnerTabs() {
  const root = el('accountOwnerTabs');
  if (!root) return;
  const defs = [
    { key: 'all', label: '家庭合计' },
    { key: 'Z', label: memberLabel('Z') },
    { key: 'S', label: memberLabel('S') },
  ];
  root.textContent = '';
  for (const def of defs) {
    const btn = node('button', `chip-btn${state.accountOwnerFilter === def.key ? ' active' : ''}`, def.label);
    btn.type = 'button';
    btn.dataset.owner = def.key;
    btn.addEventListener('click', () => {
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

async function persistAccountOrder(grid) {
  const orderedIds = [...grid.querySelectorAll('.account-card')].map((c) => c.dataset.accountId).filter(Boolean);
  if (orderedIds.length < 2) return;

  await updateFinanceConfig(
    (cfg) => {
      const accounts = cfg.accounts || [];
      const currentSlots = orderedIds
        .map((id) => accounts.find((a) => a.id === id)?.sort_order ?? 0)
        .sort((a, b) => a - b);
      for (let i = 1; i < currentSlots.length; i += 1) {
        if (currentSlots[i] <= currentSlots[i - 1]) currentSlots[i] = currentSlots[i - 1] + 1;
      }
      const nowIso = new Date().toISOString();
      orderedIds.forEach((id, idx) => {
        const acc = accounts.find((a) => a.id === id);
        if (acc) {
          acc.sort_order = currentSlots[idx];
          acc.updated_at = nowIso;
        }
      });
    },
    'feat(finance): reorder accounts via drag-and-drop',
    '账户顺序已保存',
  );
}

export function renderAccountsView() {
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
    renderedCount += 1;

    const groupSumMinor = list.reduce((s, a) => s + Math.round(Number(a.balance_sgd_minor ?? 0)), 0);
    const section = node('section', 'account-group-card');
    const head = node('div', 'account-group-head');
    head.appendChild(node('h3', 'account-group-title', `${typeInfo.label}（${list.length}）`));
    head.appendChild(node('span', 'account-group-sum', formatMinorMoney(groupSumMinor, 'SGD')));
    section.appendChild(head);

    const grid = node('div', 'account-cards');
    grid.dataset.accountType = typeInfo.key;
    for (const acc of list) {
      const card = node('article', `account-card${Number(acc.archived) ? ' archived' : ''}`);
      card.dataset.accountId = acc.id;
      card.draggable = true;

      const top = node('div', 'account-card-top');
      const left = node('div');
      left.appendChild(node('div', 'account-name', stripDupCurrency(acc.name, acc.currency)));
      const tags = node('div', 'account-tags');
      tags.appendChild(node('span', `tx-badge ${acc.owner === 'S' ? 'tx-badge-s' : acc.owner === 'Z' ? 'tx-badge-z' : 'tx-badge-muted'}`, memberLabel(acc.owner)));
      tags.appendChild(node('span', 'tx-badge tx-badge-muted', acc.currency));
      if (Number(acc.archived)) tags.appendChild(node('span', 'tx-badge tx-badge-muted', '已归档'));
      left.appendChild(tags);
      top.appendChild(left);

      const handle = node('button', 'drag-handle', '⋮⋮');
      handle.type = 'button';
      handle.title = '按住拖动调整账户顺序';
      handle.setAttribute('aria-label', `拖动调整 ${acc.name} 顺序`);
      top.appendChild(handle);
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
      grid.appendChild(card);
    }
    wireSimpleGridDrag(grid, {
      itemSelector: '.account-card',
      handleSelector: '.drag-handle',
      onReorder: persistAccountOrder,
    });
    section.appendChild(grid);
    container.appendChild(section);
  }

  if (!renderedCount) {
    container.appendChild(node('div', 'empty-state', '当前筛选下没有账户。'));
  }
}
