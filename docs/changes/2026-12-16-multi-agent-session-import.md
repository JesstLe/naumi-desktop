# 多 Agent 会话导入、按项目自动建区与批量导入交接记录

## 模块与职责

- **模块**：本地会话导入源发现与解析（`plugins/naumi-enterprise/session-import-source.js`）、导入事务与工作区关联服务（`plugins/naumi-enterprise/session-import.js`）、导入上下文检查点（`plugins/naumi-enterprise/session-import-context.js`）、前端原生「导入会话」面板与样式（`plugins/naumi-enterprise/assets/session-import.js`、`plugins/naumi-enterprise/assets/session-import.css`）。
- **目标**：一次性补齐员工迁移其他 Agent 历史会话与项目目录时的三大缺口：
  1. 扩展多 Agent 本机会话发现与只读解析（在 `Codex` / `Claude Code` 基础上新增 `OpenCode`、`Antigravity`、`Gemini CLI`、`Cline / Roo Code`，并修复 Codex/Claude 标题误取系统模板行及 Codex `additional_tools`/`web_search_call` 误判为未支持记录的问题）。
  2. 支持按原项目目录（`cwd`）自动复用或按原文件夹名新建 Naumi 工作区，并新增 `batch-import`（批量导入会话）与 `link-workspaces`（仅批量关联/添加原项目工作区）。
  3. 升级左下角「导入会话」原生浅色面板：多 Agent 计数筛选、按会话/按项目分组视图、多选批量导入（分片执行 + 实时进度条 + 逐条结果与直达打开）、单条导入自动匹配/自动建区选项。

## 公共接口、依赖方向、数据/状态/事务归属

- **依赖方向**：严格沿用 `ImportSources`（只读已知本地根目录）→ `SessionImporter`（通过注入的 `ctx.sessionPersistence` 与 `ctx.workspaceRegistry` 持久化）→ `/naumi/session-import`（owner-only + `x-naumi-import: 1` + 同源 + 8 KiB 请求体上限 + 字段白名单）→ 前端复用原生 `scope.workspaces`、`scope.sessions.refresh()`、`scope.uiWorkspace.openSession(...)`。
- **安全与隔离边界保持**：
  - 所有来源仍限定在显式已知根目录下的常规非符号链接文件；OpenCode 数据库严格以 `DatabaseSync(..., { readOnly: true })` 只读打开，不修改任何外部 Agent 原始日志或数据库。
  - 普通单条 `import` 在未显式传入 `useSourceWorkspace: true` 时仍严格校验 `workspaceId`，绝不静默采纳源 `cwd`；显式勾选按原项目建区时也严格校验 `cwd` 为已存在的本地非符号链接目录后才调用幂等的 `workspaceRegistry.create(realDir, folderName)`。
  - 未修改 `plugins/naumi-enterprise/client.js`、`host.js`、`package.json`（前端字节等价契约与企业包闭包保持不变），未开放 Bot 直接修改工作区或会话库。

## 本次实现与迁移状态

- **基线与分支**：基线 `origin/main` `dece3ca`，任务分支 `codex/session-import-all-agents`（独立 worktree `e:\Workspace\naumi-session-import-v2`），当日普通合入 `main` 并清理分支与 worktree。
- **变更文件**：
  - `plugins/naumi-enterprise/session-import-source.js`：新增 `opencode`（SQLite）、`antigravity`（`transcript.jsonl`）、`gemini`（`chats/session-*.json`）、`cline`（VS Code `globalStorage` Cline/Roo `api_conversation_history.json`）扫描与解析；优化 Codex/Claude/Antigravity 标题清洗与 Codex `web_search_call`/`additional_tools` 分类。
  - `plugins/naumi-enterprise/session-import.js`：`discover` 增加 `provider` 过滤、分 Agent 计数（`counts`）及 `cwdName`/`cwdExists`/`matchedWorkspaceId` 标注；`import` 增加显式 opt-in `useSourceWorkspace`；新增 `batchImport` 与 `linkWorkspaces`（前端按每批 20 条分片请求，满足 8 KiB 上限）。
  - `plugins/naumi-enterprise/session-import-context.js`：检查点首条用户消息过滤泛化为匹配任意 `[<provider> 历史会话`。
  - `plugins/naumi-enterprise/assets/session-import.js` 与 `assets/session-import.css`：升级多 Agent 标签、按会话/按项目分组、多选与批量导入/仅建工作区面板，通过 1360px/390px 响应式自审。
  - `tests/naumi-session-import.test.mjs`：新增多 Agent 解析、按原项目自动建区、`linkWorkspaces` 与 `batchImport` 幂等/失败隔离单测。
  - `scripts/verify-session-import-ui.mjs`：隔离环境变量补充 `OPENCODE_DATA_DIR`、`ANTIGRAVITY_BRAIN_DIR`、`GEMINI_CLI_HOME`、`CLINE_TASKS_DIR`。
- **迁移状态**：无需数据迁移，完全向后兼容既有已导入会话与收据。

## 验证命令、结果及证据层级

1. **单元测试 & 企业包审计（代码与模块级）**：
   - 命令：`node --test tests/naumi-session-import.test.mjs tests/naumi-import-context.test.mjs tests/naumi-context-ui.test.mjs`
   - 命令：`node scripts/audit-enterprise-package.mjs`
   - 结果：50/50 PASS（退出码 0），`PACKAGE_CLOSURE {"files":598,"status":"PASS"}`（退出码 0）。
2. **隔离真实 Harness + Playwright UI 端到端验证**：
   - 命令：`node scripts/verify-session-import-ui.mjs`
   - 结果：退出码 0，`IMPORT_UI checks=17 boots=2 native_model_requests=1 real_supplier_calls=0 source_hashes=UNCHANGED`，并实际打开检视了 1360px 与 390px 渲染截图，确认 6 类 Agent 标签、工具栏与底部操作区无溢出裁切。
3. **本机真实多 Agent 只读扫描冒烟（零写入）**：
   - 扫描结果：发现 97 个真实本机会话（`antigravity: 32`、`codex: 24`、`claude: 5`、`opencode: 36`，`warnings: []`），4 类各抽样完整解析 1 个真实快照均成功且 `unsupported: 0`。

## 未完成项与下一步

- **当前完成层级**：源码、单测、隔离 UI 端到端与只读本机多 Agent 冒烟均已通过并合入 `main`；**尚未**构建与发布新桌面安装包（当前线上最新版本仍为 `v0.4.35`）。
- **下一步**：如确认需要推送给全员使用，可从 `main` 固定提交升级版本号至 `v0.4.36` 并走标准构建、打包态 E2E 与 GitHub Release 发布流程。
