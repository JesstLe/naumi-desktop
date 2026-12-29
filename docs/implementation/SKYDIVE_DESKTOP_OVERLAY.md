# Naumi Skydive — 原生 CUA 安全接管控制面与桌面悬浮指挥框

## 模块与职责

复用 Naumi 已内置且通过 Authenticode 签名的原生 Rust Windows CUA 驱动（`cua-driver.exe` v0.54.0 + `naumi_cua` 工具，不引入第二个未签名输入驱动、不破坏 `DesktopLease` 全局输入锁），吸收 **Freefall**（三档接管模式 + 屏幕高亮引导）、**DeskDive**（物理鼠标移动自动急停 + 毫秒级快捷键急停）与 **Opensky**（Electron 悬浮命令条）的核心优势，落地完整的「类 Skydive」实时桌面控屏体验：

1. **后端 Skydive 安全接管控制面（`plugins/naumi-enterprise/skydive.js` + `cua-runtime.js` 最小守卫钩子）**
   - 4 档控制模式（默认安全启动在 `drive`，绝不默认开启 Bypass）：
     - `bypass`（Bypass 全放行模式）：跳过全部步骤确认与高危快捷键拦截，并在通过悬浮框下发指令时调用原生公开接口 `permissionPresets.apply(session, 'danger-full-access', ...)` 同步将目标会话切为免审批权限；**仍完整保留 `Ctrl+Shift+Esc` 急停、手动点击「急停」及物理鼠标抢占自动暂停**；
     - `drive`（接管执行）：正常执行键鼠动作，同时对 `Alt+F4` / `Ctrl+W` / `Ctrl+Q` / `Win+L` / `Delete` 等高危操作自动拦截弹窗确认；
     - `confirm`（逐步确认 / Dry-run 预演）：每次物理点击/输入前暂停并输出目标坐标，等待用户在悬浮框点「放行一次」或「拒绝」；
     - `guide`（屏幕引导模式）：完全拦截物理键鼠写入，仅返回屏幕高亮坐标与指引状态，绝不抢占用户鼠标。
   - **急停与恢复**：`POST /naumi/skydive/pause`（支持 `user` / `hotkey` / `physical_input`）立即中止在途 CUA 动作、拒绝待确认项、取消当前运行中的关联会话轮次并锁定后续写入，直到显式调用 `/naumi/skydive/resume`。
   - **快速下发**：`POST /naumi/skydive/dispatch` 直接通过原生 Harness `agent.followup` / `botTasks.runtime.deliver` 把悬浮框指令投递给当前会话或指定 Bot（复用原生会话与模型路由，不另建推理链路）。
2. **Electron 系统级悬浮指挥框与 Windows 屏幕穿透高亮层（`desktop/app/skydive-overlay.cjs` 等）**
   - **系统级置顶悬浮条**（`skydive-bar.html` + `skydive-bar-preload.cjs`）：无边框毛玻璃可拖动置顶窗口（`alwaysOnTop: 'screen-saver'`、`skipTaskbar: true`、`contextIsolation: true`、`sandbox: true`），支持全局快捷键 `Alt+Space` 在任意 Windows 软件上随时唤起、托盘菜单唤起，以及 `Ctrl+Shift+Esc` 全局急停。
   - **Windows 屏幕穿透高亮层**（`skydive-marker.html` + `skydive-marker-preload.cjs`）：全屏透明 `setIgnoreMouseEvents(true)`（严禁传 `{ forward: true }`，避免触发 Electron Windows 鼠标转发循环导致底层窗口箭头↔小手高频闪烁）无焦点窗口，在引导/确认/执行瞬间直接在真实屏幕坐标 `(x, y)` 渲染脉冲光圈与中文标签（高亮过期或取消后自动隐藏并暂停脉冲动画，补齐 Freefall Windows 端缺失的屏幕绘制反馈）。
   - **物理鼠标抢占自动暂停**（`detectPhysicalMouseTakeover`）：仅在 CUA 执行期间轻量采样光标，检测到人工拉动鼠标远离 CUA 目标点后立即触发 `physical_input` 急停让权。
3. **Web / 应用内悬浮指挥框与入口（`plugins/naumi-enterprise/assets/skydive*`）**
   - 顶部会话操作栏新增「悬浮框」按钮（Electron 下唤起系统置顶悬浮条，浏览器/Harness 下展开可拖拽应用内悬浮框，Shift+点击可切换），同时注册 `Ctrl+K` 快捷动作「唤起 Skydive 桌面悬浮指挥框」。

## 负责人、文件范围与明确不改内容

- **新增文件**：
  - `plugins/naumi-enterprise/skydive.js`
  - `plugins/naumi-enterprise/assets/skydive-model.js`
  - `plugins/naumi-enterprise/assets/skydive.js`
  - `plugins/naumi-enterprise/assets/skydive.css`
  - `desktop/app/skydive-overlay.cjs`
  - `desktop/app/skydive-bar.html`
  - `desktop/app/skydive-bar-preload.cjs`
  - `desktop/app/skydive-marker.html`
  - `desktop/app/skydive-marker-preload.cjs`
  - `tests/naumi-skydive.test.mjs`
  - `docs/implementation/SKYDIVE_DESKTOP_OVERLAY.md`
- **修改文件**：
  - `plugins/naumi-enterprise/cua-runtime.js`（新增可选 `guard` 守卫钩子与 `emergencyAbort`，默认 `null` 不影响原有行为）
  - `plugins/naumi-enterprise/cua.js`（导出 `getLatestCuaRuntime` 并 `provide('naumiCuaRuntime')`，保持 `installCua(ctx)` 与 `GET /naumi/desktop` 契约不变）
  - `plugins/naumi-enterprise/host.js`、`client.js`、`package.json`
  - `desktop/app/main.cjs`、`desktop/app/preload.cjs`、`desktop/app/background-runtime.cjs`
- **明确不改**：`cua-driver.exe` 固定哈希与 `desktop-runtime.js`、主仓已有未提交文件、运行中的 3080 端口 `Naumi.exe`。

## 基线与同步记录

- 基线 SHA（`origin/main`）：`ce525dffbdd6c0e53117e368cfffdd48964920c3`
- 任务分支与 worktree：`codex/naumi-skydive-overlay` @ `E:/Workspace/naumi-skydive`
- 合入方式：普通 `--no-ff` merge 合入 `main`、主线全量回归并推送 `origin/main` 后清理本任务分支与 worktree。

## 验证命令、结果与证据层级

1. **单元、CUA 守卫、Electron 策略与跨模块回归（主线 74/74 通过，exit 0）**：
   - `node --test tests/naumi-skydive.test.mjs tests/cua.test.mjs tests/cua-image-admission.test.mjs desktop/tests/policy.test.cjs desktop/tests/background-and-realtime.test.cjs desktop/tests/cua-retirement.test.cjs tests/naumi-t3-slice1.test.mjs tests/naumi-t3-slice2.test.mjs tests/naumi-t3-slice3.test.mjs`
   - 覆盖 `guide` 模式零物理点击、`confirm` 与 `Alt+F4` 高危快捷键门禁、急停取消会话并拦截后续写入、HTTP 鉴权与真实活会话投递、物理鼠标抢占检测、`skydive-overlay.cjs` 伪造 sender 拦截与快捷键注销、原有 `cua.test.mjs` 签名与锁契约、`policy.test.cjs` 及 `auditPackage` 闭包校验。
2. **隔离真实 Harness + Playwright 端到端与视觉自审（7/7 通过，0 page errors）**：
   - 验证顶部「悬浮框」触发、三档模式切换、指令真实下发并在会话中收到回复、一键急停/步骤日志/恢复、`Ctrl+K` 入口以及 Electron `skydive-bar.html` 高危拦截预览渲染。
   - 视觉自审发现并修复 3 处细节：将入口从较窄的左栏底部移至顶部宽敞操作栏避免左侧按钮挤压换行、所有 POST 控制接口补齐 `targets` 避免模式切换后下拉框消失、精简输入框占位文案避免截断。
3. **未涵盖层级**：本次未重打包 Electron Windows 安装包，也未重启您当前 3080 端口运行中的 `Naumi.exe`；系统级全局热键 `Alt+Space` / `Ctrl+Shift+Esc` 与穿透高亮层需在打包/启动 Electron 桌面进程后真机体验。
