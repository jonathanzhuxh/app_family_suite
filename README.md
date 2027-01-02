# Family Suite

面向家庭日常协作与成长管理的纯静态 Web 应用套件，独立托管于 `family.jonathanzhuxh.com` 单 PWA 体系下。

## 核心模块（12 大业务模块 + 3 个系统支持入口）

- **Finance**：多币种家庭账本、净资产、预算报表与整数最小货币单位记账（仅家长可见）。
- **Tasks**：家庭待办与证件到期、疫苗提醒、库存低阈值自动联动，支持多选关联 Boards 决策看板。
- **Calendar**：全员共享家庭日历（每年公历循环生日/纪念日、成长日记、及家长专属任务/证件/医疗图层）。
- **Storage**：家庭日用品库存余量与低库存提醒。
- **Weather**：家庭晴雨表（晴天好评、小雨踩雷、雨过天晴销案）。
- **Journal**：家庭生活与成长日志（孩子仅可编辑自己发布的记录）。
- **Wishlist**：想吃、想玩、想买、想去心愿单（支持孩子提交心愿，家长管理拔草）。
- **Outings**：亲子出游常去地点沉淀（支持室内/户外/雨天友好筛选、餐饮备选与游玩贴士、`+1 去过` 打卡，儿童只读、家长读写）。
- **Health**：Jerry 生长曲线（WHO）、双城疫苗接种与就医用药记录（仅家长可见）。
- **Boards**：专题决策 HTML 看板管理中心，支持网页直接上传/粘贴 HTML 并在安全沙箱预览（仅家长可见）。
- **Vault**：全家证件与银行卡管理（号码由客户端加密存储，默认掩码显示，严禁 CVV、PIN 或原图；仅家长可见）。
- **Contact**：家庭常用联系信息与登记资料管理（客户端 AES-GCM-256 加密存储，解锁后支持一键复制，仅家长可见）。
- **Guidance / Feedback / Settings**：离线使用指南（含儿童精简版与升级日志）、问题反馈工单、账号安全与同步导出。

## 目录结构

- `frame/`：统一框架底座、鉴权、路由（`/modules/<slug>/`、`/auth/{login,recovery}/`）与公共 UI 组件。
- `modules/`：15 个业务与系统支持模块（`boards`、`calendar`、`contact`、`feedback`、`finance`、`guide`、`health`、`journal`、`outings`、`settings`、`storage`、`tasks`、`vault`、`weather`、`wishlist`）。
- `auth/`：登录（`auth/login/`）与档案初始化/恢复（`auth/recovery/`）。
- `assets/`：图标、首页样式与主题资源。
- `vendor/`：离线依赖（如 `sql-wasm.*`）。

## 架构与安全

- 纯静态原生 HTML / CSS / ES Modules 实现，零构建工具与零第三方服务器依赖。
- 统一集成独立家庭鉴权底座、三账号角色权限隔离与单 PWA 安装入口（`scope: "/"`）。
- 所有家庭数据按成员分片存储在独立私有仓库，由浏览器本地按需读写。

## 访问入口

- 统一入口：<https://family.jonathanzhuxh.com/>（需通过家庭成员账号解锁）

## 学习与自托管说明

本仓库为纯静态前端代码，不含任何真实家庭数据或密钥。如需 Fork 后用于个人学习或非商业自建，只需准备以下 3 项配置：

1. **托管站点**：Fork 本仓库并开启 GitHub Pages（或任意静态托管服务），按需替换 `CNAME` 与 `manifest.webmanifest` 中的站点信息。
2. **私有数据仓库**：另建一个私有 GitHub 仓库存放业务数据，常见分片结构示例：
   ```text
   database/
     schema.sql        # 表结构定义
     family.sqlite     # 前端按需加载的 SQLite 数据文件
   modules/<domain>/   # 按业务域拆分的 JSON/HTML 数据
   profile/            # 成员非敏感配置（如头像索引）
   ```
3. **客户端鉴权与加密**：在 `auth/` 初始化自己的档案配置与加密回写令牌（仅在浏览器本地使用 Web Crypto API 加解密），切勿将明文密钥、Token 或真实个人隐私提交到公开仓库。

> 安全问题反馈请见 [SECURITY.md](./SECURITY.md)。

## 版权与许可

© 2027 Jonathan Zhu. 本仓库采用 [PolyForm Noncommercial License 1.0.0](./LICENSE) 许可：

- **允许**：个人学习、研究、非商业用途的自用、修改与分享（须保留本许可与版权声明）。
- **禁止**：未经作者书面授权的任何商业用途。

