/**
 * Scoped piggy-bank view for Jerry (role: child) inside Family Finance.
 * Strictly displays only `owner === 'J'` accounts and their transactions.
 */
import { escapeHtml, formatMoney } from '/family/family-ui.js?v=1';

export function computePiggySummary(balances, events) {
  const childAccounts = (balances || []).filter((a) => a.owner === 'J' && !a.archived);
  const childIds = new Set(childAccounts.map((a) => a.id));
  const totalSgd = childAccounts.reduce((sum, a) => sum + Number(a.balance_sgd || 0), 0);
  const txMap = new Map();
  for (const ev of events || []) {
    if (!ev.id) continue;
    if (ev.op === 'delete') txMap.delete(ev.id);
    else if (childIds.has(ev.account_id) || childIds.has(ev.to_account_id)) txMap.set(ev.id, ev);
  }
  const txs = [...txMap.values()].sort((a, b) => `${b.tx_date} ${b.tx_time}`.localeCompare(`${a.tx_date} ${a.tx_time}`));
  return { childAccounts, totalSgd, txs };
}

export function renderPiggyBankView(kpiEl, contentEl, balances, events) {
  const { childAccounts, totalSgd, txs } = computePiggySummary(balances, events);
  kpiEl.innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">小小存钱罐总余额</div><div class="fam-kpi-value" style="color:var(--fam-accent);">${escapeHtml(formatMoney(totalSgd, 'SGD'))}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">专属账户数</div><div class="fam-kpi-value">${childAccounts.length}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">收支记录</div><div class="fam-kpi-value">${txs.length}</div></div>
  `;

  if (!childAccounts.length) {
    contentEl.innerHTML = '<div class="fam-card fam-empty">尚未开通 Jerry 专属存钱罐账户（可请 Jonathan 或 ShinyRyo 在账本配置中新增一个归属为 Jerry 的账户）。</div>';
    return;
  }

  const accHtml = `<div class="fam-list" style="margin-bottom:16px;">${childAccounts.map((a) => `
    <div class="fam-row-card">
      <div class="fam-row-main"><div class="fam-row-title">${escapeHtml(a.name)}</div><div class="fam-row-meta">${escapeHtml(a.currency)}</div></div>
      <strong>${escapeHtml(formatMoney(a.balance, a.currency))}</strong>
    </div>`).join('')}</div>`;

  const txHtml = txs.length ? `<div class="fam-list">${txs.slice(0, 30).map((t) => {
    const sign = t.kind === 'income' ? '+' : (t.kind === 'expense' ? '−' : '');
    const cls = t.kind === 'income' ? 'fam-badge-success' : (t.kind === 'expense' ? 'fam-badge-danger' : 'fam-badge');
    return `
      <div class="fam-row-card">
        <div class="fam-row-main"><div class="fam-row-title">${escapeHtml(t.note || (t.kind === 'income' ? '存钱 / 零花钱' : '支出'))}</div><div class="fam-row-meta">${escapeHtml(t.tx_date)}</div></div>
        <span class="fam-badge ${cls}">${sign}${escapeHtml(formatMoney(t.amount, t.currency))}</span>
      </div>`;
  }).join('')}</div>` : '<div class="fam-card fam-empty">还没有存钱罐记录</div>';

  contentEl.innerHTML = accHtml + '<h3 class="fam-section-title">最近记录</h3>' + txHtml;
}
