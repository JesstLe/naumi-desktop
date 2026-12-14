# 2026-12-14 客户端全中台适配、后台常驻与远程指令通道交接记录

## 模块与职责

- **企业中台在线设备与远程任务队列**（`E:\Workspace\naumi-middle-platform`）：
  - `V25__desktop_remote_task.sql`：新增 `ai_desktop_remote_task` 持久化远程任务表，支撑 `PENDING → DISPATCHED → RUNNING → COMPLETED/FAILED/CANCELLED` 完整状态机与单设备原子认领（`claimed_device_id`）。
  - `RealtimePushService.java` / `RealtimeWebSocketHandler.java`：扩展 `/ws/realtime` 支持 `clientType=desktop&deviceId=...&deviceName=...&clientVersion=...` 在线桌面设备注册、定向/全端 `DESKTOP_COMMAND` 实时推送及员工停用时的即时踢线。
  - `DesktopRemoteTaskService.java` / `DesktopOpenGatewayController.java`：新增 5 个受认证保护的端点：
    - `GET /api/open/desktop/devices`（查询本人在线客户端列表）
    - `POST /api/open/desktop/remote-tasks`（创建并实时下发远程指令）
    - `GET /api/open/desktop/remote-tasks`（拉取本人远程任务历史/待补拉队列）
    - `POST /api/open/desktop/remote-tasks/{taskId}/ack`（原子 CAS 认领，避免多端重复执行）
    - `POST /api/open/desktop/remote-tasks/{taskId}/report`（回传执行结果、会话 ID 与状态）
- **桌面端常驻后台运行时**（`desktop/app/background-runtime.cjs`、`desktop/app/main.cjs`、`desktop/app/preload.cjs`）：
  - 系统托盘（`Tray`）图标与动态菜单（打开工作台、当前账号、实时通道状态、关闭窗口时后台常驻开关、开机自启开关、彻底退出）。
  - 拦截主窗口 `close` 事件在后台常驻开启时最小化隐藏至托盘，保持 Electron 主进程、本地 DSH 引擎与中台实时长连接在线。
  - Windows 开机静默自启（`app.setLoginItemSettings` 携带 `--background`；测试模式 `NAUMI_TEST=1` 与未打包模式严禁触碰系统启动项）。
  - `powerMonitor` 休眠/锁屏唤醒防抖自愈：自动探测本地 DSH 后端存活，异常则重启，随后立即触发实时长连接重连。
- **桌面端实时长连接与原生远程执行**（`desktop/app/middle-platform-realtime.cjs`、`desktop/app/backend.cjs`、`plugins/naumi-enterprise/middle-platform.js`）：
  - `MiddlePlatformRealtimeClient` 维护 `wss://zt.naumi.top/ws/realtime` 双向长连接、25s PING/PONG 保活、2s–30s 指数退避重连、重连补拉 `PENDING` 队列、幂等去重、原子 `ack` 认领与 `report` 回执；遇 `1008`/`401`/`403` 立即停连不风暴重试。
  - `backend.cjs:executeRemoteTask` 使用 `desktop-instance.json` 本地密钥进行 HMAC-SHA256 签名，直调本地 DSH 路由 `POST /naumi/middle-platform/remote-execute`（无界面 `--background` 静默模式下同样可用）。
  - 插件 `plugins/naumi-enterprise/middle-platform.js` 复用原生 `naumiBotTasks.runtime`（及 `agentPresets.resolve()` / `agentDefaultModel.currentSelection()` 默认兜底），零并行 Agent 引擎；同步修复 `plugins/naumi-enterprise/model-request-trace.js` 在 `middle-platform-newapi` 动态令牌模式下对 `client.value.token` 的脱敏兼容。
- **企业中台设置面板升级**（`plugins/naumi-enterprise/assets/middle-platform-settings.js`）：
  - 完整展示在线客户端数、实时指令通道状态与重连按钮、关闭窗口后台常驻开关、开机静默自启开关、一键打开企业中台工作台、彻底退出按钮与最近 10 条远程指令回执；在中台 SSO 模式下展示准确的个人动态模型下发说明，同时完整保留 PAT 手动连接兼容能力。

## 公共接口、依赖方向、数据/状态/事务归属

- **依赖方向**：`Electron main.cjs` → `background-runtime.cjs` / `middle-platform-realtime.cjs` / `backend.cjs` → 本地 DSH 插件 `plugins/naumi-enterprise/middle-platform.js` → 原生 `naumiBotTasks.runtime` + `AccountModels`；渲染层仅通过 `preload.cjs` 的受控白名单 IPC（`naumiDesktop.background.*` 与 `naumiDesktop.middlePlatform.*`）访问状态与配置，绝不暴露原始 JWT、New API Key 或 `desktop-instance.json` 密钥。
- **数据与状态归属**：
  - 后台常驻配置：`desktop-background.json`（位于 `userData`，已加入 `prepare-runtime.mjs:scanRuntimeInventory` 打包禁区清单，绝不混入分发产物）。
  - 远程任务权威账本：64 中台 MySQL `ai_desktop_remote_task`；桌面端仅保留最近 20 条内存态视图用于 UI 实时展示。
  - 执行会话归属：本地 DSH 原生 Session（优先主 Bot `mp-remote-<botId>`，无主 Bot 时自动落盘 `mp-remote-default`），受 `assertAccountIdle` / `canInstallUpdate` / `performMaintenance` 准入锁保护，执行中不因登出或更新被强行打断。

## 本次实现与迁移状态

- **中台侧（已上线 64 生产）**：
  - 分支 `codex/desktop-remote-channel` 已合入 `E:\Workspace\naumi-middle-platform` `main`（提交 `52642fa`）并清理 worktree。
  - 已部署至 `64.64.231.48`（`https://zt.naumi.top`，JAR SHA256 `cd88ed5a66a0075360c61b1cbc46eb6825d70f3ad83f6471144fe74db56cb885`），Flyway `V25` 迁移成功，旧 JAR 与数据库备份保留于 `/opt/naumi-zt/backups/pre-desktop-remote-20261214/`。
- **桌面端（已合入本地 `main`，预览包待用户验收）**：
  - 已在隔离分支 `codex/middle-platform-resident` 完成实现与验证，产出无密钥常驻预览包 `E:\NaumiPreviews\middle-platform-resident-20261214\Naumi.exe`（SHA256 `5558e4c03689a11f2bd1eb40b98bd5fe640eef9db59be93c499f838e2485b9f1`）。
  - 未触碰用户本机运行中的 0.4.29 正式安装版，未推送 GitHub，未发布 `v0.4.30` 正式更新源。

## 验证命令、结果及证据层级

1. **中台生产 64 实时 WSS + HTTP 联调（线上生产环境证据）**：
   - 实时连入 `wss://zt.naumi.top/ws/realtime?clientType=desktop&deviceId=...`，验证 `CONNECTED`、PING/PONG、`/api/open/desktop/devices` 在线可见、`POST /api/open/desktop/remote-tasks` 实时推送 `DESKTOP_COMMAND`、双设备原子 CAS `ack`（`claimed=true` / 竞争设备 `claimed=false`）、`report` `COMPLETED` 持久化及断线摘除，9/9 断言全部通过。
2. **桌面端单测与回归测试（局部单元/集成证据）**：
   - `node --test desktop/tests/background-and-realtime.test.cjs desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/middle-platform-contract.test.cjs desktop/tests/middle-platform-release.test.cjs desktop/tests/middle-platform-text.test.cjs desktop/tests/middle-platform.test.cjs desktop/tests/identity.test.cjs desktop/tests/backend.test.cjs desktop/tests/enterprise47.test.cjs desktop/tests/update-gate.test.cjs desktop/tests/installer-maintenance.test.cjs desktop/tests/workspaces.test.cjs tests/bundled-model-control.test.mjs tests/account-models.test.mjs`
   - 结果：160/160 全部通过（含新增 `background-and-realtime.test.cjs` 7 项，覆盖托盘、常驻配置、自启隔离、唤醒防抖、实时长连接状态机、打包隐私扫描及 `ModelRequestTrace` 动态令牌脱敏）。
3. **无密钥常驻预览包打包与真机 `Naumi.exe` 端到端验证（真机打包 + 线上生产 64 端到端证据）**：
   - 构建：`npm --prefix desktop run build:middle-platform`（`46,978` 文件，`closure=PASS`，`forbiddenPaths=0`，无内置密钥文件）。
   - 真机 E2E：`node scripts/verify-middle-platform-models.mjs`（对接线上 `https://zt.naumi.top` + `wss://zt.naumi.top/ws/realtime` + `https://api.tdhcodex.com/v1`）：
     - 企业中台花名登录（`无涯`）+ DPAPI 加密持久化通过；
     - 动态协议 2 下发 16 个模型 + 设置页白名单无密钥泄露通过；
     - `MiddlePlatformSession` 自动绑定（`authType=sso`）通过；
     - 实时 WSS 自动上线并在 `/api/open/desktop/devices` 可见通过；
     - **真实远程指令全链路**：通过 `POST /api/open/desktop/remote-tasks` 下发任务 `drt_37153d8477754cf58c9c99e472d40bf0` → 桌面端 WSS 接收 → CAS `ack` → HMAC 本地执行 → 原生 DSH 调用动态 New API 模型回复 `OK-RESIDENT-E2E` → 回传 `COMPLETED` 并写入 64 MySQL 通过；
     - **`--background` 静默重启**：重启后主窗口保持隐藏（`windowVisible=false`），同时底层 DSH 后端与实时 WSS 通道均正常上线通过；
     - 干净登出并清除本地加密凭据通过。
4. **代码与包审计**：
   - `node scripts/audit-enterprise-package.mjs`、`git diff --check` 全部通过。

## 未完成项与下一步

- **待用户实测预览包**：请直接双击运行隔离预览包 `E:\NaumiPreviews\middle-platform-resident-20261214\Naumi.exe` 体验花名登录、点击右上角关闭进入系统托盘常驻、设置 → 企业中台查看在线状态与远程指令记录。
- **待确认后再推进的发布项**：
  1. 预览包确认满意后，升级版本号至 `v0.4.30`、构建正式 NSIS 安装包并推送 GitHub / 自动更新源。
  2. 在企业中台前端（Web 端 / 钉钉移动端 H5）新增“给我的电脑发任务”可视化入口，直接调用本次已上线的 `GET /api/open/desktop/devices` 与 `POST /api/open/desktop/remote-tasks` 即可遥控在线客户端干活。
