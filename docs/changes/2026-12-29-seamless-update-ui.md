# 2026-12-29 更新安装首屏与装后衔接统一

- 任务负责人：Antigravity
- 基线 SHA：`9b690fda25500f9b356c4b7f4d96c86ce123c939`（本地 `main` 与 `origin/main` 一致）
- 任务分支与工作树：`codex/seamless-update-ui`（`E:\Workspace\naumi-seamless-update-ui`）
- 功能模块迭代计数：1（本次为独立单切片，合并后清理）
- 明确文件范围：
  - `design/installer-motion/index.html`
  - `design/installer-motion/preview.css`
  - `design/installer-motion/motion.js`
  - `desktop/installer/MotionWindow.cs`
  - `desktop/installer/presentation.nsh`
  - `desktop/installer/update-ui.nsh`
  - `desktop/installer/maintenance.nsh`
  - `desktop/app/main.cjs`
  - `desktop/scripts/verify-installer-motion.cjs`
  - `desktop/tests/installer-ui.test.cjs`
  - `desktop/tests/installer-relaunch.test.cjs`
  - `docs/changes/2026-12-29-seamless-update-ui.md`
- 明确不改内容：NSIS 安装/卸载事务（`engine.nsi`、`install-util.nsh`、`multiuser-init.nsh`）、`installer-relaunch.cjs` 就绪证明契约、侧栏更新面板与自动更新下载门禁、共享工作区既有未提交文件与本机运行中的 `C:\Program Files\Naumi\Naumi.exe`。

```text
模块与职责：
消除桌面端更新安装全链路的三处视觉割裂：
1. 安装更新开始前先闪出白底原生转圈（orbit.avi +「正在更新 Naumi」）再硬切到四款交互动画；
2. 文件安装完成后立即销毁交互动画并硬切回白底原生「正在打开 Naumi」页，且先空等 2 秒再启动新客户端；
3. 新客户端带 --updated 启动后立刻弹出第二套 1460×930 的 startup.html 加载窗口，与安装器「正在打开 Naumi」窗口并存。

公共接口、依赖方向、数据/状态/事务归属：
- 状态与事务真源不变：NSIS（presentation.nsh / update-ui.nsh / maintenance.nsh）仍独占安装、提权、卸载旧版、启动 StartApp、轮询 installer-relaunch.cjs 就绪证明、超时停转与重试重开；MotionWindow.exe 仅为受限本地展示子控件，不发起进程或判断就绪。
- 新增内部窗口握手契约：
  - 启动就绪事件 `Local\NaumiMotionReady-<pid>`：更新模式下 NSIS 通过 `NaumiDeferReveal`（WS_EX_LAYERED alpha=0）暂缓首帧显窗，工作线程在 `customCheckAppRunning` 解包大文件前调用 `NaumiWaitMotionReady`（最长 2600ms，不阻塞 UI 线程），由 `MotionWindow.cs` 在 WebView2 预合成首帧并收到 3 帧 rAF 后的 `"ready"` 消息（加 180ms 合成稳定）后显窗并置位事件；WebView2 不可用或异常时立即显出原生 `orbit.avi` 兜底并置位事件，超时亦有 NSIS `NaumiRevealFallback` 兜底。
  - 装后阶段通知 `WM_NAUMI_PHASE (0x8001)`：更新模式下 `Naumi.Motion` 挂载到 `$HWNDPARENT`，跨 `MUI_PAGE_INSTFILES` → `NaumiUpdateDone` 连续存活；NSIS 通过 `NaumiNotifyMotion` 推送 `1=launching` / `2=timeout` / `3=failed` / `4=closing`，WebView2 通过 `PostWebMessageAsJson` 更新同主题画面与按钮；`"close"` 仅在文件操作结束后转发 `WM_COMMAND(1)`，`"reopen"` 仅在超时态转发原 `$NaumiUpdateRetry` 控件的 `WM_COMMAND` 触发原生 `NaumiUpdateLaunch`。
- 桌面端 `--updated` 启动衔接（desktop/app/main.cjs）：检测到 `--updated` 且非 `--background` 时暂缓显示 `startup.html`，待 `window.loadURL(backend.launchURL)` 与 `verifyServiceVersion()` 完成后直接一次性显示就绪工作台，随即原子写入 `desktop-runtime.json` 供安装器在 ≤500ms 内校验并自动关闭；若需登录（identity.html / connect.html）、出现启动错误或超过 18s 兜底计时器，则立刻显窗。

本次实现与迁移状态：
- 消除更新首屏闪白/闪原生转圈：更新模式首帧即完整呈现随机选中的四款交互主题之一（实测首显 762ms～1028ms，无 orbit.avi 闪屏、无首帧白屏）；首次安装/卸载模式也在 WebView2 启动期间先隐藏 `orbit.avi`，仅在缺失或异常时回退显示。
- 消除装后回退原生页与空等：文件安装结束后保留同一主题连续播放，标题平滑切换为「正在打开 Naumi / 新版本已安装，启动完成后将自动切换」，右上角关闭按钮启用，轮询由 2000ms（先等 2s 再启动）优化为 500ms（约 0.5s 启动并保持 40s 总超时，80 次轮询）；超时后在同主题内停转并呈现适配亮/暗主题的「关闭」「重新打开」按钮，点击重开后无缝恢复「正在打开 Naumi」并继续观测。
- 消除装后双加载窗口并存：`desktop/app/main.cjs` 对 `--updated` 后台完成启动并在工作台就绪时一次性前台呈现，同时确保登录页、错误页和 18s 超时安全显窗。
- 兼容与回退：无 WebView2 运行时（`WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` 指向不存在路径）实测 416ms 内回退原生 `orbit.avi` + 原生 `NaumiUpdateDone` 并完整完成启动校验与退出；安装失败（`.onInstFailed`）仍立即隐藏动效层并恢复原生错误提示。

验证命令、结果及证据层级：
1. 单元与集成回归（代码级）：
   - `node --test desktop/tests/installer*.test.cjs desktop/tests/update*.test.cjs tests/desktop-update*.test.mjs` -> 80/80 PASS（exit 0，含新增首帧暂缓显窗、连续阶段通信与 `--updated` 暂缓显窗断言）。
   - `node --test desktop/tests/*.test.cjs` -> 355/355 PASS（exit 0）。
2. Electron 交互与四主题阶段视觉验收（渲染层）：
   - `npm --prefix desktop run installer:ui` -> `INSTALLER_UI_GENERATED`（exit 0）。
   - `cd desktop && node node_modules/electron/cli.js scripts/verify-installer-motion.cjs` -> 四款主题（blocks / vinyl / bubbles / lake）的交互、`installing` → `launching` → `timeout` → `launching` 阶段切换、关闭按钮禁用/启用及按钮边界断言全部 PASS，并逐一打开截图核验亮/暗主题对比度与图文间距。
3. 隔离原生 NSIS 编译与真实 Windows 窗口全链路捕捉验收（隔离原生可执行层）：
   - `node desktop/scripts/verify-installer-ui.mjs`、`--preview`、`verify-update-friendly.mjs` 全部编译通过（exit 0，无 unresolved warning）；`node desktop/scripts/verify-installer-path.mjs` -> 9/9 PASS（exit 0）。
   - 隔离编译共享生产 `presentation.nsh` + `update-ui.nsh` + `installer-relaunch.cjs` + `NaumiMotion.exe` 的测试安装器，使用 `PrintWindow` 逐帧捕捉三条真实路径并逐帧检查截图：
     - 正常更新路径：首帧 `1028ms` 直接完整渲染交互主题（无 `orbit.avi`、无白屏）→ `4998ms` 无缝切入「正在打开 Naumi」且保持同一主题 → 就绪证明通过后自动退出（`exitCode=0`, `launches=[launch]`, `motionProcs=0`, `profilesDelta=0`）；
     - 超时与重开路径：首帧 `762ms` 直接渲染 `blocks` → 超时在同主题显示「更新已安装」与「关闭 / 重新打开」→ 触发重开回到「正在打开 Naumi」→ 第二次启动就绪后自动退出（`exitCode=0`, `launches=[launch,launch]`, `motionProcs=0`, `profilesDelta=0`）；
     - 缺失 WebView2 兜底路径：`416ms` 即回退显示原生 `orbit.avi` → 进入原生 `NaumiUpdateDone` → 就绪后自动退出（`exitCode=0`, `launches=[launch]`, `motionProcs=0`, `profilesDelta=0`）。
4. 线上构建/发布状态：本次仅完成代码修复、隔离原生验收与 `main` 合入推送，尚未构建或发布 `v0.4.47` 新安装包（真实产品包生效需在确认是否立即发版后从固定 `main` 提交构建发布）。

未完成项与下一步：
- 本次改动已合入 `main`，但终端用户当前已发布的 `v0.4.46` 安装包仍为旧版安装器表现；需在确认发版窗口后切下一版本（如 `v0.4.47`）构建并发布到更新源才会对线上更新生效。
- 回滚路径：如发现异常，可在 `main` 对本次合并提交执行 `git revert -m 1 <merge-sha>` 即可完整回退，不涉及用户数据结构或持久化格式变更。
```
