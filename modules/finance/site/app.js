// Slim Finance v2 entrypoint wired onto bootstrapSuiteModule (parent-only).
import { bootstrapSuiteModule } from '/frame/suite-bootstrap.js?v=64';
import { loadSqlJs } from '/frame/family-db.js?v=64';
import { closeDialog, el, isDesktopPointer } from '/frame/family-ui.js?v=64';
import { getCurrentYm, shiftYearMonth, stepForCurrency } from './finance-model.js?v=64';
import {
  clearTxFlushTimer,
  flushPendingTxShards,
  getFxScaleMap,
  hasPendingTx,
  loadFromCacheFirst,
  setRenderCallback,
  setSwitchTabCallback,
  state,
  syncFromRemote,
  toast,
} from './state-sync.js?v=64';
import { renderLedgerView, setLedgerOpenTxHandler } from './view-ledger.js?v=64';
import {
  cancelAccountReorderMode,
  enterAccountReorderMode,
  renderAccountsView,
  saveAccountReorderMode,
  setAccountsOpenHandler,
} from './view-accounts.js?v=64';
import { renderTrendsView } from './view-trends.js?v=64';
import {
  addFxCurrency,
  addQuickNote,
  renderBudgetsView,
  renderSettingsView,
  saveDefaultExpensePrefs,
  saveFxRates,
  setBudgetsOpenHandler,
} from './view-budgets.js?v=64';
import {
  addCategoryGroup,
  deleteCategory,
  openCategoryDialog,
  renderCategoriesView,
  saveCategoryForm,
  syncCategoryGroupSuggestions,
} from './view-categories.js?v=64';
import {
  addTemplateGroup,
  deleteRecurring,
  openRecurringDialog,
  renderTemplatesView,
  saveRecurringForm,
  setTemplatesUseHandler,
  syncRecAccountDropdown,
  syncRecurringFormUi,
  syncRecCategoryDropdowns,
} from './view-templates.js?v=64';
import {
  clearTxDraft,
  deleteCurrentTransaction,
  formatTxAmountInput,
  openTxDialog,
  saveTransaction,
  saveTxDraft,
  syncTxAccountDropdown,
  syncTxCategoryDropdowns,
  syncTxCurrencyAndTransferUi,
  syncTxKindUi,
} from './dialog-tx.js?v=64';
import {
  deleteAccount,
  deleteBudget,
  openAccountDialog,
  openBudgetDialog,
  saveAccountForm,
  saveBudgetForm,
  syncBudgetScopeUi,
} from './dialog-entities.js?v=64';

function renderAll() {
  if (!state.config || !state.db) return;
  if (state.activeTab === 'ledger') renderLedgerView();
  if (state.activeTab === 'accounts') renderAccountsView();
  if (state.activeTab === 'trends') renderTrendsView();
  if (state.activeTab === 'budgets') renderBudgetsView();
  if (state.activeTab === 'categories') renderCategoriesView();
  if (state.activeTab === 'templates') renderTemplatesView();
  if (state.activeTab === 'settings') renderSettingsView();
}

function switchTab(tab) {
  if (tab !== 'accounts' && state.accountReorderMode) {
    cancelAccountReorderMode({ render: false });
  }
  state.activeTab = tab;
  document.querySelectorAll('#financeSubnav .fam-tab').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    if (active && (window.innerWidth <= 820 || !isDesktopPointer())) {
      btn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });
  ['ledger', 'accounts', 'trends', 'budgets', 'categories', 'templates', 'settings'].forEach((name) => {
    el(`view-${name}`).classList.toggle('hidden', name !== tab);
  });
  renderAll();
}

function bindEvents() {
  document.querySelectorAll('#financeSubnav .fam-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  el('quickAddFab').addEventListener('click', () => openTxDialog());

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingTxShards();
    } else if (!document.hidden && state.store && !state.syncing && state.ctx?.hasToken) {
      syncFromRemote({ silent: true });
    }
  });

  // Ledger navigation & filters
  el('ledgerPrevMonth').addEventListener('click', () => {
    state.ledgerAllMonths = false;
    state.ledgerMonth = shiftYearMonth(state.ledgerMonth, -1);
    state.ledgerLimit = 100;
    renderLedgerView();
  });
  el('ledgerNextMonth').addEventListener('click', () => {
    state.ledgerAllMonths = false;
    state.ledgerMonth = shiftYearMonth(state.ledgerMonth, 1);
    state.ledgerLimit = 100;
    renderLedgerView();
  });
  el('ledgerMonthLabel').addEventListener('click', () => {
    state.ledgerAllMonths = false;
    state.ledgerMonth = getCurrentYm();
    state.ledgerLimit = 100;
    renderLedgerView();
  });
  el('ledgerAllMonthsBtn').addEventListener('click', () => {
    state.ledgerAllMonths = !state.ledgerAllMonths;
    state.ledgerLimit = 100;
    renderLedgerView();
  });
  el('ledgerMoreBtn').addEventListener('click', () => {
    state.ledgerLimit += 100;
    renderLedgerView();
  });

  for (const [id, key] of [
    ['filterKind', 'kind'],
    ['filterAccount', 'account'],
    ['filterCategory', 'category'],
    ['filterMember', 'member'],
  ]) {
    el(id).addEventListener('change', (e) => {
      state.filters[key] = e.target.value;
      state.ledgerLimit = 100;
      renderLedgerView();
    });
  }
  el('filterResetBtn').addEventListener('click', () => {
    state.filters = { search: '', kind: 'all', account: 'all', category: 'all', member: 'all' };
    state.ledgerLimit = 100;
    renderLedgerView();
  });

  // Accounts view
  el('showArchivedAccounts').addEventListener('change', (e) => {
    if (state.accountReorderMode) return;
    state.showArchivedAccounts = e.target.checked;
    renderAccountsView();
  });
  el('addAccountBtn').addEventListener('click', () => openAccountDialog());
  el('editAccountOrderBtn').addEventListener('click', enterAccountReorderMode);
  el('cancelAccountOrderBtn').addEventListener('click', () => cancelAccountReorderMode());
  el('saveAccountOrderBtn').addEventListener('click', saveAccountReorderMode);

  // Trends view
  document.querySelectorAll('[data-report-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.reportMode = btn.dataset.reportMode;
      renderTrendsView();
    });
  });
  document.querySelectorAll('[data-matrix-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.matrixKind = btn.dataset.matrixKind;
      renderTrendsView();
    });
  });
  el('matrixExcludeFixed').addEventListener('change', (e) => {
    state.matrixExcludeFixed = e.target.checked;
    renderTrendsView();
  });
  el('reportPrevBtn').addEventListener('click', () => {
    if (state.reportMode === 'year') state.reportYear = String(Number(state.reportYear) - 1);
    else state.reportMonth = shiftYearMonth(state.reportMonth, -1);
    renderTrendsView();
  });
  el('reportNextBtn').addEventListener('click', () => {
    if (state.reportMode === 'year') state.reportYear = String(Number(state.reportYear) + 1);
    else state.reportMonth = shiftYearMonth(state.reportMonth, 1);
    renderTrendsView();
  });

  // Budgets, Categories, Templates, FX Settings
  el('budgetPrevBtn').addEventListener('click', () => {
    state.budgetMonth = shiftYearMonth(state.budgetMonth, -1);
    renderBudgetsView();
  });
  el('budgetNextBtn').addEventListener('click', () => {
    state.budgetMonth = shiftYearMonth(state.budgetMonth, 1);
    renderBudgetsView();
  });
  el('addBudgetBtn').addEventListener('click', () => openBudgetDialog());
  el('addCategoryGroupBtn').addEventListener('click', addCategoryGroup);
  el('addCategoryBtn').addEventListener('click', () => openCategoryDialog());
  document.querySelectorAll('[data-cat-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settingsCatKind = btn.dataset.catKind;
      renderCategoriesView();
    });
  });
  el('addTemplateGroupBtn').addEventListener('click', addTemplateGroup);
  el('addRecurringBtn').addEventListener('click', () => openRecurringDialog());
  el('saveDefaultPrefsBtn').addEventListener('click', saveDefaultExpensePrefs);
  el('saveFxBtn').addEventListener('click', saveFxRates);
  el('addFxBtn').addEventListener('click', addFxCurrency);
  el('quickNoteAddForm').addEventListener('submit', addQuickNote);

  // Dialog close buttons
  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.closeDialog === 'txDialog' && !state.editingTxId) clearTxDraft();
      closeDialog(el(btn.dataset.closeDialog));
    });
  });

  // Tx dialog events
  const txDialogEl = el('txDialog');
  const txFormEl = el('txForm');
  txFormEl.addEventListener('input', () => saveTxDraft());
  txFormEl.addEventListener('change', () => saveTxDraft());
  txDialogEl.addEventListener('cancel', () => {
    if (!state.editingTxId) clearTxDraft();
  });
  txDialogEl.addEventListener('close', () => {
    if (!state.editingTxId) clearTxDraft();
  });

  document.querySelectorAll('#txKindTabs .kind-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.txKind = btn.dataset.kind;
      syncTxKindUi();
      saveTxDraft({ onlyIfExistingOrContent: true });
      if (isDesktopPointer() && state.txKind !== 'template') {
        setTimeout(() => el('txAmount').focus(), 20);
      }
    });
  });
  for (const id of ['txMemberFilter', 'txCurrencyFilter', 'txAccountTypeFilter']) {
    el(id).addEventListener('change', () => {
      syncTxAccountDropdown();
      syncTxCurrencyAndTransferUi();
    });
  }
  el('txCategoryGroup').addEventListener('change', () => {
    syncTxCategoryDropdowns('', el('txCategoryGroup').value);
  });
  el('txAccount').addEventListener('change', syncTxCurrencyAndTransferUi);
  el('txToAccount').addEventListener('change', syncTxCurrencyAndTransferUi);
  el('txAmount').addEventListener('input', syncTxCurrencyAndTransferUi);
  el('txAmount').addEventListener('blur', () => formatTxAmountInput(el('txAmount'), el('txAccount')));
  el('txToAmount').addEventListener('blur', () => formatTxAmountInput(el('txToAmount'), el('txToAccount')));
  txFormEl.addEventListener('submit', (e) => {
    e.preventDefault();
    saveTransaction({ keepOpen: false });
  });
  el('txSaveContinueBtn').addEventListener('click', () => saveTransaction({ keepOpen: true }));
  el('txDeleteBtn').addEventListener('click', deleteCurrentTransaction);

  // Account / Category / Budget / Template dialog events
  el('accCurrency').addEventListener('change', (e) => {
    const cur = e.target.value.trim().toUpperCase() || 'SGD';
    el('accBalanceCurrency').textContent = cur;
    el('accBalance').step = stepForCurrency(cur, getFxScaleMap());
  });
  el('accountForm').addEventListener('submit', saveAccountForm);
  el('accDeleteBtn').addEventListener('click', deleteAccount);
  el('catKind').addEventListener('change', () => syncCategoryGroupSuggestions());
  el('categoryForm').addEventListener('submit', saveCategoryForm);
  el('catDeleteBtn').addEventListener('click', deleteCategory);
  el('budgetScopeType').addEventListener('change', syncBudgetScopeUi);
  el('budgetForm').addEventListener('submit', saveBudgetForm);
  el('budgetDeleteBtn').addEventListener('click', deleteBudget);
  for (const id of ['recMemberFilter', 'recCurrencyFilter', 'recAccountTypeFilter']) {
    el(id).addEventListener('change', () => {
      syncRecAccountDropdown();
      syncRecurringFormUi();
    });
  }
  el('recCategoryGroup').addEventListener('change', () => {
    syncRecCategoryDropdowns('', el('recCategoryGroup').value);
  });
  el('recKind').addEventListener('change', () => syncRecurringFormUi());
  el('recAccount').addEventListener('change', () => syncRecurringFormUi());
  el('recToAccount').addEventListener('change', () => syncRecurringFormUi());
  el('recurringForm').addEventListener('submit', saveRecurringForm);
  el('recDeleteBtn').addEventListener('click', deleteRecurring);
}

async function init() {
  const sqlPromise = loadSqlJs();
  let searchDebounceTimer = null;
  const applyHeaderSearch = (val) => {
    state.filters.search = val;
    state.ledgerLimit = 100;
    if (!state.config || !state.db) return;
    if (state.activeTab !== 'ledger') switchTab('ledger');
    else renderLedgerView();
  };
  const ctx = await bootstrapSuiteModule({
    route: 'finance',
    title: 'Finance',
    parentOnly: true,
    onSync: () => {
      if (state.store && !state.syncing) {
        if (hasPendingTx()) flushPendingTxShards().then(() => syncFromRemote({ silent: false }));
        else syncFromRemote({ silent: false });
      }
    },
    onBeforeHide: () => {
      flushPendingTxShards();
      clearTxFlushTimer();
    },
    search: {
      placeholder: '搜索备注、分类或账户…',
      ariaLabel: '搜索账本流水',
      value: state.filters.search,
      onInput: (val) => {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => applyHeaderSearch(val), 150);
      },
      onClear: () => {
        clearTimeout(searchDebounceTimer);
        applyHeaderSearch('');
      },
    },
  });
  if (!ctx) return;

  state.ctx = ctx;
  state.member = ctx.member;
  state.store = ctx.store;
  state.contents = ctx.contents;

  setRenderCallback(renderAll);
  setSwitchTabCallback(switchTab);
  setLedgerOpenTxHandler(openTxDialog);
  setAccountsOpenHandler(openAccountDialog);
  setBudgetsOpenHandler(openBudgetDialog);
  setTemplatesUseHandler(openTxDialog);

  el('financeSubnav').hidden = false;
  el('quickAddFab').hidden = !ctx.hasToken;
  el('finSetupBanner').classList.toggle('hidden', ctx.hasToken);

  try {
    state.SQL = await sqlPromise;
  } catch (err) {
    toast(`账本引擎初始化失败：${err?.message || err}`, true);
    return;
  }

  bindEvents();

  const hasCache = await loadFromCacheFirst();
  if (hasCache) {
    renderAll();
    if (ctx.hasToken) syncFromRemote({ silent: true });
  } else if (ctx.hasToken) {
    await syncFromRemote({ silent: true });
  }
}

init();
