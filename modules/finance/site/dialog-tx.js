// Quick-entry / Edit transaction / Edit or Delete balance_update dialog.
import { closeDialog, el, isDesktopPointer, openDialog } from '/frame/family-ui.js?v=69';
import {
  TX_KIND_LABELS,
  convertMinorRaw,
  formatMajorInput,
  formatMinorMoney,
  ledgerShardPath,
  makeId,
  nowTimeHm,
  stepForCurrency,
  toMinor,
  todayIsoDate,
} from './finance-model.js?v=69';
import {
  UNGROUPED_TEMPLATE_KEY,
  applyAccountFiltersFor,
  evictQueuedTx,
  getAccountMap,
  getAllTransactions,
  getCategoryMap,
  getFxMap,
  getFxScaleMap,
  getTemplateGroups,
  node,
  populateCascadingCategories,
  populateCurrencyFilter,
  populateFilteredAccounts,
  populateMemberSelect,
  populateToAccountSelect,
  queueTxShardFlush,
  rehydrateDb,
  setFormError,
  setSyncStatus,
  state,
  toast,
  triggerRenderAll,
  triggerSwitchTab,
  upsertEventsIntoState,
} from './state-sync.js?v=69';

const TX_DRAFT_KEY = 'fam_finance_tx_draft_v1';

let txSaving = false;

function readTxDraft() {
  try {
    const raw = sessionStorage.getItem(TX_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!['expense', 'income', 'transfer'].includes(parsed.kind)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearTxDraft() {
  try {
    sessionStorage.removeItem(TX_DRAFT_KEY);
  } catch {}
}

export function saveTxDraft({ onlyIfExistingOrContent = false } = {}) {
  if (state.editingTxId || !['expense', 'income', 'transfer'].includes(state.txKind)) return;
  const amount = el('txAmount')?.value || '';
  const toAmount = el('txToAmount')?.value || '';
  const note = el('txNote')?.value || '';
  if (
    onlyIfExistingOrContent
    && !String(amount).trim()
    && !String(toAmount).trim()
    && !String(note).trim()
    && !readTxDraft()
  ) {
    return;
  }
  const draft = {
    v: 1,
    kind: state.txKind,
    memberFilter: el('txMemberFilter')?.value || 'all',
    currencyFilter: el('txCurrencyFilter')?.value || 'all',
    accountTypeFilter: el('txAccountTypeFilter')?.value || 'all',
    accountId: el('txAccount')?.value || '',
    toAccountId: el('txToAccount')?.value || '',
    txDate: el('txDate')?.value || '',
    txTime: el('txTime')?.value || '',
    amount,
    toAmount,
    categoryGroup: el('txCategoryGroup')?.value || '',
    categoryId: el('txCategoryId')?.value || '',
    note,
    savedAt: Date.now(),
  };
  try {
    sessionStorage.setItem(TX_DRAFT_KEY, JSON.stringify(draft));
  } catch {}
}

function setTxButtonsDisabled(disabled) {
  for (const id of ['txSubmitBtn', 'txSaveContinueBtn', 'txDeleteBtn']) {
    const btn = el(id);
    if (btn) btn.disabled = disabled;
  }
}

function getCurrentDefaultExpensePref() {
  const raw = state.config?.meta?.default_expense_prefs?.[state.member];
  if (!raw || typeof raw !== 'object') return null;
  const openTab = raw.open_tab === 'expense' ? 'expense' : 'template';
  const accountId = (state.config?.accounts || []).some((a) => a.id === raw.account_id && !Number(a.archived))
    ? raw.account_id
    : '';
  const categoryId = (state.config?.categories || []).some((c) => c.id === raw.category_id && c.kind === 'expense' && !Number(c.archived))
    ? raw.category_id
    : '';
  return { open_tab: openTab, account_id: accountId, category_id: categoryId };
}

export function syncTxAccountDropdown(preferredId = '') {
  const editingTx = state.editingTxId
    ? getAllTransactions().find((t) => t.id === state.editingTxId)
    : null;
  populateFilteredAccounts(el('txAccount'), {
    owner: el('txMemberFilter').value,
    currency: el('txCurrencyFilter').value,
    accountType: el('txAccountTypeFilter').value,
    includeAccountId: editingTx?.account_id || null,
    preferredId: preferredId || el('txAccount').value,
  });
}

export function syncTxCategoryDropdowns(preferredCatId = '', preferredGroup = '') {
  if (state.txKind !== 'expense' && state.txKind !== 'income') return;
  const editingTx = state.editingTxId
    ? getAllTransactions().find((t) => t.id === state.editingTxId)
    : null;
  populateCascadingCategories(el('txCategoryGroup'), el('txCategoryId'), state.txKind, {
    preferredCatId,
    preferredGroup,
    includeCategoryId: editingTx?.category_id || null,
  });
}

export function syncTxCurrencyAndTransferUi() {
  const accMap = getAccountMap();
  const fxScaleMap = getFxScaleMap();
  const fromAcc = accMap.get(el('txAccount').value);
  const toAcc = accMap.get(el('txToAccount').value);
  const fromCur = fromAcc?.currency || 'SGD';
  const toCur = toAcc?.currency || 'SGD';
  el('txCurrencyTag').textContent = fromCur;
  const fromStep = stepForCurrency(fromCur, fxScaleMap);
  el('txAmount').step = fromStep;
  el('txAmount').placeholder = fromStep === '1' ? '0' : (fromStep === '0.001' ? '0.000' : '0.00');

  const isCrossCurrencyTransfer = state.txKind === 'transfer' && fromCur !== toCur;
  el('txToAmountRow').classList.toggle('hidden', !isCrossCurrencyTransfer);
  if (isCrossCurrencyTransfer) {
    el('txToCurrencyTag').textContent = toCur;
    el('txToAmount').step = stepForCurrency(toCur, fxScaleMap);
    const rawAmt = Number(el('txAmount').value);
    if (Number.isFinite(rawAmt) && rawAmt > 0 && !el('txToAmount').value) {
      const fxMap = getFxMap();
      const srcMinor = toMinor(rawAmt, fromCur, fxScaleMap);
      const dstMinor = convertMinorRaw(srcMinor, fromCur, toCur, fxMap, fxScaleMap);
      el('txToAmount').placeholder = dstMinor !== null ? formatMajorInput(dstMinor, toCur, fxScaleMap) : '请填写转入金额';
    }
  }
}

export function formatTxAmountInput(inputEl, accountEl = el('txAccount')) {
  if (!inputEl) return;
  const raw = String(inputEl.value ?? '').trim();
  if (!raw) return;
  const num = Number(raw);
  if (!Number.isFinite(num)) return;
  if (state.txKind !== 'balance_update' && num < 0) return;
  const fxScaleMap = getFxScaleMap();
  const cur = getAccountMap().get(accountEl?.value)?.currency || 'SGD';
  inputEl.value = formatMajorInput(toMinor(num, cur, fxScaleMap), cur, fxScaleMap);
}

function renderTxTemplatePicker() {
  const box = el('txTemplatePicker');
  const tabsBox = el('txTemplateGroupTabs');
  box.textContent = '';
  tabsBox.textContent = '';

  const allEnabled = [...(state.config.recurring || [])]
    .filter((r) => Number(r.enabled ?? 1) === 1)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  if (!allEnabled.length) {
    tabsBox.classList.add('hidden');
    box.appendChild(node('div', 'empty-state', '尚未配置可用模板。'));
    const goBtn = node('button', 'fam-btn fam-btn-sm', '前往模板设置新增');
    goBtn.type = 'button';
    goBtn.addEventListener('click', () => {
      closeDialog(el('txDialog'));
      triggerSwitchTab('templates');
    });
    box.appendChild(goBtn);
    return;
  }

  const allGroups = getTemplateGroups();
  const activeGroups = allGroups.filter((g) => allEnabled.some((r) => String(r.group_name || '').trim() === g));
  const hasUngrouped = allEnabled.some((r) => !String(r.group_name || '').trim());

  const tabItems = activeGroups.map((g) => ({
    key: g,
    label: `${g}（${allEnabled.filter((r) => String(r.group_name || '').trim() === g).length}）`,
  }));
  if (hasUngrouped) {
    tabItems.push({
      key: UNGROUPED_TEMPLATE_KEY,
      label: `未分组（${allEnabled.filter((r) => !String(r.group_name || '').trim()).length}）`,
    });
  }

  if (!tabItems.some((item) => item.key === state.txTemplateGroupFilter)) {
    state.txTemplateGroupFilter = tabItems[0]?.key || '';
  }

  tabsBox.classList.toggle('hidden', tabItems.length === 0);
  for (const item of tabItems) {
    const tabBtn = node('button', `chip-btn${state.txTemplateGroupFilter === item.key ? ' active' : ''}`, item.label);
    tabBtn.type = 'button';
    tabBtn.addEventListener('click', () => {
      state.txTemplateGroupFilter = item.key;
      renderTxTemplatePicker();
    });
    tabsBox.appendChild(tabBtn);
  }

  const list = state.txTemplateGroupFilter === UNGROUPED_TEMPLATE_KEY
    ? allEnabled.filter((r) => !String(r.group_name || '').trim())
    : allEnabled.filter((r) => String(r.group_name || '').trim() === state.txTemplateGroupFilter);

  const accMap = getAccountMap();
  const catMap = getCategoryMap();
  const fxScaleMap = getFxScaleMap();

  for (const rec of list) {
    const acc = accMap.get(rec.account_id);
    const toAcc = accMap.get(rec.to_account_id);
    const cat = catMap.get(rec.category_id);

    const btn = node('button', 'tx-template-item');
    btn.type = 'button';
    const info = node('div', 'tx-template-item-info');
    info.appendChild(node('strong', '', rec.name));
    const meta = [
      TX_KIND_LABELS[rec.kind] || rec.kind,
      cat ? `${cat.group_name}/${cat.name}` : '',
      rec.kind === 'transfer' ? `${acc?.name || ''} → ${toAcc?.name || ''}` : (acc?.name || ''),
    ].filter(Boolean).join(' · ');
    info.appendChild(node('span', '', meta));
    btn.appendChild(info);

    const amtCls = rec.kind === 'income' ? 'amount-income' : rec.kind === 'transfer' ? 'amount-transfer' : 'amount-expense';
    btn.appendChild(node('strong', `tx-amount ${amtCls}`, formatMinorMoney(rec.amount_minor || 0, rec.currency, { fxScaleMap })));

    btn.addEventListener('click', () => {
      state.txKind = rec.kind || 'expense';
      state.defaultExpenseCatId = '';
      el('txDialogTitle').textContent = `模板记账 · ${rec.name}`;
      applyAccountFiltersFor(
        el('txMemberFilter'),
        el('txCurrencyFilter'),
        el('txAccountTypeFilter'),
        rec.account_id || '',
        state.member,
      );
      syncTxAccountDropdown(rec.account_id || '');
      if (rec.to_account_id) el('txToAccount').value = rec.to_account_id;
      const fromCur = accMap.get(el('txAccount').value)?.currency || 'SGD';
      const toCur = accMap.get(el('txToAccount').value)?.currency || fromCur;
      el('txAmount').value = Number(rec.amount_minor) > 0 ? formatMajorInput(rec.amount_minor, fromCur, fxScaleMap) : '';
      el('txToAmount').value = rec.to_amount_minor != null ? formatMajorInput(rec.to_amount_minor, toCur, fxScaleMap) : '';
      el('txNote').value = rec.note || rec.name || '';
      syncTxKindUi(rec.category_id || '');
      saveTxDraft();
      if (isDesktopPointer()) setTimeout(() => el('txAmount').focus(), 20);
    });
    box.appendChild(btn);
  }
}

export function syncTxKindUi(preferredCatId = '') {
  const isBalanceUpdate = state.txKind === 'balance_update';
  el('txKindTabs').classList.toggle('hidden', isBalanceUpdate);
  document.querySelectorAll('#txKindTabs .kind-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kind === state.txKind);
  });

  if (!state.editingTxId && state.txKind !== 'template') {
    if (!el('txDialogTitle').textContent.startsWith('模板记账')) {
      el('txDialogTitle').textContent = '记一笔';
    }
  } else if (!state.editingTxId && state.txKind === 'template') {
    el('txDialogTitle').textContent = '记一笔';
  }

  const isTemplate = state.txKind === 'template';
  el('txTemplateSection').classList.toggle('hidden', !isTemplate);
  el('txMainFields').classList.toggle('hidden', isTemplate);
  if (isTemplate) {
    renderTxTemplatePicker();
    return;
  }

  const isTransfer = state.txKind === 'transfer';
  el('txFilterRow').classList.toggle('hidden', isBalanceUpdate);
  el('txAccountLabel').textContent = isTransfer ? '转出账户' : '账户';
  el('txToAccountField').classList.toggle('hidden', !isTransfer);
  el('txCategorySection').classList.toggle('hidden', isTransfer || isBalanceUpdate);
  el('txTimeRow').classList.toggle('hidden', !isBalanceUpdate);
  if (!isTransfer && !isBalanceUpdate) {
    const resolvedCat = preferredCatId
      || (state.txKind === 'expense' && !state.editingTxId ? state.defaultExpenseCatId : '')
      || el('txCategoryId').value;
    syncTxCategoryDropdowns(resolvedCat);
  }
  syncTxCurrencyAndTransferUi();
}

export function openTxDialog(tx = null, preset = {}) {
  state.editingTxId = tx ? tx.id : null;
  // Always keep tombstones in the current member's own shard to preserve strict per-user ownership.
  state.editingTxOrigShard = tx ? ledgerShardPath(tx.tx_date, state.member) : null;

  const isPlainNew = !tx && !preset.kind && !preset.accountId && !preset.categoryId;
  const draft = isPlainNew ? readTxDraft() : null;
  const pref = isPlainNew && !draft ? getCurrentDefaultExpensePref() : null;
  state.txKind = tx
    ? tx.kind
    : (draft ? draft.kind : (preset.kind || (pref?.open_tab === 'expense' ? 'expense' : 'template')));
  state.defaultExpenseCatId = isPlainNew && !draft ? (pref?.category_id || '') : '';

  const isBalanceUpdate = state.txKind === 'balance_update';
  el('txDialogTitle').textContent = isBalanceUpdate
    ? '编辑余额校准'
    : (tx ? '编辑流水' : (preset.templateName ? `模板记账 · ${preset.templateName}` : '记一笔'));
  const errEl = el('txFormError');
  setFormError(errEl);
  el('txDeleteBtn').classList.toggle('hidden', !tx);
  el('txSaveContinueBtn').classList.toggle('hidden', Boolean(tx));
  el('txTemplateTab').classList.toggle('hidden', Boolean(tx));

  populateMemberSelect(el('txMemberFilter'));

  const activeAccounts = (state.config.accounts || [])
    .filter((a) => !Number(a.archived) || (tx && (a.id === tx.account_id || a.id === tx.to_account_id)))
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  const toAccSel = el('txToAccount');
  const targetAccId = draft?.accountId || preset.accountId || tx?.account_id || pref?.account_id || '';
  const targetCatId = draft?.categoryId || tx?.category_id || preset.categoryId || pref?.category_id || '';
  const fallbackMember = (tx?.created_by === 'Jonathan' || tx?.created_by === 'ShinyRyo') ? tx.created_by : state.member;
  if (draft) {
    const memberFilterEl = el('txMemberFilter');
    memberFilterEl.value = [...memberFilterEl.options].some((o) => o.value === draft.memberFilter)
      ? draft.memberFilter
      : state.member;
    populateCurrencyFilter(el('txCurrencyFilter'), draft.currencyFilter || 'all');
    const typeFilterEl = el('txAccountTypeFilter');
    typeFilterEl.value = [...typeFilterEl.options].some((o) => o.value === draft.accountTypeFilter)
      ? draft.accountTypeFilter
      : 'all';
    syncTxAccountDropdown(targetAccId);
  } else {
    applyAccountFiltersFor(
      el('txMemberFilter'),
      el('txCurrencyFilter'),
      el('txAccountTypeFilter'),
      targetAccId,
      fallbackMember,
    );
    syncTxAccountDropdown(targetAccId);
  }
  el('txAccount').disabled = isBalanceUpdate;

  const selectedAccId = el('txAccount').value;
  populateToAccountSelect(toAccSel, activeAccounts, draft?.toAccountId || tx?.to_account_id || preset.toAccountId || '', selectedAccId);

  const fxScaleMap = getFxScaleMap();
  const fromCur = getAccountMap().get(selectedAccId)?.currency || tx?.currency || 'SGD';
  const toCur = getAccountMap().get(toAccSel.value)?.currency || tx?.to_currency || fromCur;

  el('txAmount').value = tx
    ? formatMajorInput(tx.amount_minor, fromCur, fxScaleMap)
    : (draft ? (draft.amount ?? '') : (preset.amountMinor != null ? formatMajorInput(preset.amountMinor, fromCur, fxScaleMap) : ''));
  el('txToAmount').value = tx && tx.to_amount_minor != null
    ? formatMajorInput(tx.to_amount_minor, toCur, fxScaleMap)
    : (draft ? (draft.toAmount ?? '') : (preset.toAmountMinor != null ? formatMajorInput(preset.toAmountMinor, toCur, fxScaleMap) : ''));
  el('txDate').value = tx ? tx.tx_date : (draft?.txDate || todayIsoDate());
  el('txTime').value = tx?.tx_time || (draft?.txTime || nowTimeHm());
  el('txNote').value = tx ? (tx.note || '') : (draft ? (draft.note ?? '') : (preset.note || ''));

  renderQuickNoteChips();
  syncTxKindUi(targetCatId);
  if (draft && !draft.categoryId && draft.categoryGroup) {
    syncTxCategoryDropdowns('', draft.categoryGroup);
  }
  openDialog(el('txDialog'));
  if (draft) toast('已恢复上次未保存的草稿');
  if (isDesktopPointer() && state.txKind !== 'template') {
    setTimeout(() => el('txAmount').focus(), 40);
  }
}

function renderQuickNoteChips() {
  const box = el('txQuickNoteChips');
  if (!box) return;
  box.textContent = '';
  for (const tag of state.config.meta?.quick_notes || []) {
    const btn = node('button', 'quick-note-chip', tag);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      const inp = el('txNote');
      const cur = inp.value.trim();
      if (!cur) inp.value = tag;
      else if (!cur.includes(tag)) inp.value = `${cur} ${tag}`;
      saveTxDraft();
      if (isDesktopPointer()) inp.focus();
    });
    box.appendChild(btn);
  }
}

export async function saveTransaction({ keepOpen = false } = {}) {
  if (txSaving) return;
  const errEl = el('txFormError');
  setFormError(errEl);
  if (!state.ctx?.hasToken) return setFormError(errEl, '尚未配置同步令牌，无法保存流水。');

  const isBalanceUpdate = state.txKind === 'balance_update';
  const rawAmount = Number(el('txAmount').value);
  if (!Number.isFinite(rawAmount) || (!isBalanceUpdate && rawAmount <= 0)) {
    return setFormError(errEl, isBalanceUpdate ? '请输入有效的余额数字。' : '请输入大于 0 的金额。');
  }

  const accMap = getAccountMap();
  const fxScaleMap = getFxScaleMap();
  const fxMap = getFxMap();
  const accountId = el('txAccount').value;
  const fromAcc = accMap.get(accountId);
  if (!fromAcc) return setFormError(errEl, '请选择有效账户。');
  const currencyCode = String(fromAcc.currency || 'SGD').toUpperCase();
  const amountMinor = toMinor(rawAmount, currencyCode, fxScaleMap);

  let toAccountId = null;
  let toAmountMinor = null;
  let toCurrency = null;
  if (state.txKind === 'transfer') {
    toAccountId = el('txToAccount').value;
    if (!toAccountId || toAccountId === accountId) {
      return setFormError(errEl, '转账的转入账户必须与转出账户不同。');
    }
    const toAcc = accMap.get(toAccountId);
    toCurrency = String(toAcc?.currency || currencyCode).toUpperCase();
    if (toCurrency !== currencyCode) {
      const rawTo = Number(el('txToAmount').value || el('txToAmount').placeholder);
      if (!Number.isFinite(rawTo) || rawTo <= 0) {
        return setFormError(errEl, '跨币种转账请填写有效的转入金额。');
      }
      toAmountMinor = toMinor(rawTo, toCurrency, fxScaleMap);
    } else {
      toAmountMinor = amountMinor;
    }
  }

  let categoryId = null;
  if (state.txKind === 'expense' || state.txKind === 'income') {
    categoryId = el('txCategoryId').value;
    if (!categoryId) return setFormError(errEl, '请选择一个分类。');
  }

  const txDate = el('txDate').value || todayIsoDate();
  const nowIso = new Date().toISOString();
  const existing = state.editingTxId
    ? getAllTransactions().find((t) => t.id === state.editingTxId)
    : null;
  const txTime = isBalanceUpdate
    ? (el('txTime').value || existing?.tx_time || nowTimeHm())
    : (existing?.tx_time || nowTimeHm());

  const existingRate = Number(existing?.fx_rate_to_sgd);
  const fxRate = existing && String(existing.currency || '').toUpperCase() === currencyCode && Number.isFinite(existingRate) && existingRate > 0
    ? existingRate
    : fxMap.get(currencyCode);
  if (!Number.isFinite(fxRate) || fxRate <= 0) {
    return setFormError(errEl, `缺少币种 ${currencyCode} 的汇率，请先前往「其他设置」补充。`);
  }

  const includeFlags = (state.txKind === 'transfer' || isBalanceUpdate)
    ? { stats: 0, budget: 0 }
    : {
      stats: existing && (existing.kind === 'expense' || existing.kind === 'income') ? Number(existing.include_in_stats ?? 1) : 1,
      budget: existing && (existing.kind === 'expense' || existing.kind === 'income') ? Number(existing.include_in_budget ?? 1) : 1,
    };

  const event = {
    op: 'upsert',
    id: state.editingTxId || makeId('tx'),
    tx_date: txDate,
    tx_time: txTime,
    kind: state.txKind,
    category_id: categoryId,
    account_id: accountId,
    to_account_id: toAccountId,
    amount_minor: amountMinor,
    currency: currencyCode,
    fx_rate_to_sgd: fxRate,
    to_amount_minor: toAmountMinor,
    to_currency: toCurrency,
    note: el('txNote').value.trim(),
    created_by: existing?.created_by || state.member,
    include_in_stats: includeFlags.stats,
    include_in_budget: includeFlags.budget,
    updated_at: nowIso,
    updated_by: state.member,
  };

  const shardPath = ledgerShardPath(txDate, state.member);
  const commitMsg = `feat(finance): ${state.member} ${state.editingTxId ? 'update' : 'add'} ${event.kind} ${event.amount_minor} ${event.currency}`;

  txSaving = true;
  setTxButtonsDisabled(true);
  try {
    queueTxShardFlush(shardPath, event, commitMsg);
    // pendingTxByShard overlays state.events during rehydrateDb() and upserts on flush success.
    if (state.db) {
      state.db.run(
        `INSERT OR REPLACE INTO fin_transactions
          (id, tx_date, tx_time, kind, category_id, account_id, to_account_id,
           amount_minor, currency, fx_rate_to_sgd, to_amount_minor, to_currency, note,
           created_by, include_in_stats, include_in_budget, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          event.id, event.tx_date, event.tx_time, event.kind, event.category_id,
          event.account_id, event.to_account_id, event.amount_minor, event.currency,
          event.fx_rate_to_sgd, event.to_amount_minor, event.to_currency, event.note,
          event.created_by, event.include_in_stats, event.include_in_budget,
          event.updated_at, event.updated_by,
        ],
      );
    } else {
      rehydrateDb();
    }
    triggerRenderAll();
    if (!state.editingTxId) clearTxDraft();
    toast(state.editingTxId ? '流水已更新' : '已保存一笔记录');

    if (keepOpen) {
      el('txAmount').value = '';
      el('txToAmount').value = '';
      el('txNote').value = '';
      if (isDesktopPointer()) el('txAmount').focus();
    } else {
      closeDialog(el('txDialog'));
    }
  } finally {
    setTxButtonsDisabled(false);
    txSaving = false;
  }
}

export async function deleteCurrentTransaction() {
  if (!state.editingTxId || txSaving) return;
  if (!confirm('确认删除这笔记录？')) return;
  const txId = state.editingTxId;
  const origTx = getAllTransactions().find((t) => t.id === txId);
  const shardPath = state.editingTxOrigShard || ledgerShardPath(origTx?.tx_date || el('txDate').value || todayIsoDate(), state.member);
  const delEvent = {
    op: 'delete',
    id: txId,
    tx_date: origTx?.tx_date || el('txDate').value || todayIsoDate(),
    updated_at: new Date().toISOString(),
    updated_by: state.member,
  };

  txSaving = true;
  setTxButtonsDisabled(true);
  evictQueuedTx(txId);
  try {
    setSyncStatus('syncing', '删除中…');
    await state.store.upsertShardEvents(
      shardPath,
      [delEvent],
      `feat(finance): ${state.member} delete tx ${delEvent.id}`,
      (r) => r.id,
    );
    upsertEventsIntoState([delEvent]);
    rehydrateDb();
    triggerRenderAll();
    closeDialog(el('txDialog'));
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    toast('已删除该笔记录');
  } catch (err) {
    setSyncStatus('error', '删除失败');
    toast(err?.message || '删除失败', true);
  } finally {
    setTxButtonsDisabled(false);
    txSaving = false;
  }
}
