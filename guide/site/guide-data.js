export const KID_GUIDE_CARDS = Object.freeze([
  {
    slug: 'weather',
    title: 'Weather · 晴雨表',
    badge: '攒小红花',
    path: '/weather/',
    summary: '爸爸、妈妈和咻咻每天的表现都会记在这里：做得很棒会得到「艳阳高照」小星星，犯小迷糊会下一场小雨。',
    steps: [
      '点开 Weather 可以看自己一共攒了多少颗「艳阳高照」星星。',
      '如果遇到小雨记录，主动改过或完成约定动作后，请爸爸妈妈帮忙点「雨过天晴」销案！',
    ],
    tip: '小贴士：连续认真刷牙、主动收拾玩具、勇敢完成新挑战，都会收获大星星哦！',
  },
  {
    slug: 'wishlist',
    title: 'Wishlist · 心愿单',
    badge: '许下心愿',
    path: '/wishlist/',
    summary: '想吃的好吃的、想去玩的地方、想买的玩具或想做的事情，都可以自己记到心愿单里。',
    steps: [
      '点右下角大大的「+」号按钮，写下你的心愿名称。',
      '选好分类（想吃 / 想玩 / 想买 / 想去 / 想做），点「保存」就写好啦。',
    ],
    tip: '小贴士：心愿实现之后，爸爸妈妈会帮你把状态改成「已拔草」并记下日期。',
  },
  {
    slug: 'journal',
    title: 'Journal · 成长日记',
    badge: '写下回忆',
    path: '/journal/',
    summary: '记录家里每天发生的好玩故事、旅行见闻和你的成长里程碑，全家人写的内容都能在这里看到。',
    steps: [
      '翻看爸爸妈妈写的家庭故事，回忆去过的地方和做过的事。',
      '点右下角「+」号自己写一篇日记，你写的日记随时可以自己修改。',
    ],
    tip: '小贴士：在日历里点中某一天，也可以直接点「写当日 Journal」补记那天的趣事！',
  },
  {
    slug: 'calendar',
    title: 'Calendar · 家庭日历',
    badge: '数日子',
    path: '/calendar/',
    summary: '可以在日历上查看全家人的生日、重要纪念日，还有大家写过成长日记的日期。',
    steps: [
      '点月份上的「‹」「›」切换月份，点「今天」马上回到今天。',
      '点任意一天，就能看到这天是谁的生日、离今天还有多少天，还能直接读当天的日记。',
    ],
    tip: '小贴士：点「重要日子」和「Journal 里程碑」按钮可以打开或隐藏对应图层。',
  },
]);

export const KID_SAFETY_TIPS = Object.freeze([
  '用完爸爸妈妈的手机或 iPad 后，记得回首页右上角点一下「锁定」，保护我们家的小秘密。',
  '如果发现页面按钮点不动或有奇怪的问题，可以去「Feedback」留个小纸条告诉爸爸。',
]);

export const PARENT_MODULE_GUIDES = Object.freeze([
  {
    slug: 'finance',
    title: 'Finance · 家庭账本',
    group: '日常高频',
    path: '/finance/',
    summary: '多币种家庭记账、实时账户净资产、月度/分类预算与半年/全年收支趋势分析（整数 minor 单位，零浮点误差）。',
    actions: ['点击右下角「+」记一笔支出/收入/转账或余额校准', '在「模板」页一键套用高频固定开支', '在「趋势」页查看按分类折叠的半年/年度支出矩阵'],
    tip: '账本汇率由后台每日自动更新 SGD 基准，跨币种流水支持锁定成交汇率。',
  },
  {
    slug: 'tasks',
    title: 'Tasks · 家庭待办',
    group: '日常高频',
    path: '/tasks/',
    summary: '汇总家庭待办事项，并与 Vault 证件到期、Health 疫苗进度、Storage 低库存补货自动联动提醒。',
    actions: ['在弹窗中勾选 1 个或多个 Boards 专题看板关联到任务', '点击任务卡片上的看板标签按钮可直接沙箱离线预览', '在「标签设置」页自定义并排序任务分类标签'],
    tip: '月历视图已独立升级为 Calendar 模块，可在 Tasks 子导航栏右侧点击「查看日历 →」直达。',
  },
  {
    slug: 'calendar',
    title: 'Calendar · 家庭日历',
    group: '日常高频',
    path: '/calendar/',
    summary: '全员共享的月历工作台：按角色严格隔离聚合重要日子、Journal 里程碑、Tasks 待办、Vault 证件到期与 Health 医疗疫苗。',
    actions: ['顶部图层胶囊可按需开关（Vault 与 Health 默认关闭减少干扰）', '点击任意日期查看当日详情、完整 Journal 正文并快捷新建日记或任务', '家长可在「重要日子」Tab 维护每年公历循环的生日与纪念日'],
    tip: '填写起始年份（如 2023）后，月历与详情会自动计算当年「第 N 岁 / 第 N 周年」。',
  },
  {
    slug: 'storage',
    title: 'Storage · 家庭库存',
    group: '日常高频',
    path: '/storage/',
    summary: '快速盘点家里日用品的未拆封库存与在用数量，自动生成待补货清单并与 Tasks 雷达联动。',
    actions: ['直接在卡片上点击「+」「-」步进调整数量，停止操作 500ms 自动同步', '在「待补货」Tab 一键复制格式化补货清单发微信/备忘', '阈值设为 0 表示不再补货，会自动归入「不补货」视图'],
    tip: '支持在新增弹窗中点击「+ 新分类」即时新建库存分类。',
  },
  {
    slug: 'weather',
    title: 'Weather · 晴雨表',
    group: '成长与互动',
    path: '/weather/',
    summary: '全员趣味奖惩账本：记录日常闪光点（艳阳高照 +1~10 星）与踩雷提醒（小雨/中雨/大雨），支持雨过天晴销案审批。',
    actions: ['家长可为任意成员记一笔晴天或雨天记录', '他人提交的雨天记录需由原记录提交人点击「批准销案」后才正式销案', '儿童账号登录仅可见自己相关的记录，不可修改或删除'],
    tip: '首页仪表盘会实时汇总星星数量与当前待销案雨天提醒。',
  },
  {
    slug: 'journal',
    title: 'Journal · 成长日记',
    group: '成长与互动',
    path: '/journal/',
    summary: '全家人共同记录的成长日记与生活里程碑，在 Calendar 月历中同步呈现并支持按日期快速回溯。',
    actions: ['全员均可阅读所有日记并发布新日记', '儿童账号仅可编辑或删除自己创建的日记条目', '从 Calendar 点击「写当日 Journal」会自动预填对应日期'],
    tip: '适合记录孩子第一次学会的新技能、周末出游趣事或重要对话。',
  },
  {
    slug: 'wishlist',
    title: 'Wishlist · 心愿单',
    group: '成长与互动',
    path: '/wishlist/',
    summary: '收集全家想吃、想玩、想买、想去、想做的清单，孩子也能自己登录提交心愿。',
    actions: ['支持按分类（想吃/想玩/想买/想去/想做）与「已拔草」筛选查看', '孩子可自主新增心愿，家长可标记「已拔草」或编辑详情', '地点/链接支持直接粘贴 Google Maps 网址并安全跳转'],
    tip: '周末不知道去哪玩或吃什么时，打开首页心愿单卡片或 Wishlist 就能直接挑。',
  },
  {
    slug: 'health',
    title: 'Health · 健康档案',
    group: '成长与互动',
    path: '/health/',
    summary: 'Jerry 专属 WHO 男童身高/体重生长曲线、新加坡 NCIS × 上海双标准疫苗矩阵，以及日常就医牙科记录。',
    actions: ['切换身高/体重曲线并点击圆点查看对应月龄百分位评估', '在「疫苗接种」Tab 一键点击「+ 记一针」补录接种日期', '开启 Calendar 的 Health 图层即可在月历中回溯所有就医与接种时间'],
    tip: '仅家长可见，数据按健康事件分片存储并自动参与 Tasks 疫苗补种提醒。',
  },
  {
    slug: 'boards',
    title: 'Boards · 专题看板',
    group: '资料与决策',
    path: '/boards/',
    summary: '集中管理单文件离线 HTML 决策看板（如双城升学 Orbit、空调清洗对比、PR 材料清单），供 Tasks 多选关联与安全沙箱预览。',
    actions: ['点击「+ 上传 / 新建看板」拖拽本地 .html 文件或直接粘贴源码提交', '自动提取 HTML <title> 与规范英文文件名并写入索引', '点击「预览」在隔离沙箱（无外网请求）中安全渲染交互看板'],
    tip: '删除看板前会自动提示当前关联了多少条 Tasks 任务，避免误删断链。',
  },
  {
    slug: 'vault',
    title: 'Vault · 证件保险箱',
    group: '资料与决策',
    path: '/vault/',
    summary: '加密保管全家证件、银行卡号与重要合同到期日（客户端 AES-GCM-256 加密存储，默认掩码防窥）。',
    actions: ['点击「显示」查看完整号码或「复制号码」一键复制', '到期前 180 天内自动进入 Tasks 联动提醒并高亮剩余天数', '严格禁止存储 CVV、交易密码或证件原图'],
    tip: '开启 Calendar 的 Vault 图层，可以在日历上直接看到未来证件到期分布。',
  },
  {
    slug: 'contact',
    title: 'Contact · 联系信息卡',
    group: '资料与决策',
    path: '/contact/',
    summary: '从 Vault 独立拆出的常用联系与登记资料卡，解锁后支持快速复制地址、邮箱、紧急联系人等字段。',
    actions: ['复用 Vault 加密基础设施存储与加解密，仅家长账号可访问', '支持按成员筛选并一键复制常用信息用于填表'],
    tip: '填学校表格或外出登记时直接从首页进入 Contact 最省事。',
  },
  {
    slug: 'settings',
    title: 'Settings · 系统设置',
    group: '系统管理',
    path: '/settings/',
    summary: '管理个人密码、家庭成员凭证、Passkey 通行密钥（FaceID/指纹）、GitHub 回写令牌与全量 SQLite/Markdown 导出。',
    actions: ['在「安全设置」为手机/电脑绑定 FaceID / TouchID 通行密钥实现秒级解锁', '在「数据同步」配置或更新 Fine-Grained PAT（仅授权 meta_family 仓库）', '随时导出标准 .sqlite 数据库或脱敏/明文 .md 全家备份'],
    tip: '修改密码或增删 Passkey 后，记得下载新版 vault.json 上传至仓库根目录同步全设备。',
  },
  {
    slug: 'feedback',
    title: 'Feedback · 问题反馈',
    group: '系统管理',
    path: '/feedback/',
    summary: '记录使用中遇到的 Bug、排版错位或新需求，自动采集当前设备视口信息，方便后续统一排查修复。',
    actions: ['全员均可提交工单（自动识别手机/平板/桌面视口与浏览器）', '家长可更新工单状态（待处理 → 修复中 → 已修复）并填写修复说明'],
    tip: '手机上遇到按键过小或文字截断时，直接打开 Feedback 记一笔即可。',
  },
]);

export const PARENT_FAQS = Object.freeze([
  {
    q: '为什么打开网站要先登录，而且不把数据直接放在 GitHub Pages 公开目录？',
    a: 'app_family_suite 是纯静态公开壳仓，不存储任何明文家庭隐私。所有业务数据（账本、日志、任务、证件等）都存放在私有数据仓中；只有通过密码或 FaceID/TouchID 解锁后，浏览器才会解密本地封存的最小权限 Token 并按需拉取数据。',
  },
  {
    q: '如何在 iPhone / iPad 上像原生 App 一样使用 Family Suite？',
    a: '使用 Safari 打开 https://family.jonathanzhuxh.com/ 后，点击底部分享按钮并选择「添加到主屏幕」。应用已配置独立 PWA 清单与 180×180 图标，启动时全屏无地址栏，且建议同步开启「记住本机 30 天」并绑定 FaceID 通行密钥。',
  },
  {
    q: '首页和各个模块为什么能秒开？离线时能看数据吗？',
    a: '所有模块均采用 SWR（缓存优先 + 后台静默同步）架构，已拉取的分片缓存在浏览器本地 IndexedDB 中。打开页面会在 100ms 内先用本地缓存渲染首屏，随后静默向 GitHub 核对 SHA 并仅拉取有变动的文件；即使暂时断网或未配 Token，也能只读浏览已缓存内容。',
  },
  {
    q: '想把 AI 生成的交互式分析 HTML（如旅行攻略、对比看板）加进家庭系统，怎么操作最简单？',
    a: '进入「Boards」模块点击「+ 上传 / 新建看板」，直接把 .html 文件拖进去或粘贴源码即可提交到私有仓，无需再用电脑 Git 命令行。保存后，在「Tasks」编辑任务时即可直接勾选关联多个看板。',
  },
  {
    q: '晴雨表（Weather）的「待批准销案」是什么意思？',
    a: '为了保持家庭规则的趣味和严肃性，如果 A 记了一条 B 的雨天记录，B（或第三方）申请「雨过天晴」销案时不会立刻生效，而是进入「待批准」状态，必须由原记录提交人 A 核对改过动作后点击「批准销案」才算完成。',
  },
  {
    q: '孩子（Jerry）账号登录后能看到哪些内容？安全吗？',
    a: '儿童账号在前端路由、首页仪表盘和各模块加载层均执行严格隔离：仅开放 Calendar（仅含重要日子与 Journal）、Weather（仅限 J 本人记录）、Wishlist（仅限 J 本人记录）、Journal、Guide、Settings（仅改密与 Passkey）和 Feedback。Finance、Tasks、Boards、Storage、Vault、Contact、Health 不会发起任何数据请求。',
  },
]);

export const CHANGELOG_RELEASES = Object.freeze([
  {
    version: 'v2.1',
    date: '2026-12-31',
    title: 'Calendar 独立日历 · Boards 看板中心 · Guide 指南 · 首页三档工作台',
    items: [
      '新增 Calendar 一级模块（/calendar/）：聚合每年公历循环生日/纪念日（自动算周岁/周年）、Journal 里程碑（含正文预览）、Tasks 待办、Vault 到期与 Health 医疗可选图层，严格隔离儿童视角。',
      '新增 Boards 一级模块（/boards/）：迁移原 tasks/docs/*.html，支持网页拖拽上传或粘贴 HTML 源码并管理标签；Tasks 支持单任务多选关联多个看板，移除内嵌月历。',
      '新增 Guide 使用指南（/guide/）：纯静态离线秒开，儿童自动切换童趣精简版，家长提供全模块指南、Q&A 与升级日志。',
      '首页改版为「轻量化 SWR Dashboard + 三档响应式工作台」：手机端极致紧凑 3 列图标砖、iPad 竖屏上下舒展排布、桌面与横屏 1320px 左右双栏（粘性 Dashboard 侧栏 + 3 组场景模块），本月收支默认可见并带一键遮罩开关。',
    ],
  },
  {
    version: 'v2.0',
    date: '2026-12-27',
    title: 'Schema v2 · 三账号无冲突分片 · Contact 独立与 Feedback 工单',
    items: [
      '全面落地 Family Suite v2 架构：公开壳仓零业务密文，浏览器通过统一加密 PAT 直连读写私有数据仓。',
      '引入整数最小货币单位（amount_minor）、纯英文枚举码与按 Z/S/J 分片的 JSONL 事件流，配合 GitHub Actions 自动编译 SQLite 归档与每日汇率。',
      '拆分 Contact 独立联系信息卡（复用 Vault 客户端 AES-GCM-256 加密），新增 Feedback 问题反馈工单与全量 SQLite/Markdown 导出。',
    ],
  },
  {
    version: 'v1.0',
    date: '2026-12-14',
    title: 'Family Suite 单域聚合 PWA 启航',
    items: [
      '将分散的家庭工具统一整合至 family.jonathanzhuxh.com 单 PWA 体系，统一采用 Warm Amber (#b45309) 编辑风设计规范。',
      '完成 Vault、Finance、Storage、Weather、Tasks、Wishlist、Journal、Health 八大基础模块与 Passkey/密码双解锁底座。',
    ],
  },
]);
