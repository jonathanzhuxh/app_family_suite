import {
  bootstrapSuiteModule, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=11';
import { createDomainController } from '/shared/suite-domain.js?v=10';
import { labelFor, VAULT_CATEGORY_LABELS } from '/shared/family-enums.js?v=10';
import {
  decryptVaultField, encryptVaultField, isEncryptedField, maskSensitiveIdentifier,
} from '/shared/vault-crypto.js?v=10';
import {
  closeDialog, copyText, createToastController, daysUntil, el, escapeHtml, openDialog,
} from '/shared/family-ui.js?v=10';

const toast = createToastController('toast');
const ALLOWED_CATEGORIES = new Set(['id_doc', 'bank_card']);
const state = {
  ctx: null,
  items: [],
  decryptedMap: new Map(),
  revealedIds: new Set(),
  cat: 'all',
  memberFilter: 'all',
  editingId: null,
};

function applyEventLocal(ev) {
  if (ev.op === 'delete') {
    state.items = state.items.filter((x) => x.id !== ev.id);
    state.decryptedMap.delete(ev.id);
    state.revealedIds.delete(ev.id);
  } else {
    const next = { ...ev.data, id: ev.id, updated_at: ev.updated_at, updated_by: ev.updated_by };
    const idx = state.items.findIndex((x) => x.id === ev.id);
    if (idx >= 0) state.items[idx] = next;
    else state.items.push(next);
  }
}

async function refreshDecryptedCache() {
  const map = new Map();
  const key = state.ctx?.vaultFieldKey || null;
  for (const it of state.items) {
    if (!ALLOWED_CATEGORIES.has(it.category) || !it.identifier) {
      map.set(it.id, { plaintext: '', encrypted: false });
      continue;
    }
    map.set(it.id, await decryptVaultField(key, it.identifier));
  }
  state.decryptedMap = map;
}

const domain = createDomainController({
  getCtx: () => state.ctx,
  dirPrefix: 'vault/events',
  shardPrefix: 'vault',
  entity: 'vault_item',
  label: '保险箱记录',
  toast,
  onSyncSuccess: async (evs) => {
    state.items = replayEventsByEntity(evs, 'vault_item');
    await refreshDecryptedCache();
    render();
  },
  onWriteSuccess: async (ev) => {
    applyEventLocal(ev);
    await refreshDecryptedCache();
    render();
  },
});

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
  const allVisible = state.items.filter((it) => ALLOWED_CATEGORIES.has(it.category));
  const legacyItems = allVisible.filter((it) => it.identifier && !isEncryptedField(it.identifier));

  const banner = el('encrypt-banner');
  if (legacyItems.length > 0 && state.ctx?.vaultFieldKey) {
    el('encrypt-banner-text').textContent = `检测到 ${legacyItems.length} 条历史未加密号码，建议一键加密落盘。`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  const memberScoped = allVisible.filter((it) => state.memberFilter === 'all' || it.member === state.memberFilter);
  const idCount = memberScoped.filter((it) => it.category === 'id_doc').length;
  const cardCount = memberScoped.filter((it) => it.category === 'bank_card').length;
  const soonCount = memberScoped.filter((it) => {
    const d = daysUntil(it.expiry_date);
    return d !== null && d <= 180;
  }).length;

  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">证件</div><div class="fam-kpi-value">${idCount}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">银行卡</div><div class="fam-kpi-value">${cardCount}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">临期提醒</div><div class="fam-kpi-value ${soonCount ? 'fam-text-danger' : 'fam-text-success'}">${soonCount}</div><div class="fam-kpi-sub">到期 180 天内</div></div>
  `;

  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => {
    const active = b.dataset.cat === state.cat;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });

  const list = memberScoped
    .filter((it) => state.cat === 'all' || it.category === state.cat)
    .sort((a, b) => (a.expiry_date || '9999-12-31').localeCompare(b.expiry_date || '9999-12-31'));

  if (!list.length) {
    el('vault-list').innerHTML = '<div class="fam-card fam-empty">暂无记录</div>';
    return;
  }

  el('vault-list').innerHTML = list.map((it) => {
    const dec = state.decryptedMap.get(it.id) || { plaintext: '', encrypted: false };
    const hasId = Boolean(it.identifier);
    const revealed = state.revealedIds.has(it.id);
    const shownId = dec.error
      ? '无法解密'
      : (revealed ? dec.plaintext : maskSensitiveIdentifier(dec.plaintext));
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

  el('vault-list').querySelectorAll('[data-reveal]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = b.dataset.reveal;
      if (state.revealedIds.has(id)) state.revealedIds.delete(id);
      else state.revealedIds.add(id);
      render();
    });
  });
  el('vault-list').querySelectorAll('[data-copy]').forEach((b) => {
    b.addEventListener('click', async () => {
      const dec = state.decryptedMap.get(b.dataset.copy);
      if (!dec?.plaintext) { toast('无法复制号码', true); return; }
      const ok = await copyText(dec.plaintext);
      toast(ok ? '已复制号码' : '复制失败，请手动查看复制', !ok);
    });
  });
  el('vault-list').querySelectorAll('[data-edit]').forEach((b) => {
    b.addEventListener('click', () => openModal(state.items.find((x) => x.id === b.dataset.edit)));
  });
}

function openModal(row = null) {
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑记录' : '新增记录';
  const opts = memberOptions(state.ctx.contents, { includeFamily: false });
  if (row?.member === 'family') opts.unshift({ value: 'family', label: '全家' });
  const selectedMember = row?.member || state.ctx.member;
  el('f-member').innerHTML = opts.map((o) => `<option value="${o.value}" ${selectedMember === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
  const defaultCat = ALLOWED_CATEGORIES.has(state.cat) ? state.cat : 'id_doc';
  const cat = ALLOWED_CATEGORIES.has(row?.category) ? row.category : defaultCat;
  el('f-cat').value = cat;
  el('f-title').value = row?.title || '';
  const dec = row ? (state.decryptedMap.get(row.id) || { plaintext: '' }) : { plaintext: '' };
  el('f-identifier').value = dec.plaintext || '';
  el('f-expiry').value = row?.expiry_date || '';
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('vault-dialog'));
}

async function encryptLegacyItems() {
  const key = state.ctx?.vaultFieldKey;
  if (!key) { toast('加密密钥未就绪，请重新登录', true); return; }
  const targets = state.items.filter((it) => ALLOWED_CATEGORIES.has(it.category) && it.identifier && !isEncryptedField(it.identifier));
  if (!targets.length) return;
  const batch = [];
  for (const it of targets) {
    const encryptedId = await encryptVaultField(key, it.identifier);
    batch.push({
      id: it.id,
      data: {
        category: it.category,
        member: it.member || state.ctx.member,
        title: it.title || '',
        identifier: encryptedId,
        expiry_date: it.expiry_date || '',
        note: it.note || '',
      },
    });
  }
  await domain.saveBatch(batch, {
    busyTarget: el('encrypt-legacy-btn'),
    message: `chore(vault): encrypt ${batch.length} legacy identifier(s)`,
    toastText: `已加密保护 ${batch.length} 条记录`,
  });
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'vault',
    title: 'Vault',
    parentOnly: true,
    needVaultKey: true,
    onSync: () => domain.syncRemote(false),
    onBeforeHide: () => {
      state.decryptedMap.clear();
      state.revealedIds.clear();
    },
  });
  if (!state.ctx) return;

  el('add-btn').hidden = false;
  const filterOpts = [{ value: 'all', label: '全部成员' }, ...memberOptions(state.ctx.contents, { includeFamily: false })];
  el('member-filter').innerHTML = filterOpts.map((o) => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('');
  el('member-filter').addEventListener('change', (e) => { state.memberFilter = e.target.value; render(); });

  document.querySelectorAll('#cat-tabs .fam-tab').forEach((b) => {
    b.addEventListener('click', () => { state.cat = b.dataset.cat; render(); });
  });
  el('encrypt-legacy-btn').addEventListener('click', encryptLegacyItems);
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('vault-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该记录？')) return;
    const ok = await domain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('vault-form') });
    if (ok) closeDialog(el('vault-dialog'));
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
      try {
        storedId = await encryptVaultField(state.ctx.vaultFieldKey, rawId);
      } catch (err) {
        toast(err?.message || '加密失败', true);
        return;
      }
    }
    const ok = await domain.saveEvent(state.editingId || uid('vault'), {
      category: cat,
      member: el('f-member').value,
      title,
      identifier: storedId,
      expiry_date: el('f-expiry').value,
      note: el('f-note').value.trim(),
    }, { busyTarget: el('vault-form') });
    if (ok) closeDialog(el('vault-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'vault/events');
  state.items = replayEventsByEntity(cached, 'vault_item');
  await refreshDecryptedCache();
  render();
  await domain.syncRemote(cached.length > 0);
}

init();
