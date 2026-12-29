# 修复页面高频箭头↔小手光标闪烁与头像冗余 DOM 刷新

## 模块与职责

- `desktop/app/skydive-overlay.cjs`、`desktop/app/skydive-marker.html`：Electron 系统级 Skydive 屏幕穿透高亮层（`Naumi Skydive Marker`），负责在真实屏幕坐标 `(x, y)` 渲染纯视觉、无焦点、完全点击穿透的高亮环与标签。
- `plugins/naumi-enterprise/assets/bot-avatar-runtime.js`、`plugins/naumi-enterprise/assets/bot-avatar.css`：Bot 动态形象适配层（包装上游字节锁定引擎 `grok-ball.js`），负责角色装饰、瞳孔及 `data-emotion` 属性同步。

## 公共接口、依赖方向、数据/状态/事务归属

- 保持 `createSkydiveOverlay(...)`、`detectPhysicalMouseTakeover(...)`、`naumi:skydive-marker-update` IPC 协议、`createNaumiBot(...)` 及上游 `grok-ball.js`（SHA-256 `d03f37f261da2e22e55e9b0fa40dcdab62f0a6c6dd419632a088a7c4c9bb79fa` 字节不变）全部公共契约不变。
- `skydive-overlay.cjs` 独占 `markerWin` 窗口与 `markerHideTimer` 生命周期；`skydive-marker.html` 仅做纯视觉呈现，不承接任何鼠标事件。
- 基线 SHA（`origin/main`）：`9d681152411cfe971d366b28d112edaa50a36db7`；任务分支与隔离 worktree：`codex/fix-cursor-flicker` @ `E:\Workspace\naumi-fix-cursor-flicker`。
- 明确不改：`plugins/naumi-enterprise/assets/grok-ball.js`、主仓已有未提交改动与未跟踪产物、用户当前运行中的 `C:\Program Files\Naumi\Naumi.exe` 及 3080 端口后端进程。

## 本次实现与迁移状态

### 根因定位

1. **主根因（v0.4.46 新增 `skydive-overlay.cjs` 鼠标转发冲突 + 隐藏泄漏）**：
   - 在用户运行中的 `v0.4.46` `Naumi.exe`（PID `35060`）实测确认存在 `Naumi Skydive Marker`（1920×1032、`EX=0x8280028`）全屏透明置顶窗口。
   - `ensureMarkerWindow()` 调用了 `markerWin.setIgnoreMouseEvents(true, { forward: true })`。在 Electron v44.11.3 Windows 上，`{ forward: true }` 会挂载 Windows `WH_MOUSE_LL` / ~60Hz `WM_MOUSEMOVE` 转发循环（隔离 Electron 实测静止状态下 600ms 内触发 41 次 `mousemove` ≈ 68Hz），不断向透明空画布派发鼠标事件并请求默认箭头光标，与底层 Naumi 页面按钮/链接的小手光标（`cursor: pointer`）反复抢占，形成高频「箭头↔小手」闪烁。
   - 同时 `updateMarker()` 未按 `highlight.expiresAt` 设定本地自动隐藏定时器，且 `startPolling()` 仅检查 `barVisible || lastState?.busy || lastState?.pendingConfirm`，未检查 `markerWin.isVisible()` / `lastState?.highlight`。当 `guide` 模式或任务结束且悬浮条隐藏后，轮询停止，`markerWin` 长期保持可见叠加在全屏上方，导致高频闪烁持续存在。
2. **伴随高频刷新开销（`bot-avatar-runtime.js` 每帧重复写属性）**：
   - 99/100Hz 显示器下，实测活跃会话 8.8s 内产生 31,127 次 DOM 属性变更、`RecalcStyleCount = 897`、`LayoutCount = 890`。原因之一是 `bot-avatar-runtime.js` 在每个 rAF 帧无条件重复写入未变化的 `svg.dataset.emotion`、`badge.style.display`、`accent` opacity、`decor` opacity/transform 与瞳孔 `style.display`。

### 修复内容

1. `desktop/app/skydive-overlay.cjs`：
   - 将 `markerWin.setIgnoreMouseEvents(true, { forward: true })` 改为纯穿透 `markerWin.setIgnoreMouseEvents(true)`，彻底消除 Electron Windows 鼠标转发循环与光标抢占。
   - 为 `updateMarker(highlight)` 增加基于 `highlight.expiresAt` 的 `markerHideTimer`（已过期直接隐藏，到期自动清空并隐藏；`closed` 与 `destroy()` 清理定时器）。
   - `startPolling()` 增加 `markerVisible || lastState?.highlight` 判定，避免悬浮条关闭后漏隐高亮层。
2. `desktop/app/skydive-marker.html`：
   - 将 `.ring` 脉冲动画限制在 `#marker[data-active="true"] .ring`，隐藏/清空时移除 `data-active`，避免不可见窗口空跑无限动画。
3. `plugins/naumi-enterprise/assets/bot-avatar-runtime.js` & `bot-avatar.css`：
   - 缓存 `lastEmotion`、`lastFront`、`lastDecorTransform`、`lastAccentOpacity` 与瞳孔 `transform/display`，仅在值实际变化时写 DOM，移除冗余的 `badge.style.display = ''`。
   - 为 `.naumi-bot-avatar.naumi-character` 增加 `contain: layout style`（不启用 `paint` 以保留 `overflow: visible` 彩带/粒子）。
4. 补齐回归单测（`tests/naumi-skydive.test.mjs`、`tests/naumi-bot-appearance.test.mjs`）并同步更新 `docs/implementation/SKYDIVE_DESKTOP_OVERLAY.md`。

## 验证命令、结果及证据层级

1. **单元与集成回归（worktree 隔离通过，exit 0）**：
   - `node --test tests/naumi-skydive.test.mjs tests/naumi-bot-appearance.test.mjs tests/naumi-async-bot.test.mjs tests/naumi-bot-sections.test.mjs`：29/29 通过（覆盖 `setIgnoreMouseEvents(true)` 严禁 `{ forward: true }`、高亮过期且悬浮条隐藏时自动隐藏、过期高亮不重新拉起、`grok-ball.js` SHA-256 字节一致、头像属性缓存与 CSS containment）。
   - `node --test desktop/tests/*.test.cjs`：355/355 通过。
2. **真实 Electron v44.11.3 隔离复现与修复前后对照（exit 0）**：
   - 修复前（`{ forward: true }`）：静止状态 600ms 内 `markerWin` 收到 `41` 次转发 `mousemove`（~68Hz）并触发 `cursor-changed: "pointer"` 与底层窗口 `"hand"` 冲突。
   - 修复后（`verify-skydive-electron.cjs` 直接驱动 `desktop/app/skydive-overlay.cjs`）：`visibleWhileShown: true`、`activeWhileShown: true`、`markerMouseMovesWhileVisible: 0`、`markerCursorEventsWhileVisible: 0`，且在隐藏 `barWin` 后高亮到期自动 `visibleAfterExpire: false`、`activeAfterExpire: null`。
   - 活跃会话 Electron 性能对照（修复前 vs 修复后，8.8s 11 点位扫描）：DOM 变更总数 `31,127 → 16,905`（**-45.7%**），`svg.data-emotion` `3,548 → 0`，`g.opacity` `7,096 → 4`（**-99.94%**），全页面 11 个交互区域 `cursor-changed` 无异常闪烁。
3. **证据层级说明**：以上验证为单元/集成测试与隔离 Electron v44.11.3 运行态验证；代码已合入 `main` 并推送 `origin/main`，但**尚未重新打包并安装替换用户当前运行中的 `v0.4.46` `C:\Program Files\Naumi\Naumi.exe`**。

## 未完成项与下一步

- 用户当前运行中的已安装 `v0.4.46` 客户端仍运行旧 `app.asar` 中的 `desktop/app/skydive-overlay.cjs`：
  - 前端头像优化（`plugins/naumi-enterprise/assets/bot-avatar-runtime.js` / `bot-avatar.css`）在主仓合并后，因为本机 `backend-link.json` 指向 `E:\Workspace\naumi-desktop`，刷新页面即可直接生效；
  - `desktop/app/skydive-overlay.cjs` 与 `skydive-marker.html` 的主进程修复需要打包并更新到包含该提交的新版本桌面端（或从源码启动 Electron）后才会在桌面壳进程中生效。
