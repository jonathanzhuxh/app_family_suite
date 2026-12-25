import { createRouter } from '/shared/routes-core.js?v=10';

export const FAMILY_MODULES = Object.freeze([
  { slug: 'vault', title: 'Vault', subtitle: '再也不怕证件过期啦', path: '/vault/', childAllowed: false },
  { slug: 'finance', title: 'Finance', subtitle: '我要省下每一分钱！', path: '/finance/', childAllowed: false },
  { slug: 'storage', title: 'Storage', subtitle: '家里缺啥一眼看清', path: '/storage/', childAllowed: false },
  { slug: 'weather', title: 'Weather', subtitle: '今天爸爸又干了什么傻事？', path: '/weather/', childAllowed: true },
  { slug: 'tasks', title: 'Tasks', subtitle: '大事小事一件不落', path: '/tasks/', childAllowed: false },
  { slug: 'wishlist', title: 'Wishlist', subtitle: '想买想玩的都先记下', path: '/wishlist/', childAllowed: true },
  { slug: 'journal', title: 'Journal', subtitle: '把家里的日常留下来', path: '/journal/', childAllowed: true },
  { slug: 'health', title: 'Health', subtitle: '长高打针都要好好记', path: '/health/', childAllowed: false },
  { slug: 'contact', title: 'Contact', subtitle: '家庭联系信息随时查', path: '/contact/', childAllowed: false },
]);

export const FAMILY_SYSTEM_CARDS = Object.freeze([
  { slug: 'account', title: '账号管理', subtitle: '改密码、管成员都在这', path: '/settings/?tab=account', childAllowed: true },
  { slug: 'security', title: '安全设置', subtitle: '管好钥匙，守住家底', path: '/settings/?tab=security', childAllowed: true },
  { slug: 'sync', title: '数据同步', subtitle: '同步备份，心里更踏实', path: '/settings/?tab=sync', childAllowed: false },
]);

export const FAMILY_APPS = new Map(FAMILY_MODULES.map((m) => [m.slug, m.path]));

// Legacy route aliases for backward compatibility
FAMILY_APPS.set('family-finance', '/finance/');
FAMILY_APPS.set('family-storage', '/storage/');
FAMILY_APPS.set('orbit', '/tasks/');
FAMILY_APPS.set('little-orbit', '/tasks/');

export const { safeRoute, accessPath, continueTo } = createRouter({
  apps: FAMILY_APPS,
  basePath: '/',
  loginPath: '/login/',
  recoveryPath: '/recovery/',
  settingsPath: '/settings/',
});
