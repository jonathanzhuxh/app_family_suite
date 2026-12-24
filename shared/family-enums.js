/**
 * Canonical currency minor-unit helpers & English-code <-> Chinese-label enum maps for Family Suite.
 * Matches meta_family/schema.sql (user_version = 2) 100%.
 */

export const CURRENCY_MINOR_SCALE = Object.freeze({
  SGD: 100,
  CNY: 100,
  USD: 100,
  MYR: 100,
  JPY: 1,
  KRW: 1,
  VND: 1,
  IDR: 1,
  EUR: 100,
  GBP: 100,
  HKD: 100,
  TWD: 100,
  AUD: 100,
});

export const CURRENCY_SYMBOLS = Object.freeze({
  SGD: 'S$',
  CNY: 'CN¥',
  USD: 'US$',
  MYR: 'RM',
  JPY: 'JP¥',
  KRW: '₩',
  VND: '₫',
  IDR: 'Rp',
  EUR: '€',
  GBP: '£',
  HKD: 'HK$',
  TWD: 'NT$',
  AUD: 'A$',
});

export function minorScaleFor(currency, fxScaleMap = null) {
  const code = String(currency || 'SGD').trim().toUpperCase();
  if (fxScaleMap && fxScaleMap.has(code)) {
    const s = Number(fxScaleMap.get(code));
    if (s === 1 || s === 100 || s === 1000) return s;
  }
  return CURRENCY_MINOR_SCALE[code] || 100;
}

export function currencySymbol(currency) {
  const code = String(currency || 'SGD').trim().toUpperCase();
  return CURRENCY_SYMBOLS[code] || `${code} `;
}

export function currencyDecimals(currency, fxScaleMap = null) {
  const s = minorScaleFor(currency, fxScaleMap);
  if (s === 1) return 0;
  if (s === 1000) return 3;
  return 2;
}

export function toMinor(majorValue, currency, fxScaleMap = null) {
  const scale = minorScaleFor(currency, fxScaleMap);
  const n = Number(majorValue);
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * scale);
}

export function fromMinor(minorValue, currency, fxScaleMap = null) {
  const scale = minorScaleFor(currency, fxScaleMap);
  const n = Number(minorValue);
  if (!Number.isFinite(n)) return 0;
  return n / scale;
}

export function formatMinorMoney(minorValue, currency = 'SGD', {
  signed = false,
  showSymbol = true,
  fxScaleMap = null,
} = {}) {
  const code = String(currency || 'SGD').trim().toUpperCase();
  const scale = minorScaleFor(code, fxScaleMap);
  const decimals = scale === 1 ? 0 : (scale === 1000 ? 3 : 2);
  const raw = Math.round(Number(minorValue || 0));
  const major = Math.abs(raw) / scale;
  const formatted = major.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const sym = showSymbol ? currencySymbol(code) : '';
  if (raw === 0) return `${sym}${formatted}`;
  if (raw < 0) return `-${sym}${formatted}`;
  return signed ? `+${sym}${formatted}` : `${sym}${formatted}`;
}

export const ACCOUNT_TYPE_LABELS = Object.freeze({
  cash: '现金',
  debit: '借记卡 / 电子钱包',
  credit: '信用卡',
  asset: '理财与资产',
});

export const ACCOUNT_TYPE_SHORT = Object.freeze({
  cash: '现金',
  debit: '借记卡',
  credit: '信用卡',
  asset: '资产',
});

export const TX_KIND_LABELS = Object.freeze({
  expense: '支出',
  income: '收入',
  transfer: '转账',
  balance_update: '余额校准',
});

export const BUDGET_SCOPE_LABELS = Object.freeze({
  total: '总预算',
  group: '大类预算',
  category: '子类预算',
});

export const HEALTH_RECORD_TYPES = Object.freeze([
  { value: 'vaccine', label: '疫苗接种' },
  { value: 'visit', label: '就诊用药' },
  { value: 'dental', label: '牙科' },
  { value: 'checkup', label: '体检' },
  { value: 'other', label: '其他' },
]);

export const HEALTH_RECORD_TYPE_LABELS = Object.freeze(
  Object.fromEntries(HEALTH_RECORD_TYPES.map((x) => [x.value, x.label])),
);

export const TASK_CATEGORIES = Object.freeze([
  { value: 'household', label: '家庭事务' },
  { value: 'documents', label: '证件政务' },
  { value: 'health', label: '医疗疫苗' },
  { value: 'education', label: '教育育儿' },
  { value: 'shopping', label: '采购补货' },
  { value: 'relocation', label: '回沪预案' },
]);

export const TASK_CATEGORY_LABELS = Object.freeze(
  Object.fromEntries(TASK_CATEGORIES.map((x) => [x.value, x.label])),
);

export const TASK_STATUS_LABELS = Object.freeze({
  todo: '待办',
  done: '已完成',
});

export const VAULT_CATEGORIES = Object.freeze([
  { value: 'id_doc', label: '证件' },
  { value: 'bank_card', label: '银行卡' },
  { value: 'contact', label: '联系信息' },
]);

export const VAULT_CATEGORY_LABELS = Object.freeze(
  Object.fromEntries(VAULT_CATEGORIES.map((x) => [x.value, x.label])),
);

export const ORBIT_CITIES = Object.freeze([
  { value: 'sg', label: '新加坡' },
  { value: 'sh', label: '上海' },
]);

export const ORBIT_CITY_LABELS = Object.freeze(
  Object.fromEntries(ORBIT_CITIES.map((x) => [x.value, x.label])),
);

export const ORBIT_SCHOOL_TYPES = Object.freeze([
  { value: 'public', label: '政府公办' },
  { value: 'zoned_public', label: '对口公办' },
  { value: 'private', label: '私立小学' },
  { value: 'preschool', label: '学前园所' },
  { value: 'other', label: '其他' },
]);

export const ORBIT_SCHOOL_TYPE_LABELS = Object.freeze(
  Object.fromEntries(ORBIT_SCHOOL_TYPES.map((x) => [x.value, x.label])),
);

export const ORBIT_SCHOOL_STATUSES = Object.freeze([
  { value: 'enrolled', label: '在读中', badgeClass: 'fam-badge-success' },
  { value: 'guaranteed', label: '保底对口', badgeClass: 'fam-badge-accent' },
  { value: 'researching', label: '调研中', badgeClass: '' },
  { value: 'backup', label: '备选', badgeClass: 'fam-badge-warn' },
  { value: 'dropped', label: '已放弃', badgeClass: 'fam-badge-muted' },
]);

export const ORBIT_SCHOOL_STATUS_LABELS = Object.freeze(
  Object.fromEntries(ORBIT_SCHOOL_STATUSES.map((x) => [x.value, x.label])),
);

export const ORBIT_SCHOOL_STATUS_BADGE = Object.freeze(
  Object.fromEntries(ORBIT_SCHOOL_STATUSES.map((x) => [x.value, x.badgeClass])),
);

export const WEATHER_KIND_LABELS = Object.freeze({
  sunny: '晴天',
  rainy: '小雨',
});

export const WISHLIST_CATEGORIES = Object.freeze([
  { value: 'eat', label: '想吃' },
  { value: 'play', label: '想玩' },
  { value: 'buy', label: '想买' },
  { value: 'visit', label: '想去' },
]);

export const WISHLIST_CATEGORY_LABELS = Object.freeze(
  Object.fromEntries(WISHLIST_CATEGORIES.map((x) => [x.value, x.label])),
);

export const WISHLIST_STATUS_LABELS = Object.freeze({
  open: '待实现',
  done: '已拔草',
});

export function labelFor(map, value, fallback = '') {
  if (value && Object.prototype.hasOwnProperty.call(map, value)) return map[value];
  return fallback || String(value || '');
}
