import { createRouter } from '/shared/routes-core.js?v=10';

export const FAMILY_MODULES = Object.freeze([
  { slug: 'vault', title: 'Vault', subtitle: '证件与银行卡', path: '/vault/', childAllowed: false },
  { slug: 'finance', title: 'Finance', subtitle: '账本与资产', path: '/finance/', childAllowed: false },
  { slug: 'storage', title: 'Storage', subtitle: '日用品库存', path: '/storage/', childAllowed: false },
  { slug: 'weather', title: 'Weather', subtitle: '行为晴雨表', path: '/weather/', childAllowed: true },
  { slug: 'tasks', title: 'Tasks', subtitle: '待办与提醒', path: '/tasks/', childAllowed: false },
  { slug: 'wishlist', title: 'Wishlist', subtitle: '心愿清单', path: '/wishlist/', childAllowed: true },
  { slug: 'journal', title: 'Journal', subtitle: '生活日志', path: '/journal/', childAllowed: true },
  { slug: 'health', title: 'Health', subtitle: '健康与疫苗', path: '/health/', childAllowed: false },
  { slug: 'orbit', title: 'Orbit', subtitle: '双城升学规划', path: '/orbit/', childAllowed: false },
]);

export const FAMILY_SYSTEM_CARDS = Object.freeze([
  { slug: 'account', title: '账号管理', subtitle: '密码与成员', path: '/settings/?tab=account', childAllowed: true },
  { slug: 'security', title: '安全设置', subtitle: '密钥与档案', path: '/settings/?tab=security', childAllowed: true },
  { slug: 'sync', title: '数据同步', subtitle: '同步与备份', path: '/settings/?tab=sync', childAllowed: false },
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
