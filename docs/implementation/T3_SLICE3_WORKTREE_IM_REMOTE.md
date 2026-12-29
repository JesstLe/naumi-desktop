# T3 能力增强 · 第三批（独立 Git Worktree 线程隔离与 IM 远程进度审批）

## 模块与职责

完成全部 8 项 T3 启发增强的最后 2 项能力，全程复用 Naumi 原生会话/工作区/侧聊及企业 IM 网关底座：

1. **独立 Git Worktree 线程隔离（Per-Thread Isolated Git Worktree）**
   - 后端 `worktrees.js` 提供 `GET /naumi/worktrees`、`POST /naumi/worktrees/create`、`POST /naumi/worktrees/remove`（全部 owner 身份校验 + 同源 `x-naumi-worktrees: 1` 校验）。
   - 严格校验分支名合法性，统一将隔离工作区创建在 `<mainRepoRoot>/.naumi-worktrees/<slug>` 下，并幂等写入 `<commonGitDir>/info/exclude` 保持主仓库 `git status` 洁净；从子 worktree 内再次创建仍收敛至主仓 `.naumi-worktrees/` 避免嵌套。
   - 清理接口强约束只允许移除 `.naumi-worktrees/` 下由 Naumi 管理的隔离目录，且存在未提交改动时返回 `409 WORKTREE_DIRTY_CONFIRM_REQUIRED` 要求用户显式确认。
   - 前端收敛为右栏「变更与工具」第 4 个子标签「隔离分支」及 `Ctrl+K` 快捷动作「在独立 Git Worktree 中新建隔离线程」，创建后可直接选择在右侧 **侧聊**（复用 `openSessionInSideChat`）或 **主对话区** 打开真实隔离会话。
2. **IM 远程进度查询与桌面审批推送（IM Remote Progress & Approval Companion）**
   - `im-remote.js` + `im-service.js`：已配对授权用户在微信 / 飞书 / 钉钉发送 `/status`、`/progress`、`/进度`、`/状态`、「进度」「任务进度」「工作进度」时，直接汇总当前运行中的 Bot 任务、活跃桌面会话、待审批事项及最近完成记录回复，不触发大模型消耗且严格拦截未授权发送者。
   - `im-interactions.js` + `im-service.js`：新增默认关闭的显式开关 `binding-alerts`（仅限已激活的 `direct` 私聊绑定），持久化 `forwardDesktopApprovals`。开启后，桌面端触发 `approval/request` 或 `user-questions/request` 时与桌面 UI **双通道竞态**：桌面与手机 IM 谁先回复谁生效，桌面先答复自动取消 IM 等待；当桌面无 UI 连接（返回 `unavailable`）时等待 IM 远程 `/answer <id> allow|reject` 放行；IM 超时或撤销不会误取消桌面正在查看的审批窗。
   - 同时在「微信」弹窗（`weixin.js`）与「消息接入」设置页（`im-settings.js`）提供一键开关与 `/status` 使用提示。

## 负责人、文件范围与明确不改内容

- **修改/新增文件**：
  - `plugins/naumi-enterprise/worktrees.js`
  - `plugins/naumi-enterprise/im-remote.js`
  - `plugins/naumi-enterprise/im-service.js`
  - `plugins/naumi-enterprise/im-interactions.js`
  - `plugins/naumi-enterprise/host.js`
  - `plugins/naumi-enterprise/package.json`
  - `plugins/naumi-enterprise/assets/workspace-tools-model.js`
  - `plugins/naumi-enterprise/assets/workspace-tools.js`
  - `plugins/naumi-enterprise/assets/workspace-tools.css`
  - `plugins/naumi-enterprise/assets/im-settings.js`
  - `plugins/naumi-enterprise/assets/im-settings.css`
  - `plugins/naumi-enterprise/assets/weixin.js`
  - `plugins/naumi-enterprise/assets/weixin.css`
  - `tests/naumi-t3-slice3.test.mjs`
  - `docs/implementation/T3_SLICE3_WORKTREE_IM_REMOTE.md`
- **明确不改**：主仓库已有未提交文件、`team-panel.js` 的 `ContextPanel`、`bot-sidebar.js` 原生拖拽逻辑、运行中的 `C:\Program Files\Naumi\Naumi.exe`（端口 3080）。

## 基线与同步记录

- 基线 SHA（`origin/main`）：`04a9e9fd7652c639b73276725d86dbe8c0e583bb`
- 任务分支与 worktree：`codex/t3-worktree-im-remote` @ `E:/Workspace/naumi-t3-slice3`
- 合入方式：普通 `--no-ff` merge 合入 `main`、全量回归验证后推送 `origin/main` 并清理本任务分支与 worktree。

## 验证命令、结果与证据层级

1. **单元、IM 集成、策略与跨批回归测试（77/77 通过，exit 0）**：
   - 覆盖 `tests/naumi-t3-slice3.test.mjs`、`tests/naumi-weixin.test.mjs`、`tests/naumi-im-gateway.test.mjs`、`tests/naumi-im-settings.test.mjs`、`tests/naumi-im-platforms.test.mjs`、`tests/naumi-im-runtime.test.mjs`、`tests/naumi-t3-slice2.test.mjs`、`tests/naumi-t3-slice1.test.mjs`、`tests/naumi-side-chat.test.mjs`、`tests/thread-team-visibility.test.mjs`、`tests/bot-folder-motion.test.mjs`、`desktop/tests/policy.test.cjs`。
   - 真实临时 Git 仓库验证 Worktree 创建、`.git/info/exclude` 洁净性、同级不嵌套、未提交脏目录 409 拦截与强制清理、越界路径 403 拦截；真实 `IMStore`/`IMService` 验证 `/status`、`binding-alerts` 仅限私聊、双通道审批竞态（桌面离线 IM 放行、桌面先答自动取消 IM 等待、非法用户拦截）及企业包 `auditPackage` 闭包校验。
2. **隔离真实 Harness + Playwright 端到端与视觉自审（6/6 通过，0 page errors）**：
   - 校验项：`Ctrl+K` 直达「隔离分支」标签页、新建 `feat/parallel-promo` 隔离 Worktree 并直接在右侧侧聊打开、主仓 `git status` 保持洁净、列表展示主目录与独立隔离卡片并一键清理移除目录、点击底部「微信」弹窗切换「桌面审批推送」并核验落盘持久化。
   - 截图人工核验：`01-worktree-tab.png`、`02-worktree-opened-in-side-chat.png`、`03-worktree-managed-list.png`、`04-im-weixin-desktop-approval-toggle.png`（并修正了微信提示语尾字孤行换行）。
3. **未涵盖层级**：未重新打包 Windows 安装包，未重启用户本机 3080 端口运行中的 `Naumi.exe`；微信/飞书/钉钉外网真实通道推送依赖用户真实应用凭据/扫码登录态。

## 未完成项与下一步

- 全部 8 项 T3 增强能力（3 个批次）均已实现、完成真实 Harness 端到端验证并合入推送 `origin/main`。如需在桌面安装版 `C:\Program Files\Naumi\Naumi.exe` 生效，可由用户明确指令后从 `main` 构建新安装包或重启更新。
