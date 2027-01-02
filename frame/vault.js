// Multi-user client-side Vault for Family Suite (Jonathan, ShinyRyo, Jerry independent credentials -> shared familyKey).
// Strictly isolated from /private/vault.js (separate domain AAD, version 2 multi-slot schema).

const VERSION = 2;
const DOMAIN = 'jonathan-family-v1';
const PBKDF2_ITERATIONS = 600000;
export const MEMBERS = ['Jonathan', 'ShinyRyo', 'Jerry'];
export const MEMBER_ROLES = Object.freeze({ Jonathan: 'parent', ShinyRyo: 'parent', Jerry: 'child' });
export const DEFAULT_USERNAMES = Object.freeze({ Jonathan: 'Jonathan', ShinyRyo: 'ShinyRyo', Jerry: 'Jerry' });
const LEGACY_TO_MEMBER = Object.freeze({ Z: 'Jonathan', S: 'ShinyRyo', J: 'Jerry' });
const MEMBER_TO_LEGACY = Object.freeze({ Jonathan: 'Z', ShinyRyo: 'S', Jerry: 'J' });

export function normalizeMemberId(id) {
  const raw = String(id || '').trim();
  if (!raw) return '';
  if (MEMBERS.includes(raw)) return raw;
  const upper = raw.toUpperCase();
  if (LEGACY_TO_MEMBER[upper]) return LEGACY_TO_MEMBER[upper];
  const ci = MEMBERS.find((m) => m.toLowerCase() === raw.toLowerCase());
  return ci || raw;
}

export function legacyMemberCode(member) {
  const norm = normalizeMemberId(member);
  return MEMBER_TO_LEGACY[norm] || '';
}

export function memberRole(member) { return MEMBER_ROLES[normalizeMemberId(member)] || 'child'; }
export function isChildMember(member) { return memberRole(member) === 'child'; }
export function memberDisplayName(contents, member) {
  const norm = normalizeMemberId(member);
  const legacy = legacyMemberCode(norm);
  return contents?.members?.[norm]?.username
    || (legacy ? contents?.members?.[legacy]?.username : '')
    || DEFAULT_USERNAMES[norm]
    || norm
    || member;
}
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_VAULT_LENGTH = 3500000;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export const random = (length) => crypto.getRandomValues(new Uint8Array(length));

export function encode(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 16384) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
  }
  return btoa(parts.join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function decode(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid encoding');
  const bytes = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[i] = bytes.charCodeAt(i);
  return out;
}

async function importKey(bytes) {
  if (bytes.length !== 32) throw new Error('Invalid key');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function passwordKey(username, password, salt) {
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(JSON.stringify([username.normalize('NFC').trim(), password])),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: PBKDF2_ITERATIONS, salt },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function aesOptions(iv, purpose) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(`${DOMAIN}/${purpose}`), tagLength: 128 };
}

async function seal(key, data, purpose) {
  const iv = random(12);
  const ciphertext = await crypto.subtle.encrypt(aesOptions(iv, purpose), key, data);
  return { iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)) };
}

async function open(key, box, purpose) {
  return new Uint8Array(await crypto.subtle.decrypt(aesOptions(decode(box.iv), purpose), key, decode(box.ciphertext)));
}

function checkBox(box, expectedLength) {
  if (!box || decode(box.iv).length !== 12) throw new Error('Invalid IV');
  const length = decode(box.ciphertext).length;
  if (expectedLength === undefined ? length < 17 : length !== expectedLength) throw new Error('Invalid ciphertext');
}

function checkCredentials(username, password) {
  const name = String(username || '').normalize('NFC').trim();
  if (name.length < 1 || name.length > 48 || typeof password !== 'string' ||
      password.length < MIN_PASSWORD_LENGTH || password.length > 128) {
    throw new Error('Invalid credentials');
  }
  return name;
}

export function parseVault(text) {
  if (typeof text !== 'string' || text.length > MAX_VAULT_LENGTH) throw new Error('Vault too large');
  const vault = JSON.parse(text);
  if (vault.version !== VERSION || vault.domain !== DOMAIN || !Array.isArray(vault.users) || vault.users.length < 1) {
    throw new Error('Invalid family vault');
  }
  const seen = new Set();
  for (const user of vault.users) {
    const member = normalizeMemberId(user?.member);
    if (!MEMBERS.includes(member) || seen.has(member)) throw new Error('Invalid vault member');
    seen.add(member);
    if (decode(user.password?.salt).length !== 16) throw new Error('Invalid password salt');
    checkBox(user.password.box, 48);
    if (!Array.isArray(user.passkeys)) throw new Error('Invalid passkey list');
    for (const pk of user.passkeys) {
      if (typeof pk?.id !== 'string' || decode(pk.id).length > 1024 || decode(pk.salt).length !== 32) {
        throw new Error('Invalid passkey entry');
      }
      checkBox(pk.box, 48);
    }
  }
  checkBox(vault.content);
  return vault;
}

export async function createFamilyVault(memberSpecs, familyName = '家庭空间') {
  if (!Array.isArray(memberSpecs) || memberSpecs.length < 1) throw new Error('Missing members');
  const rawKey = random(32);
  try {
    const users = [];
    const memberMap = {};
    for (const spec of memberSpecs) {
      const member = normalizeMemberId(spec.member);
      if (!MEMBERS.includes(member)) throw new Error('Invalid member id');
      const username = checkCredentials(spec.username, spec.password);
      const salt = random(16);
      const pwKey = await passwordKey(username, spec.password, salt);
      users.push({
        member,
        password: {
          salt: encode(salt),
          box: await seal(pwKey, rawKey, `password/${member}`),
        },
        passkeys: [],
      });
      memberMap[member] = { username };
    }
    const contentData = { familyName, members: memberMap };
    const content = await seal(await importKey(rawKey), encoder.encode(JSON.stringify(contentData)), 'content');
    return { version: VERSION, domain: DOMAIN, users, content };
  } finally {
    rawKey.fill(0);
  }
}

async function unlockContent(vault, rawKey, member) {
  try {
    const contents = JSON.parse(decoder.decode(await open(await importKey(rawKey), vault.content, 'content')));
    if (typeof contents.familyName !== 'string' || typeof contents.members !== 'object' || !contents.members) {
      throw new Error('Invalid vault contents');
    }
    const normalizedMembers = {};
    for (const [k, v] of Object.entries(contents.members)) {
      const norm = normalizeMemberId(k);
      const targetKey = MEMBERS.includes(norm) ? norm : k;
      if (!normalizedMembers[targetKey] || k === norm) {
        normalizedMembers[targetKey] = v;
      }
    }
    return { contents: { ...contents, members: normalizedMembers }, rawKey, member: normalizeMemberId(member) };
  } catch (error) {
    rawKey.fill(0);
    throw error;
  }
}

export async function verifyContentKey(vault, rawKey) {
  try {
    await open(await importKey(rawKey), vault.content, 'content');
    return true;
  } catch {
    return false;
  }
}

export function unlockWithContentKey(vault, rawKey, member) {
  const norm = normalizeMemberId(member);
  if (!MEMBERS.includes(norm)) throw new Error('Invalid member');
  return unlockContent(vault, rawKey, norm);
}

export async function unlockPassword(vault, username, password, preferredMember = '') {
  const prefNorm = normalizeMemberId(preferredMember);
  const ordered = prefNorm
    ? [
      ...vault.users.filter((u) => normalizeMemberId(u.member) === prefNorm),
      ...vault.users.filter((u) => normalizeMemberId(u.member) !== prefNorm),
    ]
    : vault.users;

  for (const user of ordered) {
    try {
      const key = await passwordKey(username, password, decode(user.password.salt));
      const rawKey = await open(key, user.password.box, `password/${user.member}`);
      return await unlockContent(vault, rawKey, normalizeMemberId(user.member));
    } catch {
      // Try next member slot.
    }
  }
  throw new Error('Invalid credentials');
}

export async function updateMemberCredentials(vault, rawKey, targetMember, newUsername, newPassword) {
  const normTarget = normalizeMemberId(targetMember);
  if (!MEMBERS.includes(normTarget)) throw new Error('Invalid member');
  const cleanName = checkCredentials(newUsername, newPassword);
  const existing = JSON.parse(decoder.decode(await open(await importKey(rawKey), vault.content, 'content')));
  const nextMembers = { ...existing.members };
  const legacy = legacyMemberCode(normTarget);
  if (legacy && legacy !== normTarget) delete nextMembers[legacy];
  nextMembers[normTarget] = { username: cleanName };
  const nextContent = await seal(
    await importKey(rawKey),
    encoder.encode(JSON.stringify({ ...existing, members: nextMembers })),
    'content',
  );
  const existingUser = vault.users.find((u) => normalizeMemberId(u.member) === normTarget);
  const slotMember = normTarget;
  const salt = random(16);
  const pwKey = await passwordKey(cleanName, newPassword, salt);
  const passwordSlot = {
    salt: encode(salt),
    box: await seal(pwKey, rawKey, `password/${slotMember}`),
  };

  let matched = false;
  const users = vault.users.map((u) => {
    if (normalizeMemberId(u.member) !== normTarget) return u;
    matched = true;
    const migratedFromLegacy = u.member !== normTarget;
    return {
      ...u,
      member: normTarget,
      password: passwordSlot,
      passkeys: migratedFromLegacy ? [] : (u.passkeys || []),
    };
  });
  if (!matched) {
    users.push({ member: slotMember, password: passwordSlot, passkeys: [] });
  }
  return { ...vault, users, content: nextContent };
}

export async function changeOwnPassword(vault, member, currentUsername, currentPassword, newPassword) {
  const norm = normalizeMemberId(member);
  const user = vault.users.find((u) => normalizeMemberId(u.member) === norm);
  if (!user) throw new Error('Member not found');
  const currentKey = await passwordKey(currentUsername, currentPassword, decode(user.password.salt));
  const rawKey = await open(currentKey, user.password.box, `password/${user.member}`);
  try {
    return await updateMemberCredentials(vault, rawKey, norm, currentUsername, newPassword);
  } finally {
    rawKey.fill(0);
  }
}

export function listAllPasskeys(vault) {
  if (!vault?.users) return [];
  const list = [];
  for (const user of vault.users) {
    const member = normalizeMemberId(user.member);
    for (const pk of user.passkeys || []) {
      list.push({ ...pk, member });
    }
  }
  return list;
}

export async function addMemberPasskey(vault, rawKey, member, id, salt, output, label = '') {
  const norm = normalizeMemberId(member);
  if (!MEMBERS.includes(norm)) throw new Error('Invalid member');
  const user = vault.users.find((u) => normalizeMemberId(u.member) === norm);
  if (!user) throw new Error('Member not found');
  const box = await seal(await importKey(output), rawKey, `passkey/${user.member}`);
  const entry = {
    id,
    salt: encode(salt),
    label: (label || `${norm} 设备`).slice(0, 40),
    createdAt: new Date().toISOString().slice(0, 10),
    box,
  };
  const users = vault.users.map((u) => {
    if (normalizeMemberId(u.member) !== norm) return u;
    const filtered = (u.passkeys || []).filter((p) => p.id !== id);
    return { ...u, passkeys: [...filtered, entry] };
  });
  return { ...vault, users };
}

export function removeMemberPasskey(vault, member, passkeyId) {
  const norm = normalizeMemberId(member);
  const users = vault.users.map((u) => {
    if (normalizeMemberId(u.member) !== norm) return u;
    return { ...u, passkeys: (u.passkeys || []).filter((p) => p.id !== passkeyId) };
  });
  return { ...vault, users };
}

export async function unlockPasskey(vault, credentialId, output) {
  for (const user of vault.users) {
    const pk = (user.passkeys || []).find((p) => p.id === credentialId);
    if (!pk) continue;
    const rawKey = await open(await importKey(output), pk.box, `passkey/${user.member}`);
    return unlockContent(vault, rawKey, normalizeMemberId(user.member));
  }
  throw new Error('Passkey not found');
}
