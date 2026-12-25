import {
  bootstrapSuiteModule, displayMemberName, memberOptions,
  readCachedDomainEvents, replayEventsByEntity, uid,
} from '/shared/suite-bootstrap.js?v=11';
import { createDomainController } from '/shared/suite-domain.js?v=10';
import {
  decryptVaultField, encryptVaultField, isEncryptedField,
} from '/shared/vault-crypto.js?v=10';
import {
  closeDialog, copyText, createToastController, el, escapeHtml, openDialog,
} from '/shared/family-ui.js?v=10';

const toast = createToastController('toast');
const MEMBER_ORDER = new Map([['Z', 0], ['S', 1], ['J', 2], ['family', 3]]);

const CONTACT_FIELDS = [
  { key: 'name', label: 'English Name', inputId: 'f-c-name', mono: false, full: false },
  { key: 'fin', label: 'FIN', inputId: 'f-c-fin', mono: true, full: false },
  { key: 'email', label: 'Email', inputId: 'f-c-email', mono: false, full: false },
  { key: 'phone', label: 'Phone', inputId: 'f-c-phone', mono: true, full: false },
  { key: 'address', label: 'Address', inputId: 'f-c-address', mono: false, full: true },
  { key: 'postal_code', label: 'Postal Code', inputId: 'f-c-postal', mono: true, full: false },
];

const state = {
  ctx: null,
  items: [],
  decryptedMap: new Map(),
  memberFilter: 'all',
  editingId: null,
};

function filterContactItems(events) {
  return replayEventsByEntity(events, 'vault_item').filter((it) => it.category === 'contact');
}

function applyEventLocal(ev) {
  if (ev.op === 'delete') {
    state.items = state.items.filter((x) => x.id !== ev.id);
    state.decryptedMap.delete(ev.id);
  } else if (ev.data?.category === 'contact') {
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
    if (!it.identifier) {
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
  label: '联系信息',
  toast,
  onSyncSuccess: async (evs) => {
    state.items = filterContactItems(evs);
    await refreshDecryptedCache();
    render();
  },
  onWriteSuccess: async (ev) => {
    applyEventLocal(ev);
    await refreshDecryptedCache();
    render();
  },
});

function parseContactPayload(plaintext) {
  const empty = { name: '', fin: '', email: '', phone: '', address: '', postal_code: '' };
  if (!plaintext) return empty;
  try {
    const parsed = JSON.parse(plaintext);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        name: String(parsed.name || ''),
        fin: String(parsed.fin || ''),
        email: String(parsed.email || ''),
        phone: String(parsed.phone || ''),
        address: String(parsed.address || ''),
        postal_code: String(parsed.postal_code || ''),
      };
    }
  } catch {
    // Fallback for plain text legacy contact string.
  }
  return { ...empty, address: String(plaintext) };
}

function renderMemberTabs() {
  const contents = state.ctx?.contents;
  const tabs = [
    { value: 'all', label: '全部' },
    { value: 'Z', label: displayMemberName('Z', contents) },
    { value: 'S', label: displayMemberName('S', contents) },
    { value: 'J', label: displayMemberName('J', contents) },
  ];
  const container = el('member-tabs');
  container.innerHTML = tabs.map((t) => {
    const active = t.value === state.memberFilter;
    return `<button class="fam-tab${active ? ' active' : ''}" data-member="${escapeHtml(t.value)}" role="tab" aria-selected="${String(active)}" type="button">${escapeHtml(t.label)}</button>`;
  }).join('');
  container.querySelectorAll('[data-member]').forEach((b) => {
    b.addEventListener('click', () => {
      state.memberFilter = b.dataset.member;
      render();
    });
  });
}

function renderContactCard(it, dec) {
  const profile = dec.error ? null : parseContactPayload(dec.plaintext);
  const rows = profile
    ? CONTACT_FIELDS.filter((f) => profile[f.key]).map((f) => `
      <div class="contact-item${f.full ? ' contact-item-full' : ''}">
        <div class="contact-text">
          <span class="contact-label">${f.label}</span>
          <span class="contact-value${f.mono ? ' fam-mono' : ''}">${escapeHtml(profile[f.key])}</span>
        </div>
        <button class="fam-btn fam-btn-sm contact-copy" data-copy-val="${escapeHtml(profile[f.key])}" data-copy-label="${f.label}" type="button">复制</button>
      </div>`).join('')
    : '<div class="fam-muted">无法解密</div>';
  return `
    <div class="contact-card">
      <div class="contact-head">
        <div class="fam-row-title">
          ${escapeHtml(it.title)}
          <span class="fam-badge fam-badge-accent">${escapeHtml(displayMemberName(it.member, state.ctx.contents))}</span>
          ${it.identifier && !dec.encrypted ? '<span class="fam-badge fam-badge-warn">待加密</span>' : ''}
        </div>
        <button class="fam-btn fam-btn-sm" data-edit="${escapeHtml(it.id)}" type="button">编辑</button>
      </div>
      <div class="contact-grid">${rows || '<div class="fam-muted">尚未填写字段</div>'}</div>
      ${it.note ? `<div class="fam-row-meta"><span>${escapeHtml(it.note)}</span></div>` : ''}
    </div>`;
}

function render() {
  const legacyItems = state.items.filter((it) => it.identifier && !isEncryptedField(it.identifier));
  const banner = el('encrypt-banner');
  if (legacyItems.length > 0 && state.ctx?.vaultFieldKey) {
    el('encrypt-banner-text').textContent = `检测到 ${legacyItems.length} 条历史未加密联系信息，建议一键加密落盘。`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  const coveredMembers = new Set(
    state.items.map((it) => it.member).filter((m) => m === 'Z' || m === 'S' || m === 'J'),
  ).size;
  const encCount = state.items.filter((it) => !it.identifier || isEncryptedField(it.identifier)).length;
  el('kpis').innerHTML = `
    <div class="fam-kpi-card"><div class="fam-kpi-label">联系档案</div><div class="fam-kpi-value">${state.items.length}</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">已覆盖成员</div><div class="fam-kpi-value">${coveredMembers} / 3</div></div>
    <div class="fam-kpi-card"><div class="fam-kpi-label">加密保护</div><div class="fam-kpi-value ${legacyItems.length ? 'fam-text-danger' : 'fam-text-success'}">${encCount} / ${state.items.length}</div><div class="fam-kpi-sub">AES-GCM-256</div></div>
  `;

  renderMemberTabs();

  const list = state.items
    .filter((it) => state.memberFilter === 'all' || it.member === state.memberFilter)
    .sort((a, b) => {
      const oa = MEMBER_ORDER.has(a.member) ? MEMBER_ORDER.get(a.member) : 99;
      const ob = MEMBER_ORDER.has(b.member) ? MEMBER_ORDER.get(b.member) : 99;
      return oa - ob || (a.title || '').localeCompare(b.title || '', 'zh-Hans-CN') || (a.id || '').localeCompare(b.id || '');
    });

  if (!list.length) {
    el('contact-list').innerHTML = '<div class="fam-card fam-empty">暂无联系信息记录，点击右下角 + 登记 English Name / FIN / Email / Phone / Address / Postal Code</div>';
    return;
  }

  el('contact-list').innerHTML = list.map((it) => {
    const dec = state.decryptedMap.get(it.id) || { plaintext: '', encrypted: false };
    return renderContactCard(it, dec);
  }).join('');

  el('contact-list').querySelectorAll('[data-copy-val]').forEach((b) => {
    b.addEventListener('click', async () => {
      const ok = await copyText(b.dataset.copyVal);
      toast(ok ? `已复制 ${b.dataset.copyLabel}` : '复制失败，请手动查看复制', !ok);
    });
  });
  el('contact-list').querySelectorAll('[data-edit]').forEach((b) => {
    b.addEventListener('click', () => openModal(state.items.find((x) => x.id === b.dataset.edit)));
  });
}

function openModal(row = null) {
  state.editingId = row?.id || null;
  el('dlg-title').textContent = row ? '编辑联系信息' : '新增联系信息';
  const opts = memberOptions(state.ctx.contents, { includeFamily: false });
  if (row?.member === 'family') opts.unshift({ value: 'family', label: '全家' });
  const defaultMember = state.memberFilter !== 'all' ? state.memberFilter : state.ctx.member;
  const selectedMember = row?.member || defaultMember;
  el('f-member').innerHTML = opts.map((o) => `<option value="${o.value}" ${selectedMember === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('');
  el('f-title').value = row?.title || '联系信息';
  const dec = row ? (state.decryptedMap.get(row.id) || { plaintext: '' }) : { plaintext: '' };
  const profile = parseContactPayload(dec.plaintext);
  CONTACT_FIELDS.forEach((f) => { el(f.inputId).value = profile[f.key] || ''; });
  el('f-note').value = row?.note || '';
  el('del-btn').classList.toggle('hidden', !row);
  openDialog(el('contact-dialog'));
}

async function encryptLegacyItems() {
  const key = state.ctx?.vaultFieldKey;
  if (!key) { toast('加密密钥未就绪，请重新登录', true); return; }
  const targets = state.items.filter((it) => it.identifier && !isEncryptedField(it.identifier));
  if (!targets.length) return;
  const batch = [];
  for (const it of targets) {
    const encryptedId = await encryptVaultField(key, it.identifier);
    batch.push({
      id: it.id,
      data: {
        category: 'contact',
        member: it.member || state.ctx.member,
        title: it.title || '',
        identifier: encryptedId,
        expiry_date: '',
        note: it.note || '',
      },
    });
  }
  await domain.saveBatch(batch, {
    busyTarget: el('encrypt-legacy-btn'),
    message: `chore(vault): encrypt ${batch.length} legacy contact(s)`,
    toastText: `已加密保护 ${batch.length} 条联系信息`,
  });
}

async function init() {
  state.ctx = await bootstrapSuiteModule({
    route: 'contact',
    title: 'Contact',
    parentOnly: true,
    needVaultKey: true,
    onSync: () => domain.syncRemote(false),
    onBeforeHide: () => {
      state.decryptedMap.clear();
    },
  });
  if (!state.ctx) return;

  el('add-btn').hidden = false;
  el('encrypt-legacy-btn').addEventListener('click', encryptLegacyItems);
  el('add-btn').addEventListener('click', () => openModal(null));
  el('cancel-btn').addEventListener('click', () => closeDialog(el('contact-dialog')));
  el('del-btn').addEventListener('click', async () => {
    if (!state.editingId || !confirm('确认删除该联系信息？')) return;
    const ok = await domain.saveEvent(state.editingId, {}, { op: 'delete', busyTarget: el('contact-form') });
    if (ok) closeDialog(el('contact-dialog'));
  });
  el('contact-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el('f-title').value.trim();
    if (!title) { toast('名称不能为空', true); return; }
    const profile = {};
    let hasAny = false;
    CONTACT_FIELDS.forEach((f) => {
      const val = el(f.inputId).value.trim();
      profile[f.key] = val;
      if (val) hasAny = true;
    });
    if (!hasAny) { toast('请至少填写一项联系信息', true); return; }
    if (!state.ctx.vaultFieldKey) { toast('加密密钥未就绪，请重新登录', true); return; }
    let storedId = '';
    try {
      storedId = await encryptVaultField(state.ctx.vaultFieldKey, JSON.stringify(profile));
    } catch (err) {
      toast(err?.message || '加密失败', true);
      return;
    }
    const ok = await domain.saveEvent(state.editingId || uid('vault'), {
      category: 'contact',
      member: el('f-member').value,
      title,
      identifier: storedId,
      expiry_date: '',
      note: el('f-note').value.trim(),
    }, { busyTarget: el('contact-form') });
    if (ok) closeDialog(el('contact-dialog'));
  });

  const cached = await readCachedDomainEvents(state.ctx.store, 'vault/events');
  state.items = filterContactItems(cached);
  await refreshDecryptedCache();
  render();
  await domain.syncRemote(cached.length > 0);
}

init();
