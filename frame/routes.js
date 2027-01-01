import { createRouter } from '/frame/routes-core.js?v=58';

export const FAMILY_MODULE_GROUPS = Object.freeze([
  { id: 'living', title: '生活账务', cols: 4 },
  { id: 'planning', title: '日程决策', cols: 4 },
  { id: 'family', title: '亲子记录', cols: 4 },
  { id: 'system', title: '系统支持', cols: 3 },
]);

export const FAMILY_MODULES = Object.freeze([
  // 生活账务 (4)
  { slug: 'finance', title: 'Finance', subtitle: '我要省下每一分钱！', path: '/modules/finance/', childAllowed: false, group: 'living' },
  { slug: 'storage', title: 'Storage', subtitle: '家里缺啥一眼看清', path: '/modules/storage/', childAllowed: false, group: 'living' },
  { slug: 'vault', title: 'Vault', subtitle: '再也不怕证件过期啦', path: '/modules/vault/', childAllowed: false, group: 'living' },
  { slug: 'contact', title: 'Contact', subtitle: '个人信息快速展示', path: '/modules/contact/', childAllowed: false, group: 'living' },
  // 日程决策 (4)
  { slug: 'tasks', title: 'Tasks', subtitle: '大事小事一件不落', path: '/modules/tasks/', childAllowed: false, group: 'planning' },
  { slug: 'calendar', title: 'Calendar', subtitle: '生日纪念日别忘了', path: '/modules/calendar/', childAllowed: true, group: 'planning' },
  { slug: 'boards', title: 'Boards', subtitle: '方案对比都看这里', path: '/modules/boards/', childAllowed: false, group: 'planning' },
  { slug: 'health', title: 'Health', subtitle: '长高打针都要好好记', path: '/modules/health/', childAllowed: false, group: 'planning' },
  // 亲子记录 (4)
  { slug: 'weather', title: 'Weather', subtitle: '今天爸爸又干了什么傻事？', path: '/modules/weather/', childAllowed: true, group: 'family' },
  { slug: 'journal', title: 'Journal', subtitle: '记下每一个里程碑', path: '/modules/journal/', childAllowed: true, group: 'family' },
  { slug: 'wishlist', title: 'Wishlist', subtitle: '想买想玩的都先记下', path: '/modules/wishlist/', childAllowed: true, group: 'family' },
  { slug: 'outings', title: 'Outings', subtitle: '周末去哪玩不纠结', path: '/modules/outings/', childAllowed: true, group: 'family' },
  // 系统支持 (3)
  { slug: 'guide', title: 'Guidance', subtitle: '不知道怎么用看这里', path: '/modules/guide/', childAllowed: true, group: 'system' },
  { slug: 'feedback', title: 'Feedback', subtitle: '遇到bug来这里说', path: '/modules/feedback/', childAllowed: true, group: 'system' },
  { slug: 'settings', title: 'Settings', subtitle: '账户安全和数据管理', path: '/modules/settings/', childAllowed: true, group: 'system' },
]);

export const FAMILY_APPS = new Map(FAMILY_MODULES.map((m) => [m.slug, m.path]));

// Legacy route aliases for backward compatibility
FAMILY_APPS.set('family-finance', '/modules/finance/');
FAMILY_APPS.set('family-storage', '/modules/storage/');

export const { safeRoute, accessPath, continueTo } = createRouter({
  apps: FAMILY_APPS,
  basePath: '/',
  loginPath: '/auth/login/',
  recoveryPath: '/auth/recovery/',
  settingsPath: '/modules/settings/',
});
