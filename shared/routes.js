import { createRouter } from '/shared/routes-core.js?v=10';

export const FAMILY_MODULES = Object.freeze([
  { slug: 'vault', title: 'Vault', subtitle: '证件与银行卡管理', path: '/vault/', childAllowed: false },
  { slug: 'finance', title: 'Finance', subtitle: '家庭账本与资产报表', path: '/finance/', childAllowed: false },
  { slug: 'storage', title: 'Storage', subtitle: '家庭日用品库存余量', path: '/storage/', childAllowed: false },
  { slug: 'weather', title: 'Weather', subtitle: '家庭晴雨表与改过销案', path: '/weather/', childAllowed: true },
  { slug: 'tasks', title: 'Tasks', subtitle: '家庭待办与库存、证件、疫苗联动', path: '/tasks/', childAllowed: false },
  { slug: 'wishlist', title: 'Wishlist', subtitle: '想吃、想玩、想买、想去心愿单', path: '/wishlist/', childAllowed: true },
  { slug: 'journal', title: 'Journal', subtitle: '家庭生活与成长日志', path: '/journal/', childAllowed: true },
  { slug: 'health', title: 'Health', subtitle: '身高体重、疫苗接种与就医记录', path: '/health/', childAllowed: false },
  { slug: 'orbit', title: 'Orbit', subtitle: '上海 · 新加坡双城升学预案', path: '/orbit/', childAllowed: false },
]);

export const FAMILY_SYSTEM_CARDS = Object.freeze([
  { slug: 'account', title: '账号管理', subtitle: '修改登录密码与家庭成员账号', path: '/settings/?tab=account', childAllowed: true },
  { slug: 'security', title: '安全设置', subtitle: '通行密钥、加密档案与设备锁定', path: '/settings/?tab=security', childAllowed: true },
  { slug: 'sync', title: '数据同步', subtitle: '回写令牌、同步缓存与全量备份导出', path: '/settings/?tab=sync', childAllowed: false },
]);

export const FAMILY_APPS = new Map(FAMILY_MODULES.map((m) => [m.slug, m.path]));

// Legacy route aliases for backward compatibility
FAMILY_APPS.set('family-finance', '/finance/');
FAMILY_APPS.set('family-storage', '/storage/');
FAMILY_APPS.set('little-orbit', '/orbit/');

export const { safeRoute, accessPath, continueTo } = createRouter({
  apps: FAMILY_APPS,
  basePath: '/',
  loginPath: '/login/',
  recoveryPath: '/recovery/',
  settingsPath: '/settings/',
});
