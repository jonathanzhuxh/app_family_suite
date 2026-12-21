/**
 * Client-side AES-GCM-256 field encryption for Vault identifiers (ID/passport/card numbers).
 * Derived via HKDF-SHA256 from the existing Family Suite vault rawKey so vault.json and PAT stay untouched.
 * Wire format: enc:v1:<iv_base64url>:<ciphertext_base64url>
 */
import { decode, encode, random } from './vault.js?v=10';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const PREFIX = 'enc:v1:';
const KEY_SALT = encoder.encode('family-vault-field');
const KEY_INFO = encoder.encode('family/vault-identifier/key-v1');
const FIELD_AAD = encoder.encode('family/vault-identifier/v1');

export async function deriveVaultFieldKey(rawKey) {
  const source = await crypto.subtle.importKey('raw', rawKey, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: KEY_SALT, info: KEY_INFO },
    source,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function isEncryptedField(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export async function encryptVaultField(fieldKey, plaintext) {
  const clean = String(plaintext ?? '').trim();
  if (!clean) return '';
  if (isEncryptedField(clean)) return clean;
  if (!fieldKey) throw new Error('加密密钥未就绪，请重新登录。');
  const raw = encoder.encode(clean);
  const iv = random(12);
  try {
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: FIELD_AAD, tagLength: 128 },
      fieldKey,
      raw,
    );
    return `${PREFIX}${encode(iv)}:${encode(new Uint8Array(encrypted))}`;
  } finally {
    raw.fill(0);
  }
}

export async function decryptVaultField(fieldKey, stored) {
  const value = String(stored ?? '');
  if (!value) return { plaintext: '', encrypted: false };
  if (!isEncryptedField(value)) {
    return { plaintext: value, encrypted: false };
  }
  const rest = value.slice(PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0) return { plaintext: '', encrypted: true, error: true };
  if (!fieldKey) return { plaintext: '', encrypted: true, error: true };
  try {
    const iv = decode(rest.slice(0, sep));
    const ct = decode(rest.slice(sep + 1));
    const plainBytes = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: FIELD_AAD, tagLength: 128 },
        fieldKey,
        ct,
      ),
    );
    try {
      return { plaintext: decoder.decode(plainBytes), encrypted: true };
    } finally {
      plainBytes.fill(0);
    }
  } catch {
    return { plaintext: '', encrypted: true, error: true };
  }
}

export function maskSensitiveIdentifier(value) {
  const clean = String(value ?? '').trim();
  if (!clean) return '';
  if (isEncryptedField(clean)) return '已加密（解锁后查看）';
  if (clean.length >= 8) {
    return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
  }
  if (clean.length >= 5) {
    return `${clean.slice(0, 2)}••••${clean.slice(-2)}`;
  }
  return '••••';
}
