// Budgets view + Other settings view (per-member default expense prefs & FX rates).
import { el } from '/frame/family-ui.js?v=70';
import {
  evaluateBudgets,
  formatMinorMoney,
  minorScaleFor,
  txToSgdMinor,
} from './finance-model.js?v=70';
import {
  formatAccountOption,
  getAllTransactions,
  getCategoryMap,
  getFxMap,
  getFxScaleMap,
  memberLabel,
  node,
  state,
  toast,
  updateFinanceConfig,
} from './state-sync.js?v=70';

let onOpenBudget = null;
export function setBudgetsOpenHandler(fn) {
  onOpenBudget = fn;
}

export function renderBudgetsView() {
  const period = state.budgetMonth;
  el('budgetMonthLabel').textContent = period;
  el('budgetPeriodHint').textContent = `${period} 预算进度（当月专属预算优先于每月默认预算）`;

  const fxMap = getFxMap();
  const fxScaleMap = getFxScaleMap();
  const catMap = getCategoryMap();
  const allTxs = getAllTransactions();
  const monthBudgetExpenses = [];
  for (const tx of allTxs) {
    if (tx.kind === 'expense' && Number(tx.include_in_budget) && String(tx.tx_date || '').startsWith(period)) {
      monthBudgetExpenses.push({ ...tx, amount_sgd_minor: txToSgdMinor(tx, fxMap, fxScaleMap) });
    }
  }

  const listBox = el('budgetList');
  listBox.textContent = '';
  const evaluated = evaluateBudgets(state.config.budgets || [], monthBudgetExpenses, period, catMap);
  if (!evaluated.length) {
    listBox.appendChild(node('div', 'empty-state', '尚未设置月度预算，点击右上角「+ 设置预算」即可添加。'));
    return;
  }

  for (const b of evaluated) {
    const item = node('div', 'budget-item');
    const top = node('div', 'budget-item-top');
    const left = node('div');
    left.appendChild(node('strong', '', b.label));
    left.appendChild(node('span', 'panel-sub', b.year_month === 'default' ? ' · 每月默认' : ` · ${b.year_month} 专属`));
    top.appendChild(left);
    const editBtn = node('button', 'fam-btn fam-btn-sm', '编辑');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => onOpenBudget?.(b));
    top.appendChild(editBtn);
    item.appendChild(top);

    const pct = Math.round(b.ratio * 100);
    const remText = b.remainingMinor >= 0
      ? `剩余 ${formatMinorMoney(b.remainingMinor, 'SGD')}`
      : `超支 ${formatMinorMoney(Math.abs(b.remainingMinor), 'SGD')}`;
    item.appendChild(node('div', 'budget-banner-meta', `已用 ${formatMinorMoney(b.spentMinor, 'SGD')} / 限额 ${formatMinorMoney(b.limitMinor, 'SGD')}（${pct}% · ${remText}）`));

    const track = node('div', 'progress-track');
    const fill = node('div', `progress-fill ${b.status === 'over' ? 'over' : b.status === 'warn' ? 'warn' : ''}`);
    fill.style.width = `${Math.min(100, pct)}%`;
    track.appendChild(fill);
    item.appendChild(track);
    listBox.appendChild(item);
  }
}

function renderDefaultExpensePrefs() {
  const container = el('defaultExpensePrefsList');
  if (!container) return;
  container.textContent = '';

  const prefs = state.config.meta?.default_expense_prefs || {};
  const activeAccounts = (state.config.accounts || [])
    .filter((a) => !Number(a.archived))
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const activeExpCats = (state.config.categories || [])
    .filter((c) => c.kind === 'expense' && !Number(c.archived))
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  const catGroups = new Map();
  for (const c of activeExpCats) {
    const g = c.group_name || '未分组';
    if (!catGroups.has(g)) catGroups.set(g, []);
    catGroups.get(g).push(c);
  }

  for (const code of ['Jonathan', 'ShinyRyo']) {
    const curPref = prefs[code] || {};
    const card = node('article', `pref-member-card${code === state.member ? ' is-current' : ''}`);
    card.dataset.prefMember = code;

    const head = node('div', 'pref-member-head');
    head.appendChild(node('strong', '', memberLabel(code)));
    if (code === state.member) {
      head.appendChild(node('span', 'fam-badge fam-badge-accent', '当前登录'));
    }
    card.appendChild(head);

    // 1. Default opening tab
    const openField = node('label', 'field');
    openField.appendChild(node('span', '', '默认打开页'));
    const openSel = document.createElement('select');
    openSel.dataset.prefField = 'open_tab';
    openSel.appendChild(new Option('模板列表（默认）', 'template'));
    openSel.appendChild(new Option('直接记支出', 'expense'));
    openSel.value = curPref.open_tab === 'expense' ? 'expense' : 'template';
    openField.appendChild(openSel);
    card.appendChild(openField);

    // 2. Default expense account
    const accField = node('label', 'field');
    accField.appendChild(node('span', '', '默认支出账户'));
    const accSel = document.createElement('select');
    accSel.dataset.prefField = 'account_id';
    accSel.appendChild(new Option('未设置（自动选首个）', ''));
    const ownAccs = activeAccounts.filter((a) => a.owner === code);
    const otherAccs = activeAccounts.filter((a) => a.owner !== code);
    if (ownAccs.length) {
      const grp = document.createElement('optgroup');
      grp.label = '本人账户';
      for (const a of ownAccs) grp.appendChild(new Option(formatAccountOption(a), a.id));
      accSel.appendChild(grp);
    }
    if (otherAccs.length) {
      const grp = document.createElement('optgroup');
      grp.label = '其他家庭账户';
      for (const a of otherAccs) grp.appendChild(new Option(formatAccountOption(a), a.id));
      accSel.appendChild(grp);
    }
    accSel.value = curPref.account_id && activeAccounts.some((a) => a.id === curPref.account_id) ? curPref.account_id : '';
    accField.appendChild(accSel);
    card.appendChild(accField);

    // 3. Default expense category
    const catField = node('label', 'field');
    catField.appendChild(node('span', '', '默认支出分类'));
    const catSel = document.createElement('select');
    catSel.dataset.prefField = 'category_id';
    catSel.appendChild(new Option('未设置（自动选首个）', ''));
    for (const [gName, items] of catGroups.entries()) {
      const grp = document.createElement('optgroup');
      grp.label = gName;
      for (const c of items) grp.appendChild(new Option(c.name, c.id));
      catSel.appendChild(grp);
    }
    catSel.value = curPref.category_id && activeExpCats.some((c) => c.id === curPref.category_id) ? curPref.category_id : '';
    catField.appendChild(catSel);
    card.appendChild(catField);

    container.appendChild(card);
  }
}

export async function saveDefaultExpensePrefs() {
  const nextPrefs = {};
  document.querySelectorAll('#defaultExpensePrefsList [data-pref-member]').forEach((card) => {
    const code = card.dataset.prefMember;
    const openTab = card.querySelector('[data-pref-field="open_tab"]')?.value === 'expense' ? 'expense' : 'template';
    const accountId = card.querySelector('[data-pref-field="account_id"]')?.value || '';
    const categoryId = card.querySelector('[data-pref-field="category_id"]')?.value || '';
    nextPrefs[code] = {
      open_tab: openTab,
      account_id: accountId,
      category_id: categoryId,
    };
  });
  await updateFinanceConfig(
    (cfg) => {
      cfg.meta = { ...(cfg.meta || {}), default_expense_prefs: nextPrefs };
    },
    'feat(finance): update default expense preferences',
    '默认支付方式已保存',
  );
}

function getReferencedCurrencies() {
  const used = new Set(['SGD']);
  for (const a of state.config?.accounts || []) {
    if (a.currency) used.add(String(a.currency).toUpperCase());
  }
  for (const r of state.config?.recurring || []) {
    if (r.currency) used.add(String(r.currency).toUpperCase());
    if (r.to_currency) used.add(String(r.to_currency).toUpperCase());
  }
  for (const tx of getAllTransactions()) {
    if (tx.currency) used.add(String(tx.currency).toUpperCase());
    if (tx.to_currency) used.add(String(tx.to_currency).toUpperCase());
  }
  return used;
}

export function renderSettingsView() {
  renderDefaultExpensePrefs();

  const fxSource = state.config.meta?.fx_source;
  const fxUpdated = state.config.meta?.fx_auto_updated_at;
  if (fxSource && fxUpdated) {
    const dt = new Date(fxUpdated);
    const dateText = Number.isNaN(dt.getTime()) ? String(fxUpdated).slice(0, 10) : dt.toLocaleDateString('zh-CN');
    const sourceLabel = fxSource === 'manual' ? '手动设置' : fxSource;
    el('fxAutoMetaHint').textContent = `最近更新：${dateText}（来源：${sourceLabel}）。净资产按最新汇率折算，单笔交易记账后永久锁定当日汇率。`;
  }

  const usedCurrencies = getReferencedCurrencies();
  const fxList = el('fxList');
  fxList.textContent = '';
  for (const fx of state.config.fx_rates || []) {
    const code = String(fx.currency || '').toUpperCase();
    const row = node('div', 'fx-row');
    row.appendChild(node('span', 'fx-code', code));

    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.min = '0.000001';
    input.value = String(fx.to_sgd);
    input.dataset.fxCurrency = code;
    input.setAttribute('aria-label', `1 ${code} 折合 SGD`);
    if (code === 'SGD') input.disabled = true;
    row.appendChild(input);

    if (fx.updated_at && code !== 'SGD') {
      const dt = new Date(fx.updated_at);
      const label = Number.isNaN(dt.getTime()) ? String(fx.updated_at).slice(0, 10) : dt.toLocaleDateString('zh-CN');
      row.appendChild(node('span', 'fx-updated-tag', label));
    }

    if (!usedCurrencies.has(code)) {
      const delBtn = node('button', 'fam-btn fam-btn-danger fam-btn-sm fx-del-btn', '删除');
      delBtn.type = 'button';
      delBtn.setAttribute('aria-label', `删除未使用的币种 ${code}`);
      delBtn.addEventListener('click', () => deleteFxCurrency(code));
      row.appendChild(delBtn);
    }

    fxList.appendChild(row);
  }

  const qnBox = el('quickNotesManageList');
  if (qnBox) {
    qnBox.textContent = '';
    for (const tag of state.config.meta?.quick_notes || []) {
      const chip = node('span', 'manage-chip');
      chip.appendChild(node('span', '', tag));
      const delBtn = node('button', '', '×');
      delBtn.type = 'button';
      delBtn.setAttribute('aria-label', `删除标签 ${tag}`);
      delBtn.addEventListener('click', () => removeQuickNote(tag));
      chip.appendChild(delBtn);
      qnBox.appendChild(chip);
    }
  }
}

export async function addQuickNote(e) {
  e.preventDefault();
  const inp = el('quickNoteNewInput');
  const tag = inp?.value.trim() || '';
  if (!tag) return;
  const existing = state.config.meta?.quick_notes || [];
  if (existing.includes(tag)) {
    toast(`标签「${tag}」已存在`, true);
    return;
  }
  const ok = await updateFinanceConfig(
    (cfg) => {
      cfg.meta = { ...(cfg.meta || {}) };
      const list = Array.isArray(cfg.meta.quick_notes) ? [...cfg.meta.quick_notes] : [];
      if (!list.includes(tag)) list.push(tag);
      cfg.meta.quick_notes = list;
    },
    `feat(finance): add quick note ${tag}`,
    '快捷标签已添加',
  );
  if (ok && inp) inp.value = '';
}

async function removeQuickNote(tag) {
  await updateFinanceConfig(
    (cfg) => {
      cfg.meta = { ...(cfg.meta || {}) };
      cfg.meta.quick_notes = (cfg.meta.quick_notes || []).filter((t) => t !== tag);
    },
    `feat(finance): remove quick note ${tag}`,
    '已移除快捷标签',
  );
}

export async function saveFxRates() {
  const inputs = [...document.querySelectorAll('#fxList input[data-fx-currency]')];
  const nextRates = [];
  const nowIso = new Date().toISOString();
  for (const inp of inputs) {
    const code = inp.dataset.fxCurrency;
    const rate = code === 'SGD' ? 1.0 : Number(inp.value);
    if (!Number.isFinite(rate) || rate < 0.000001) {
      toast(`币种 ${code} 汇率无效（须 ≥ 0.000001）`, true);
      return;
    }
    nextRates.push({
      currency: code,
      to_sgd: rate,
      minor_scale: minorScaleFor(code),
      updated_at: nowIso,
    });
  }
  await updateFinanceConfig(
    (cfg) => {
      cfg.fx_rates = nextRates;
      cfg.meta = { ...(cfg.meta || {}), fx_source: 'manual' };
    },
    'feat(finance): manual override FX rates',
    '汇率已手动保存（仅影响净资产及未来新交易）',
  );
}

export async function addFxCurrency() {
  const rawCode = prompt('请输入 3 位 ISO 币种代码（例如 EUR、GBP、HKD）：');
  if (rawCode === null) return;
  const code = rawCode.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    toast('币种代码须为 3 位英文字母（如 EUR）', true);
    return;
  }
  const rawRate = prompt(`请输入 1 ${code} 折合 SGD 的汇率：`, '');
  if (rawRate === null) return;
  const rate = Number(rawRate);
  if (!Number.isFinite(rate) || rate < 0.000001) {
    toast('汇率无效，请输入大于 0 的数字', true);
    return;
  }
  await updateFinanceConfig(
    (cfg) => {
      cfg.fx_rates = cfg.fx_rates || [];
      const existing = cfg.fx_rates.find((r) => r.currency === code);
      const nowIso = new Date().toISOString();
      if (existing) {
        existing.to_sgd = rate;
        existing.updated_at = nowIso;
      } else {
        cfg.fx_rates.push({
          currency: code,
          to_sgd: rate,
          minor_scale: minorScaleFor(code),
          updated_at: nowIso,
        });
      }
      cfg.meta = { ...(cfg.meta || {}), fx_source: 'manual' };
    },
    `feat(finance): add FX currency ${code}`,
    `已添加币种 ${code}`,
  );
}

async function deleteFxCurrency(code) {
  if (!confirm(`确认删除未使用的币种「${code}」？`)) return;
  await updateFinanceConfig(
    (cfg) => {
      cfg.fx_rates = (cfg.fx_rates || []).filter((r) => r.currency !== code);
    },
    `feat(finance): delete unused FX currency ${code}`,
    `已删除币种 ${code}`,
  );
}
