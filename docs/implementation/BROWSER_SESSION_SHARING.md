# Naumi 内置浏览器登录态全账号互通 & 外部 Chrome/Edge 双向同步实现与交接

## 模块与职责

实现用户要求的「内置浏览器登录态固定全账号互通 + 与外部 Chrome/Edge 浏览器互通」：

1. **Naumi 内部固定全互通（零开关）**：同一 Naumi 账号下的全部 Bot、普通线程和内置浏览器标签页共用同一个持久化 Electron 浏览器分区（`persist:naumi-browser-<sha256([account,'shared'])>`），任意会话登录一次即可全局复用；不同 Naumi 账号之间仍保持严格隔离。
2. **存量登录态无损迁移**：升级后首次打开任意原有工作区/Bot 的内置浏览器时，若磁盘存在旧工作区分区（`Partitions/naumi-browser-<hash>`），自动一次性将尚未存在的非过期 Cookie 复制到共享分区（不覆盖共享分区中更新的登录态，不删除旧分区，不对不存在旧目录的新工作区创建空目录）。
3. **外部 Chrome/Edge 双向站点登录态同步**：受 Windows Chrome/Edge 的 App-Bound Encryption 保护机制约束，不触碰外部浏览器磁盘加密库；通过 Naumi 既有官方扩展「Naumi 浏览器连接」（`manifest v1.1.0`，保持原有最小权限 `["debugger","activeTab","storage","alarms"]`，无需 `cookies` 权限）实现：
   - **连接即自动同步**：扩展连接当前已登录标签页后，通过标准 CDP `Network.getCookies` 读取**仅当前站点**的 Cookie，经 `127.0.0.1` Bearer Token 环回通道写入 Naumi 账号共享内置浏览器分区，并温和刷新已打开的同站内置标签页；
   - **双向按需同步**：扩展弹窗与 Naumi「浏览器管理」窗口均支持一键 **「同步到内置」** 与 **「推送到外部」**（通过 CDP `Network.setCookie` 写入并刷新外部标签页）；
   - **安全隔离边界**：所有同步接口均为用户显式操作通道，严禁向 LLM/Agent 工具 `naumi_browser` 暴露（`perform()` 显式拒绝 `sync_cookies_export`/`sync_cookies_import`），Cookie 明文绝不返回给模型或渲染层，且强制校验 Cookie 域名归属当前页面主机/合法父域、拦截公共后缀、强制 `__Host-`/`__Secure-`/`SameSite=None+Secure` 约束并拦截应用自身主机。

## 公共接口、依赖方向、数据/状态/事务归属

- `desktop/app/policy.cjs`：保留 `partitionFor(account, workspace)` 契约不变，新增 `SHARED_BROWSER_SCOPE`、`sharedPartitionFor(account)`、`cookieDomainMatchesHost`、`normalizeSyncCookie`、`electronCookieToCdp`。
- `desktop/app/guests.cjs`：`Guests.acquire(owner, workspace)` 统一路由至 `sharedPartition()` 并返回可选 `legacyPartition`；新增 `prepareLegacyMigration(legacyPartition)`、`importSiteCookies(url, cookies)`、`exportSiteCookies(url)`；`reset()` 同时清理迁移缓存并继续按账号清理协作/中台 SSO 状态。
- `desktop/app/browser-external.cjs`：`ExternalBrowserHub` 新增 `allEntries()`、环回端点 `POST /sync-cookies` 与 `POST /pull-cookies`、主机侧专用 `syncFromExternalTab(tabId)` 与 `syncToExternalTab(tabId)`，并在 `dispatchToTab` 中阻止外部 `perform()` 调用同步动作。
- `desktop/app/browser-connect.cjs`：`BrowserConnections` 绑定 `onSyncCookies`/`onPullCookies` 到 `native.guests`，新增 `syncFromExternal`/`syncToExternal`，在 `status()` 中返回 `sharedBuiltinLogin: true` 与 `allExternalTabs`。
- `desktop/app/browser-extension/`（`manifest.json`、`worker.js`、`popup.html`、`popup.js`）：升级至 `1.1.0`，增加连接时自动同步、弹窗双向同步按钮及 `sync_cookies_export`/`sync_cookies_import` 处理器。
- `desktop/app/main.cjs` & `desktop/app/browser-manager.{html,js,css}`：`new Guests(...)` 传入 `userData`，`naumi:browser-acquire` 调用 `prepareLegacyMigration`，`naumi:browser-control` 增加 `sync-from-external`/`sync-to-external`，管理页顶部展示「已自动全局互通」状态卡并为每个外部标签页提供双向同步按钮。

## 本次实现与迁移状态

- **基线提交**：`cdc2480dfaea3c55cf3dff4963ace0af063bbe17`（`origin/main`）
- **任务分支 / 工作目录**：`codex/browser-session-sharing`（独立 worktree `E:/Workspace/naumi-browser-session-sync`）
- **明确不改的内容**：未修改 `plugins/naumi-sidebar-browser/client.js`、`desktop/app/preload.cjs`、`plugins/naumi-enterprise/browser.js` 工具白名单、或共享工作区未提交文件；未触碰运行中的 `Naumi.exe`（端口 3080）。
- **迁移状态**：旧工作区分区 Cookie 在首次打开对应工作区/Bot 内置浏览器时无损迁入账号共享分区；已安装旧版「Naumi 浏览器连接」外部扩展的用户，需在浏览器管理中打开新版扩展文件夹并在 Chrome/Edge 扩展页点击刷新（扩展目录按内容哈希版本化导出，不覆盖用户修改过的旧目录）。

## 验证命令、结果及证据层级

1. **桌面浏览器、策略、扩展与协作 SSO 回归测试**：
   - 命令：`node --test desktop/tests/browser-session-sharing.test.cjs desktop/tests/browser-connect.test.cjs desktop/tests/policy.test.cjs desktop/tests/collaboration-sso.test.cjs desktop/tests/browser-extensions.test.cjs desktop/tests/browser-extension-api.test.cjs desktop/tests/browser-extension-network.test.cjs tests/ego-browser.test.mjs`
   - 结果：91/91 通过（退出码 0），覆盖账号级共享分区、跨账号隔离、存量分区无损迁移、域名/前缀/SameSite/应用主机安全拦截、同站打开标签页刷新、`ExternalBrowserHub` 双向环回同步、以及模型调用禁止同步动作拦截。
2. **界面渲染视觉核验（Playwright Chromium 本地隔离预览）**：
   - 渲染并点击验证了 `desktop/app/browser-manager.html` 与 `desktop/app/browser-extension/popup.html`，已视觉检查两张截图。
   - **证据层级说明**：以上均在单元/环回集成测试与隔离 HTML 预览层完成，尚未构建正式桌面 EXE 安装包，也未在真实运行的 Electron 桌面窗口与外部 Chrome 实例之间执行真机联调（需重启或重新打包桌面端加载 `desktop/app/` 新代码后生效）。

## 未完成项与下一步

- **桌面端生效前提**：本次改动位于 `desktop/app/`，需按桌面发布流程重新打包或重启开发态 Electron 桌面端，并在 Chrome/Edge 扩展页重新加载新版「Naumi 浏览器连接 v1.1.0」扩展目录后即可使用外部双向同步。
