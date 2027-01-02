import {
  addMemberPasskey, changeOwnPassword, decode, DEFAULT_USERNAMES, isChildMember,
  memberDisplayName, MEMBERS, normalizeMemberId, random, removeMemberPasskey,
  unlockWithContentKey, updateMemberCredentials,
} from './vault.js?v=69';
import { accessPath } from './routes.js?v=69';
import { clearSession, readSession } from './session.js?v=69';
import { fingerprint as archiveFingerprint, readLocalVault, readPublishedVault, saveLocalVault } from './vault-store.js?v=69';
import {
  clearFamilyWriteToken, deriveFamilyTokenKey, downloadJson,
  loadFamilyWriteToken, maskWriteToken, saveFamilyWriteToken,
} from './write-token.js?v=69';
import { deriveVaultFieldKey } from './vault-crypto.js?v=69';
import { clearFamilyCache, FamilyGitHubStore, getCacheStats, getOutboxCount } from './family-db.js?v=69';
import { exportFamilySqlite } from './family-export.js?v=69';
import { exportFamilyMarkdown } from './family-export-md.js?v=69';
import { registerServiceWorker } from './suite-bootstrap.js?v=69';
import { nowTimeHm, renderSuiteShellHeader, updateShellSyncButton, updateSuiteShellAvatar } from './family-ui.js?v=69';
import { compressAvatarFile, loadAvatars, readCachedAvatars, renderAvatarHtml, saveMemberAvatar } from './avatars.js?v=69';

const el = (id) => document.getElementById(id);
const passwordForm = el('change-password');
const partnerForm = el('partner-form');
const writeTokenForm = el('write-token-form');
const canUsePasskey = Boolean(window.PublicKeyCredential && navigator.credentials);
const TAB_LABELS = Object.freeze({ profile: '用户设置', security: '数据安全', admin: '管理员' });

let vault = null, publishedVault = null, vaultBase = null, checkingPublication = false;
let session = null, sessionPersistent = false, sessionExpires = 0, activeTab = 'profile';
let writeTokenKey = null, activeWriteToken = '', writeTokenSource = '', pendingWriteTokenBox = null, tokenChecked = false;
let avatars = readCachedAvatars(), avatarFeedback = '', avatarSynced = false;
let expiryTimer = null, pendingPasskey = null, ready = false, busy = false, generation = 0;

const isAdminMember = (member) => member === 'Jonathan';

const normalizeTab = (rawTab, member = '') => {
  const admin = isAdminMember(member);
  if (rawTab === 'account') return 'profile';
  if (rawTab === 'sync') {
    if (admin) return 'admin';
    return isChildMember(member) ? 'profile' : 'security';
  }
  if (rawTab === 'admin') return admin ? 'admin' : 'profile';
  if (rawTab === 'security') return 'security';
  return 'profile';
};

function readTabFromUrl() {
  try { return new URLSearchParams(location.search).get('tab') || 'profile'; } catch { return 'profile'; }
}

function setActiveTab(tab, { updateUrl = true } = {}) {
  const admin = Boolean(session && isAdminMember(session.member));
  activeTab = normalizeTab(tab, session?.member || '');
  for (const key of ['profile', 'security', 'admin']) {
    const panel = el(`panel-${key}`);
    if (panel) panel.hidden = key !== activeTab || (key === 'admin' && !admin);
  }
  document.querySelectorAll('#settings-tabs .fam-tab').forEach((btn) => {
    const key = btn.dataset.tab;
    if (key === 'admin') btn.hidden = !admin;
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
  return sel && MEMBERS.includes(sel.value) && sel.value !== session?.member ? sel.value : (otherMembers()[0] || 'ShinyRyo');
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
  const [{ count, totalBytes }, outboxCount] = await Promise.all([getCacheStats(), getOutboxCount()]);
  const cachePart = count > 0
    ? `已缓存 ${count} 个分片文件，共 ${formatBytes(totalBytes)}`
    : '本机暂无同步缓存（打开各模块后会自动写入）';
  node.textContent = `${cachePart} · 待同步队列 ${outboxCount} 条`;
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

function renderAvatarPanel() {
  if (!session) return;
  const myName = displayNameFor(session.member);
  const avatarUrl = avatars[session.member] || '';
  const preview = el('avatar-preview');
  if (preview) preview.innerHTML = renderAvatarHtml(session.member, myName, avatarUrl, 'suite-avatar-lg');
  if (el('avatar-display-name')) el('avatar-display-name').textContent = myName;
  const resetBtn = el('avatar-reset-btn');
  if (resetBtn) resetBtn.disabled = busy || !avatarUrl;

  const noteEl = el('avatar-status');
  if (noteEl) {
    let msg = avatarFeedback;
    let connected = avatarSynced;
    if (!msg && tokenChecked && !activeWriteToken) {
      msg = '未配置家庭回写令牌，自定义头像仅保存在本机。';
      connected = false;
    }
    noteEl.hidden = !msg;
    noteEl.textContent = msg;
    noteEl.toggleAttribute('data-connected', Boolean(msg && connected));
  }
  updateSuiteShellAvatar(el('settings-header'), session.member, myName, avatarUrl);
}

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
  const pks = vault.users.find((u) => normalizeMemberId(u.member) === session.member)?.passkeys || [];
  stateEl.textContent = pks.length ? `${myName} 已绑定 ${pks.length} 个通行密钥（FaceID / 指纹）。` : `${myName} 尚未绑定通行密钥。`;
  listEl.replaceChildren(...pks.map((pk) => {
    const li = Object.assign(document.createElement('li'), { className: 'passkey-item' });
    const meta = Object.assign(document.createElement('div'), { className: 'passkey-meta' });
    const strong = Object.assign(document.createElement('strong'), { textContent: pk.label || `${myName} 设备` });
    const sub = Object.assign(document.createElement('span'), { textContent: pk.createdAt ? `添加于 ${pk.createdAt}` : '已绑定' });
    meta.append(strong, sub);
    const removeBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'fam-btn fam-btn-sm fam-btn-danger', textContent: '移除' });
    removeBtn.addEventListener('click', () => {
      if (busy || !window.confirm(`移除通行密钥「${pk.label || myName}」？`)) return;
      vault = removeMemberPasskey(vault, session.member, pk.id);
      const saved = saveLocal();
      render();
      status(saved ? '已移除通行密钥。请下载新版 vault.json 并上传至 app_family_suite 仓库 auth/ 目录以同步所有设备。' : '已移除通行密钥，请下载新版 vault.json。');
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
    const configured = vault?.users?.some((u) => normalizeMemberId(u.member) === m);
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

  const myName = displayNameFor(session.member);
  const child = isChildMember(session.member);
  const admin = isAdminMember(session.member);
  const pendingVault = hasLocalChanges();

  el('account-name').value = session.contents.members?.[session.member]?.username ?? myName;
  el('own-password-title').textContent = `修改我的密码（${myName}）`;
  if (el('export-panel')) el('export-panel').hidden = child;
  if (el('partner-panel')) el('partner-panel').hidden = !admin;
  if (el('write-token-panel')) el('write-token-panel').hidden = !admin;
  if (el('vault-admin-panel')) el('vault-admin-panel').hidden = !admin;
  if (admin) renderPartnerSelector();

  if (el('account-vault-notice')) el('account-vault-notice').hidden = !pendingVault;
  if (el('account-vault-notice-text')) {
    el('account-vault-notice-text').textContent = admin
      ? '检测到未上传的家庭档案更改，请前往「管理员」或直接下载新版 vault.json 并上传至 auth/ 目录。'
      : '检测到未上传的家庭档案更改，请联系管理员同步，或下载新版 vault.json 上传以同步到其他设备。';
  }
  if (el('publish-note')) el('publish-note').hidden = !pendingVault;

  setActiveTab(activeTab, { updateUrl: false });
  renderAvatarPanel();
  renderSessionSecurity(myName);
  renderPasskeys();
  renderWriteToken();
  refreshCacheStats();
}

function conceal() {
  clearTimeout(expiryTimer);
  generation += 1;
  session?.rawKey.fill(0);
  session = null; sessionExpires = 0; writeTokenKey = null;
  activeWriteToken = ''; writeTokenSource = ''; pendingWriteTokenBox = null; pendingPasskey = null;
  tokenChecked = false; avatarFeedback = ''; avatarSynced = false;
  passwordForm?.reset(); partnerForm?.reset(); writeTokenForm?.reset();
  setExportStatus(); status(); render();
}

async function refreshSettingsState() {
  if (!session) return;
  updateShellSyncButton('suite-user-sync', 'syncing', '同步中…');
  try {
    await checkPublication();
    if (activeWriteToken) {
      const store = new FamilyGitHubStore(activeWriteToken, session.member);
      avatars = await loadAvatars(store, true);
      renderAvatarPanel();
    }
    await refreshCacheStats();
    updateShellSyncButton('suite-user-sync', 'ok', `已同步 ${nowTimeHm()}`);
    status('已刷新最新档案与同步状态。');
  } catch {
    updateShellSyncButton('suite-user-sync', 'error', '刷新失败');
    status('刷新状态失败，请检查网络连接。', true);
  }
}

async function showUnlocked(opened, started, expires, persistent) {
  if (started !== generation) { opened.rawKey.fill(0); return; }
  session = opened;
  sessionPersistent = Boolean(persistent);
  sessionExpires = Number(expires || 0);
  activeTab = normalizeTab(readTabFromUrl(), opened.member);
  avatars = readCachedAvatars();
  tokenChecked = false;
  avatarFeedback = '';
  avatarSynced = false;

  const myName = displayNameFor(opened.member);
  renderSuiteShellHeader(el('settings-header'), {
    title: 'Settings',
    homeHref: '/',
    member: opened.member,
    displayName: myName,
    avatarUrl: avatars[opened.member] || '',
    onSync: refreshSettingsState,
    onLock: lock,
    settingsHref: '/modules/settings/',
  });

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
    tokenChecked = true;
    renderWriteToken();
    renderAvatarPanel();
    if (activeWriteToken) {
      const store = new FamilyGitHubStore(activeWriteToken, opened.member);
      const remoteAvatars = await loadAvatars(store, true);
      if (started !== generation) return;
      avatars = remoteAvatars;
      renderAvatarPanel();
    }
  } catch {
    tokenChecked = true;
    renderAvatarPanel();
  }
}

async function run(callback, fallback) {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll('#settings button, #settings input, #settings select')];
  const prevDisabled = new Map(controls.map((n) => [n, n.disabled]));
  controls.forEach((n) => { n.disabled = true; });
  status();
  const started = generation;
  try { await callback(started); }
  catch (err) { if (started === generation) status(err?.userMessage || err?.message || fallback, true); }
  finally {
    busy = false;
    controls.forEach((n) => { n.disabled = Boolean(prevDisabled.get(n)); });
    renderAvatarPanel();
  }
}

const extensionOutput = (cred) => {
  const first = cred?.getClientExtensionResults().prf?.results?.first;
  return first ? new Uint8Array(first) : null;
};

el('avatar-upload-btn')?.addEventListener('click', () => {
  if (!busy) el('avatar-file-input')?.click();
});

el('avatar-file-input')?.addEventListener('change', (event) => {
  const input = event.target;
  const file = input?.files?.[0];
  if (input) input.value = '';
  if (!file || !session) return;
  run(async (started) => {
    const dataUrl = await compressAvatarFile(file);
    if (started !== generation) return;
    const store = activeWriteToken ? new FamilyGitHubStore(activeWriteToken, session.member) : null;
    const res = await saveMemberAvatar(store, session.member, dataUrl);
    if (started !== generation) return;
    avatars = res.avatars;
    avatarSynced = res.synced;
    avatarFeedback = res.synced ? '✓ 头像已裁剪压缩并同步至全家设备' : '已裁剪压缩并保存在本机（配置令牌后可跨设备同步）';
    renderAvatarPanel();
    status(avatarFeedback);
  }, '头像上传或压缩失败，请更换图片后重试。');
});

el('avatar-reset-btn')?.addEventListener('click', () => {
  if (!session || busy || !avatars[session.member]) return;
  run(async (started) => {
    const store = activeWriteToken ? new FamilyGitHubStore(activeWriteToken, session.member) : null;
    const res = await saveMemberAvatar(store, session.member, '');
    if (started !== generation) return;
    avatars = res.avatars;
    avatarSynced = res.synced;
    avatarFeedback = res.synced ? '✓ 已恢复默认首字母头像并同步' : '已恢复默认首字母头像（本机生效）';
    renderAvatarPanel();
    status(avatarFeedback);
  }, '恢复默认头像失败，请重试。');
});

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
      status('通行密钥已添加！请下载新版 vault.json 并上传至 app_family_suite 仓库 auth/ 目录，之后即可在所有设备生效。');
    } finally { output.fill(0); }
  }, '当前设备或浏览器不支持 PRF 通行密钥，仍可使用密码 + 30 天本机记住模式。');
});

const handleDownloadVault = () => { if (session && vault) downloadJson('vault.json', vault); };
el('download')?.addEventListener('click', handleDownloadVault);
el('account-download-vault')?.addEventListener('click', handleDownloadVault);

writeTokenForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!session || !isAdminMember(session.member)) return;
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
      tokenChecked = true;
      renderWriteToken();
      renderAvatarPanel();
      status(result.shared
        ? `家庭回写令牌已保存（${result.masked}），并已加密同步至所有家庭设备。`
        : `家庭回写令牌已在本设备验证并保存（${result.masked}）。因令牌遵循最小权限仅授权家庭私有数据仓库，请点击「下载 write-token.enc.json」并上传至 app_family_suite 仓库 auth/ 目录，其他家庭成员即可自动免配共享。`);
    } catch (err) {
      const wrapped = new Error(err?.message || '保存家庭回写令牌失败');
      wrapped.userMessage = err?.message || '保存失败，请检查 Fine-Grained PAT 权限与网络。';
      throw wrapped;
    }
  }, '保存家庭回写令牌失败。');
});

el('clear-write-token')?.addEventListener('click', () => {
  if (!session || !isAdminMember(session.member) || busy || !window.confirm('清除本设备的家庭回写令牌？')) return;
  run(async (started) => {
    await clearFamilyWriteToken();
    if (started !== generation) return;
    activeWriteToken = ''; writeTokenSource = ''; pendingWriteTokenBox = null;
    writeTokenForm?.reset(); renderWriteToken(); renderAvatarPanel();
    status('已清除本设备的家庭回写令牌。');
  }, '清除失败。');
});

el('download-write-token')?.addEventListener('click', () => {
  if (session && isAdminMember(session.member) && pendingWriteTokenBox) {
    downloadJson('write-token.enc.json', pendingWriteTokenBox);
  }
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
  if (!session || busy || !window.confirm('清除本机 IndexedDB 同步缓存？不会影响登录状态、回写令牌或待同步队列。')) return;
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
      status('密码已更改。请下载新版 vault.json 并上传至 app_family_suite 仓库 auth/ 目录同步到其他设备。');
    } finally { el('current-password').value = ''; el('new-password').value = ''; el('confirm-password').value = ''; }
  }, '更改密码失败，请确认当前密码正确且新密码不少于 10 个字符。');
});

el('partner-member')?.addEventListener('change', () => {
  const target = selectedTargetMember();
  el('partner-username').value = session?.contents?.members?.[target]?.username ?? DEFAULT_USERNAMES[target] ?? '';
});

partnerForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!session || !isAdminMember(session.member)) return;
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
  registerServiceWorker();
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
