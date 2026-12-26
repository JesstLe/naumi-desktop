# 协作中心深度对齐与中台免登整合记录（2026-12-26）

## 模块与职责
- **负责人**：`desktop-integrator` 整合提交（合入 `@desktop-contract` 与 `@desktop-shell` 已验分支，并关闭 `@verifier` #20 整合检查项）。
- **明确文件范围（相对基线 `main` 共 17 个文件）**：
  - 业务契约与插件运行时（`@desktop-contract`）：
    - `plugins/naumi-enterprise/business-contract.cjs`
    - `plugins/naumi-enterprise/business-runtime.js`
    - `plugins/naumi-enterprise/business.js`
    - `tests/naumi-business.test.mjs`
    - `tests/naumi-business-v2.test.mjs`
    - `desktop/app/business-session.cjs`
  - Electron 壳层、免登/SSE、内置浏览器与设置面板（`@desktop-shell`）：
    - `desktop/app/collaboration-sso.cjs`（新增）
    - `desktop/app/enterprise-defaults.cjs`
    - `desktop/app/guests.cjs`
    - `desktop/app/main.cjs`
    - `desktop/app/preload.cjs`
    - `desktop/app/tools.cjs`
    - `plugins/naumi-enterprise/assets/middle-platform-settings.js`
    - `desktop/tests/collaboration-sso.test.cjs`（新增）
  - 整合收口与交接文档（`desktop-integrator`）：
    - `tests/native-systems-headless.test.mjs`
    - `desktop/scripts/prepare-runtime.mjs`
    - `docs/changes/2026-12-26-collaboration-alignment.md`（本文件）
- **明确不改的内容**：
  - 不修改共享 checkout `E:\Workspace\naumi-desktop`（完整保留其既有本地修改及未跟踪 `evidence/`、`output/` 目录与真实 `node_modules`）。
  - 不修改原生输入器/草稿/模型选择器/权限门禁/47 传统企业连接边界，不开放 `review.decide`、`member.*`、`employee.*`、`team.*`、`assessment.finalize`、`task.accept`、`review.accept*`、`review.return`、`sql` 等红线写操作。
  - **本次整合不合入 `main`、不推送远端 `origin`、不构建或发布桌面安装包，也不部署协作中心服务端。**
- **基线、分支与跨仓配对**：
  - 桌面端基线 SHA：`62d1090e8bd02cda75b1bece358f619b5cc1fe6f`（本地 `main` 与 `origin/main` 一致）。
  - 桌面端整合分支与隔离 worktree：`codex/collab-center-alignment` · `E:\Workspace\naumi-desktop-wt-collab-align`。
  - 合入来源提交（零冲突）：
    - `@desktop-contract`：`978818e83e3f84bcbd604f8cd0fcb07895912c51`（含 `e27b95dc5d99c6f39b7639ec031db8a06e0c4e9d`）
    - `@desktop-shell`：`df8457ca9c50742eaebc2590afe0cc621ab83fd6`（含 `9ecd187bcacddb728c7948789da7649c6023f4bf`）
  - 配套协作中心后端分支：`E:\Workspace\naumi-collab-wt-mp-sso` · `codex/middle-platform-sso-exchange` @ `9ed572b474119cb46a1f6e079658b55c67a94ee7`（基线 `origin/main` `6d59cea5de10cec356a55752fa5df56ea0e12556`）。
  - 功能迭代计数：1 个完整协作中心对齐切片（待跨仓 E2E 验收与后续合入 `main`）。

## 公共接口、依赖方向、数据/状态/事务归属
- **跨仓免登契约**：协作中心后端提供 `POST /api/auth/middle-platform-exchange`（要求 `X-Naumi-Desktop-SSO: 1` 与 `Authorization: Bearer <middle-platform JWT>`，拒绝 `Sec-Fetch-Site: cross-site`，由服务端向 `${MIDDLE_PLATFORM_ORIGIN}/api/auth/me` 验签并签发 7 天 HttpOnly `design_ops_session` Cookie；按 `ding_user_id` 优先、`flower_name` 回退匹配，异常严格 fail-closed）。
- **免登与实时通道归属**：`desktop/app/collaboration-sso.cjs` 作为桌面端协作中心免登与实时提醒状态真源：
  - `CollaborationSsoManager` 负责单飞换票、严格校验并写入隔离 `enterprise.session` Cookie、403/404/409/禁用/多租户 fail-closed 抑制、401/429/503 冷却重试以及登出远端吊销与会话清理。
  - `CollaborationEventsWatcher` 通过 Node 流式订阅 `GET /api/events` SSE，驱动 `enterprise.business.invalidateCache()` 与 ETag/304 `/api/workspace` 未读增量去重（抑制历史未读洪泛），并对通知深链执行 `sanitizeCollabHref` 同源路径白名单校验。
  - 提醒开关持久化至用户目录下的 `desktop-collaboration.json`，且已纳入 `desktop/scripts/prepare-runtime.mjs` 的 `scanRuntimeInventory` 禁包正则，禁止进入分发包。
- **业务工具与会话层归属**：
  - `plugins/naumi-enterprise/business-contract.cjs` 定义 41 项协作中心 v2 命令、19 项投影集合、上传大小阈值（`MAX_FILE=20 MiB`、`MAX_DIRECT_UPLOAD=128 MiB`、`MAX_MULTIPART_UPLOAD=1 GiB`、`MULTIPART_PART_BYTES=8 MiB`、`MAX_BODY=29 MiB`）与 RBAC 规则（含 `mayProduceDesign`/`isNonProducingDirector`、`operationsScope.readOnly`）。
  - `desktop/app/business-session.cjs` 负责 `ensureAuthenticated({ reason, signal })` 单次重试接入、按 `cookieHash` 隔离的 ETag/304 工作台缓存、`localPath` 流式直传与 8 MiB 分片续传、`asset.download` 固定端点流式落盘（Windows 句柄关闭后清理临时文件并原子重命名）。
  - `plugins/naumi-enterprise/business-runtime.js` 与 `business.js` 暴露 7 个原生无头业务工具（新增 `naumi_business_download`），上传/下载均受严格工作目录与逐级符号链接校验约束，投影剔除所有私密字段。
- **壳层、内置浏览器与 UI 复用**：
  - `desktop/app/enterprise-defaults.cjs` 在打包中台模式下自动绑定默认官方协作中心 origin，同时维持 `legacyEnterpriseConnectionAllowed() === false`。
  - `desktop/app/guests.cjs` 将 `design_ops_session` 严格限定同步至 `collabOrigin` 分区、尊重网页手动登出、在 `naumi:browser-acquire` 时通过 `prepareCollaborationPartition` 预同步首次深链分区，并在登出/认证失效时全分区清除（包含手动登录态）。
  - `desktop/app/main.cjs`、`preload.cjs`、`tools.cjs` 与 `plugins/naumi-enterprise/assets/middle-platform-settings.js` 提供 `naumi:collaboration` IPC、`NAUMI_TEST` 隔离门禁与设置页「协作中心自动连接」面板。

## 本次实现与迁移状态
- **整合合入**：在全新隔离 worktree `E:\Workspace\naumi-desktop-wt-collab-align` 上从 `main` (`62d1090`) 依次以 fast-forward + 普通 merge 合入 `@desktop-contract` (`978818e`) 与 `@desktop-shell` (`df8457c`)，保留完整提交历史，**零合并冲突**。
- **关闭 `@verifier` #20 两项整合项**：
  1. 更新 `tests/native-systems-headless.test.mjs:13-14`，将原生业务工具列表断言更新为 7 项（新增 `'naumi_business_download'`）；核查全仓 `tests/`、`desktop/tests/`、`plugins/`、`scripts/` 无其他遗留 6 工具硬编码断言。
  2. 更新 `desktop/scripts/prepare-runtime.mjs:55` `forbidden` 正则加入 `collaboration`，阻断 `desktop-collaboration.json` 被打入运行时分发包，并在 `desktop/tests/collaboration-sso.test.cjs` 补充 `scanRuntimeInventory` 断言覆盖根目录与嵌套路径。
- **打包闭包与向后兼容**：
  - 核对 `desktop/package.json` `build.files`（`app/**/*`、`package.json`）已自动包含新增的 `desktop/app/collaboration-sso.cjs`。
  - `BusinessSession.descriptor().protocolVersion` 保持 `1`，通过 `features` 数组协商 v2 能力；旧 Base64 `file.content` 上传路径保持兼容；未配置 `MIDDLE_PLATFORM_ORIGIN` 时协作中心免登默认 fail-closed。

## 验证命令、结果及证据层级
以下验证均在 `E:\Workspace\naumi-desktop-wt-collab-align` 执行（通过只读目录联接 `node_modules` 与 `desktop/node_modules` 指向共享依赖，未修改共享 checkout）：

1. **静态语法与差异核验（静态检查层）**：
   - 12 个新增/修改运行时与前端文件执行 `node --check`：`12/12 PASS`（exit code `0`）。
   - `git diff --check`：无空白/冲突标记问题（exit code `0`）。
2. **企业插件依赖闭包审计（静态/打包闭包层）**：
   - `node scripts/audit-enterprise-package.mjs`
   - 结果：`PACKAGE_CLOSURE {"files":598,"externalImports":[...16 packages...],"status":"PASS"}`（exit code `0`）。
3. **目标集成与回归单测（单元/集成测试层）**：
   - `node --test tests/naumi-business.test.mjs tests/naumi-business-v2.test.mjs tests/native-systems-headless.test.mjs desktop/tests/collaboration-sso.test.cjs desktop/tests/enterprise.test.cjs desktop/tests/enterprise47.test.cjs desktop/tests/background-and-realtime.test.cjs desktop/tests/updates.test.cjs desktop/tests/components.test.cjs desktop/tests/workspaces.test.cjs desktop/tests/middle-platform.test.cjs desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/middle-platform-contract.test.cjs desktop/tests/middle-platform-release.test.cjs desktop/tests/middle-platform-text.test.cjs`
   - 结果：**`165 pass, 0 fail, 0 skipped`**（exit code `0`）。
4. **补充打包与身份回归单测（单元/集成测试层）**：
   - `node --test tests/naumi-employee-package.test.mjs desktop/tests/identity.test.cjs`
   - 结果：**`39 pass, 0 fail, 0 skipped`**（exit code `0`）。
5. **证据层级边界说明**：
   - 当前已验证层级为：**隔离整合分支源码、静态检查、插件依赖闭包及单元/集成测试（累计 204/204 PASS）**。
   - **尚未完成**：跨仓真实 E2E 联调验收（`@verifier` Step 3）、`main` 主线合入、远端 `origin` 推送、标准桌面安装包构建/真实 EXE 门禁及线上发布。

## 未完成项与下一步
1. 由 `@verifier` 在 `E:\Workspace\naumi-desktop-wt-collab-align` 与 `E:\Workspace\naumi-collab-wt-mp-sso` 间执行 Step 3 跨仓真实 E2E 集成验收（`handleMiddlePlatformExchange` + `CollaborationSsoManager` + `BusinessSession` v2 + `BusinessRuntime` + `CollaborationEventsWatcher`）与全量回归。
2. 验收通过且经协调确认后，再分别按两仓规范合入 `main`、推送远端、在协作中心线上配置 `MIDDLE_PLATFORM_ORIGIN=https://zt.naumi.top` 并从固定 `main` 构建发布桌面端安装包。
3. 后续清理 `E:\Workspace\naumi-desktop-wt-collab-align` 前，务必先用 `rmdir` 仅移除其目录下的 `node_modules` 与 `desktop/node_modules` 目录联接（junction），确认不触碰共享 checkout `E:\Workspace\naumi-desktop` 的真实依赖目录。
