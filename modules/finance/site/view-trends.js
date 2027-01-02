// Trends analysis view: KPIs, category breakdown drill-down, tap-friendly
// hairline trend bar chart, category x month comparison matrix, and member split.
import { el } from '/frame/family-ui.js?v=63';
import {
  buildCategoryMatrix,
  buildTrendSeries,
  formatMinorMoney,
  txToSgdMinor,
} from './finance-model.js?v=63';
import {
  getAllTransactions,
  getCategoryMap,
  getFxMap,
  getFxScaleMap,
  getMonthlySummary,
  memberLabel,
  node,
  state,
  triggerSwitchTab,
} from './state-sync.js?v=63';

function fmtMatrixCell(minorVal) {
  if (!minorVal) return '—';
  return Math.round(minorVal / 100).toLocaleString('en-US');
}

export function renderTrendsView() {
  const isYear = state.reportMode === 'year';
  const period = isYear ? state.reportYear : state.reportMonth;
  el('reportPeriodLabel').textContent = isYear ? `${period} 年` : period;
  document.querySelectorAll('[data-report-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.reportMode === state.reportMode);
  });
  document.querySelectorAll('[data-matrix-kind]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.matrixKind === state.matrixKind);
  });

  const fxMap = getFxMap();
  const fxScaleMap = getFxScaleMap();
  const catMap = getCategoryMap();
  const allTxs = getAllTransactions();

  const periodTxs = allTxs.filter((tx) => String(tx.tx_date || '').startsWith(period) && Number(tx.include_in_stats));
  let expMinor = 0;
  let incMinor = 0;
  const catTotals = new Map();
  const memberTotals = {
    Jonathan: { amountMinor: 0, count: 0 },
    ShinyRyo: { amountMinor: 0, count: 0 },
    import: { amountMinor: 0, count: 0 },
  };

  for (const tx of periodTxs) {
    const sgdMinor = txToSgdMinor(tx, fxMap, fxScaleMap);
    if (tx.kind === 'income') {
      incMinor += sgdMinor;
    } else if (tx.kind === 'expense') {
      expMinor += sgdMinor;
      const cid = tx.category_id || '__uncat__';
      catTotals.set(cid, (catTotals.get(cid) || 0) + sgdMinor);
      const mKey = memberTotals[tx.created_by] ? tx.created_by : 'import';
      memberTotals[mKey].amountMinor += sgdMinor;
      memberTotals[mKey].count += 1;
    }
  }

  const netMinor = incMinor - expMinor;
  const savingsRate = incMinor > 0 ? `${Math.round((netMinor / incMinor) * 100)}%` : '—';
  el('repExpense').textContent = formatMinorMoney(expMinor, 'SGD');
  el('repIncome').textContent = formatMinorMoney(incMinor, 'SGD');
  el('repNet').textContent = formatMinorMoney(netMinor, 'SGD', { signed: true });
  el('repNet').className = `kpi-value ${netMinor < 0 ? 'amount-expense' : netMinor > 0 ? 'amount-income' : ''}`;
  el('repSavingsRate').textContent = savingsRate;

  // Category breakdown bars with accurate drill-down (supports __uncat__ & Year mode)
  const barBox = el('reportCategoryBars');
  barBox.textContent = '';
  const sortedCats = [...catTotals.entries()].sort((a, b) => b[1] - a[1]);
  if (!sortedCats.length) {
    barBox.appendChild(node('div', 'empty-state', '该周期暂无计入报表的支出记录。'));
  } else {
    for (const [cid, amtMinor] of sortedCats) {
      const cat = catMap.get(cid);
      const label = cat ? `${cat.group_name} · ${cat.name}` : '未分类';
      const pct = expMinor > 0 ? (amtMinor / expMinor) * 100 : 0;
      const btn = node('button', 'bar-item');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.filters = {
          search: isYear ? `${period}-` : '',
          kind: 'expense',
          account: 'all',
          category: cid,
          member: 'all',
        };
        if (isYear) {
          state.ledgerAllMonths = true;
        } else {
          state.ledgerAllMonths = false;
          state.ledgerMonth = period;
        }
        state.ledgerLimit = 100;
        triggerSwitchTab('ledger');
      });
      const head = node('div', 'bar-item-head');
      head.appendChild(node('span', 'bar-item-name', label));
      head.appendChild(node('span', 'bar-item-val', `${formatMinorMoney(amtMinor, 'SGD')}（${pct.toFixed(1)}%）`));
      btn.appendChild(head);
      const track = node('div', 'progress-track');
      const fill = node('div', 'progress-fill bar-fill-accent');
      fill.style.width = `${Math.max(2, Math.min(100, pct))}%`;
      track.appendChild(fill);
      btn.appendChild(track);
      barBox.appendChild(btn);
    }
  }

  // Minimal horizontal-guide bar chart with tap readout
  el('reportTrendTitle').textContent = isYear ? `${period} 年各月收支趋势（SGD）` : '近 6 个月收支趋势（SGD）';
  const trendBox = el('reportTrendChart');
  const readoutEl = el('trendReadout');
  trendBox.textContent = '';
  const series = buildTrendSeries(getMonthlySummary(), state.reportMode, period);
  const maxVal = Math.max(100, ...series.map((s) => Math.max(s.income_sgd_minor, s.expense_sgd_minor)));

  const showReadout = (item) => {
    const net = item.income_sgd_minor - item.expense_sgd_minor;
    readoutEl.textContent = `${item.year_month} · 收入 ${formatMinorMoney(item.income_sgd_minor, 'SGD')} · 支出 ${formatMinorMoney(item.expense_sgd_minor, 'SGD')} · 净结余 ${formatMinorMoney(net, 'SGD', { signed: true })}`;
  };
  readoutEl.textContent = '点击柱状图查看单月收支明细';

  for (const item of series) {
    const col = node('button', 'trend-col');
    col.type = 'button';
    col.setAttribute('aria-label', `${item.year_month} 收入 ${formatMinorMoney(item.income_sgd_minor, 'SGD')} 支出 ${formatMinorMoney(item.expense_sgd_minor, 'SGD')}`);
    const bars = node('div', 'trend-bars');
    const incBar = node('div', 'trend-bar trend-bar-income');
    incBar.style.height = `${Math.round((item.income_sgd_minor / maxVal) * 100)}%`;
    const expBar = node('div', 'trend-bar trend-bar-expense');
    expBar.style.height = `${Math.round((item.expense_sgd_minor / maxVal) * 100)}%`;
    bars.appendChild(incBar);
    bars.appendChild(expBar);
    col.appendChild(bars);
    col.appendChild(node('span', 'trend-label', item.label));
    col.addEventListener('click', () => {
      trendBox.querySelectorAll('.trend-col').forEach((c) => c.classList.remove('is-selected'));
      col.classList.add('is-selected');
      showReadout(item);
    });
    col.addEventListener('mouseenter', () => showReadout(item));
    trendBox.appendChild(col);
  }

  // Category x Month comparison matrix
  const matrixKindLabel = state.matrixKind === 'income' ? '收入' : '支出';
  const isExpenseMatrix = state.matrixKind === 'expense';
  el('matrixExcludeFixedWrap').classList.toggle('hidden', !isExpenseMatrix);
  el('matrixExcludeFixed').checked = state.matrixExcludeFixed;
  el('matrixTitle').textContent = isYear
    ? `${period} 年${matrixKindLabel}分类月度对比矩阵（SGD）`
    : `近 6 个月${matrixKindLabel}分类月度对比矩阵（SGD）`;
  el('matrixSubtitle').textContent = !isExpenseMatrix
    ? '按一级大类横向对比各月收入金额'
    : (state.matrixExcludeFixed
      ? '已排除「固定开支」大类，直观呈现各月日常弹性支出'
      : '按一级大类横向对比各月支出金额（含固定开支与不含固定开支小计）');
  renderCategoryMatrix(allTxs, catMap, fxMap, fxScaleMap, series, state.matrixKind);

  // Member split with display names
  const splitBox = el('reportMemberSplit');
  splitBox.textContent = '';
  for (const m of ['Jonathan', 'ShinyRyo', 'import']) {
    const info = memberTotals[m];
    if (m === 'import' && info.count === 0) continue;
    const card = node('div', 'member-stat-card');
    card.appendChild(node('div', 'kpi-label', memberLabel(m)));
    card.appendChild(node('div', 'kpi-value', formatMinorMoney(info.amountMinor, 'SGD')));
    const share = expMinor > 0 ? `${Math.round((info.amountMinor / expMinor) * 100)}%` : '0%';
    card.appendChild(node('div', 'panel-sub', `${info.count} 笔 · 占总支出 ${share}`));
    splitBox.appendChild(card);
  }
}

function renderCategoryMatrix(allTxs, catMap, fxMap, fxScaleMap, months, kind) {
  const box = el('reportCategoryMatrix');
  box.textContent = '';
  const matrix = buildCategoryMatrix(allTxs, catMap, fxMap, fxScaleMap, months, kind);
  const excludeFixed = kind === 'expense' && state.matrixExcludeFixed;
  const visibleRows = excludeFixed ? matrix.rows.filter((r) => !r.isFixed) : matrix.rows;

  if (!visibleRows.length) {
    const msg = excludeFixed && matrix.hasFixed
      ? '该周期内排除「固定开支」后暂无其他支出数据。'
      : `该周期内暂无计入报表的${kind === 'income' ? '收入' : '支出'}数据。`;
    box.appendChild(node('div', 'empty-state', msg));
    return;
  }

  const table = node('table', 'matrix-table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  headRow.appendChild(node('th', '', kind === 'income' ? '收入大类' : '支出大类'));
  for (const m of matrix.months) headRow.appendChild(node('th', '', m.label));
  headRow.appendChild(node('th', 'matrix-total-col', '周期合计'));
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (const row of visibleRows) {
    const tr = node('tr', row.isFixed ? 'matrix-row-fixed' : '');
    const nameTd = document.createElement('td');
    nameTd.textContent = row.group;
    if (row.isFixed) nameTd.appendChild(node('span', 'matrix-tag', '固定'));
    tr.appendChild(nameTd);
    for (const v of row.values) {
      const td = node('td', v === 0 ? 'matrix-zero' : '', fmtMatrixCell(v));
      if (v !== 0) td.title = formatMinorMoney(v, 'SGD');
      tr.appendChild(td);
    }
    const totTd = node('td', 'matrix-total-col', fmtMatrixCell(row.total));
    totTd.title = formatMinorMoney(row.total, 'SGD');
    tr.appendChild(totTd);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  const appendFootRow = (cls, label, vals, grand) => {
    const tr = node('tr', cls);
    tr.appendChild(node('td', '', label));
    for (const v of vals) {
      const td = node('td', '', fmtMatrixCell(v));
      td.title = formatMinorMoney(v, 'SGD');
      tr.appendChild(td);
    }
    const gtd = node('td', 'matrix-total-col', fmtMatrixCell(grand));
    gtd.title = formatMinorMoney(grand, 'SGD');
    tr.appendChild(gtd);
    return tr;
  };

  const tfoot = document.createElement('tfoot');
  if (excludeFixed) {
    tfoot.appendChild(appendFootRow('matrix-row-nonfixed', '日常支出合计（不含固定开支）', matrix.nonFixedTotals, matrix.nonFixedGrandTotal));
  } else {
    tfoot.appendChild(appendFootRow('', kind === 'income' ? '全部收入合计' : '全部支出合计', matrix.totals, matrix.grandTotal));
    if (kind === 'expense' && matrix.hasFixed) {
      tfoot.appendChild(appendFootRow('matrix-row-nonfixed', '不含固定开支', matrix.nonFixedTotals, matrix.nonFixedGrandTotal));
    }
  }
  table.appendChild(tfoot);
  box.appendChild(table);
}
