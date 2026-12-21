/**
 * Scoped piggy-bank view for Jerry (role: child) inside Family Finance.
 * Strictly loads and displays only `owner === 'J'` accounts and their transactions.
 */
import { FamilyGitHubStore, sortEvents } from '/family/family-db.js?v=4';
import { deriveFamilyTokenKey, loadFamilyWriteToken } from '/family/write-token.js?v=1';
import {
  escapeHtml, formatMoney, nowTimeHm, renderSuiteShellHeader, updateShellSyncButton,
} from '/family/family-ui.js?v=3';

export async function renderChildPiggyStandalone(session) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/family/family-ui.css?v=3';
  document.head.append(link);

  document.body.className = 'family-project fam-body';
  document.body.innerHTML = `
    <header id="suite-header"></header>
    <main class="fam-container">
      <div id="piggy-kpis" class="fam-kpi-grid"></div>
      <div id="piggy-content"></div>
    </main>
  `;

  const tokenKey = await deriveFamilyTokenKey(session.rawKey);
  const { token } = await loadFamilyWriteToken(tokenKey);
  const store = new FamilyGitHubStore(token || '', session.member);

  async function loadAndRender() {
    updateShellSyncButton('suite-sync-btn', 'syncing', '同步中…');
    try {
      const [accRes, ledgerEvs] = await Promise.all([
        store.readFile('finance/config/accounts.json'),
        store.loadDomainShards('finance/ledger'),
      ]);
      const accounts = (accRes ? JSON.parse(accRes.text).items || [] : []).filter((a) => a.owner === 'J' && !a.archived);
      const ids = new Set(accounts.map((a) => a.id));
      const txMap = new Map();
      for (const ev of sortEvents(ledgerEvs || [])) {
        if (!ev.id) continue;
        if (ev.op === 'delete') txMap.delete(ev.id);
        else if (ids.has(ev.account_id) || ids.has(ev.to_account_id)) txMap.set(ev.id, ev);
      }
      const txs = [...txMap.values()].sort((a, b) => `${b.tx_date} ${b.tx_time}`.localeCompare(`${a.tx_date} ${a.tx_time}`));
      const balances = new Map(accounts.map((a) => [a.id, 0]));
      for (const tx of [...txMap.values()].sort((a, b) => `${a.tx_date} ${a.tx_time}`.localeCompare(`${b.tx_date} ${b.tx_time}`))) {
        if (tx.kind === 'balance_update' && balances.has(tx.account_id)) balances.set(tx.account_id, Number(tx.amount || 0));
        if (tx.kind === 'income' && balances.has(tx.account_id)) balances.set(tx.account_id, balances.get(tx.account_id) + Number(tx.amount || 0));
        if (tx.kind === 'expense' && balances.has(tx.account_id)) balances.set(tx.account_id, balances.get(tx.account_id) - Number(tx.amount || 0));
      }
      const total = [...balances.values()].reduce((s, v) => s + v, 0);

      document.getElementById('piggy-kpis').innerHTML = `
        <div class="fam-kpi-card"><div class="fam-kpi-label">小小存钱罐余额</div><div class="fam-kpi-value fam-text-accent">${escapeHtml(formatMoney(total, 'SGD'))}</div></div>
        <div class="fam-kpi-card"><div class="fam-kpi-label">专属账户</div><div class="fam-kpi-value">${accounts.length}</div></div>
        <div class="fam-kpi-card"><div class="fam-kpi-label">收支记录</div><div class="fam-kpi-value">${txs.length}</div></div>
      `;
      const contentEl = document.getElementById('piggy-content');
      if (!accounts.length) {
        contentEl.innerHTML = '<div class="fam-card fam-empty">尚未开通 Jerry 专属存钱罐账户（请 Jonathan 或 ShinyRyo 在账本里新增归属为 Jerry 的账户）。</div>';
      } else {
        contentEl.innerHTML = `<div class="fam-list fam-mb-sm">${accounts.map((a) => `
          <div class="fam-row-card"><div class="fam-row-main"><div class="fam-row-title">${escapeHtml(a.name)}</div><div class="fam-row-meta">${escapeHtml(a.currency || 'SGD')}</div></div><strong>${escapeHtml(formatMoney(balances.get(a.id) || 0, a.currency || 'SGD'))}</strong></div>`).join('')}</div>
          <h2 class="fam-section-title">最近记录</h2>
          ${txs.length ? `<div class="fam-list">${txs.slice(0, 30).map((t) => `<div class="fam-row-card"><div class="fam-row-main"><div class="fam-row-title">${escapeHtml(t.note || (t.kind === 'income' ? '存入' : '支出'))}</div><div class="fam-row-meta">${escapeHtml(t.tx_date)}</div></div><span class="fam-badge ${t.kind === 'income' ? 'fam-badge-success' : 'fam-badge-danger'}">${t.kind === 'income' ? '+' : '−'}${escapeHtml(formatMoney(t.amount, t.currency || 'SGD'))}</span></div>`).join('')}</div>` : '<div class="fam-card fam-empty">还没有记录</div>'}`;
      }
      updateShellSyncButton('suite-sync-btn', 'ok', `已同步 ${nowTimeHm()}`);
    } catch (err) {
      updateShellSyncButton('suite-sync-btn', 'error', '同步失败');
      document.getElementById('piggy-content').innerHTML = `<div class="fam-card fam-empty">加载失败：${escapeHtml(err?.message || '请稍后重试')}</div>`;
    }
  }

  renderSuiteShellHeader(document.getElementById('suite-header'), {
    title: '存钱罐',
    displayName: session.username || 'Jerry',
    homeHref: '/family/',
    onSync: () => loadAndRender(),
  });

  await loadAndRender();
}
