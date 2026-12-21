import {
  bootstrapSuiteModule, createToastController, displayMemberName, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=1';
import { hydrateFinanceDb, loadSqlJs, queryRows } from '/family/family-db.js?v=1';
import { closeDialog, el, escapeHtml, formatMoney, nowTimeHm, openDialog, todayIso } from '/family/family-ui.js?v=1';
import { loadCachedFinance, loadRemoteFinance } from './config-store.js?v=1';
import { renderPiggyBankView } from './piggy-bank.js?v=1';

const toast = createToastController('toast');
const state = {
  ctx: null,
  SQL: null,
  db: null,
  config: null,
  events: [],
  tab: 'ledger',
  editingId: null,
};

function rehydrate() {
  if (!state.SQL || !state.config) return;
  try { state.db?.close?.(); } catch {}
  state.db = hydrateFinanceDb(state.SQL, state.config, state.events);
}

function getBalances() {
  return state.db ? queryRows(state.db, 'SELECT * FROM v_fin_account_balances ORDER BY sort_order, name') : [];
}

function getSummary() {
  return state.db ? queryRows(state.db, 'SELECT * FROM v_fin_monthly_summary') : [];
}

function getLiveTransactions(limit = 60) {
  if (!state.db) return [];
  return queryRows(
    state.db,
    `SELECT t.*, a.name AS acc_name, c.name AS cat_name
     FROM fin_transactions t
     LEFT JOIN fin_accounts a ON a.id = t.account_id
     LEFT JOIN fin_categories c ON c.id = t.category_id
     WHERE t.kind IN ('expense','income','transfer')
     ORDER BY t.tx_date DESC, t.tx_time DESC, t.id DESC
     LIMIT ?`,
    [limit],
  );
}

function render() {
  if (!state.config || !state.db) return;
  const balances = getBalances();

  // Strictly scoped child view: hide all parent totals, budgets, and accounts
  if (state.ctx.isChild) {
    el('parent-toolbar').classList.add('hidden');
    renderPiggyBankView(el('kpis'), el('content'), balances, state.events);
    return;
  }

  const netWorth = balances.filter((b) => !b.archived).reduce((s, b) => s + Number(b.balance_sgd || 0), 0);
  const summary = getSummary();
  const thisMonth = todayIso().slice(0, 7);
  const mRow = summary.find((r) => r.year_month === thisMonth) || { income_sgd: 0, expense_sgd: 0 };

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">家庭净资产（SGD）</div><div class="fam-kpi-value">${escapeHtml(formatMoney(netWorth, 'SGD'))}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">本月收入</div><div class="fam-kpi-value" style="color:var(--fam-success);">${escapeHtml(formatMoney(mRow.income_sgd, 'SGD'))}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">本月支出</div><div class="fam-kpi-value" style="color:var(--fam-danger);">${escapeHtml(formatMoney(mRow.expense_sgd, 'SGD'))}</div></div>
  `;

  document.querySelectorAll('#fin-tabs .fam-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));

  if (state.tab === 'piggy') {
    renderPiggyBankView(el('kpis'), el('content'), balances, state.events);
    return;
  }

  if (state.tab === 'ledger') {
    const txs = getLiveTransactions(60);
    el('content').innerHTML = txs.length ? `<div class="fam-list">${txs.map((t) => {
      const sign = t.kind === 'income' ? '+' : (t.kind === 'expense' ? '−' : '⇄ ');
      const cls = t.kind === 'income' ? 'fam-badge-success' : (t.kind === 'expense' ? 'fam-badge-danger' : 'fam-badge');
      return `
        <div class="fam-row-card">
          <div class="fam-row-main">
            <div class="fam-row-title">${escapeHtml(t.cat_name || t.note || t.kind)} <span class="fam-badge ${cls}">${sign}${escapeHtml(formatMoney(t.amount, t.currency))}</span></div>
            <div class="fam-row-meta"><span>${escapeHtml(t.tx_date)}</span><span>${escapeHtml(t.acc_name || t.account_id)}</span><span>${escapeHtml(displayMemberName(t.created_by, state.ctx.contents))}</span>${t.note ? `<span>${escapeHtml(t.note)}</span>` : ''}</div>
          </div>
          <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(t.id)}" type="button">编辑</button>
        </div>`;
    }).join('')}</div>` : '<div class="fam-card fam-empty">暂无流水记录</div>';
    el('content').querySelectorAll('[data-edit]').forEach((b) => {
      const row = state.events.find((e) => e.id === b.dataset.edit && e.op !== 'delete');
      b.addEventListener('click', () => openTxDialog(row));
    });
  } else if (state.tab === 'accounts') {
    const active = balances.filter((a) => !a.archived);
    el('content').innerHTML = `<div class="fam-list">${active.map((a) => `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">${escapeHtml(a.name)} <span class="fam-badge">${escapeHtml(displayMemberName(a.owner, state.ctx.contents))}</span></div>
          <div class="fam-row-meta"><span>${escapeHtml(a.account_type)}</span><span>${escapeHtml(a.currency)}</span></div>
        </div>
        <div style="text-align:right;">
          <div style="font-weight:700;">${escapeHtml(formatMoney(a.balance, a.currency))}</div>
          ${a.currency !== 'SGD' ? `<div class="fam-muted">≈ ${escapeHtml(formatMoney(a.balance_sgd, 'SGD'))}</div>` : ''}
        </div>
      </div>`).join('')}</div>`;
  } else if (state.tab === 'summary') {
    el('content').innerHTML = summary.length ? `<div class="fam-list">${summary.map((r) => `
      <div class="fam-row-card">
        <div class="fam-row-main"><div class="fam-row-title">${escapeHtml(r.year_month)}</div><div class="fam-row-meta">${r.tx_count} 笔收支</div></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <span class="fam-badge fam-badge-success">收入 ${escapeHtml(formatMoney(r.income_sgd, 'SGD'))}</span>
          <span class="fam-badge fam-badge-danger">支出 ${escapeHtml(formatMoney(r.expense_sgd, 'SGD'))}</span>
          <span class="fam-badge fam-badge-accent">结余 ${escapeHtml(formatMoney(r.net_sgd, 'SGD'))}</span>
        </div>
      </div>`).join('')}</div>` : '<div class="fam-card fam-empty">暂无月度汇总</div>';
  }
}

function populateSelects() {
  const accounts = (state.config?.accounts || []).filter((a) => !a.archived);
  const accOpts = accounts.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)} (${escapeHtml(a.currency)})</option>`).join('');
  el('f-account').innerHTML = accOpts;
  el('f-to-account').innerHTML = accOpts;
  const kind = el('f-kind').value;
  const cats = (state.config?.categories || []).filter((c) => !c.archived && c.kind === kind);
  el('f-category').innerHTML = cats.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.group_name)} · ${escapeHtml(c.name)}</option>`).join('');
  el('wrap-cat').classList.toggle('hidden', kind === 'transfer');
  el('wrap-to').classList.toggle('hidden', kind !== 'transfer');
}

function openTxDialog(tx = null) {
  state.editingId = tx?.id || null;
  el('dlg-title').textContent = tx ? '编辑流水' : '记一笔';
  el('f-kind').value = tx?.kind || 'expense';
  populateSelects();
  el('f-date').value = tx?.tx_date || todayIso();
  el('f-amount').value = tx?.amount ?? '';
  if (tx?.account_id) el('f-account').value = tx.account_id;
  if (tx?.category_id) el('f-category').value = tx.category_id;
  if (tx?.to_account_id) el('f-to-account').value = tx.to_account_id;
  el('f-note').value = tx?.note || '';
  el('del-btn').classList.toggle('hidden', !tx);
  openDialog(el('tx-dialog'));
}

async function saveTx(txEvent) {
  const { store, member, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '保存中…');
  const ym = (txEvent.tx_date || todayIso()).slice(0, 7);
  try {
    await store.upsertShardEvents(`finance/ledger/${ym}.${member}.jsonl`, [txEvent], `chore(finance): ${txEvent.op} ${txEvent.id}`, (r) => r.id);
    state.events = state.events.filter((e) => e.id !== txEvent.id);
    if (txEvent.op !== 'delete') state.events.push(txEvent);
    rehydrate();
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(txEvent.op === 'delete' ? '已删除流水' : '已保存流水');
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err.message || '保存失败', true);
  }
}

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '同步中…');
  try {
    const res = await loadRemoteFinance(store);
    state.config = res.config;
    state.events = res.events;
    rehydrate();
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('账本已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err.message || '同步失败', true);
  }
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'finance', title: 'Family', accentText: 'Finance', parentOnly: false, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  state.SQL = await loadSqlJs();
  document.querySelectorAll('#fin-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); });
  });
  el('f-kind').addEventListener('change', populateSelects);
  el('add-btn').addEventListener('click', () => openTxDialog(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('tx-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该笔流水？')) return;
    const orig = state.events.find((e) => e.id === state.editingId);
    await saveTx({ id: state.editingId, op: 'delete', tx_date: orig?.tx_date || todayIso(), updated_at: new Date().toISOString(), updated_by: state.ctx.member });
    closeDialog(el('tx-dialog'));
  });
  el('tx-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const kind = el('f-kind').value;
    const accId = el('f-account').value;
    const acc = (state.config?.accounts || []).find((a) => a.id === accId);
    const cur = acc?.currency || 'SGD';
    const fx = (state.config?.fx_rates || []).find((r) => r.currency === cur)?.to_sgd ?? 1;
    const amount = Number(el('f-amount').value || 0);
    await saveTx({
      id: state.editingId || uid('tx'),
      op: 'upsert',
      tx_date: el('f-date').value,
      tx_time: nowTimeHm(),
      kind,
      account_id: accId,
      to_account_id: kind === 'transfer' ? el('f-to-account').value : null,
      category_id: kind === 'transfer' ? null : el('f-category').value,
      amount,
      currency: cur,
      fx_rate_to_sgd: fx,
      to_amount: kind === 'transfer' ? amount : null,
      to_currency: kind === 'transfer' ? cur : null,
      note: el('f-note').value.trim(),
      created_by: state.ctx.member,
      include_in_stats: 1,
      include_in_budget: 1,
      updated_at: new Date().toISOString(),
      updated_by: state.ctx.member,
    });
    closeDialog(el('tx-dialog'));
  });

  const cached = await loadCachedFinance(state.ctx.store);
  if (cached) { state.config = cached.config; state.events = cached.events; rehydrate(); render(); }
  await syncRemote(Boolean(cached));
}

init();
