/**
 * Cross-device member avatar helper for Family Suite.
 * Reads instant cache from localStorage and syncs profile/avatars.json via FamilyGitHubStore.
 */
import { MEMBERS, normalizeMemberId } from './vault.js?v=63';

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const AVATARS_PATH = 'profile/avatars.json';
export const AVATARS_CACHE_KEY = 'jz-family-avatars-v1';
const VALID_MEMBERS = new Set(MEMBERS);
const DATA_IMAGE_RE = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i;
const MAX_AVATAR_DATA_CHARS = 65536;

export function isValidAvatarUrl(value) {
  return typeof value === 'string'
    && value.length <= MAX_AVATAR_DATA_CHARS
    && DATA_IMAGE_RE.test(value.trim());
}

function sanitizeAvatars(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const member = normalizeMemberId(k);
    if (!VALID_MEMBERS.has(member)) continue;
    if (isValidAvatarUrl(v)) out[member] = v.trim();
  }
  return out;
}

export function readCachedAvatars() {
  try {
    const raw = localStorage.getItem(AVATARS_CACHE_KEY);
    if (!raw) return {};
    return sanitizeAvatars(JSON.parse(raw));
  } catch {
    return {};
  }
}

function writeCachedAvatars(map) {
  try {
    const clean = sanitizeAvatars(map);
    if (Object.keys(clean).length === 0) {
      localStorage.removeItem(AVATARS_CACHE_KEY);
    } else {
      localStorage.setItem(AVATARS_CACHE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage quota errors in restricted browsing modes.
  }
}

export async function loadAvatars(store, hasToken) {
  const cached = readCachedAvatars();
  if (!hasToken || !store) return cached;
  try {
    const file = await store.readFile(AVATARS_PATH);
    if (!file) return cached;
    const parsed = sanitizeAvatars(JSON.parse(file.text || '{}'));
    writeCachedAvatars(parsed);
    return parsed;
  } catch {
    return cached;
  }
}

export async function saveMemberAvatar(store, member, dataUrl) {
  const code = normalizeMemberId(member);
  if (!VALID_MEMBERS.has(code)) throw new Error('无效的家庭成员标识');
  const cleanUrl = dataUrl ? String(dataUrl).trim() : '';
  if (cleanUrl && !isValidAvatarUrl(cleanUrl)) {
    throw new Error('头像图片格式无效或体积过大');
  }

  if (store && store.pat) {
    const updated = await store.updateJson(
      AVATARS_PATH,
      (cur) => {
        const next = sanitizeAvatars(cur);
        if (cleanUrl) next[code] = cleanUrl;
        else delete next[code];
        return next;
      },
      `chore(profile): ${cleanUrl ? 'update' : 'reset'} ${code} avatar`,
    );
    const sanitized = sanitizeAvatars(updated);
    writeCachedAvatars(sanitized);
    return { avatars: sanitized, synced: true };
  }

  const localNext = readCachedAvatars();
  if (cleanUrl) localNext[code] = cleanUrl;
  else delete localNext[code];
  writeCachedAvatars(localNext);
  return { avatars: localNext, synced: false };
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    const cleanup = () => URL.revokeObjectURL(objectUrl);
    img.onload = () => {
      cleanup();
      resolve(img);
    };
    img.onerror = () => {
      cleanup();
      reject(new Error('无法读取所选图片，请更换 JPG / PNG / WebP 图片'));
    };
    img.src = objectUrl;
  });
}

export async function compressAvatarFile(file) {
  if (!file) throw new Error('未选择图片文件');
  const mime = String(file.type || '').toLowerCase();
  const name = String(file.name || '').toLowerCase();
  const looksLikeImage = mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i.test(name);
  if (!looksLikeImage) {
    throw new Error('请选择图片文件（支持 JPG / PNG / WebP）');
  }

  const img = await loadImageFromFile(file);
  const srcW = img.naturalWidth || img.width || 0;
  const srcH = img.naturalHeight || img.height || 0;
  if (!srcW || !srcH) {
    throw new Error('图片尺寸无效，请重试');
  }

  const size = 128;
  const cropSide = Math.min(srcW, srcH);
  const sx = Math.floor((srcW - cropSide) / 2);
  const sy = Math.floor((srcH - cropSide) / 2);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持头像裁剪');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, size, size);

  let dataUrl = canvas.toDataURL('image/jpeg', 0.82);
  if (dataUrl.length > 22000) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.72);
  }
  if (!isValidAvatarUrl(dataUrl)) {
    throw new Error('头像压缩失败，请尝试其他图片');
  }
  return dataUrl;
}

export function renderAvatarHtml(member, displayName, avatarUrl = '', sizeClass = '') {
  const code = normalizeMemberId(member);
  const tone = VALID_MEMBERS.has(code) ? code.toLowerCase() : 'default';
  const label = String(displayName || code || '成员').trim();
  const cls = ['suite-avatar', `suite-avatar-${tone}`, sizeClass].filter(Boolean).join(' ');
  if (isValidAvatarUrl(avatarUrl)) {
    return `<span class="${escHtml(cls)}"><img src="${escHtml(avatarUrl.trim())}" alt="${escHtml(label)}"></span>`;
  }
  const initial = (Array.from(label)[0] || '?').toUpperCase();
  return `<span class="${escHtml(cls)} is-initial" aria-hidden="true">${escHtml(initial)}</span>`;
}
