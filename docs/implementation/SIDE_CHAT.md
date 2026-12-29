# Naumi 左右双侧对话（Side Chat）实现与交接

## 模块与职责

实现用户要求的「左右双侧对话 / Side Chat」：点击任意会话时，除默认的单栏跳转（覆盖当前父会话）外，还可以选择 **「在右侧并列打开」**，让父会话留在左侧主区不动、目标会话以完整原生对话形态出现在右侧边栏，左右同时独立收发消息且互不串草稿、互不污染上下文。

核心覆盖场景：
1. **原生右侧并列对话容器**：复用 `@deepseek-ai/dsh-client-ui-conversation` 内置的嵌入式会话槽位 `conversation.content (variant: "embedded")` + `SessionProvider` + `@deepseek-ai/dsh-client-ui-sidebar-right` 的 `sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` 与 `ctx.resources`（协议 `dsh-resource://sidechat/session/<sessionId>`），天然继承完整的流式输出、Markdown、工具卡、权限审批、原生输入框、草稿、附件、模型选择、下一次对话预测与独立停止（`Esc Esc` 仅停焦点所在会话）。
2. **全入口「并列打开」**：
   - 左侧「线程」列表：原生悬浮快捷按钮（`sidebar.workspaces.session.row.action`）、原生右键/`...` 菜单项（`ctx.contextMenus` target=`session`）、以及 `Alt + 点击`。
   - 左侧「Bot」列表：每个 Bot 行增加悬浮并列图标、右键/`⋯` 菜单「在右侧并列打开」及 `Alt + 点击`。
   - 父会话内子任务与历史会话：Bot 任务卡（`bot-task-ui.js`）、Bot 任务总览（`bot-overview.js`，同时为总览页注册 `registerPanelSession`）、群聊任务抽屉与气泡（`bot-groups.js`）均新增「并列」入口及 `Alt + 点击`。
   - 主对话顶部 Header：紧邻「浏览器」新增「侧聊」菜单按钮，支持「基于左侧上下文开旁聊（`ctx.sessions.fork`）」「新建空白并列对话（`ctx.sessions.create`）」以及搜索切换任意 Bot 或线程。
3. **并列协作控制条与冲突保护**：
   - 右侧对话顶部提供切换器、**跨会话钉住（Pin）**（切换左侧主会话时自动保留右侧对话）、**左右互换（Swap）**、**切到左侧主区（Promote）** 与 **浮窗 / 停靠切换（Float / Dock）**。
   - 禁止左右两侧同时挂载同一个 `sessionId` 的双编辑器：点击已打开在主区的会话会弹出顶部非遮挡轻提示，若主副视图撞车则展示无冲突占位卡（支持切换其他会话、开旁聊或关闭），确保草稿与输入焦点永不冲突。

## 公共接口、依赖方向、数据/状态/事务归属

- `plugins/naumi-enterprise/assets/side-chat-model.js`：纯模型与协调层，导出 `SIDE_CHAT_ID`、`SIDE_CHAT_KIND`、`sideChatAddress`、`parseSideChatAddress`、`canOpenInSideChat`、`resolveSideChatLabel`、`activeSideChatTab`、`openSideChatSessionIds`、`buildSideChatPickerItems`、`createSideChatStore`、`sideChatStore`、`openSessionInSideChat`、`openSideChatResourceWhenReady`、`swapSideChatWithMain`、`promoteSideChatToMain`。仅持有薄 UI 状态（`pinnedSessionId`、`forks` 徽标、`pendingOpen` 互换队列与自动消退提示，持久化于单窗口 `sessionStorage['naumi.sideChat.v1']`）；会话内容、草稿、执行与停止真源仍 100% 归属原生 `ctx.sessions` 与 `ui-conversation`，右侧栏几何与标签布局真源仍 100% 归属 `ctx.sidebarRight` 与 `@naumi/dsh-ui-layout`。
- `plugins/naumi-enterprise/assets/side-chat.js` & `side-chat.css`：注册 `sidechat` 资源提供者、右侧标签页体与活标题、`naumi.sidechat.conversation` 嵌入式槽位、原生线程行悬浮按钮与右键菜单、Header「侧聊」菜单及跨会话 Pin/Swap 同步器。
- `plugins/naumi-enterprise/host.js` & `client.js`：显式静态服务 `side-chat-model.js`、`side-chat.js`、`side-chat.css` 并在页面 `<head>` 引入样式表；在 `installNaumiContextUI` 中加载 `installSideChatUI(ctx, React, createPortal)`。
- `plugins/naumi-enterprise/assets/bot-sidebar.js`、`bot-task-ui.js`、`bot-overview.js`、`bot-groups.js`：最小增量接入 `openSessionInSideChat`，不改任何既有跳转、拖拽排序、分组、群聊执行或消息提交逻辑。

## 本次实现与迁移状态

- **基线提交**：`4ff7f790f83b0d1d762ed0ac8b1e8d3c14ab1d7e`（`origin/main`）
- **任务分支 / 工作目录**：`codex/side-chat`（独立 worktree `E:/Workspace/naumi-side-chat`）
- **明确不改的内容**：未修改任何上游 `@deepseek-ai/*` 源码、`team-panel.js`（保持 `tests/thread-team-visibility.test.mjs` 精确契约）、`bot-sidebar.js` 的拖拽排序/建群核心块（保持 `tests/bot-folder-motion.test.mjs` 精确契约）、后端 SQLite/持久化协议、共享工作区未提交文件或运行中的 `Naumi.exe`（端口 3080）。
- **迁移状态**：纯前端原生槽位增量，无历史数据迁移，回滚仅需撤销本次提交。

## 验证命令、结果及证据层级

1. **单元、契约与相关回归测试（117/117 通过，退出码 0）**：
   - 命令：`node --test tests/naumi-side-chat.test.mjs tests/bot-drag-groups.test.mjs tests/bot-folder-motion.test.mjs tests/naumi-bot-sections.test.mjs tests/naumi-bot-main-chat.test.mjs tests/naumi-bot-overview.test.mjs tests/naumi-bot-groups.test.mjs tests/naumi-bots.test.mjs tests/naumi-thread-bot-separation.test.mjs tests/thread-team-visibility.test.mjs tests/naumi-async-bot.test.mjs tests/naumi-next-reply.test.mjs tests/naumi-memory.test.mjs tests/ego-browser.test.mjs`
   - 覆盖 URI 规范化与非法地址拦截、同会话防冲突保护、Bot/线程分组搜索过滤、跨会话钉住与互换队列、`openSessionInSideChat` / `swapSideChatWithMain` / `promoteSideChatToMain`、原生槽位复用不变量与 `auditPackage('plugins/naumi-enterprise')` 打包闭包校验。
2. **真实隔离 Harness + Playwright Chromium 全链路端到端验证与视觉自审（17/17 通过，0 页面异常，退出码 0）**：
   - 使用隔离 `DSH_HOME`、随机本地端口与确定性环回 SSE 夹具启动完整 Naumi Harness，并在真实浏览器里实测：
     - 线程悬浮按钮并列打开（父会话不被覆盖、右侧渲染真实历史）
     - 左右双原生编辑器草稿完全隔离、右侧独立发送并实时流式回复（左侧草稿与历史不受影响）
     - Header「侧聊」菜单切换右侧为 Bot（普通线程 + Bot 同屏并列）
     - 跨会话钉住（Pin）后切换左侧线程，右侧自动保持打开
     - 左右互换（Swap）后主副视图精确对调
     - Bot 侧栏悬浮按钮实现双 Bot 同屏并列
     - 右侧切换器「基于左侧上下文开旁聊（Fork）」携带父上下文且展示「旁聊」徽标
     - 浮窗 / 停靠切换与「切到左侧主区（Promote）」
   - 视觉审查全部 7 张实机截图并完成 3 项体验打磨（Toast 改顶部居中避免遮挡右侧发送键、Header 菜单左对齐按钮不越界左侧栏、钉住徽标改用统一矢量图标）。
   - **证据层级说明**：以上均已完成源码测试、打包闭包校验与隔离真实 Harness 浏览器端到端验收；尚未构建新桌面安装包或重启用户当前运行中的 `Naumi.exe`（端口 3080）。

## 未完成项与下一步

- **桌面端生效前提**：本次改动位于 `plugins/naumi-enterprise/` 前端资产与注册入口，待重新启动/热加载或按桌面发布流程打包加载新版本后，已安装客户端即可生效。
