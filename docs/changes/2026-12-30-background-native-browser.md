# 后台 Bot / 非前台会话自动拉起独立隐藏内置浏览器

## 模块与职责
- **模块**：桌面端内置浏览器生命周期与工具桥接（[guests.cjs](file:///e:/Workspace/naumi-desktop/desktop/app/guests.cjs)、[tools.cjs](file:///e:/Workspace/naumi-desktop/desktop/app/tools.cjs)、[main.cjs](file:///e:/Workspace/naumi-desktop/desktop/app/main.cjs)、[preload.cjs](file:///e:/Workspace/naumi-desktop/desktop/app/preload.cjs)、[browser-native-client.js](file:///e:/Workspace/naumi-desktop/plugins/naumi-enterprise/assets/browser-native-client.js)、[SKILL.md](file:///e:/Workspace/naumi-desktop/plugins/naumi-enterprise/browser-skills/naumi-browser/SKILL.md)）。
- **根因**：旧版内置浏览器强依赖当前前台可见会话右侧栏 `<webview>`，前端 `browser-native-client.js` 在 `ctx.sidebarRight.mounted.getSnapshot() !== request.sessionId` 时直接丢弃 `open` 请求，导致后台异步 Bot 任务（如 `DR.SUNMOM` 后台打开京麦网页版）、非当前会话或右侧双侧对话调用 `navigate` 时等待 8 秒并报错 `NATIVE_BROWSER_OPEN_CURRENT_SESSION`。

## 本次实现与生命周期/安全归属
- **快速前台回执（<5ms）**：新增 `naumi:browser-tool-open-result` IPC 与 `Guests.requestForegroundOpen()`。前端收到 `open` 请求时：若 `sessionId` 正是当前挂载的前台会话，打开右侧栏 `<webview>` 并立即回执 `accepted: true`；若非当前会话，毫秒级回执 `accepted: false`，消除无谓的 8 秒空等。
- **后台独立隐藏 Chromium 承接**：当会话未在前台挂载时，`Guests.openBackground(sessionId, url)` 拉起隐藏独立 `BrowserWindow`（`show: false`、`skipTaskbar: true`、`focusable: false`、`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webviewTag: false`），**复用同一账号的 `sharedPartitionFor(account)` 持久 Cookie/登录态与已加载扩展**，并注入与前台完全一致的 URL 白名单、禁止访问本地主应用端口、弹窗拦截（同页跟随安全 HTTPS 链接）、中台/协作 SSO 同步，以及兼容京麦/淘宝重定向 `ERR_ABORTED (-3)`。
- **资源边界与前台晋升**：
  - 最多并行保留 `4` 个后台隐藏窗口（超限自动按 LRU 回收最久未用实例）；
  - 单个后台实例 10 分钟无操作自动销毁；
  - 当用户主动切入该会话并打开可见右侧栏 `<webview>`（`bind` `visible: true`）时，自动回收同一会话的旧隐藏实例（共享 partition 登录态零丢失）；
  - 主窗口销毁或退出登录 `Guests.reset()` 时销毁全部后台实例与待决回执，杜绝孤儿进程与内存泄漏。

## 基线 SHA、验证结果与证据层级
- **基线 SHA**：`956a71326f387865754c02ce79ea2293791dbb70`（`main` / `origin/main`），短命分支 `codex/background-native-browser`。
- **单元与集成测试（隔离测试层）**：
  - `node --test desktop/tests/browser-*.test.cjs`：**68/68 PASS**（新增后台 Bot 自动拉起隐藏 Chromium 共享账号 Cookie + `ERR_ABORTED (-3)` 重定向容错 + 安全守卫 + 前台晋升自动回收、LRU 上限回收 + `reset()` 清理、前台可见会话仍优先使用右侧 `native-webview` 三组专项测试）。
  - `node scripts/audit-enterprise-package.mjs`：`PASS`。
- **发布状态**：仅合入 `main` 并推送远端，尚未打包发布新版客户端安装包（需发 `v0.4.50` 后在员工端生效）。
