# 2026-12-28 竞品带图评价本机只读采集与中台回流闭环（客户端侧）

## 模块与职责
- **模块**：`desktop/app`（原生浏览器/外部连接浏览器只读采集、中台边缘回流桥接、深度链接协议）与 `plugins/naumi-enterprise`（`naumi_browser` / `naumi_middle_platform` 工具动作、`naumi-competitor-review-collector` 内置技能）。
- **职责**：替代旧版 Chrome 扩展「澜序竞品评价采集助手」，利用员工本机 Naumi 内置浏览器（或已连接 Chrome/Edge 标签页）的电商登录态，只读采集淘宝/天猫/京东竞品主评正文与买家实拍图 URL，并经受保护的回环桥接幂等回流至企业中台「智能评价工作台」竞品资料库（`mkt_competitor_review`）。

## 负责人、文件范围与明确不改的内容
- **负责人**：Antigravity Agent（本次端云闭环任务）
- **明确修改/新增路径**：
  - 新增 `desktop/app/review-extractor.cjs`
  - 修改 `desktop/app/tools.cjs`
  - 修改 `desktop/app/browser-extension/operations.js`
  - 修改 `desktop/app/middle-platform.cjs`
  - 修改 `desktop/app/deep-link.cjs`
  - 修改 `plugins/naumi-enterprise/browser-runtime.js`
  - 修改 `plugins/naumi-enterprise/browser.js`
  - 修改 `plugins/naumi-enterprise/middle-platform-runtime.js`
  - 修改 `plugins/naumi-enterprise/middle-platform.js`
  - 新增 `plugins/naumi-enterprise/middle-platform-skills/naumi-competitor-review-collector/SKILL.md`
  - 修改 `plugins/naumi-enterprise/middle-platform-skills/naumi-middle-platform-hub/SKILL.md`
  - 修改 `plugins/naumi-enterprise/browser-skills/naumi-browser/SKILL.md`
  - 新增 `desktop/tests/competitor-review-collect.test.cjs`
  - 新增 `docs/changes/2026-12-28-competitor-review-collect-bridge.md`
- **明确不改的内容**：
  - 不在客户端新建 69 码产品主档、竞品评价本地库、AI 洗稿或 AI 换图界面（唯一真源留在企业中台）；
  - 不增加任意 JS 执行、Cookie 读取或自动替人发布/提交评价能力；
  - 不修改原有模型选择器、品牌导航、已有 `commerce-skills` 清单、以及共享工作区既有未提交内容（`scripts/start-model-gateway.ps1` 等）。

## 基线 SHA、分支与主线同步记录
- **基线 SHA**：本地 `main` = `af9cd78ec9452d88e5dabcff1e11fccd77f79c5a`，`origin/main` = `af9cd78ec9452d88e5dabcff1e11fccd77f79c5a`
- **任务分支与 worktree**：`codex/competitor-review-collect`（`E:/Workspace/naumi-desktop-competitor-review-collect`）
- **主线同步记录**：合并前已复检 `git fetch origin main`，`origin/main` 仍为 `af9cd78`；本轮功能迭代计数 +1。

## 公共接口、依赖方向与数据/状态/事务归属
- **公共接口**：
  - `naumi_browser` 新增固定只读动作 `extract_reviews`（白名单仅允许 `*.taobao.com` / `*.tmall.com` / `*.jd.com`，不接受任意脚本参数，不读取 Cookie，不修改页面 DOM；原生 Chromium webview 与外部连接 Chrome/Edge 扩展共用一致契约）。
  - `naumi_middle_platform` 新增动作 `ingest_competitor_reviews` → 经 `127.0.0.1` 回环桥接与 Electron 主进程 `MiddlePlatformSession.ingestEdgeData({ kind: 'competitor-reviews' })` → `POST /api/open/desktop/ingest/competitor-reviews`（PAT 仅在 Electron 主进程持有，不暴露给模型或渲染层）。
  - `naumi-agent://` 深度链接白名单新增 `competitor_review_collect`。
- **数据/状态/事务归属**：
  - 采集结果仅在客户端会话内存中临时清洗去重；最终持久化、批次 `idempotencyKey` 幂等、记录级去重、防重状态与边缘采集日志归属中台 MySQL（`mkt_competitor_review`、`ai_edge_ingest_log`）。

## 本次实现、兼容性与迁移状态
- 复用原生 `naumi_browser` 与 `naumi_middle_platform` 运行时与权限边界，未另造第二套浏览器驱动或中台认证通道。
- `naumi-competitor-review-collector` 放置于已随包注册的 `plugins/naumi-enterprise/middle-platform-skills/`，完全兼容现有 `commerce-skills` 门禁与发布校验。
- 面向旧 Chrome 扩展「澜序竞品评价采集助手」的迁移：已在桌面端完整覆盖主评正文与买家实拍图提取（剥离追评正文/追评图与头像/勋章小图）及回流中台链路。

## 验证命令、结果与证据层级
- **单元测试与契约回归（Node 隔离单测层）**：
  - 命令：`node --test desktop/tests/competitor-review-collect.test.cjs desktop/tests/middle-platform.test.cjs desktop/tests/middle-platform-contract.test.cjs desktop/tests/middle-platform-text.test.cjs desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/browser-connect.test.cjs desktop/tests/policy.test.cjs tests/commerce-skills.test.mjs tests/ego-browser.test.mjs`
  - 结果：90/90 PASS，exit 0（涵盖域名白名单拦截、只读 DOM 提取与追评/头像剥离、规格前缀清洗、外部扩展 `operations.js` 协议、回环桥接 `ingest_competitor_reviews`、深链校验、以及原有中台/浏览器/电商技能全量回归）。
- **企业插件包闭包审计（静态打包依赖层）**：
  - 命令：`node scripts/audit-enterprise-package.mjs`
  - 结果：`PACKAGE_CLOSURE {"files":599,...,"status":"PASS"}`，exit 0。

## 构建部署版本与运行窗口占用情况
- 本次任务仅完成源码开发、本地测试、包闭包审计与 Git 主线整合；**尚未执行桌面端新版本安装包（`v0.4.45`）构建、真实 EXE 门禁（`verifyModelPickerDistribution` / `assertModelPickerRelease`）及 GitHub Release 发布**。
- 未占用/修改本机已运行客户端实例或更新源。

## 原件、回滚路径与临时资源清理
- 回滚路径：对 `main` 上对应合并提交执行 `git revert -m 1 <merge-sha>` 即可无副作用回退全部改动；不涉及本地用户数据结构迁移。
- 临时资源清理：验证期间临时挂载的 `node_modules` junction 已在脚本 `finally` 中移除；合并推送完成后将删除临时 worktree `E:/Workspace/naumi-desktop-competitor-review-collect` 与分支 `codex/competitor-review-collect`。

## 未完成项与下一步
- 尚未在真实已登录淘宝/天猫/京东账号的桌面端实例中执行人工端到端实测（采集实拍图 → 回流中台 → 在中台 `ReviewUploadCenterTab` 完成 69 码 AI 换图）；待中台部署新代码且桌面端合入下次正式发版后，按真实电商商品链接完成一次人工端到端复验。
