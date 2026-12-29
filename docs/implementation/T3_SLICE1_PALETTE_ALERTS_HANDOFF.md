# T3 Code 借鉴升级第一批：全局命令面板、桌面强提醒与一键结构化交接

## 模块与职责

1. **全局命令面板（`Ctrl+K` / `Cmd+K`）**：跨动作、Bot、群聊、线程、页面统一模糊搜索与直达；选中任意 Bot/线程按 `Enter` 主区打开、按 `Alt+Enter` 直接在右侧 Side Chat 并列打开；暴露可扩展动作注册表 `registerPaletteAction` 供后续模块接入。
2. **任务完成与待确认桌面强提醒**：监听原生 `sessionStatus` 与 Bot 后台任务流，首次加载建立基线不误报，仅对真实完成 / 等待审批 / 异常边沿触发提醒；窗口失焦时走原生 Electron 桌面通知（点击唤醒窗口并直达目标会话），窗口聚焦在其他会话时弹出可点击应用内提醒卡（支持「前往查看 / 右侧并列打开」）与柔和提示音；在「通用设置」提供细粒度开关与测试按钮。
3. **一键结构化交接（Structured Handoff）**：新增 `POST /naumi/handoff/prepare`（支持 AI 低推理提炼 + 离线确定性回退），可编辑四段式交接单后一键交给新建干净线程或指定 Bot，支持在右侧 Side Chat 并列打开接力或主区切换。

## 公共接口、依赖方向、数据/状态/事务归属

- `plugins/naumi-enterprise/assets/command-palette-model.js` / `command-palette.js` / `command-palette.css`：扩展注册表 `registerPaletteAction`、模糊打分与最近使用（`localStorage['naumi.commandPalette.recents.v1']`）。
- `plugins/naumi-enterprise/assets/desktop-alerts-model.js` / `desktop-alerts.js` / `desktop-alerts.css` & `desktop/app/preload.cjs` / `desktop/app/main.cjs`：`naumiDesktop.notifyTurn` / `onNotificationFocus` 桌面通知通道与 `localStorage['naumi.desktopAlerts.v1']` 偏好存储。
- `plugins/naumi-enterprise/handoff.js` & `assets/handoff-model.js` / `handoff.js` / `handoff.css`：`POST /naumi/handoff/prepare`（owner + 同源头校验），交接发送复用原生 `sessions.create` + `remote.session.prompt`。

## 本次实现与迁移状态

- **基线提交**：`68b8859a9c1284827cfad9d72dd1524c68563e9c`（`origin/main`）
- **任务分支 / 工作目录**：`codex/t3-palette-alerts-handoff`（独立 worktree `E:/Workspace/naumi-t3-slice1`）
- **明确不改的内容**：未改上游 `@deepseek-ai/*`、数据库表结构或共享 checkout 未提交文件；未触碰运行中的 `Naumi.exe`。

## 验证命令、结果及证据层级

- 单元与回归：`node --test tests/naumi-t3-slice1.test.mjs tests/naumi-side-chat.test.mjs desktop/tests/policy.test.cjs tests/naumi-next-reply.test.mjs tests/naumi-bot-sections.test.mjs` → **31/31 通过（退出码 0）**。
- 真实隔离 Harness + Playwright 端到端：`verify-t3-slice1-e2e.mjs` → **6/6 通过（0 页面错误）**，已目检 3 张截图并完成层级/单行/输入框高度 3 项打磨。
- **未执行层级**：尚未重新打包桌面端 EXE，待整批完成后统一或按发布流程打包。

## 未完成项与下一步

- 立即合入 `main` 并清理 `naumi-t3-slice1`，紧接着进入第二批（轮次检查点回滚、右侧变更审阅与一键提交、工作区快捷脚本）。
