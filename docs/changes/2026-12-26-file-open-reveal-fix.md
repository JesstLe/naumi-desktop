# 对话生成文件「默认应用打开」与「在文件夹中显示」修复记录（2026-12-26）

## 模块与职责
- **负责人**：`codex/fix-file-open-reveal` 单任务分支独立实施与验收。
- **职责**：修复 Windows 桌面端（及原生 Web 后端）在普通会话、文档预览与群聊中，对话生成交付文件后无法通过默认应用程序打开、无法点击「在文件夹显示 / 显示文件位置」、或点击后永久卡死置灰的链路问题。
- **明确文件范围（共 6 个文件）**：
  - `scripts/native-file-open-extension.mjs`（新增）：4 处 SHA256 锚定的 `@deepseek-ai/*` `0.2.2-rc.1` 最小公共扩展及原子安装器（生成 `.naumi-original` 备份）。
  - `scripts/sync-naumi.mjs`（修改）：接入 `installNativeFileOpenExtensions(path.resolve('node_modules'))`。
  - `desktop/scripts/prepare-runtime.mjs`（修改）：打包阶段接入 `installNativeFileOpenExtensions(path.join(staged, 'node_modules'))`。
  - `desktop/app/linked-service.cjs`（修改）：将 4 个被扩展的原生文件纳入 `nativeFiles` 事务清单，确保旧客户端 `backend-link v2 / serviceUpdates=bundled` 升级与校验闭环。
  - `tests/native-file-open.test.mjs`（新增）：锚点/漂移/幂等性单测、客户端右键菜单与重试状态机单测、路径大小写与符号链接校验单测、Windows 真实 OS 文件关联与有界 Shell 生命周期集成测试。
  - `docs/changes/2026-12-26-file-open-reveal-fix.md`（本文件）。
- **明确不改的内容**：
  - 不修改共享工作区 `e:\Workspace\naumi-desktop` 的既有未提交变更（`D scripts/start-model-gateway.ps1` 及未跟踪 `evidence/`、`output/`）或共享 `node_modules`。
  - 不触碰用户运行中的 `C:\Program Files\Naumi\Naumi.exe` v0.4.43 与本地用户数据、凭据、模型配置。
  - 不修改原生输入器、草稿、模型选择器、权限门禁、导航布局或品牌外观；不绕过既有路径白名单与符号链接拦截。
- **基线、分支与迭代计数**：
  - 基线 SHA：`2b0192e62113b0bd58d4bae49b1efe073d7f7c99`（开工时本地 `main` 与 `origin/main` 一致）。
  - 任务分支与隔离 worktree：`codex/fix-file-open-reveal` · `E:\Workspace\naumi-fix-file-open-reveal`。
  - 功能迭代计数：1 个完整修复切片（含主机 OS 关联层、前端上下文菜单/按钮层、路径校验层与打包同步事务）。

## 公共接口、依赖方向、数据/状态/事务归属
- **原生复用与最小扩展策略**：复用上游 `@deepseek-ai/dsh-client-ui-deliverables`、`@deepseek-ai/dsh-client-ui-open-in-app`、`@deepseek-ai/dsh-api-session-controller` 与 `@deepseek-ai/dsh-native-command` 的原有组件、状态、RPC/HTTP 契约与权限校验，不自写独立打开按钮、右键菜单或绕过后端校验的 Electron IPC。
- **扩展清单与 SHA256 原件锚定**（`@deepseek-ai/*@0.2.2-rc.1`）：
  1. `@deepseek-ai/dsh-native-command/lib/index.js`（原件 SHA256 `609b10dcba6fa782d5d1f9819c1afb11bfcb6ae6b23bdc28be4f87699503aba6`）：负责宿主机原生文件关联枚举、打开与定位。
  2. `@deepseek-ai/dsh-client-ui-open-in-app/lib/client.js`（原件 SHA256 `461eefbd89bf448abce7215a2ec60355ed6cb06533833292fece150a8bde90f8`）：负责交付卡片、文档预览与文件右键菜单的打开/定位控制及桌面端可用性状态真源 `OpenInAppPathController`。
  3. `@deepseek-ai/dsh-api-session-controller/lib/index.js`（原件 SHA256 `4cf6c66e65cce865d270fa89405b96d048ffa62e493e4ffbd1a826be2207a4cd`）：负责 `session/openWorkspacePath` 与 `session/workspacePathApplications` 的宿主机路径验真真源 `verifyDesktopPath`。
  4. `@deepseek-ai/dsh-client-ui-deliverables/lib/index.js`（原件 SHA256 `0ad0b4f4e1cf715c28aeb513a41bc08b09c3c84c36b7f81a60a41ddec7ade3a1`）：负责 `/api/present.open` 交付文件打开与定位 HTTP 路由验真 `openVerified`。
- **事务与发布归属**：`scripts/native-file-open-extension.mjs` 采用「SHA256 校验 → 首次保留 `.naumi-original` → 临时文件原子替换」事务；`desktop/app/linked-service.cjs` 将上述 4 个文件与其余原生扩展共同纳入同一代码哈希对齐与故障回滚事务。

## 本次实现与迁移状态
根因调研复现并修复了 5 类叠加导致 Windows 桌面端「无法默认打开 / 无法显示文件位置」的问题：
1. **Windows COMException `0x80004005 (E_FAIL)` 崩溃（`dsh-native-command`）**：Windows 11 `.html`/`.htm` 存在损坏的 Shell 关联处理器，未捕获 `handler.GetName`/`GetUIName` 异常直接导致 `List()` HTTP 500（「无法获取应用列表」、右键默认打开置灰）及 `OpenRegistered()` 失败。现已按单处理器隔离异常并在命中打开后立刻结束遍历。
2. **`WithShellLifetime` 打包/UWP 应用无限死锁（`dsh-native-command`）**：实测 Windows 11 启动 `mspaint.exe`（画图）与 `照片查看器` 时 COM 引用计数永不归回 `owned`，导致 `Open()` 永不返回、前端 `PresentedOpenController` 永久卡在 `opening`、整组打开按钮与下拉「显示文件位置」全部永久置灰。现将消息循环排空收口在 2500ms 有界窗口内，并保留引用计数归零后的安全释放逻辑。
3. **UWP/打包默认应用无法匹配 `default: true`（`dsh-native-command`）**：`.png`/`.jpg` 等默认使用 UWP 应用时 `AssocQueryString(ASSOCSTR_EXECUTABLE)` 返回 `0x80070483`，所有应用均标记 `default: false`，导致右键默认打开置灰、卡片回退到列表首项（画图）进而触发上述死锁。现增加 `ASSOCSTR_FRIENDLYAPPNAME (4)` 回退匹配（并过滤 `OpenWith.exe`，避免未关联后缀误匹配）。
4. **右键菜单 1000ms 超时丢失 + 无默认项置灰 + 瞬时失败永久锁死（`dsh-client-ui-open-in-app` + `dsh-native-command`）**：
   - 宿主侧为 Windows 扩展名关联查询增加 60s TTL 缓存、单飞去重（调用方 `AbortSignal` 隔离）、无扩展名短路与 PowerShell `PSModulePath` 隔离，消除冷/热查询反复触发 `csc.exe` 超过 `context-menu` 1000ms 超时的问题。
   - 客户端侧在 `open-in-app.file` 中为 `paths.applications()` 设置 550ms 软预算，超预算或无匹配默认项时仍保持「在文件夹显示」与「使用默认应用打开」可点击，后者直接走 OS 默认关联打开（与 `OpenTargetButton` 主按钮默认行为一致）；`OpenInAppPathController` 在 `canOpenWorkspacePath()` 瞬时失败时允许重试，并在 `connection/reset` 时重置状态。
5. **Windows 盘符/目录大小写严格比对误拒（`dsh-api-session-controller` + `dsh-client-ui-deliverables`）**：`verifyDesktopPath` 与 `openVerified` 在 `win32` 下接受大小写等价的规范路径并返回 `fs.resolve` 后的规范真路径，同时继续拒绝未映射路径与符号链接逃逸。
- **迁移状态**：所有修改均为原生扩展层最小增量，无数据模型迁移；上游 `@deepseek-ai/*` 升级时 SHA256 锚点会自动快速失败提示重检，避免静默漂移。

## 验证命令、结果及证据层级
以下验证均在隔离 worktree `E:\Workspace\naumi-fix-file-open-reveal` 与临时隔离目录中执行（未修改共享 `e:\Workspace\naumi-desktop\node_modules`，未动用户运行中的 Naumi）：

1. **静态检查与企业插件依赖闭包（静态/打包闭包层）**：
   - `node --check scripts/native-file-open-extension.mjs scripts/sync-naumi.mjs desktop/scripts/prepare-runtime.mjs desktop/app/linked-service.cjs tests/native-file-open.test.mjs`：exit code `0`。
   - `git diff --check`：exit code `0`。
   - `node scripts/audit-enterprise-package.mjs`：`PACKAGE_CLOSURE {"files":598,...,"status":"PASS"}`（exit code `0`）。
2. **新增测试与受影响模块集中回归（单元/集成 + Windows 真实 OS 关联层）**：
   - `node --test tests/native-file-open.test.mjs tests/group-files-output.test.mjs tests/service-alignment.test.mjs tests/naumi-file-delivery-single-path.test.mjs tests/naumi-bot-deliverables.test.mjs desktop/tests/linked-service.test.cjs desktop/tests/backend.test.cjs desktop/tests/host-paths.test.cjs desktop/tests/workspaces.test.cjs desktop/tests/updates.test.cjs desktop/tests/policy.test.cjs`
   - 结果：**`122 pass, 0 fail, 0 skipped`**（exit code `0`，含 `.html` COM `E_FAIL` 容错、`.png` UWP 默认应用匹配、`mspaint` 有界返回、60s 缓存与单飞、大小写规范路径与符号链接拒绝、`linked-service` 事务与回滚验证）。
3. **隔离端到端 UI 与真实系统资源管理器验证（隔离端到端层）**：
   - 普通会话（Chrome + 真实 Electron `desktop/app/preload.cjs`）：覆盖 `report.md`、`page.html`、`pic.png`、`archive.zip`、`中文文档.txt` 的交付卡片、主按钮默认打开、下拉菜单「显示文件位置」、右键菜单「在文件夹显示 / 用 ... 打开」、右侧文档预览、不可预览空态、小写盘符 RPC，以及 Windows 真实资源管理器打开并精确选中 `中文文档.txt`（通过 `Shell.Application` 核验后关闭测试窗口），20 次 OS 调用全部核验通过、零 `4xx/5xx`、零 `pageerror`（`E2E_ALL_PASSED`，exit code `0`）。
   - 群聊会话（`naumi-conversation` 隔离后端 + Chrome）：验证群聊时间线 `group-page.html` / `group-pic.png` 交付卡片主按钮、下拉「显示文件位置」、右键菜单与右侧文档预览打开按钮（5 次 OS 调用全核验，`GROUP_E2E_ALL_PASSED`，exit code `0`）。
4. **证据层级边界与回滚路径**：
   - 已验证层级：**静态检查 + 单元/集成 + Windows 真实 OS 关联/Explorer + Chrome/Electron/群聊隔离端到端 + Git `main` 合并与远端推送**。
   - **尚未生效于本机已安装运行版**：当前运行中的 `C:\Program Files\Naumi\Naumi.exe` v0.4.43 未被重建、替换或重启；需后续按发布流程构建新版本安装器（经 `verifyModelPickerDistribution` / `assertModelPickerRelease` 门禁）并由用户更新，或在关闭 Naumi 后由本地开发环境执行 `node scripts/sync-naumi.mjs` 生效。
   - **回滚路径**：Git 层面可单提交回滚本次合并；本地 `node_modules` 如已运行 `sync-naumi.mjs`，可从 4 个 `.naumi-original` 备份按 SHA256 精确恢复原件。

## 未完成项与下一步
1. 若用户确认需要发布新桌面安装包（如 `v0.4.44`），从合并后的固定 `main` SHA 执行标准打包、真实 EXE 与 `backend-link v2` 升级门禁后发布更新源。
2. 若仅需本地开发模式立刻体验，在用户关闭正在运行的 Naumi 进程后执行 `node scripts/sync-naumi.mjs` 并重启即可。
