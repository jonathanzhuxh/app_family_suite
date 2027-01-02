// Pure domain logic for Finance v2: exact integer minor units, FX conversion,
// shard naming, budget evaluation, and monthly/annual report aggregation.
import {
  ACCOUNT_TYPE_LABELS,
  ACCOUNT_TYPE_SHORT,
  TX_KIND_LABELS,
  currencyDecimals,
  currencySymbol,
  formatMinorMoney,
  fromMinor,
  minorScaleFor,
  toMinor,
} from '/frame/family-enums.js?v=59';
import { nowTimeHm, todayIso } from '/frame/family-ui.js?v=59';

export {
  ACCOUNT_TYPE_SHORT,
  TX_KIND_LABELS,
  currencyDecimals,
  currencySymbol,
  formatMinorMoney,
  fromMinor,
  minorScaleFor,
  nowTimeHm,
  toMinor,
  todayIso as todayIsoDate,
};

export const ACCOUNT_TYPES = Object.freeze(
  ['cash', 'debit', 'credit', 'asset'].map((key) => ({
    key,
    label: ACCOUNT_TYPE_LABELS[key],
  })),
);

export const ACCOUNT_TYPE_MAP = new Map(ACCOUNT_TYPES.map((t) => [t.key, t.label]));

export function getCurrentYm(date = new Date()) {
  return todayIso(date).slice(0, 7);
}

export function shiftYearMonth(ym, deltaMonths) {
  const [y, m] = String(ym).split('-').map(Number);
  const d = new Date(y, (m - 1) + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function ledgerShardPath(txDate, member) {
  const ym = String(txDate || todayIsoDate()).slice(0, 7);
  const cleanMember = member === 'ShinyRyo' ? 'ShinyRyo' : 'Jonathan';
  return `modules/finance/ledger/${ym}.${cleanMember}.jsonl`;
}

export function makeId(prefix = 'tx') {
  const rand = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function stepForCurrency(currency, fxScaleMap = null) {
  const dec = currencyDecimals(currency, fxScaleMap);
  if (dec === 0) return '1';
  if (dec === 3) return '0.001';
  return '0.01';
}

export function formatMajorInput(minorValue, currency, fxScaleMap = null) {
  if (minorValue === null || minorValue === undefined || minorValue === '') return '';
  const dec = currencyDecimals(currency, fxScaleMap);
  const major = fromMinor(minorValue, currency, fxScaleMap);
  return dec === 0 ? String(Math.round(major)) : major.toFixed(dec);
}

export function buildFxMap(fxRows) {
  const map = new Map([['SGD', 1.0]]);
  for (const row of fxRows || []) {
    if (!row?.currency) continue;
    const rate = Number(row.to_sgd);
    if (Number.isFinite(rate) && rate > 0) {
      map.set(String(row.currency).toUpperCase(), rate);
    }
  }
  return map;
}

export function buildFxScaleMap(fxRows) {
  const map = new Map();
  for (const row of fxRows || []) {
    if (!row?.currency) continue;
    const scale = Number(row.minor_scale);
    if (scale === 1 || scale === 100 || scale === 1000) {
      map.set(String(row.currency).toUpperCase(), scale);
    }
  }
  return map;
}

export function toSgdMinor(amountMinor, currency, fxMap, fxScaleMap = null) {
  const code = String(currency || 'SGD').trim().toUpperCase();
  const rate = code === 'SGD' ? 1.0 : fxMap?.get(code);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const major = fromMinor(amountMinor, code, fxScaleMap);
  return Math.round(major * rate * 100);
}

export function txToSgdMinor(tx, fxMap, fxScaleMap = null) {
  const code = String(tx?.currency || 'SGD').trim().toUpperCase();
  const locked = Number(tx?.fx_rate_to_sgd);
  if (Number.isFinite(locked) && locked > 0) {
    const major = fromMinor(tx?.amount_minor, code, fxScaleMap);
    return Math.round(major * locked * 100);
  }
  const converted = toSgdMinor(tx?.amount_minor, code, fxMap, fxScaleMap);
  return converted === null ? 0 : converted;
}

export function convertMinorRaw(amountMinor, fromCur, toCur, fxMap, fxScaleMap = null) {
  const src = String(fromCur || 'SGD').toUpperCase();
  const dst = String(toCur || 'SGD').toUpperCase();
  const srcRate = src === 'SGD' ? 1.0 : fxMap?.get(src);
  const dstRate = dst === 'SGD' ? 1.0 : fxMap?.get(dst);
  if (!Number.isFinite(srcRate) || srcRate <= 0 || !Number.isFinite(dstRate) || dstRate <= 0) return null;
  const srcMajor = fromMinor(amountMinor, src, fxScaleMap);
  const dstMajor = (srcMajor * srcRate) / dstRate;
  return toMinor(dstMajor, dst, fxScaleMap);
}

export function summarizeNetWorth(accountBalances, ownerFilter = 'all', includeArchived = false) {
  let assetsMinor = 0;
  let liabilitiesMinor = 0;
  const filtered = (accountBalances || []).filter((a) => {
    if (!includeArchived && Number(a.archived)) return false;
    if (ownerFilter !== 'all' && a.owner !== ownerFilter) return false;
    return true;
  });

  for (const acc of filtered) {
    const val = Math.round(Number(acc.balance_sgd_minor ?? 0));
    if (val >= 0) assetsMinor += val;
    else liabilitiesMinor += Math.abs(val);
  }
  const netWorthMinor = assetsMinor - liabilitiesMinor;
  return { assetsMinor, liabilitiesMinor, netWorthMinor, accounts: filtered };
}

export function evaluateBudgets(budgets, monthExpenses, yearMonth, categoryMap) {
  const resolved = new Map();
  for (const b of budgets || []) {
    if (b.year_month !== 'default' && b.year_month !== yearMonth) continue;
    const key = `${b.scope_type}:${b.scope_key}`;
    const prev = resolved.get(key);
    if (!prev || b.year_month === yearMonth) {
      resolved.set(key, b);
    }
  }

  const results = [];
  for (const b of resolved.values()) {
    let spentMinor = 0;
    let label = '家庭月度总预算';
    if (b.scope_type === 'total') {
      spentMinor = monthExpenses.reduce((sum, tx) => sum + Math.round(Number(tx.amount_sgd_minor || 0)), 0);
    } else if (b.scope_type === 'group') {
      label = `大类 · ${b.scope_key}`;
      spentMinor = monthExpenses
        .filter((tx) => categoryMap.get(tx.category_id)?.group_name === b.scope_key)
        .reduce((sum, tx) => sum + Math.round(Number(tx.amount_sgd_minor || 0)), 0);
    } else if (b.scope_type === 'category') {
      const cat = categoryMap.get(b.scope_key);
      label = cat ? `${cat.group_name} / ${cat.name}` : b.scope_key;
      spentMinor = monthExpenses
        .filter((tx) => tx.category_id === b.scope_key)
        .reduce((sum, tx) => sum + Math.round(Number(tx.amount_sgd_minor || 0)), 0);
    }
    const limitMinor = Math.round(Number(b.amount_sgd_minor || 0));
    const remainingMinor = limitMinor - spentMinor;
    const ratio = limitMinor > 0 ? spentMinor / limitMinor : 0;
    const status = ratio > 1 ? 'over' : ratio >= 0.8 ? 'warn' : 'ok';
    results.push({ ...b, label, spentMinor, limitMinor, remainingMinor, ratio, status });
  }

  return results.sort((a, b) => {
    const order = { total: 0, group: 1, category: 2 };
    if (order[a.scope_type] !== order[b.scope_type]) return order[a.scope_type] - order[b.scope_type];
    return b.ratio - a.ratio;
  });
}

export function buildTrendSeries(monthlyRows, mode, period) {
  const byMonth = new Map((monthlyRows || []).map((r) => [r.year_month, r]));
  const months = [];
  if (mode === 'year') {
    const year = String(period).slice(0, 4);
    for (let m = 1; m <= 12; m += 1) {
      const ym = `${year}-${String(m).padStart(2, '0')}`;
      const row = byMonth.get(ym);
      months.push({
        year_month: ym,
        label: `${m}月`,
        income_sgd_minor: Math.round(Number(row?.income_sgd_minor || 0)),
        expense_sgd_minor: Math.round(Number(row?.expense_sgd_minor || 0)),
      });
    }
  } else {
    for (let offset = -5; offset <= 0; offset += 1) {
      const ym = shiftYearMonth(period, offset);
      const row = byMonth.get(ym);
      months.push({
        year_month: ym,
        label: `${ym.slice(5)}月`,
        income_sgd_minor: Math.round(Number(row?.income_sgd_minor || 0)),
        expense_sgd_minor: Math.round(Number(row?.expense_sgd_minor || 0)),
      });
    }
  }
  return months;
}

export function buildCategoryMatrix(transactions, categoryMap, fxMap, fxScaleMap, months, kind = 'expense') {
  const monthKeys = months.map((m) => m.year_month);
  const monthIdx = new Map(monthKeys.map((ym, i) => [ym, i]));
  const groupBuckets = new Map();

  for (const tx of transactions || []) {
    if (tx.kind !== kind || !Number(tx.include_in_stats)) continue;
    const ym = String(tx.tx_date || '').slice(0, 7);
    const idx = monthIdx.get(ym);
    if (idx === undefined) continue;
    const cat = categoryMap.get(tx.category_id);
    const groupName = cat?.group_name || '未分类';
    let arr = groupBuckets.get(groupName);
    if (!arr) {
      arr = new Array(monthKeys.length).fill(0);
      groupBuckets.set(groupName, arr);
    }
    arr[idx] += txToSgdMinor(tx, fxMap, fxScaleMap);
  }

  const rows = [...groupBuckets.entries()]
    .map(([group, values]) => {
      const total = values.reduce((s, v) => s + v, 0);
      return { group, values, total, isFixed: group === '固定开支' };
    })
    .sort((a, b) => b.total - a.total);

  const totals = new Array(monthKeys.length).fill(0);
  const nonFixedTotals = new Array(monthKeys.length).fill(0);
  for (const row of rows) {
    for (let i = 0; i < monthKeys.length; i += 1) {
      totals[i] += row.values[i];
      if (!row.isFixed) nonFixedTotals[i] += row.values[i];
    }
  }
  const grandTotal = totals.reduce((s, v) => s + v, 0);
  const nonFixedGrandTotal = nonFixedTotals.reduce((s, v) => s + v, 0);
  const hasFixed = rows.some((r) => r.isFixed);

  return { months, rows, totals, grandTotal, nonFixedTotals, nonFixedGrandTotal, hasFixed };
}

function cmpAsc(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function computeBalanceUpdateDeltas(allTxs) {
  const sorted = [...(allTxs || [])].sort((a, b) => (
    cmpAsc(a.tx_date, b.tx_date)
    || cmpAsc(a.tx_time || '00:00', b.tx_time || '00:00')
    || cmpAsc(a.updated_at, b.updated_at)
    || cmpAsc(a.id, b.id)
  ));

  const running = new Map();
  const hasPrior = new Set();
  const deltas = new Map();

  for (const tx of sorted) {
    const amt = Math.round(Number(tx?.amount_minor || 0));
    const accId = tx?.account_id;
    if (!accId) continue;

    if (tx.kind === 'income') {
      running.set(accId, (running.get(accId) ?? 0) + amt);
      hasPrior.add(accId);
    } else if (tx.kind === 'expense') {
      running.set(accId, (running.get(accId) ?? 0) - amt);
      hasPrior.add(accId);
    } else if (tx.kind === 'transfer') {
      const toAccId = tx.to_account_id;
      if (toAccId && toAccId !== accId) {
        const toAmt = tx.to_amount_minor != null ? Math.round(Number(tx.to_amount_minor)) : amt;
        running.set(accId, (running.get(accId) ?? 0) - amt);
        running.set(toAccId, (running.get(toAccId) ?? 0) + toAmt);
        hasPrior.add(accId);
        hasPrior.add(toAccId);
      }
    } else if (tx.kind === 'balance_update') {
      const isInitial = !hasPrior.has(accId);
      const prevMinor = isInitial ? 0 : (running.get(accId) ?? 0);
      const deltaMinor = amt - prevMinor;
      deltas.set(tx.id, { prevMinor, targetMinor: amt, deltaMinor, isInitial });
      running.set(accId, amt);
      hasPrior.add(accId);
    }
  }

  return deltas;
}

