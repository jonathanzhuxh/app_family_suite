// Ledger view renderer with full filter DOM sync, __uncat__ support,
// filtered KPIs, 100-row pagination, and clickable balance_update rows.
import { el } from '/shared/family-ui.js?v=46';
import {
  TX_KIND_LABELS,
  computeBalanceUpdateDeltas,
  evaluateBudgets,
  formatMinorMoney,
  txToSgdMinor,
} from './finance-model.js?v=46';
import {
  getAccountMap,
  getAllTransactions,
  getCategoryMap,
  getFxMap,
  getFxScaleMap,
  memberLabel,
  node,
  populateMemberSelect,
  state,
} from './state-sync.js?v=46';

let onOpenTx = null;
export function setLedgerOpenTxHandler(fn) {
  onOpenTx = fn;
}

export function syncLedgerFilterDom() {
  const accSel = el('filterAccount');
  const accounts = state.config?.accounts || [];
  if (state.filters.account !== 'all' && !accounts.some((a) => a.id === state.filters.account)) {
    state.filters.account = 'all';
  }
  accSel.textContent = '';
  accSel.appendChild(new Option('全部账户', 'all'));
  for (const a of accounts) {
    accSel.appendChild(new Option(a.archived ? `${a.name}（已归档）` : a.name, a.id));
  }
  accSel.value = state.filters.account;

  const catSel = el('filterCategory');
  const categories = state.config?.categories || [];
  if (
    state.filters.category !== 'all'
    && state.filters.category !== '__uncat__'
    && !categories.some((c) => c.id === state.filters.category)
  ) {
    state.filters.category = 'all';
  }
  catSel.textContent = '';
  catSel.appendChild(new Option('全部分类', 'all'));
  catSel.appendChild(new Option('未分类', '__uncat__'));
  for (const c of categories) {
    const prefix = c.kind === 'income' ? '收入' : '支出';
    catSel.appendChild(new Option(`${prefix} · ${c.group_name} / ${c.name}`, c.id));
  }
  catSel.value = state.filters.category;

  const memSel = el('filterMember');
  populateMemberSelect(memSel, { includeAll: true, includeImport: true });
  if ([...memSel.options].some((o) => o.value === state.filters.member)) {
    memSel.value = state.filters.member;
  } else {
    state.filters.member = 'all';
    memSel.value = 'all';
  }

  el('filterKind').value = state.filters.kind;
  if (el('filterSearch').value !== state.filters.search) {
    el('filterSearch').value = state.filters.search;
  }
}

export function renderLedgerView() {
  syncLedgerFilterDom();
  el('ledgerMonthLabel').textContent = state.ledgerAllMonths ? '全部月份' : state.ledgerMonth;
  el('ledgerAllMonthsBtn').classList.toggle('active', state.ledgerAllMonths);

  const fxMap = getFxMap();
  const fxScaleMap = getFxScaleMap();
  const accMap = getAccountMap();
  const catMap = getCategoryMap();
  const allTxs = getAllTransactions();
  const balanceDeltas = computeBalanceUpdateDeltas(allTxs);

  const periodTxs = state.ledgerAllMonths
    ? allTxs
    : allTxs.filter((tx) => String(tx.tx_date || '').startsWith(state.ledgerMonth));

  // Monthly budget banner reflects the whole month (budget scope is monthly, not ad-hoc search).
  const monthBudgetExpenses = [];
  if (!state.ledgerAllMonths) {
    for (const tx of periodTxs) {
      if (tx.kind === 'expense' && Number(tx.include_in_budget)) {
        monthBudgetExpenses.push({
          ...tx,
          amount_sgd_minor: txToSgdMinor(tx, fxMap, fxScaleMap),
        });
      }
    }
  }

  const banner = el('ledgerBudgetBanner');
  if (!state.ledgerAllMonths) {
    const evaluated = evaluateBudgets(state.config.budgets || [], monthBudgetExpenses, state.ledgerMonth, catMap);
    const totalBudget = evaluated.find((b) => b.scope_type === 'total');
    if (totalBudget) {
      banner.classList.remove('hidden');
      el('ledgerBudgetTitle').textContent = `${state.ledgerMonth} 月度总预算`;
      const pct = Math.round(totalBudget.ratio * 100);
      const remLabel = totalBudget.remainingMinor >= 0
        ? `剩余 ${formatMinorMoney(totalBudget.remainingMinor, 'SGD')}`
        : `超支 ${formatMinorMoney(Math.abs(totalBudget.remainingMinor), 'SGD')}`;
      el('ledgerBudgetMeta').textContent = `${formatMinorMoney(totalBudget.spentMinor, 'SGD')} / ${formatMinorMoney(totalBudget.limitMinor, 'SGD')}（${pct}% · ${remLabel}）`;
      const fill = el('ledgerBudgetFill');
      fill.style.width = `${Math.min(100, pct)}%`;
      fill.className = `progress-fill ${totalBudget.status === 'over' ? 'over' : totalBudget.status === 'warn' ? 'warn' : ''}`;
    } else {
      banner.classList.add('hidden');
    }
  } else {
    banner.classList.add('hidden');
  }

  const q = state.filters.search.trim().toLowerCase();
  const filtered = periodTxs.filter((tx) => {
    if (state.filters.kind !== 'all' && tx.kind !== state.filters.kind) return false;
    if (state.filters.account !== 'all' && tx.account_id !== state.filters.account && tx.to_account_id !== state.filters.account) return false;
    if (state.filters.category === '__uncat__') {
      if (tx.category_id) return false;
    } else if (state.filters.category !== 'all' && tx.category_id !== state.filters.category) {
      return false;
    }
    if (state.filters.member !== 'all' && tx.created_by !== state.filters.member) return false;
    if (q) {
      const cat = catMap.get(tx.category_id);
      const acc = accMap.get(tx.account_id);
      const toAcc = accMap.get(tx.to_account_id);
      const hay = [tx.note, cat?.group_name, cat?.name, acc?.name, toAcc?.name, tx.currency, tx.tx_date]
        .filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Filtered KPIs reflect the active query immediately.
  let expenseMinor = 0;
  let incomeMinor = 0;
  for (const tx of filtered) {
    const sgdMinor = txToSgdMinor(tx, fxMap, fxScaleMap);
    if (tx.kind === 'expense' && Number(tx.include_in_stats)) expenseMinor += sgdMinor;
    if (tx.kind === 'income' && Number(tx.include_in_stats)) incomeMinor += sgdMinor;
  }
  const netMinor = incomeMinor - expenseMinor;
  el('kpiExpense').textContent = formatMinorMoney(expenseMinor, 'SGD');
  el('kpiIncome').textContent = formatMinorMoney(incomeMinor, 'SGD');
  el('kpiNet').textContent = formatMinorMoney(netMinor, 'SGD', { signed: true });
  el('kpiNet').className = `kpi-value ${netMinor < 0 ? 'amount-expense' : netMinor > 0 ? 'amount-income' : ''}`;

  const hasFilter = q || state.filters.kind !== 'all' || state.filters.account !== 'all'
    || state.filters.category !== 'all' || state.filters.member !== 'all';
  el('filterResetBtn').classList.toggle('hidden', !hasFilter);

  const visible = filtered.slice(0, state.ledgerLimit);
  const remainingCount = Math.max(0, filtered.length - visible.length);
  el('ledgerSummaryLine').textContent = `共 ${filtered.length} 笔记录${hasFilter ? '（已筛选）' : ''}${remainingCount > 0 ? ` · 当前显示前 ${visible.length} 笔` : ''}`;

  const moreWrap = el('ledgerMoreWrap');
  moreWrap.classList.toggle('hidden', remainingCount === 0);
  if (remainingCount > 0) {
    el('ledgerMoreBtn').textContent = `加载更多（剩余 ${remainingCount} 笔）`;
  }

  const container = el('ledgerList');
  container.textContent = '';
  if (!visible.length) {
    container.appendChild(node('div', 'empty-state', '当前条件下暂无流水记录，点击右下角「+」即可记一笔。'));
    return;
  }

  const byDate = new Map();
  for (const tx of visible) {
    const arr = byDate.get(tx.tx_date) || [];
    arr.push(tx);
    byDate.set(tx.tx_date, arr);
  }

  for (const [date, list] of byDate.entries()) {
    const group = node('section', 'day-group');
    let dayExp = 0;
    let dayInc = 0;
    for (const tx of list) {
      const sgdMinor = txToSgdMinor(tx, fxMap, fxScaleMap);
      if (tx.kind === 'expense' && Number(tx.include_in_stats)) dayExp += sgdMinor;
      if (tx.kind === 'income' && Number(tx.include_in_stats)) dayInc += sgdMinor;
    }
    const head = node('div', 'day-head');
    head.appendChild(node('span', 'day-date', date));
    const totals = node('div', 'day-totals');
    if (dayInc > 0) totals.appendChild(node('span', 'amount-income', `收 ${formatMinorMoney(dayInc, 'SGD')}`));
    if (dayExp > 0) totals.appendChild(node('span', 'amount-expense', `支 ${formatMinorMoney(dayExp, 'SGD')}`));
    head.appendChild(totals);
    group.appendChild(head);

    for (const tx of list) {
      const row = node('button', 'tx-row');
      row.type = 'button';
      row.addEventListener('click', () => onOpenTx?.(tx));

      const acc = accMap.get(tx.account_id);
      const toAcc = accMap.get(tx.to_account_id);
      const cat = catMap.get(tx.category_id);

      const main = node('div', 'tx-main');
      const titleLine = node('div', 'tx-title-line');
      let titleText = '';
      if (tx.kind === 'transfer') {
        titleText = `转账 · ${acc?.name || tx.account_id} → ${toAcc?.name || tx.to_account_id || ''}`;
      } else if (tx.kind === 'balance_update') {
        titleText = `余额校准 · ${acc?.name || tx.account_id}`;
      } else {
        titleText = cat ? `${cat.group_name} · ${cat.name}` : (TX_KIND_LABELS[tx.kind] || tx.kind);
      }
      titleLine.appendChild(node('span', 'tx-title', titleText));
      const memberCls = tx.created_by === 'S' ? 'tx-badge-s' : tx.created_by === 'Z' ? 'tx-badge-z' : 'tx-badge-import';
      titleLine.appendChild(node('span', `tx-badge ${memberCls}`, memberLabel(tx.created_by)));
      if (!Number(tx.include_in_stats) && (tx.kind === 'expense' || tx.kind === 'income')) {
        titleLine.appendChild(node('span', 'tx-badge tx-badge-muted', '不计报表'));
      }
      main.appendChild(titleLine);

      const metaLine = node('div', 'tx-meta-line');
      if (tx.kind !== 'transfer' && tx.kind !== 'balance_update') {
        metaLine.appendChild(node('span', '', acc?.name || tx.account_id));
      }
      if (tx.tx_time && tx.tx_time !== '00:00') metaLine.appendChild(node('span', '', tx.tx_time));
      if (tx.note) metaLine.appendChild(node('span', '', tx.note));
      main.appendChild(metaLine);
      row.appendChild(main);

      const amountCol = node('div', 'tx-amount-col');
      let amtText = formatMinorMoney(tx.amount_minor, tx.currency, { fxScaleMap });
      let amtClass = 'tx-amount';
      let subText = '';
      if (tx.kind === 'expense') {
        amtText = `-${amtText}`;
        amtClass += ' amount-expense';
      } else if (tx.kind === 'income') {
        amtText = `+${amtText}`;
        amtClass += ' amount-income';
      } else if (tx.kind === 'transfer') {
        amtClass += ' amount-transfer';
      } else if (tx.kind === 'balance_update') {
        const info = balanceDeltas.get(tx.id);
        const targetLabel = formatMinorMoney(tx.amount_minor, tx.currency, { fxScaleMap });
        if (info && !info.isInitial) {
          amtText = formatMinorMoney(info.deltaMinor, tx.currency, { fxScaleMap, signed: true });
          amtClass += info.deltaMinor > 0
            ? ' amount-income'
            : info.deltaMinor < 0
              ? ' amount-expense'
              : ' amount-balance';
          subText = `至 ${targetLabel}`;
        } else {
          amtClass += ' amount-balance';
          subText = '初始余额';
        }
      } else {
        amtClass += ' amount-balance';
      }
      amountCol.appendChild(node('span', amtClass, amtText));
      if (subText) {
        amountCol.appendChild(node('span', 'tx-amount-sub', subText));
      } else if (tx.kind === 'transfer' && tx.to_currency && tx.to_currency !== tx.currency && tx.to_amount_minor != null) {
        amountCol.appendChild(node('span', 'tx-amount-sub', `→ ${formatMinorMoney(tx.to_amount_minor, tx.to_currency, { fxScaleMap })}`));
      } else if (String(tx.currency).toUpperCase() !== 'SGD') {
        const sgdMinor = txToSgdMinor(tx, fxMap, fxScaleMap);
        amountCol.appendChild(node('span', 'tx-amount-sub', `≈ ${formatMinorMoney(sgdMinor, 'SGD')}`));
      }
      row.appendChild(amountCol);
      group.appendChild(row);
    }
    container.appendChild(group);
  }
}
