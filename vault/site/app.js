import { bootstrapSuiteModule, displayMemberName, memberOptions, uid } from '/shared/suite-bootstrap.js?v=48';
import { createVaultDomain } from '/shared/suite-domain.js?v=48';
import { labelFor, VAULT_CATEGORY_LABELS } from '/shared/family-enums.js?v=48';
import { encryptVaultField, isEncryptedField, maskSensitiveIdentifier } from '/shared/vault-crypto.js?v=48';
import { closeDialog, copyText, createToastController, daysUntil, el, escapeHtml, openDialog } from '/shared/family-ui.js?v=48';

const toast = createToastController('toast');
const ALLOWED_CATEGORIES = new Set(['id_doc', 'bank_card', 'contract']);
const state = { ctx: null, revealedIds: new Set(), cat: 'all', memberFilter: 'all', statusFilter: 'all', search: '', editingId: null };

const vaultDomain = createVaultDomain({
  getCtx: () => state.ctx,
  itemFilter: (it) => ALLOWED_CATEGORIES.has(it.category),
  label: '保险箱记录',
  toast,
  onRender: render,
  onDelete: (id) => state.revealedIds.delete(id),
  buildLegacyData: (it, encryptedId, member) => ({
    category: it.category,
    member: it.member || member,
    title: it.title || '',
    identifier: encryptedId,
    expiry_date: it.expiry_date || '',
    note: it.note || '',
  }),
});

function isExpiringStatus(dateStr) {
  const d = daysUntil(dateStr);
  return d !== null && d <= 180;
}

function expiryBadge(dateStr, labelPrefix) {
  const d = daysUntil(dateStr);
  if (d === null) return '';
  if (d < 0) return `<span class="fam-badge fam-badge-danger">${labelPrefix}已过期 ${-d} 天</span>`;
  if (d === 0) return `<span class="fam-badge fam-badge-danger">${labelPrefix}今日到期</span>`;
  if (d <= 30) return `<span class="fam-badge fam-badge-danger">${labelPrefix} ${d} 天后</span>`;
  if (d <= 180) return `<span class="fam-badge fam-badge-warn">${labelPrefix} ${d} 天后</span>`;
  return `<span class="fam-badge">${labelPrefix} ${escapeHtml(dateStr)}</span>`;
}

function render() {
  const items = vaultDomain.vaultState.items;
  const decryptedMap = vaultDomain.vaultState.decryptedMap;
  const legacyItems = items.filter((it) => it.identifier && !isEncryptedField(it.identifier));

  const idDocCount = items.filter((it) => it.category === 'id_doc').length;
  const bankCardCount = items.filter((it) => it.category === 'bank_card').length;
  const contractCount = items.filter((it) => it.category === 'contract').length;
  const expiringCount = items.filter((it) => isExpiringStatus(it.expiry_date)).length;

  const kpiEl = el('vault-kpis');
  if (kpiEl) {
    const kpiCards = [
      { key: 'id_doc', label: '证件数', value: idDocCount, active: state.cat === 'id_doc' && state.statusFilter === 'all', warn: false },
      { key: 'bank_card', label: '银行卡数', value: bankCardCount, active: state.cat === 'bank_card' && state.statusFilter === 'all', warn: false },
      { key: 'contract', label: '合同数', value: contractCount, active: state.cat === 'contract' && state.statusFilter === 'all', warn: false },
      { key: 'expiring', label: '即将到期数', value: expiringCount, active: state.statusFilter === 'expiring', warn: expiringCount > 0 },
    ];
    kpiEl.innerHTML = kpiCards.map((k) => `
      <button
        class="fam-kpi-card fam-kpi-card-btn${k.active ? ' is-selected' : ''}"
        data-kpi="${k.key}"
        type="button"
        aria-pressed="${String(k.active)}">
        <span class="fam-kpi-label">${k.label}</span>
        <strong class="fam-kpi-value${k.warn && !k.active ? ' fam-text-danger' : ''}">${k.value}</strong>
      </button>`).join('');
    kpiEl.querySelectorAll('[data-kpi]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.kpi;
        if (k === 'expiring') {
          if (state.statusFilter === 'expiring' && state.cat === 'all') {
            state.statusFilter = 'all';
          } else {
            state.cat = 'all';
            state.statusFilter = 'expiring';
          }
        } else if (state.cat === k && state.statusFilter === 'all') {
          state.cat = 'all';
        } else {
          state.cat = k;
          state.statusFilter = 'all';
        }
        const statusEl = el('status-filter');
        if (statusEl) statusEl.value = state.statusFilter;
        render();
      });
    });
  }

  const banner = el('encrypt-banner');
  if (legacyItems.length > 0 && state.ctx?.vaultFieldKey) {
    el('encrypt-banner-text').textContent = `检测到 ${legacyItems.length} 条历史未加密号码，建议一键加密落盘。`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.cat === state.cat;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) {
      b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });

  const qRaw = state.search.trim();
  const q = qRaw.toLowerCase();
  const list = items
    .filter((it) => state.cat === 'all' || it.category === state.cat)
    .filter((it) => state.memberFilter === 'all' || it.member === state.memberFilter)
    .filter((it) => {
      if (state.statusFilter === 'expiring') return isExpiringStatus(it.expiry_date);
      if (state.statusFilter === 'normal') return !isExpiringStatus(it.expiry_date);
      return true;
    })
    .filter((it) => {
      if (!q) return true;
      const catLabel = labelFor(VAULT_CATEGORY_LABELS, it.category);
      const memberName = displayMemberName(it.member, state.ctx.contents);
      const hay = `${it.title || ''} ${it.note || ''} ${catLabel} ${memberName} ${it.expiry_date || ''}`.toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (a.expiry_date || '9999-12-31').localeCompare(b.expiry_date || '9999-12-31'));

  const listEl = el('vault-list');
  if (!list.length) {
    listEl.innerHTML = `<div class="fam-card fam-empty">${q ? `未找到与「${escapeHtml(qRaw)}」匹配的记录` : '暂无记录'}</div>`;
    return;
  }

  listEl.innerHTML = list.map((it) => {
    const dec = decryptedMap.get(it.id) || { plaintext: '', encrypted: false };
    const hasId = Boolean(it.identifier);
    const revealed = state.revealedIds.has(it.id);
    const shownId = dec.error ? '无法解密' : (revealed ? dec.plaintext : maskSensitiveIdentifier(dec.plaintext));
    return `
      <div class="fam-row-card">
        <div class="fam-row-main">
          <div class="fam-row-title">
            ${escapeHtml(it.title)}
            <span class="fam-badge fam-badge-accent">${escapeHtml(labelFor(VAULT_CATEGORY_LABELS, it.category))}</span>
            <span class="fam-badge">${escapeHtml(displayMemberName(it.member, state.ctx.contents))}</span>
            ${hasId && !dec.encrypted ? '<span class="fam-badge fam-badge-warn">待加密</span>' : ''}
          </div>
          <div class="fam-row-meta">
            ${hasId ? `<span class="fam-mono">${escapeHtml(shownId)}</span>` : ''}
            ${expiryBadge(it.expiry_date, '到期')}
            ${it.note ? `<span>${escapeHtml(it.note)}</span>` : ''}
          </div>
        </div>
        <div class="fam-row-actions">
          ${hasId && !dec.error ? `<button class="fam-btn fam-btn-sm" data-reveal="${escapeHtml(it.id)}" type="button">${revealed ? '隐藏' : '显示'}</button>` : ''}
          ${hasId && !dec.error ? `<button class="fam-btn fam-btn-sm" data-copy="${escapeHtml(it.id)}" type="button">复制号码</button>` : ''}
          <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(it.id)}" type="button">编辑</button>
        </div>
      </div>`;
  }).join('');

  listEl.querySelectorAll('[data-reveal]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.reveal;
    if (state.revealedIds.has(id)) state.revealedIds.delete(id);
    else state.revealedIds.add(id);
    render();
  }));
  listEl.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    const dec = decryptedMap.get(b.dataset.copy);
    if (!dec?.plaintext) { toast('无法复制号码', true); return; }
    const ok = await copyText(dec.plaintext);
    toast(ok ? '已复制号码' : '复制失败，请手动查看复制', !ok);
  }));
  listEl.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => openModal(items.find((x) => x.id === b.dataset.edit))));
}

function openModal(row = null) {
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑记录' : '新增记录';
  const opts = memberOptions(state.ctx.contents, { includeFamily: false });
  if (row?.member === 'family') opts.unshift({ value: 'family', label: '全家' });
  const selectedMember = row?.member || (state.memberFilter !== 'all' ? state.memberFilter : state.ctx.member);
  el('f-member').innerHTML = opts.map((o) => `<option value="${o.value}" ${selectedMember === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
  el('f-cat').value = ALLOWED_CATEGORIES.has(row?.category) ? row.category : (ALLOWED_CATEGORIES.has(state.cat) ? state.cat : 'id_doc');
  el('f-title').value = row?.title || '';
  const dec = row ? (vaultDomain.vaultState.decryptedMap.get(row.id) || { plaintext: '' }) : { plaintext: '' };
  el('f-identifier').value = dec.plaintext || '';
  el('f-expiry').value = row?.expiry_date || '';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('vault-dialog'));
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'vault',
    title: 'Vault',
    parentOnly: true,
    needVaultKey: true,
    onSync: () => vaultDomain.syncRemote(false),
    onBeforeHide: () => { vaultDomain.clearSensitive(); state.revealedIds.clear(); },
    search: {
      placeholder: '搜索名称、备注、分类、成员或到期日…',
      ariaLabel: '搜索保险箱记录',
      value: state.search,
      onInput: (val) => {
        state.search = val || '';
        render();
      },
      onClear: () => {
        state.search = '';
        render();
      },
    },
  });
  if (!state.ctx) return;

  el('vaultSubnav').hidden = false;
  el('add-btn').hidden = false;
  const filterOpts = [{ value: 'all', label: '全部成员' }, ...memberOptions(state.ctx.contents, { includeFamily: false })];
  const memberFilterEl = el('member-filter');
  if (memberFilterEl) {
    memberFilterEl.innerHTML = filterOpts.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('');
    memberFilterEl.value = state.memberFilter;
    memberFilterEl.addEventListener('change', (e) => { state.memberFilter = e.target.value; render(); });
  }
  const statusFilterEl = el('status-filter');
  if (statusFilterEl) {
    statusFilterEl.value = state.statusFilter;
    statusFilterEl.addEventListener('change', (e) => { state.statusFilter = e.target.value; render(); });
  }
  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => b.addEventListener('click', () => { state.cat = b.dataset.cat; render(); }));
  el('encrypt-legacy-btn').addEventListener('click', () => vaultDomain.encryptLegacyItems(el('encrypt-legacy-btn')));
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('vault-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该记录？')) return;
    if (await vaultDomain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('vault-form') })) closeDialog(el('vault-dialog'));
  });
  el('vault-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el('f-title').value.trim();
    if (!title) { toast('名称不能为空', true); return; }
    const cat = el('f-cat').value;
    if (!ALLOWED_CATEGORIES.has(cat)) { toast('无效分类', true); return; }
    const rawId = el('f-identifier').value.trim();
    let storedId = '';
    if (rawId) {
      if (!state.ctx.vaultFieldKey) { toast('加密密钥未就绪，请重新登录', true); return; }
      try { storedId = await encryptVaultField(state.ctx.vaultFieldKey, rawId); }
      catch (err) { toast(err?.message || '加密失败', true); return; }
    }
    const ok = await vaultDomain.saveEvent(state.editingId || uid('vault'), {
      category: cat, member: el('f-member').value, title, identifier: storedId,
      expiry_date: el('f-expiry').value, note: el('f-note').value.trim(),
    }, { busyTarget: el('vault-form') });
    if (ok) closeDialog(el('vault-dialog'));
  });

  await vaultDomain.loadInitial();
}

init();
