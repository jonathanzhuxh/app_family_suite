import {
  addMemberPasskey, changeOwnPassword, decode, DEFAULT_USERNAMES, isChildMember,
  memberDisplayName, MEMBERS, random, removeMemberPasskey, unlockWithContentKey, updateMemberCredentials,
} from './vault.js?v=42';
import { accessPath } from './routes.js?v=42';
import { clearSession, readSession } from './session.js?v=42';
import { fingerprint as archiveFingerprint, readLocalVault, readPublishedVault, saveLocalVault } from './vault-store.js?v=42';
import {
  clearFamilyWriteToken, deriveFamilyTokenKey, downloadJson,
  loadFamilyWriteToken, maskWriteToken, saveFamilyWriteToken,
} from './write-token.js?v=42';
import { deriveVaultFieldKey } from './vault-crypto.js?v=42';
import { clearFamilyCache, FamilyGitHubStore, getCacheStats } from './family-db.js?v=42';
import { exportFamilySqlite } from './family-export.js?v=42';
import { exportFamilyMarkdown } from './family-export-md.js?v=42';

const el = (id) => document.getElementById(id);
const passwordForm = el('change-password');
const partnerForm = el('partner-form');
const writeTokenForm = el('write-token-form');
const canUsePasskey = Boolean(window.PublicKeyCredential && navigator.credentials);
const TAB_LABELS = Object.freeze({ account: '账号管理', security: '安全设置', sync: '数据同步' });

let vault = null, publishedVault = null, vaultBase = null, checkingPublication = false;
let session = null, sessionPersistent = false, sessionExpires = 0, activeTab = 'account';
let writeTokenKey = null, activeWriteToken = '', writeTokenSource = '', pendingWriteTokenBox = null;
let expiryTimer = null, pendingPasskey = null, ready = false, busy = false, generation = 0;

const normalizeTab = (rawTab, child = false) => {
  const valid = ['account', 'security', 'sync'].includes(rawTab) ? rawTab : 'account';
  return child && valid === 'sync' ? 'account' : valid;
};

function readTabFromUrl() {
  try { return new URLSearchParams(location.search).get('tab') || 'account'; } catch { return 'account'; }
}

function setActiveTab(tab, { updateUrl = true } = {}) {
  const child = Boolean(session && isChildMember(session.member));
  activeTab = normalizeTab(tab, child);
  for (const key of ['account', 'security', 'sync']) {
    const panel = el(`panel-${key}`);
    if (panel) panel.hidden = key !== activeTab || (child && key === 'sync');
  }
  document.querySelectorAll('#settings-tabs .fam-tab').forEach((btn) => {
    const key = btn.dataset.tab;
    if (key === 'sync') btn.hidden = child;
    const active = key === activeTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    if (active && window.innerWidth <= 820) {
      btn.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    }
  });
  const label = TAB_LABELS[activeTab] || '系统管理';
  document.title = `${label} · Settings · Family Suite`;
  if (updateUrl) {
    try {
      const url = new URL(location.href);
      url.searchParams.set('tab', activeTab);
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch {}
  }
}

const otherMembers = () => MEMBERS.filter((m) => m !== session?.member);
const selectedTargetMember = () => {
  const sel = el('partner-member');
  return sel && MEMBERS.includes(sel.value) && sel.value !== session?.member ? sel.value : (otherMembers()[0] || 'S');
};
const setNodeFeedback = (node, message = '', error = false) => {
  if (!node) return;
  node.textContent = message;
  node.hidden = !message;
  node.toggleAttribute('data-error', error);
};
const status = (msg = '', error = false) => setNodeFeedback(el('status'), msg, error);
const setExportStatus = (msg = '', error = false) => setNodeFeedback(el('export-status'), msg, error);

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  return n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
}

async function refreshCacheStats() {
  const node = el('cache-stats');
  if (!node) return;
  const { count, totalBytes } = await getCacheStats();
  node.textContent = count > 0 ? `已缓存 ${count} 个分片文件，共 ${formatBytes(totalBytes)}` : '本机暂无同步缓存（首次打开各模块后会自动写入）';
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

const saveLocal = () => saveLocalVault(vault, vaultBase);
const hasLocalChanges = () => Boolean(vault && archiveFingerprint(vault) !== vaultBase);
const displayNameFor = (member) => memberDisplayName(session?.contents, member);

function renderWriteToken() {
  const stateEl = el('write-token-state');
  if (!stateEl) return;
  const connected = Boolean(activeWriteToken);
  stateEl.toggleAttribute('data-connected', connected);
  stateEl.textContent = connected
    ? `✓ 已连接家庭私有数据仓库（${maskWriteToken(activeWriteToken)} · ${writeTokenSource === 'remote' ? '全家设备已共享' : '仅本设备生效'}）`
    : '未配置家庭数据回写令牌（保存后 Family Suite 全模块共用）';
  if (el('clear-write-token')) el('clear-write-token').hidden = !connected;
  if (el('download-write-token')) el('download-write-token').hidden = !pendingWriteTokenBox;
  if (el('write-token-upload-note')) el('write-token-upload-note').hidden = !pendingWriteTokenBox;
}

function renderPasskeys() {
  const listEl = el('passkey-list'), stateEl = el('passkey-state');
  if (!listEl || !stateEl || !session || !vault) return;
  const myName = displayNameFor(session.member);
  const pks = vault.users.find((u) => u.member === session.member)?.passkeys || [];
  stateEl.textContent = pks.length ? `${myName} 已绑定 ${pks.length} 个通行密钥（FaceID / 指纹）。` : `${myName} 尚未绑定通行密钥。`;
  listEl.replaceChildren(...pks.map((pk) => {
    const li = Object.assign(document.createElement('li'), { className: 'passkey-item' });
    const meta = Object.assign(document.createElement('div'), { className: 'passkey-meta' });
    const strong = Object.assign(document.createElement('strong'), { textContent: pk.label || `${myName} 设备` });
    const sub = Object.assign(document.createElement('span'), { textContent: pk.createdAt ? `添加于 ${pk.createdAt}` : '已绑定' });
    meta.append(strong, sub);
    const removeBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'family-button danger', textContent: '移除' });
    removeBtn.addEventListener('click', () => {
      if (busy || !window.confirm(`移除通行密钥「${pk.label || myName}」？`)) return;
      vault = removeMemberPasskey(vault, session.member, pk.id);
      const saved = saveLocal();
      render();
      status(saved ? '已移除通行密钥。请下载新版 vault.json 并上传至 app_family_suite 仓库根目录以同步所有设备。' : '已移除通行密钥，请下载新版 vault.json。');
    });
    li.append(meta, removeBtn);
    return li;
  }));
  el('enroll').hidden = !canUsePasskey;
  el('enroll').textContent = pendingPasskey ? '完成通行密钥绑定' : `为 ${myName} 添加本机通行密钥`;
}

function renderPartnerSelector() {
  const sel = el('partner-member');
  if (!sel || !session) return;
  const prev = sel.value, others = otherMembers();
  sel.replaceChildren(...others.map((m) => {
    const configured = vault?.users?.some((u) => u.member === m);
    const label = displayNameFor(m);
    return new Option(configured ? label : `${label}（尚未启用）`, m);
  }));
  sel.value = others.includes(prev) ? prev : others[0];
  const target = selectedTargetMember();
  el('partner-username').value = session.contents.members?.[target]?.username ?? DEFAULT_USERNAMES[target] ?? '';
}

function renderSessionSecurity(myName) {
  if (el('session-member')) el('session-member').textContent = myName;
  if (el('session-mode')) el('session-mode').textContent = sessionPersistent ? '本机已记住 30 天' : '标准会话（8 小时）';
  if (el('session-expires')) {
    el('session-expires').textContent = sessionExpires > 0 ? new Date(sessionExpires).toLocaleString('zh-CN', { hour12: false }) : '—';
  }
}

function render() {
  const unlocked = Boolean(session);
  el('settings-loading').hidden = unlocked;
  el('settings-header').hidden = !unlocked;
  if (el('settings-subnav')) el('settings-subnav').hidden = !unlocked;
  el('settings').hidden = !unlocked;
  if (!unlocked) return;
  const myName = displayNameFor(session.member), child = isChildMember(session.member), pendingVault = hasLocalChanges();
  el('account-name').value = session.contents.members?.[session.member]?.username ?? myName;
  el('own-password-title').textContent = `修改我的密码（${myName}）`;
  if (el('partner-panel')) el('partner-panel').hidden = child;
  if (el('write-token-panel')) el('write-token-panel').hidden = child;
  if (!child) renderPartnerSelector();
  if (el('account-vault-notice')) el('account-vault-notice').hidden = !pendingVault;
  el('publish-note').hidden = !pendingVault;
  setActiveTab(activeTab, { updateUrl: false });
  renderSessionSecurity(myName);
  renderPasskeys();
  renderWriteToken();
  if (!child) refreshCacheStats();
}

function conceal() {
  clearTimeout(expiryTimer);
  generation += 1;
  session?.rawKey.fill(0);
  session = null; sessionExpires = 0; writeTokenKey = null;
  activeWriteToken = ''; writeTokenSource = ''; pendingWriteTokenBox = null; pendingPasskey = null;
  passwordForm?.reset(); partnerForm?.reset(); writeTokenForm?.reset();
  setExportStatus(); status(); render();
}

async function showUnlocked(opened, started, expires, persistent) {
  if (started !== generation) { opened.rawKey.fill(0); return; }
  session = opened;
  sessionPersistent = Boolean(persistent);
  sessionExpires = Number(expires || 0);
  activeTab = normalizeTab(readTabFromUrl(), isChildMember(opened.member));
  const remaining = Math.max(0, expires - Date.now());
  if (remaining < 2147483647) expiryTimer = setTimeout(lock, remaining);
  status();
  setActiveTab(activeTab, { updateUrl: true });
  render();
  try {
    const key = await deriveFamilyTokenKey(opened.rawKey);
    if (started !== generation) return;
    writeTokenKey = key;
    const loaded = await loadFamilyWriteToken(key);
    if (started !== generation) return;
    activeWriteToken = loaded.token;
    writeTokenSource = loaded.source;
    renderWriteToken();
  } catch {}
}

async function run(callback, fallback) {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll('button, input, select')];
  controls.forEach((n) => { n.disabled = true; });
  status();
  const started = generation;
  try { await callback(started); }
  catch (err) { if (started === generation) status(err?.userMessage || err?.message || fallback, true); }
  finally { busy = false; controls.forEach((n) => { n.disabled = false; }); }
}

const extensionOutput = (cred) => {
  const first = cred?.getClientExtensionResults().prf?.results?.first;
  return first ? new Uint8Array(first) : null;
};

el('enroll')?.addEventListener('click', () => {
  run(async (started) => {
    if (!session || !vault) return;
    const myName = displayNameFor(session.member);
    const label = (el('passkey-label')?.value || '').trim() || `${myName} 设备`;
    let output;
    if (!pendingPasskey) {
      const salt = random(32);
      const myUser = session.contents.members?.[session.member]?.username || session.member;
      const credential = await navigator.credentials.create({
        publicKey: {
          challenge: random(32), rp: { name: 'Family Suite' },
          user: { id: random(32), name: myUser, displayName: `${myName} · ${label}` },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
          authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
          attestation: 'none', extensions: { prf: { eval: { first: salt } } },
        },
      });
      if (started !== generation) return;
      const prf = credential?.getClientExtensionResults().prf;
      if (!prf?.enabled && !prf?.results?.first) throw new Error('PRF unsupported');
      pendingPasskey = { id: credential.id, salt, label };
      output = extensionOutput(credential);
      if (!output) { render(); status('请再点一次「完成通行密钥绑定」完成验证。'); return; }
    } else {
      output = extensionOutput(await navigator.credentials.get({
        publicKey: {
          challenge: random(32),
          allowCredentials: [{ type: 'public-key', id: decode(pendingPasskey.id) }],
          userVerification: 'required',
          extensions: { prf: { eval: { first: pendingPasskey.salt } } },
        },
      }));
    }
    if (started !== generation) { output?.fill(0); return; }
    if (!output) throw new Error('No PRF output');
    try {
      const updated = await addMemberPasskey(vault, session.rawKey, session.member, pendingPasskey.id, pendingPasskey.salt, output, pendingPasskey.label);
      if (started !== generation) return;
      vault = updated; pendingPasskey = null;
      if (el('passkey-label')) el('passkey-label').value = '';
      saveLocal(); render();
      status('通行密钥已添加！请下载新版 vault.json 并上传至 app_family_suite 仓库根目录，之后即可在所有设备生效。');
    } finally { output.fill(0); }
  }, '当前设备或浏览器不支持 PRF 通行密钥，仍可使用密码 + 30 天本机记住模式。');
});

const handleDownloadVault = () => { if (session && vault) downloadJson('vault.json', vault); };
el('download')?.addEventListener('click', handleDownloadVault);
el('account-download-vault')?.addEventListener('click', handleDownloadVault);

writeTokenForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!session) return;
  const input = el('write-token-input'), pat = input.value.trim();
  if (!pat) return;
  run(async (started) => {
    const key = writeTokenKey || await deriveFamilyTokenKey(session.rawKey);
    if (started !== generation) return;
    writeTokenKey = key;
    try {
      const result = await saveFamilyWriteToken(key, pat);
      if (started !== generation) return;
      activeWriteToken = pat; writeTokenSource = result.shared ? 'remote' : 'local';
      pendingWriteTokenBox = result.shared ? null : result.box; input.value = '';
      renderWriteToken();
      status(result.shared
        ? `家庭回写令牌已保存（${result.masked}），并已加密同步至所有家庭设备。`
        : `家庭回写令牌已在本设备验证并保存（${result.masked}）。因令牌遵循最小权限仅授权家庭私有数据仓库，请点击「下载 write-token.enc.json」并上传至 app_family_suite 仓库根目录，其他家庭成员即可自动免配共享。`);
    } catch (err) {
      const wrapped = new Error(err?.message || '保存家庭回写令牌失败');
      wrapped.userMessage = err?.message || '保存失败，请检查 Fine-Grained PAT 权限与网络。';
      throw wrapped;
    }
  }, '保存家庭回写令牌失败。');
});

el('clear-write-token')?.addEventListener('click', () => {
  if (!session || busy || !window.confirm('清除本设备的家庭回写令牌？')) return;
  run(async (started) => {
    await clearFamilyWriteToken();
    if (started !== generation) return;
    activeWriteToken = ''; writeTokenSource = ''; pendingWriteTokenBox = null;
    writeTokenForm?.reset(); renderWriteToken();
    status('已清除本设备的家庭回写令牌。');
  }, '清除失败。');
});

el('download-write-token')?.addEventListener('click', () => {
  if (pendingWriteTokenBox) downloadJson('write-token.enc.json', pendingWriteTokenBox);
});

async function runExport(format) {
  if (!session || isChildMember(session.member)) return;
  const scope = el('export-scope')?.value || 'all';
  const includeRawVaultIds = Boolean(el('export-raw-vault')?.checked);
  const label = format === 'sqlite' ? 'SQLite' : 'Markdown';
  run(async (started) => {
    setExportStatus(`正在准备导出 ${label}…`);
    const store = new FamilyGitHubStore(activeWriteToken, session.member);
    const vaultFieldKey = (scope === 'all' || scope === 'vault') ? await deriveVaultFieldKey(session.rawKey) : null;
    if (started !== generation) return;
    const opts = { contents: session.contents, includeRawVaultIds, vaultFieldKey, onProgress: (m) => { if (started === generation) setExportStatus(m); } };
    const result = format === 'sqlite' ? await exportFamilySqlite(store, scope, opts) : await exportFamilyMarkdown(store, scope, opts);
    if (started !== generation) return;
    downloadBlob(result.filename, result.blob);
    const srcNote = result.summary.source === 'remote' ? '云端最新数据' : (result.summary.source === 'cache' ? '本机同步缓存' : '云端与缓存混合');
    const maskNote = (scope === 'all' || scope === 'vault') ? (includeRawVaultIds ? ' · 含明文证照号' : ' · 证照号已脱敏') : '';
    setExportStatus(`✓ 已导出 ${result.filename}（来源：${srcNote}${maskNote}）`);
    await refreshCacheStats();
  }, `导出 ${label} 失败，请检查网络或本机缓存状态。`);
}

el('export-sqlite-btn')?.addEventListener('click', () => runExport('sqlite'));
el('export-md-btn')?.addEventListener('click', () => runExport('md'));

el('clear-cache-btn')?.addEventListener('click', () => {
  if (!session || busy || isChildMember(session.member) || !window.confirm('清除本机 IndexedDB 同步缓存？不会影响登录状态或回写令牌。')) return;
  run(async (started) => {
    await clearFamilyCache();
    if (started !== generation) return;
    await refreshCacheStats();
    status('已清除本机同步缓存。');
  }, '清除同步缓存失败。');
});

passwordForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!session) return;
  const current = el('current-password').value, replacement = el('new-password').value;
  if (replacement !== el('confirm-password').value) { status('两次输入的新密码不一致。', true); return; }
  const myUsername = session.contents.members?.[session.member]?.username;
  run(async (started) => {
    try {
      const updated = await changeOwnPassword(vault, session.member, myUsername, current, replacement);
      if (started !== generation) return;
      vault = updated; saveLocal(); render();
      status('密码已更改。请下载新版 vault.json 并上传至 app_family_suite 仓库根目录同步到其他设备。');
    } finally { el('current-password').value = ''; el('new-password').value = ''; el('confirm-password').value = ''; }
  }, '更改密码失败，请确认当前密码正确且新密码不少于 10 个字符。');
});

el('partner-member')?.addEventListener('change', () => {
  const target = selectedTargetMember();
  el('partner-username').value = session?.contents?.members?.[target]?.username ?? DEFAULT_USERNAMES[target] ?? '';
});

partnerForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!session || isChildMember(session.member)) return;
  const target = selectedTargetMember(), username = el('partner-username').value.normalize('NFC').trim(), pw = el('partner-password').value;
  run(async (started) => {
    try {
      const updated = await updateMemberCredentials(vault, session.rawKey, target, username, pw);
      if (started !== generation) return;
      vault = updated;
      const prevRawKey = session.rawKey;
      const nextSession = await unlockWithContentKey(vault, prevRawKey.slice(), session.member);
      prevRawKey.fill(0); session = nextSession;
      saveLocal(); render();
      status(`已更新成员 ${username} 的用户名与密码。请下载并上传新版 vault.json 以同步。`);
    } finally { el('partner-password').value = ''; }
  }, `更新成员 ${displayNameFor(target)} 失败，请确认用户名有效且密码不少于 10 个字符。`);
});

function lock() { clearSession(); conceal(); location.replace(accessPath('settings')); }
el('security-lock-btn')?.addEventListener('click', lock);
document.querySelectorAll('#settings-tabs .fam-tab').forEach((btn) => {
  btn.addEventListener('click', () => setActiveTab(btn.dataset.tab, { updateUrl: true }));
});
window.addEventListener('pagehide', conceal);
window.addEventListener('pageshow', (event) => { if (event.persisted && !session) location.reload(); });

async function checkPublication() {
  if (!ready || checkingPublication || document.hidden) return;
  checkingPublication = true;
  try {
    const latest = await readPublishedVault();
    if (!latest) return;
    const fp = archiveFingerprint(latest);
    if (fp === archiveFingerprint(publishedVault)) return;
    publishedVault = latest;
    if (fp === archiveFingerprint(vault)) { vaultBase = fp; saveLocal(); render(); }
  } catch {} finally { checkingPublication = false; }
}

async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  const saved = await readSession();
  if (!saved) { location.replace(accessPath('settings')); return; }
  const local = readLocalVault();
  try {
    publishedVault = await readPublishedVault();
    ready = true;
    vaultBase = archiveFingerprint(publishedVault);
    vault = local && local.base === vaultBase ? local.vault : publishedVault;
  } catch { vault = local?.vault ?? null; vaultBase = local?.base ?? null; }
  const started = generation;
  try {
    if (!vault) throw new Error('Missing family vault');
    showUnlocked(await unlockWithContentKey(vault, saved.rawKey, saved.member), started, saved.expires, saved.persistent);
  } catch { saved.rawKey.fill(0); clearSession(); location.replace(accessPath('settings')); }
}

window.addEventListener('focus', checkPublication);
document.addEventListener('visibilitychange', checkPublication);
setInterval(() => { if (hasLocalChanges()) checkPublication(); }, 15000);
init();
