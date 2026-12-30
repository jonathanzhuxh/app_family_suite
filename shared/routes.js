import { createRouter } from '/shared/routes-core.js?v=35';

export const FAMILY_MODULES = Object.freeze([
  { slug: 'finance', title: 'Finance', subtitle: '我要省下每一分钱！', path: '/finance/', childAllowed: false },
  { slug: 'storage', title: 'Storage', subtitle: '家里缺啥一眼看清', path: '/storage/', childAllowed: false },
  { slug: 'weather', title: 'Weather', subtitle: '今天爸爸又干了什么傻事？', path: '/weather/', childAllowed: true },
  { slug: 'tasks', title: 'Tasks', subtitle: '大事小事一件不落', path: '/tasks/', childAllowed: false },
  { slug: 'wishlist', title: 'Wishlist', subtitle: '想买想玩的都先记下', path: '/wishlist/', childAllowed: true },
  { slug: 'journal', title: 'Journal', subtitle: '记下每一个里程碑', path: '/journal/', childAllowed: true },
  { slug: 'vault', title: 'Vault', subtitle: '再也不怕证件过期啦', path: '/vault/', childAllowed: false },
  { slug: 'contact', title: 'Contact', subtitle: '个人信息快速展示', path: '/contact/', childAllowed: false },
  { slug: 'health', title: 'Health', subtitle: '长高打针都要好好记', path: '/health/', childAllowed: false },
]);

export const FAMILY_SYSTEM_CARDS = Object.freeze([
  { slug: 'settings', title: 'Settings', subtitle: '账号、安全、同步与备份都在这', path: '/settings/', childAllowed: true },
  { slug: 'feedback', title: 'Feedback', subtitle: '遇到问题或 Bug，提交工单快速修复', path: '/feedback/', childAllowed: true },
]);

export const FAMILY_APPS = new Map(FAMILY_MODULES.map((m) => [m.slug, m.path]));
FAMILY_APPS.set('feedback', '/feedback/');

// Legacy route aliases for backward compatibility
FAMILY_APPS.set('family-finance', '/finance/');
FAMILY_APPS.set('family-storage', '/storage/');

export const { safeRoute, accessPath, continueTo } = createRouter({
  apps: FAMILY_APPS,
  basePath: '/',
  loginPath: '/login/',
  recoveryPath: '/recovery/',
  settingsPath: '/settings/',
});
