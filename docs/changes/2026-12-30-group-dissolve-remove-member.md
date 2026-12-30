# 群聊解散与删除成员功能（2026-12-30）

## 模块与职责
- **负责人**：`codex/group-dissolve-remove-member` 单任务分支独立实施、端到端自审与合入。
- **职责**：为 Naumi Bot 群聊补齐「删除（移出）群成员」与「解散群聊」的完整后端持久化、生命周期守卫、Agent 工具与前后端交互体验。
- **明确文件范围（共 17 个文件）**：
  - 后端存储、服务、HTTP 与 Agent 工具策略：
    - `plugins/naumi-enterprise/bot-group-store.js`
    - `plugins/naumi-enterprise/bot-group-service.js`
    - `plugins/naumi-enterprise/bot-groups.js`
    - `plugins/naumi-enterprise/employee-runtime-policy.js`
  - 前端群聊目录、成员抽屉、侧栏菜单、确认弹窗、提及校验与样式：
    - `plugins/naumi-enterprise/assets/bot-chat-model.js`
    - `plugins/naumi-enterprise/assets/bot-groups.js`
    - `plugins/naumi-enterprise/assets/bot-groups.css`
    - `plugins/naumi-enterprise/assets/bot-sidebar.js`
    - `plugins/naumi-enterprise/assets/bot-sidebar-model.js`
    - `plugins/naumi-enterprise/assets/bot-sidebar.css`
    - `plugins/naumi-enterprise/assets/bot-mentions.js`
  - 测试与交接文档：
    - `tests/naumi-group-manage.test.mjs`（新增）
    - `tests/naumi-bot-runtime.test.mjs`、`tests/naumi-group-rename.test.mjs`、`tests/bot-folder-motion.test.mjs`、`tests/naumi-group-work-indicator.test.mjs`（同步新工具注册与历史文件冻结范围，继续保留拖拽命中、原生 composer 与任务执行引擎不变断言）
    - `docs/changes/2026-12-30-group-dissolve-remove-member.md`（本文件）
- **明确不改的内容**：
  - 不修改共享 checkout `e:\Workspace\naumi-desktop` 的既有未提交变更（`D scripts/start-model-gateway.ps1`、未跟踪 `evidence/`、`output/`）或同机另一任务 worktree（`E:/Workspace/naumi-t3-agents`）。
  - 不修改原生 composer、草稿引擎、模型选择器、权限门禁、Bot 私聊或磁盘用户文件；不删除成员 Bot 本体或任务账本记录。
- **基线、分支与迭代计数**：
  - 开工基线 SHA：`956a71326f387865754c02ce79ea2293791dbb70`（`956a713`）；合并前已刷新并整合最新 `origin/main`：`4c8ba6c321c83a13cc47b9abc94386855e950a70`（`4c8ba6c`，零文件冲突）。
  - 任务分支与隔离 worktree：`codex/group-dissolve-remove-member` · `E:\Workspace\naumi-group-manage`。
  - 功能迭代计数：1 个完整群聊管理切片（解散群聊 + 移出成员）。

## 公共接口、依赖方向、数据/状态/事务归属
- **SQLite 权威真源（`BotGroupStore`，`bot-groups.sqlite`，保持 `PRAGMA user_version=1` 向后兼容）**：
  - 新增纯增量伴随表：`room_removed_members`、`room_member_removal_operations`、`room_dissolve_operations`（旧版 v1 reader 可安全容忍，无破坏性迁移）。
  - `members(roomId)` 过滤已移出成员，`withReplies(posts)` 继续关联 `members(session_id)`，保证被移出成员的历史发言、署名与附件记录完整保留且无外键破坏；再次通过 `addMembers` 拉回曾移出成员时原子解除移除标记并复用原会话映射。
  - `removeMember({ operationId, roomId, botId }, validate)` 与 `dissolve({ operationId, roomId, expectedName }, validate)` 均在 `BEGIN IMMEDIATE` 事务内执行幂等去重、外键安全级联清理与审计回执写入，任意 SQL 失败整体回滚。
- **生命周期守卫（`BotGroupService`）**：
  - **移出成员**：禁止移出主 Bot（`BOT_GROUP_PRIMARY_MEMBER_REQUIRED`）、要求群聊至少保留 2 位成员（`BOT_GROUP_MIN_MEMBERS`）、拒绝在途群回复/群任务/运行中会话（`BOT_GROUP_MEMBER_BUSY`，不误拦该 Bot 的其他私聊任务）；无主 Bot 时若移出对象为 `defaultBotId` 则原子清空为 `null`；提交后经原生 `workspaceRegistry.archiveSession` 非破坏隐藏原群会话，避免泄露到线程模式。
  - **解散群聊**：校验每群生命周期锁、`expectedName` CAS（`BOT_GROUP_CONFLICT`）与全群在途回复/任务/运行中会话（`BOT_GROUP_BUSY`）；提交后非破坏归档该群全部成员会话（含历史已移出成员），完整保留全部 Bot 身份、私聊历史与磁盘工作区文件。
- **HTTP 与 Agent 工具契约**：
  - `POST /naumi/bot-groups` 新增 `action: 'remove-member'` 与 `action: 'dissolve'`（复用 owner 鉴权、`x-naumi-bot-groups: 1`、同源与严格 Zod 校验；`BOT_GROUP_BUSY` / `BOT_GROUP_MEMBER_BUSY` / `BOT_GROUP_CONFLICT` 返回 `409`，缺失返回 `404`）。
  - 新增 Lead 专属工具 `bot_group_remove_member` 与 `bot_group_dissolve`（均纳入 `SCOPE_CHANGE_TOOLS`），支持在私聊或群聊中直接通过自然语言管理群聊，同时在 `agent/disposed` 完整释放。
- **前端复用与状态同步**：
  - 复用 `groupCatalog()`（新增 `updated(room)` 与 `dissolved(roomId)` 废弃过期轮询、清理草稿与挂起队列）、现有侧栏 `⋯` 菜单（`.nx-bot-menu`）、现有群成员抽屉（`.nbc-drawer`）与浅色确认弹窗体系（`.nx-backdrop` / `.nx-dialog` / `.nx-danger`），并通过 `DISSOLVE_GROUP_EVENT` 在侧栏与群内抽屉间共用同一确认弹窗。

## 本次实现与迁移状态
- **移出成员体验（群成员抽屉 `MembersDrawer`）**：
  - 主 Bot 显示 `主 Bot` 徽章不展示移出按钮；普通成员在人数 > 2 时可点击「移出」展开原位二次确认条（默认聚焦 `取消`、`Escape` 回焦点、保留历史消息说明）；提交中防重复点击，成功后展示 3 秒自动淡出状态条并同步清理草稿点名与 `@` 提及候选（已输入草稿中的离群 `@` 芯片即时标记为失效态）。
  - 成员数降为 2 时，剩余普通成员的「移出」自动置灰并展示底部提示 `群聊至少需要保留 2 位成员`，直接衔接底部「解散群聊」入口。
- **解散群聊体验（侧栏 `⋯` 菜单 + 群成员抽屉底部共用 `DissolveGroupDialog`）**：
  - 展示群组合头像、群名、成员摘要与保留说明（保留成员 Bot、私聊与本地文件）；默认聚焦 `取消`、`Escape`/遮罩取消、`Tab` 焦点循环、稳定 `operationId` 重试、在途忙碌原位告警。
  - 解散非当前群聊时保持当前对话不跳走；解散当前打开群聊时自动平滑切回主 Bot 接待会话（无主 Bot 时回工作台），并同步清理草稿与侧栏分组绑定。
- **内部自审与打磨**：真实浏览器截图自审发现并修正 3 处视觉细节——无分组时侧栏群菜单顶部分隔双线、底部群菜单初始定位偏高、移出成功提示条对比度偏淡，均已修复并复验。
- **迁移状态**：完全向后兼容既有 `bot-groups.sqlite`（`user_version=1`），无需数据迁移。

## 验证命令、结果及证据层级
1. **静态检查与插件闭包审计（静态/打包闭包层）**：
   - 全部 10 个新增/修改 JS 文件 `node --check` 与 `git diff --check`：exit code `0`。
   - `node scripts/audit-enterprise-package.mjs`：`PACKAGE_CLOSURE {"files":645,"status":"PASS"}`（exit code `0`）。
2. **单元/集成与全量群聊/Bot 回归（单元/集成测试层）**：
   - `node --test tests/*group*.test.mjs tests/*bot*.test.mjs tests/naumi-thread-bot-separation.test.mjs tests/naumi-unified-chat.test.mjs tests/naumi-runtime-gate.test.mjs`
   - 结果：**`268 pass, 0 fail, 0 skipped`**（exit code `0`，含 [naumi-group-manage.test.mjs](../../tests/naumi-group-manage.test.mjs) 全部新增用例：历史回复保留、再拉回复用、主 Bot/最少 2 人/忙碌守卫、SQL 回滚、CAS 冲突、幂等重试、HTTP 鉴权与状态码、Lead 工具权限与策略、前端 catalog/草稿/提及/通知状态机）。
3. **隔离真实 Harness + Chrome 端到端与视觉自审（隔离 E2E 层）**：
   - 覆盖 `1360×900` 与 `420×900` 窄屏：3 人群移出 `设计`（默认聚焦取消、`Escape` 取消回焦点、确认移出、人数降为 2 后禁移与提示、刷新持久化、历史回复保留）→ 侧栏 `⋯` 解散非当前群（不跳离当前群）→ 群成员抽屉解散当前群（平滑切回主 Bot、全部 3 个 Bot 完整保留）→ `420px` 窄屏抽屉与弹窗零水平溢出、零 `pageerror`（`GROUP_MANAGE_E2E_ALL_PASSED`，exit code `0`），并逐一打开实拍截图核验。
4. **证据层级边界与回滚路径**：
   - 已验证层级：**静态检查 + 打包闭包 + 单元/集成回归（268/268）+ 隔离真实浏览器交互与视觉自审 + Git `main` 合并与远端推送**。
   - **尚未打包发布桌面安装包**：本机运行中的桌面安装版需待构建发布新版本（或在开发态同步插件）后生效。
   - **回滚路径**：主线可直接 `git revert -m 1 <merge-sha>` 回滚代码；SQLite `user_version=1` 伴随表向后兼容旧版 reader，不破坏既有群数据。

## 未完成项与下一步
- 如需推送到桌面端用户使用，可基于合入后的固定 `main` 提交构建并发布下一个版本安装包。
