import {
  bootstrapSuiteModule, createToastController, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/app_family_suite/shared/suite-bootstrap.js?v=2';
import { closeDialog, daysUntil, el, escapeHtml, nowTimeHm, openDialog } from '/family/family-ui.js?v=3';

const toast = createToastController('toast');
const ALLOWED_CATEGORIES = new Set(['证件', '银行卡']);
const state = { ctx: null, items: [], cat: 'all', memberFilter: 'all', editingId: null };

function expiryBadge(dateStr, labelPrefix) {
  const d = daysUntil(dateStr);
  if (d === null) return '';
  if (d < 0) return `<span class="fam-badge fam-badge-danger">${labelPrefix}已过期 ${-d} 天</span>`;
  if (d <= 30) return `<span class="fam-badge fam-badge-danger">${labelPrefix} ${d} 天后</span>`;
  if (d <= 180) return `<span class="fam-badge fam-badge-warn">${labelPrefix} ${d} 天后</span>`;
  return `<span class="fam-badge">${labelPrefix} ${escapeHtml(dateStr)}</span>`;
}

function render() {
  const visibleItems = state.items.filter((it) => ALLOWED_CATEGORIES.has(it.category));
  const idCount = visibleItems.filter((it) => it.category === '证件').length;
  const cardCount = visibleItems.filter((it) => it.category === '银行卡').length;
  const soonCount = visibleItems.filter((it) => {
    const d1 = daysUntil(it.expiry_date);
    const d2 = daysUntil(it.annual_fee_date);
    return (d1 !== null && d1 <= 180) || (d2 !== null && d2 <= 60);
  }).length;

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">证件</div><div class="fam-kpi-value">${idCount}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">银行卡</div><div class="fam-kpi-value">${cardCount}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">临期提醒</div><div class="fam-kpi-value ${soonCount ? 'fam-text-danger' : 'fam-text-success'}">${soonCount}</div><div class="fam-kpi-sub">证件 180 天 / 年费 60 天</div></div>
  `;

  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => b.classList.toggle('active', b.dataset.cat === state.cat));
  el('add-btn').classList.remove('hidden');
  const list = visibleItems.filter((it) => {
    if (state.cat !== 'all' && it.category !== state.cat) return false;
    if (state.memberFilter !== 'all' && it.member !== state.memberFilter) return false;
    return true;
  }).sort((a, b) => (a.expiry_date || a.annual_fee_date || '9999-12-31').localeCompare(b.expiry_date || b.annual_fee_date || '9999-12-31'));

  if (!list.length) {
    el('vault-list').innerHTML = '<div class="fam-card fam-empty">暂无证件或银行卡记录</div>';
    return;
  }

  el('vault-list').innerHTML = list.map((it) => `
    <div class="fam-row-card">
      <div class="fam-row-main">
        <div class="fam-row-title">${escapeHtml(it.title)} <span class="fam-badge fam-badge-accent">${escapeHtml(it.category)}</span> <span class="fam-badge">${escapeHtml(displayMemberName(it.member, state.ctx.contents))}</span></div>
        <div class="fam-row-meta">
          ${it.identifier ? `<span class="fam-mono">${escapeHtml(it.identifier)}</span>` : ''}
          ${it.issuer ? `<span>${escapeHtml(it.issuer)}</span>` : ''}
          ${expiryBadge(it.expiry_date, '到期')}
          ${expiryBadge(it.annual_fee_date, '年费')}
          ${it.note ? `<span>${escapeHtml(it.note)}</span>` : ''}
        </div>
      </div>
      <div class="fam-row-actions">
        ${it.identifier ? `<button class="fam-btn fam-btn-sm" data-copy="${escapeHtml(it.identifier)}" type="button">复制号码</button>` : ''}
        <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(it.id)}" type="button">编辑</button>
      </div>
    </div>`).join('');

  el('vault-list').querySelectorAll('[data-copy]').forEach((b) => {
    b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); toast('已复制号码'); }
      catch { toast('复制失败', true); }
    });
  });
  el('vault-list').querySelectorAll('[data-edit]').forEach((b) => {
    b.addEventListener('click', () => openModal(state.items.find((x) => x.id === b.dataset.edit)));
  });
}

async function syncRemote(silent = false) {
  const { store, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '同步中…');
  try {
    const evs = await store.loadDomainShards('vault/events');
    state.items = replayEventsByEntity(evs, 'vault_item');
    render();
    setSyncStatus('ok', `已同步 ${nowTimeHm()}`);
    if (!silent) toast('证件与银行卡已同步');
  } catch (err) {
    setSyncStatus('error', '同步失败');
    if (!silent) toast(err.message || '同步失败', true);
  }
}

async function upsertVault(id, data, op = 'upsert') {
  const { store, member, setSyncStatus } = state.ctx;
  setSyncStatus('syncing', '保存中…');
  const ev = { entity: 'vault_item', id, op, updated_at: new Date().toISOString(), updated_by: member, data };
  try {
    await store.upsertShardEvents(`vault/events/vault.${member}.jsonl`, [ev], `chore(vault): ${op} ${id}`);
    if (op === 'delete') state.items = state.items.filter((x) => x.id !== id);
    else {
      const idx = state.items.findIndex((x) => x.id === id);
      const next = { ...data, id, updated_at: ev.updated_at, updated_by: member };
      if (idx >= 0) state.items[idx] = next; else state.items.push(next);
    }
    render();
    setSyncStatus('ok', `已保存 ${nowTimeHm()}`);
    toast(op === 'delete' ? '已删除' : '已保存');
  } catch (err) {
    setSyncStatus('error', '保存失败');
    toast(err.message || '保存失败', true);
  }
}

function openModal(row = null) {
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑证件/银行卡' : '新增证件/银行卡';
  const opts = memberOptions(state.ctx.contents, { includeFamily: true });
  el('f-member').innerHTML = opts.map((o) => `<option value="${o.value}" ${(row?.member || 'family') === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
  el('f-cat').value = ALLOWED_CATEGORIES.has(row?.category) ? row.category : '证件';
  el('f-title').value = row?.title || '';
  el('f-identifier').value = row?.identifier || '';
  el('f-expiry').value = row?.expiry_date || '';
  el('f-fee').value = row?.annual_fee_date || '';
  el('f-issuer').value = row?.issuer || '';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('vault-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'vault', title: 'Vault', parentOnly: true, onSync: () => syncRemote(false),
  });
  if (!state.ctx) return;

  const filterOpts = [{ value: 'all', label: '全部成员' }, ...memberOptions(state.ctx.contents, { includeFamily: true })];
  el('member-filter').innerHTML = filterOpts.map((o) => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('');
  el('member-filter').addEventListener('change', (e) => { state.memberFilter = e.target.value; render(); });

  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.cat = b.dataset.cat; render(); });
  });
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('vault-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该记录？')) return;
    await upsertVault(state.editingId, {}, 'delete');
    closeDialog(el('vault-dialog'));
  });
  el('vault-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await upsertVault(state.editingId || uid('vault'), {
      category: el('f-cat').value,
      member: el('f-member').value,
      title: el('f-title').value.trim(),
      identifier: el('f-identifier').value.trim(),
      expiry_date: el('f-expiry').value,
      annual_fee_date: el('f-fee').value,
      issuer: el('f-issuer').value.trim(),
      note: el('f-note').value.trim(),
    });
    closeDialog(el('vault-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'vault/events');
  if (cached.length) { state.items = replayEventsByEntity(cached, 'vault_item'); render(); }
  await syncRemote(cached.length > 0);
}

init();
