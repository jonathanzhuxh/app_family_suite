// Account & Budget modal dialogs (minor units, currency lock, explicit FX rate
// prompt for new currencies, backdated 23:59 calibration, safe default->month override).
import { closeDialog, el, openDialog } from '/frame/family-ui.js?v=69';
import {
  formatMajorInput,
  ledgerShardPath,
  makeId,
  minorScaleFor,
  nowTimeHm,
  stepForCurrency,
  toMinor,
  todayIsoDate,
} from './finance-model.js?v=69';
import {
  getAccountBalances,
  getAccountMap,
  getAllTransactions,
  getFxMap,
  getFxScaleMap,
  populateMemberSelect,
  queueTxShardFlush,
  rehydrateDb,
  setFormError,
  state,
  toast,
  triggerRenderAll,
  updateFinanceConfig,
} from './state-sync.js?v=69';

let accountSaving = false;

function setAccountButtonsDisabled(disabled) {
  const submitBtn = el('accountForm')?.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = disabled;
  const delBtn = el('accDeleteBtn');
  if (delBtn) delBtn.disabled = disabled;
}

const COMMON_CURRENCIES = [
  ['SGD', 'SGD · 新加坡元'],
  ['CNY', 'CNY · 人民币'],
  ['USD', 'USD · 美元'],
  ['MYR', 'MYR · 马来西亚林吉特'],
  ['JPY', 'JPY · 日元'],
];

export function openAccountDialog(acc = null, balanceInfo = null) {
  state.editingAccountId = acc ? acc.id : null;
  const resolvedBalMinor = balanceInfo
    ? Math.round(Number(balanceInfo.balance_minor ?? 0))
    : (acc ? Math.round(Number(getAccountBalances().find((b) => b.id === acc.id)?.balance_minor ?? 0)) : null);
  state.editingAccountBalanceMinor = resolvedBalMinor;

  el('accountDialogTitle').textContent = acc ? '编辑账户与余额' : '新增账户';
  setFormError(el('accountFormError'));
  el('accName').value = acc?.name || '';
  populateMemberSelect(el('accOwner'));
  el('accOwner').value = acc?.owner === 'ShinyRyo' ? 'ShinyRyo' : (acc?.owner === 'Jonathan' ? 'Jonathan' : state.member);
  el('accType').value = ['cash', 'debit', 'credit', 'asset'].includes(acc?.account_type) ? acc.account_type : 'debit';

  const cur = String(acc?.currency || 'SGD').toUpperCase();
  const curSel = el('accCurrency');
  const seen = new Set();
  curSel.textContent = '';
  for (const [code, label] of COMMON_CURRENCIES) {
    seen.add(code);
    curSel.appendChild(new Option(label, code));
  }
  for (const fx of state.config.fx_rates || []) {
    const code = String(fx.currency || '').toUpperCase();
    if (code && !seen.has(code)) {
      seen.add(code);
      curSel.appendChild(new Option(code, code));
    }
  }
  if (!seen.has(cur)) curSel.appendChild(new Option(cur, cur));
  curSel.value = cur;

  const isLocked = Boolean(
    acc && (
      getAllTransactions().some((t) => t.account_id === acc.id || t.to_account_id === acc.id)
      || (state.config.recurring || []).some((r) => r.account_id === acc.id || r.to_account_id === acc.id)
    ),
  );
  curSel.disabled = isLocked;
  el('accCurrencyLockHint').classList.toggle('hidden', !isLocked);

  const fxScaleMap = getFxScaleMap();
  el('accBalanceCurrency').textContent = cur;
  el('accBalance').step = stepForCurrency(cur, fxScaleMap);
  el('accBalance').value = acc && resolvedBalMinor !== null ? formatMajorInput(resolvedBalMinor, cur, fxScaleMap) : '';
  el('accBalanceDate').value = todayIsoDate();
  el('accNotes').value = acc?.notes || '';
  el('accArchived').checked = Boolean(Number(acc?.archived || 0));
  el('accArchivedWrap').classList.toggle('hidden', !acc);
  el('accDeleteBtn').classList.toggle('hidden', !acc);
  openDialog(el('accountDialog'));
}

export async function saveAccountForm(e) {
  e.preventDefault();
  if (accountSaving) return;
  const errEl = el('accountFormError');
  setFormError(errEl);
  const name = el('accName').value.trim();
  const currency = el('accCurrency').value.trim().toUpperCase();
  if (!name || !currency) return setFormError(errEl, '请填写账户名称和币种。');

  const dup = (state.config.accounts || []).find(
    (a) => a.id !== state.editingAccountId && !Number(a.archived) && a.name.trim() === name,
  );
  if (dup) return setFormError(errEl, `已存在同名账户「${name}」，请勿重复创建。`);

  const fxMap = getFxMap();
  const fxScaleMap = getFxScaleMap();
  let newFxRate = null;
  if (currency !== 'SGD' && !fxMap.has(currency)) {
    const rawRate = prompt(`新币种 ${currency} 尚未设置汇率，请输入 1 ${currency} 折合 SGD 的汇率：`, '');
    if (rawRate === null) return;
    newFxRate = Number(rawRate);
    if (!Number.isFinite(newFxRate) || newFxRate < 0.000001) {
      return setFormError(errEl, '汇率无效，请输入大于 0 的数字。');
    }
  }

  const rawBalText = el('accBalance').value.trim();
  let targetBalanceMinor = null;
  if (rawBalText !== '') {
    const balMajor = Number(rawBalText);
    if (!Number.isFinite(balMajor)) return setFormError(errEl, '请输入有效的余额数字。');
    targetBalanceMinor = toMinor(balMajor, currency, fxScaleMap);
  }

  const isNew = !state.editingAccountId;
  const nowIso = new Date().toISOString();
  const existingAcc = state.editingAccountId ? getAccountMap().get(state.editingAccountId) : null;
  const owner = el('accOwner').value === 'ShinyRyo' ? 'ShinyRyo' : 'Jonathan';
  const accountType = el('accType').value;
  const archived = el('accArchived').checked ? 1 : 0;
  const notes = el('accNotes').value.trim();

  const metaChanged = isNew
    || newFxRate !== null
    || !existingAcc
    || String(existingAcc.name || '') !== name
    || (existingAcc.owner === 'ShinyRyo' ? 'ShinyRyo' : 'Jonathan') !== owner
    || String(existingAcc.account_type || '') !== accountType
    || String(existingAcc.currency || '').toUpperCase() !== currency
    || (Number(existingAcc.archived || 0) ? 1 : 0) !== archived
    || String(existingAcc.notes || '') !== notes;

  const maxOrder = Math.max(0, ...(state.config.accounts || []).map((a) => Number(a.sort_order || 0)));
  const payload = {
    id: state.editingAccountId || makeId('acc'),
    name,
    owner,
    account_type: accountType,
    currency,
    sort_order: existingAcc ? Number(existingAcc.sort_order || 0) : (maxOrder + 1),
    archived,
    notes,
    updated_at: nowIso,
  };

  const shouldCalibrate = targetBalanceMinor !== null
    && (isNew || state.editingAccountBalanceMinor === null || targetBalanceMinor !== state.editingAccountBalanceMinor);

  if (shouldCalibrate && !state.ctx?.hasToken) {
    return setFormError(errEl, '尚未配置同步令牌，无法保存余额校准。');
  }

  accountSaving = true;
  setAccountButtonsDisabled(true);
  try {
    if (metaChanged) {
      const ok = await updateFinanceConfig(
        (cfg) => {
          cfg.accounts = cfg.accounts || [];
          const idx = cfg.accounts.findIndex((a) => a.id === payload.id);
          if (idx >= 0) cfg.accounts[idx] = payload;
          else cfg.accounts.push(payload);
          if (newFxRate !== null) {
            cfg.fx_rates = cfg.fx_rates || [];
            if (!cfg.fx_rates.some((f) => f.currency === currency)) {
              cfg.fx_rates.push({
                currency,
                to_sgd: newFxRate,
                minor_scale: minorScaleFor(currency),
                updated_at: nowIso,
              });
            }
          }
        },
        `feat(finance): ${isNew ? 'add' : 'update'} account ${payload.name}`,
        shouldCalibrate ? '' : '账户已保存',
      );
      if (!ok) return;
      state.editingAccountId = payload.id;
    }

    if (shouldCalibrate) {
      const today = todayIsoDate();
      const balDate = el('accBalanceDate').value || today;
      const calTime = balDate < today ? '23:59' : nowTimeHm();
      const fxRate = currency === 'SGD' ? 1.0 : (newFxRate ?? getFxMap().get(currency));
      if (!Number.isFinite(fxRate) || fxRate <= 0) {
        return setFormError(errEl, `缺少币种 ${currency} 的汇率，请先前往「其他设置」补充。`);
      }
      const calEvent = {
        op: 'upsert',
        id: makeId('tx'),
        tx_date: balDate,
        tx_time: calTime,
        kind: 'balance_update',
        category_id: null,
        account_id: payload.id,
        to_account_id: null,
        amount_minor: targetBalanceMinor,
        currency,
        fx_rate_to_sgd: fxRate,
        to_amount_minor: null,
        to_currency: null,
        note: '账户余额校准',
        created_by: state.member,
        include_in_stats: 0,
        include_in_budget: 0,
        updated_at: new Date().toISOString(),
        updated_by: state.member,
      };
      const commitMsg = `feat(finance): ${state.member} calibrate ${payload.name}`;
      queueTxShardFlush(ledgerShardPath(balDate, state.member), calEvent, commitMsg);
      if (state.db) {
        state.db.run(
          `INSERT OR REPLACE INTO fin_transactions
            (id, tx_date, tx_time, kind, category_id, account_id, to_account_id,
             amount_minor, currency, fx_rate_to_sgd, to_amount_minor, to_currency, note,
             created_by, include_in_stats, include_in_budget, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            calEvent.id, calEvent.tx_date, calEvent.tx_time, calEvent.kind, calEvent.category_id,
            calEvent.account_id, calEvent.to_account_id, calEvent.amount_minor, calEvent.currency,
            calEvent.fx_rate_to_sgd, calEvent.to_amount_minor, calEvent.to_currency, calEvent.note,
            calEvent.created_by, calEvent.include_in_stats, calEvent.include_in_budget,
            calEvent.updated_at, calEvent.updated_by,
          ],
        );
      } else {
        rehydrateDb();
      }
      state.editingAccountBalanceMinor = targetBalanceMinor;
      triggerRenderAll();
      closeDialog(el('accountDialog'));
      toast(metaChanged ? '账户与最新余额已保存' : '余额校准已保存');
      return;
    }

    closeDialog(el('accountDialog'));
  } finally {
    setAccountButtonsDisabled(false);
    accountSaving = false;
  }
}

export async function deleteAccount() {
  if (!state.editingAccountId || accountSaving) return;
  const id = state.editingAccountId;
  const acc = getAccountMap().get(id);
  const errEl = el('accountFormError');
  setFormError(errEl);

  const linkedTxCount = getAllTransactions().filter((t) => t.account_id === id || t.to_account_id === id).length;
  if (linkedTxCount > 0) {
    return setFormError(errEl, `该账户已有 ${linkedTxCount} 笔关联流水或余额记录，无法直接删除；请勾选上方「归档该账户」。`);
  }
  const linkedRec = (state.config.recurring || []).filter((r) => r.account_id === id || r.to_account_id === id);
  if (linkedRec.length > 0) {
    return setFormError(errEl, `该账户仍被 ${linkedRec.length} 个记账模板引用，请先在「模板设置」中修改或删除相关模板。`);
  }

  if (!confirm(`确认永久删除账户「${acc?.name || id}」？`)) return;
  accountSaving = true;
  setAccountButtonsDisabled(true);
  try {
    const ok = await updateFinanceConfig(
      (cfg) => {
        cfg.accounts = (cfg.accounts || []).filter((a) => a.id !== id);
      },
      `feat(finance): delete account ${acc?.name || id}`,
      '账户已删除',
    );
    if (ok) closeDialog(el('accountDialog'));
  } finally {
    setAccountButtonsDisabled(false);
    accountSaving = false;
  }
}

export function syncBudgetScopeUi() {
  const scopeType = el('budgetScopeType').value;
  const field = el('budgetScopeKeyField');
  const sel = el('budgetScopeKey');
  sel.textContent = '';
  if (scopeType === 'total') {
    field.classList.add('hidden');
    return;
  }
  field.classList.remove('hidden');
  const expCats = (state.config.categories || []).filter((c) => c.kind === 'expense' && !Number(c.archived));
  if (scopeType === 'group') {
    el('budgetScopeKeyLabel').textContent = '选择支出大类';
    for (const g of [...new Set(expCats.map((c) => c.group_name))]) sel.appendChild(new Option(g, g));
  } else {
    el('budgetScopeKeyLabel').textContent = '选择二级分类';
    for (const c of expCats) sel.appendChild(new Option(`${c.group_name} · ${c.name}`, c.id));
  }
}

export function openBudgetDialog(budget = null) {
  state.editingBudgetId = budget ? budget.id : null;
  el('budgetDialogTitle').textContent = budget ? '编辑月度预算' : '设置月度预算';
  setFormError(el('budgetFormError'));
  el('budgetDeleteBtn').classList.toggle('hidden', !budget);
  el('budgetYearMonthMode').value = budget && budget.year_month !== 'default' ? 'month' : 'default';
  el('budgetScopeType').value = budget?.scope_type || 'total';
  syncBudgetScopeUi();
  if (budget && budget.scope_type !== 'total') el('budgetScopeKey').value = budget.scope_key;
  el('budgetAmount').value = budget ? formatMajorInput(budget.amount_sgd_minor, 'SGD') : '';
  openDialog(el('budgetDialog'));
}

export async function saveBudgetForm(e) {
  e.preventDefault();
  const errEl = el('budgetFormError');
  setFormError(errEl);

  const amountMajor = Number(el('budgetAmount').value);
  if (!Number.isFinite(amountMajor) || amountMajor <= 0) {
    return setFormError(errEl, '请输入大于 0 的预算金额。');
  }
  const scopeType = el('budgetScopeType').value;
  const scopeKey = scopeType === 'total' ? 'all' : el('budgetScopeKey').value;
  const yearMonth = el('budgetYearMonthMode').value === 'month' ? state.budgetMonth : 'default';

  const existing = state.editingBudgetId
    ? (state.config.budgets || []).find((b) => b.id === state.editingBudgetId)
    : null;
  // Switching a default budget to month-specific creates a new override instead of erasing the default rule.
  const targetId = existing && existing.year_month === yearMonth ? existing.id : makeId('bdg');

  const payload = {
    id: targetId,
    year_month: yearMonth,
    scope_type: scopeType,
    scope_key: scopeKey,
    amount_sgd_minor: toMinor(amountMajor, 'SGD'),
    updated_at: new Date().toISOString(),
  };

  const ok = await updateFinanceConfig(
    (cfg) => {
      cfg.budgets = cfg.budgets || [];
      const idx = cfg.budgets.findIndex((b) => (
        b.id === payload.id
        || (b.year_month === payload.year_month && b.scope_type === payload.scope_type && b.scope_key === payload.scope_key)
      ));
      if (idx >= 0) cfg.budgets[idx] = payload;
      else cfg.budgets.push(payload);
    },
    `feat(finance): save budget ${payload.year_month} ${payload.scope_type}:${payload.scope_key}`,
    '月度预算已保存',
  );
  if (ok) closeDialog(el('budgetDialog'));
}

export async function deleteBudget() {
  if (!state.editingBudgetId) return;
  if (!confirm('确认删除这条预算规则？')) return;
  const id = state.editingBudgetId;
  const ok = await updateFinanceConfig(
    (cfg) => {
      cfg.budgets = (cfg.budgets || []).filter((b) => b.id !== id);
    },
    `feat(finance): delete budget ${id}`,
    '预算已删除',
  );
  if (ok) closeDialog(el('budgetDialog'));
}
