# Family Suite

面向家庭日常协作与成长管理的纯静态 Web 应用套件，统一挂载于 `/family/` 单 PWA 体系下。

## 核心模块（9 个平权模块）

- **Family Finance**：多币种家庭账本、净资产、预算报表与孩子专属「小小存钱罐」视图。
- **Family Storage**：家庭日用品库存余量与低库存提醒。
- **Family Weather**：家庭晴雨表（晴天好评、小雨踩雷、雨过天晴销案与周期复盘）。
- **Family Wishlist**：大人与孩子通用的心愿单（想吃、想玩、想买、孩子心愿与已拔草状态）。
- **Family Tasks**：家庭待办与未来 30 天到期雷达自动聚合。
- **Family Journal**：全家与孩子的里程碑、趣事、旅行与读书足迹日志。
- **Family Health**：生长曲线、疫苗接种与就医用药事实记录。
- **Family Vault**：全家证照、保单、租约与银行卡到期/年费提醒（不含 CVV、PIN 或扫描原图）。
- **Family Orbit**：升学路线与疫苗规划只读决策看板。

## 架构与安全

- 纯静态原生 HTML / CSS / ES Modules 实现，零构建工具与零第三方服务器依赖。
- 统一复用主站 `/family/` 鉴权底座、多账号角色权限隔离与单 PWA 安装入口（`scope: "/"`）。
- 所有家庭数据按成员分片存储在独立私有仓库，由浏览器本地按需读写。

## 访问入口

- 统一入口：<https://jonathanzhuxh.github.io/family/>（需通过家庭成员账号解锁）
