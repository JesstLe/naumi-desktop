# T3 能力增强 · 第二批（轮次检查点回滚、工作区变更审阅与快捷脚本）

## 模块与职责

围绕 Naumi 工作区开发闭环交付 3 项复用现有右栏与命令面板底座的新能力，统一收口在右栏标签页「变更与工具」（`kind: 'changes'`）下，避免一级入口膨胀：

1. **轮次检查点与一键回滚（Turn Checkpoints & Revert）**
   - 监听原生 `session/event`（`turn/start` / `turn/end`），自动采集当前会话工作区（`session.header.cwd`）有界、忽略 `.git`/`node_modules`/符号链接的 SHA-256 内容寻址快照，记录每轮改动文件清单与安全回滚位点 `beforeSeq`。
   - 支持「回滚对话 + 还原文件」「仅回滚对话」「仅还原文件」，并在每次落盘还原前自动保存磁盘安全点，随时支持「撤销上次还原」。
2. **工作区变更审阅与一键 Git 提交 / PR（Inline Diff Review & Commit/PR）**
   - 基于 `git status --porcelain=v2 --branch -uall` 与 `git diff HEAD --unified=3` 展示分支名、增删行数、单文件逐行红绿 Diff 及单文件还原（带二次确认）。
   - 内置敏感文件防护（自动拦截 `.env*`、`.pem`、`.key`、`id_rsa`、`credentials.json` 等）、一键建议 Commit Message、Commit / Push 以及在检测到 `gh` CLI 时创建 PR。
3. **工作区快捷脚本（Workspace Scripts）**
   - 读取并维护工作区根目录 `naumi.json` 中的自定义脚本（保留无关字段、原子写入），同时自动发现 `package.json` 的 `scripts`。
   - 内置有界进程管理器 `WorkspaceScriptRunner`，支持一键运行、实时日志终端查看与 Windows/POSIX 进程树停止（`taskkill /T /F` / `SIGTERM`）。

## 负责人、文件范围与明确不改内容

- **修改/新增文件**：
  - `plugins/naumi-enterprise/checkpoints.js`
  - `plugins/naumi-enterprise/workspace-diff.js`
  - `plugins/naumi-enterprise/workspace-scripts.js`
  - `plugins/naumi-enterprise/assets/workspace-tools-model.js`
  - `plugins/naumi-enterprise/assets/workspace-tools.js`
  - `plugins/naumi-enterprise/assets/workspace-tools.css`
  - `plugins/naumi-enterprise/host.js`
  - `plugins/naumi-enterprise/client.js`
  - `plugins/naumi-enterprise/package.json`
  - `desktop/scripts/prepare-runtime.mjs`（将 `naumi/checkpoints/` 纳入打包私密文件拦截名单）
  - `tests/naumi-t3-slice2.test.mjs`
  - `docs/implementation/T3_SLICE2_CHECKPOINTS_DIFF_SCRIPTS.md`
- **明确不改**：主仓库未提交文件、`team-panel.js` 的 `ContextPanel`、`bot-sidebar.js` 原生拖拽分组逻辑、运行中的 `C:\Program Files\Naumi\Naumi.exe`（端口 3080）。

## 基线与同步记录

- 基线 SHA（`origin/main`）：`98aa4f5ff52880dd54d17bf93b3c625471f94f0d`
- 任务分支与 worktree：`codex/t3-checkpoints-diff-scripts` @ `E:/Workspace/naumi-t3-slice2`
- 合入方式：普通 `--no-ff` merge 合入 `main` 并推送 `origin/main`（完成后立即清理分支与 worktree）。

## 公共接口、依赖方向与状态归属

- **HTTP 端点（全部校验 owner 身份 + 同源自定义头）**：
  - Checkpoints：`GET /naumi/checkpoints`、`POST /naumi/checkpoints/revert`、`POST /naumi/checkpoints/undo`（`x-naumi-checkpoints: 1`）
  - Diff Review：`GET /naumi/workspace-diff`、`GET /naumi/workspace-diff/file`、`POST /naumi/workspace-diff/discard`、`POST /naumi/workspace-diff/commit-message`、`POST /naumi/workspace-diff/commit`（`x-naumi-diff: 1`）
  - Scripts：`GET /naumi/workspace-scripts`、`POST /naumi/workspace-scripts/save`、`POST /naumi/workspace-scripts/run`、`POST /naumi/workspace-scripts/stop`（`x-naumi-scripts: 1`）
- **状态真源**：
  - 检查点元数据与去重 Blob：`DSH_HOME/naumi/checkpoints/{sessions,blobs}`（不进入安装包）。
  - Git 变更状态：以工作区真实 Git 仓库为唯一真源。
  - 快捷脚本配置：`<cwd>/naumi.json`（用户编辑）+ `<cwd>/package.json`（只读发现）；运行态日志存于宿主内存并在 scope dispose 时全部清理。
- **前端复用**：复用原生 `sidebarRight` / `sidebarRightTabs` / `sidebar.right.pane.tab` / `conversation.session.header.actions` 插槽、原生 `ctx.sessions.fork({ sessionId, atSeq, increaseTitle })` 以及 Slice 1 的 `registerPaletteAction` 扩展点。

## 验证命令、结果与证据层级

1. **单元、策略与回归测试（32/32 通过，exit 0）**：
   - `node --test tests/naumi-t3-slice2.test.mjs tests/naumi-t3-slice1.test.mjs tests/naumi-side-chat.test.mjs tests/thread-team-visibility.test.mjs tests/bot-folder-motion.test.mjs desktop/tests/policy.test.cjs`
   - 覆盖检查点快照/还原/撤销/打包隐私拦截、真实临时 Git 仓库 Diff/单文件还原/敏感文件拦截提交、真实脚本执行与树停止、客户端模型及 `auditPackage('plugins/naumi-enterprise')` 闭包校验。
2. **隔离真实 Harness + Playwright 端到端与视觉自审（10/10 通过，0 page errors）**：
   - 校验项：Header「变更」按钮实时角标、Diff 分支/文件列表/红绿逐行 Diff、自动生成说明与一键 Git 提交（提交后角标清零）、轮次检查点展示与真实磁盘回滚 + 撤销安全点、`package.json` 脚本运行与实时日志终端、`naumi.json` 自定义脚本持久化执行、`Ctrl+K` 命令面板三大入口。
   - 截图人工核验：`01-diff-review.png`、`02-checkpoints.png`、`03-checkpoint-reverted-safety.png`、`04-workspace-scripts.png`；完成两处细节打磨（Diff 符号间距、检查点还原/撤销后同步更新 Header 变更角标）。
3. **未涵盖层级**：本次未重新打包 Windows 安装包，也未重启用户本机 3080 端口运行中的 `Naumi.exe`。

## 未完成项与下一步

- Slice 2 已完整闭环，下一步新建独立 worktree 实现第三批：**独立 Git Worktree 线程隔离** + **IM 远程进度查询与桌面审批推送**。
