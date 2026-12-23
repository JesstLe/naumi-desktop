# 新增删除 Bot 功能（2026-12-23）

## 模块与职责
- **负责人**：本任务唯一执行方。
- **文件范围**：
  - `plugins/naumi-enterprise/bots.js`
  - `plugins/naumi-enterprise/employee-runtime-policy.js`
  - `plugins/naumi-enterprise/assets/bot-sidebar-model.js`
  - `plugins/naumi-enterprise/assets/bot-sidebar.js`
  - `plugins/naumi-enterprise/assets/primary-bot.js`
  - `plugins/naumi-enterprise/assets/employee-experience.css`
  - `tests/naumi-bot-management.test.mjs`
  - `tests/naumi-bot-runtime.test.mjs`
  - `docs/changes/2026-12-23-bot-delete.md`
- **明确不改的内容**：不动主 Bot 创建/选择协议、群聊存储/服务（`bot-group-store.js`、`bot-group-service.js`、`bot-groups.js`、`assets/bot-chat-model.js` 保持原样以维持既有契约）、原生 composer/模型/权限位置、既有 `EXPERIENCE_ACTIONS` 6 项列表、不删除磁盘上的用户文件或共享项目工作区、不动共享 checkout 既有未提交状态。
- **基线与分支**：
  - 基线 SHA：`0996f67c2dc2cac38d0a329484037bee43e0e7b6`（本地 `main` 与 `origin/main` 一致）。
  - 任务分支：`codex/bot-delete`，隔离 worktree：`E:/Workspace/naumi-bot-delete`。
  - 功能迭代计数：1 个完整 Bot 删除切片。

## 公共接口、依赖方向、数据/状态/事务归属
- **权威目录**：`BotDirectory`（`${DSH_HOME}/naumi/bots.json`）继续是 Bot 身份目录的唯一真源，新增原子 CAS 删除方法 `deleteBot(botId, expectedRevision)`：同步移除 `bots` 条目及对应的 `creations[]` 回执，保持 `documentSchema` 完整性并释放名称供后续复用。
- **生命周期协调**：`PrimaryBotService.deleteBot(botId, expectedRevision)` 复用 `directory.lifecycleLocks` 与任务账本 `store.tail` 排空，删除前校验非主 Bot（`BOT_PRIMARY_REQUIRED`）、CAS 版本（`BOT_CONFLICT`）、无在途 Bot 任务/群聊回复/运行中会话（`BOT_BUSY`）；删除后通过原生 `workspaceRegistry.archiveSession()` 隐藏该 Bot 内部会话（含历史任务会话），且仅在确认工作区路径严格为 `naumi/workspaces/<botId>` 且无非归属会话时注销托管工作区注册，**绝不删除磁盘文件，也绝不注销用户的共享项目目录**。
- **HTTP 与工具接口**：
  - `POST /naumi/bots` 新增 `{ action: 'delete', botId, expectedRevision }`（复用 owner 鉴权、`x-naumi-bots: 1`、同源校验与 409/404/400 状态映射）。
  - 新增 `bot_delete` 工具（仅账号主 Bot 的 Lead 可调用，归入 `SCOPE_CHANGE_TOOLS`，禁止删除主 Bot 或运行中 Bot）。
- **前端复用**：复用现有侧栏 `⋯` 菜单（`.nx-bot-menu`）、浅色弹窗体系（`.nx-backdrop` / `.nx-dialog` / `.nx-danger`）、共享 `botCatalog()` 与 `createBotAvatar()`；不新增独立管理页，不重复实现输入器或会话引擎。

## 本次实现与迁移状态
- **侧栏入口与视觉定位**：
  - 非主 Bot（含在岗与已归档）的 `⋯` 菜单底部新增分隔的危险项 **`删除 Bot`**；主 Bot 菜单不显示该项。
  - 修复菜单在靠近视口底部打开时的动态视口防裁切（`useLayoutEffect` 实测菜单高度夹紧 `top` + `max-height: calc(100dvh - 16px)`），避免底部菜单项被裁切。
- **删除确认弹窗与交互细节**：
  - 展示目标 Bot 头像、名称、类型/状态与一句影响说明（“删除后将从 Bot 列表中移除，其内部会话会自动归档隐藏，本地工作区文件会保留。”）。
  - 默认聚焦安全的 `取消` 按钮，支持 `Escape` 取消、`Tab` 焦点循环、取消时焦点回归触发按钮、提交中禁用关闭与防重复点击（`删除中…`）、冲突/在途错误原位提示。
  - 删除成功后清理置顶/排序/多选状态、刷新会话与工作区列表、展示自动消失的 `已删除 <名称>` 提示；若当前正停留在被删 Bot 的聊天或任务页，自动切回主 Bot 接待会话（或工作台）。
- **迁移状态**：无目录 schema 版本变化，完全向后兼容旧 `bots.json`。

## 验证命令、结果及证据层级
1. **全量 Bot 与前端契约单测 + 企业包闭包审计（单元/集成）**：
   - `node --test tests/*bot*.test.mjs tests/naumi-employee-experience.test.mjs tests/naumi-daily-work.test.mjs tests/naumi-context-ui.test.mjs tests/delivery-ui-polish.test.mjs && node scripts/audit-enterprise-package.mjs`
   - 结果：`223/223 PASS`（exit code `0`），`PACKAGE_CLOSURE {"files":598,"status":"PASS"}`。
   - 覆盖：非主 Bot（在岗/已归档）删除、名称释放与重启重载校验、托管工作区注销且磁盘文件保留、共享项目目录不误删、主 Bot/过期 CAS/不存在/在途任务/运行中会话/活跃群聊回复拦截、派单并发竞态、`bot_delete` 工具权限、HTTP `/naumi/bots` 鉴权与状态码、前端目录模型与文案映射。
2. **隔离真实 Harness + Chromium 端到端交互与视觉自审（隔离 E2E）**：
   - 启动隔离 Harness 与原生 React 壳，在 Chromium（`1360×900` 与窄屏 `360×900`）中实际操作：主 Bot 菜单不显示删除 → 切入普通 Bot 聊天 → 打开 `⋯` 菜单核对视口内无裁切 → 打开确认弹窗核对默认聚焦 `取消` → 按 `Escape` 取消无误删 → 再次确认删除 → 校验目录移除、磁盘文件保留、`已删除` 提示显示、自动切回主 Bot 且切到线程模式无会话/工作区泄露、0 `pageerror`（`12/12 PASS`）。
   - 打开实际截图复核菜单与弹窗视觉细节，首轮自审发现靠近底部时 `删除 Bot` 被视口裁切，已修复并复验通过。
3. **证据层级**：源码、单元/集成与隔离真实浏览器交互均已通过并合入 `main`；**尚未打包发布新版桌面安装包**（员工端需发布新版如 `v0.4.42` 后生效）。

## 未完成项与下一步
- 本任务完成源码实现、验证、主线合入与分支清理；如需推给员工端生效，可从固定 `main` 提交继续构建并发布新版（如 `v0.4.42`）。
