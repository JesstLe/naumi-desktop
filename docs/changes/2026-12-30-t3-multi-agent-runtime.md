# 多 Agent 常驻运行时与 T3 Code 级多引擎体验升级

## 模块与职责

- **模块**：Naumi Multi-Harness Runtime & Control Plane v2（对标 T3 Code 的多 Agent 常驻控制面，覆盖 Codex CLI、Claude Code、Pi、OMP (Oh My Pi)、OpenCode、Cursor、Gemini 及自定义 ACP Agent）。
- **负责人与文件范围**：
  - 新增后端模块：
    - `plugins/naumi-enterprise/harness-persistent.js`（`CodexAppServerSession` JSON-RPC 2.0 常驻进程、`ClaudeBidiSession` 双向 `stream-json` + `control_request` 实时审批、`PiOmpRpcSession` `--mode rpc` 常驻 + `steer` + `extension_ui_request` 交互、`HarnessSessionPool` 暖会话池与空闲回收）
  - 升级后端模块：
    - `plugins/naumi-enterprise/harness-catalog.js`（各引擎能力矩阵、本机登录态检测与动态模型/思考档位发现：`claude auth status`、`codex app-server` `model/list` + `account/read` + `config.toml`、`pi/omp --mode rpc` `get_state` + `get_available_models`、以及智能 `auto` BYOS 优先解析 `resolveEffectiveAuthMode`）
    - `plugins/naumi-enterprise/harness-runners.js`（核心四引擎接入持久双向会话池，保留旧版本 `codex exec` 自动回退）
    - `plugins/naumi-enterprise/harness-acp.js`（`session/request_permission` 接入实时交互回调）
    - `plugins/naumi-enterprise/harnesses.js`（拆分 `ctx.inject(['webServer','connection'])` 与 `ctx.inject(['llm'])` 修复真实 `dsh web` 下 `/naumi/harnesses*` 返回 404 的历史根因；默认 `authMode: 'auto'`；修复 `textOpen` 后静默丢弃思考/工具事件的 Bug；新增实时 SSE `/naumi/harnesses/events`、审批回传 `/naumi/harnesses/interaction` 与实时引导 `/naumi/harnesses/steer`）
    - `plugins/naumi-enterprise/package.json`（登记 `harness-persistent.js` 保持企业包闭合）
  - 升级原生设置适配与前端界面：
    - `scripts/native-settings-extension.mjs`（升级至 `presentation v4`，放行 `harnesses` 设置页并保留 `v1`/`v2`/`v3` 一次性兼容迁移）
    - `plugins/naumi-enterprise/assets/harnesses-model.js`、`harnesses.js`、`harnesses.css`（新增新线程 Hero 引擎切换条 `conversation.hero.options`、输入框联动弹窗含模型下拉/思考档位/权限策略/三态认证切换、实时工具时间线 + Steer 引导 + 交互审批/提问卡片 `conversation.input.dock`、历史轮次执行摘要与可展开工具/文件跳转抽屉 `conversation.chat.turnTail`，以及完整可见的「多引擎 Harness」设置页）
  - 测试更新：
    - `tests/naumi-multi-harness.test.mjs`、`tests/naumi-settings.test.mjs`
  - **明确不改的内容**：未修改任何 `@deepseek-ai/*` 原生依赖源文件，未触碰既有模型选择器/中台鉴权契约，未改动共享工作区既有未提交文件（`D scripts/start-model-gateway.ps1`、`evidence/`、`output/`），未重启或覆盖本机运行中的 `C:\Program Files\Naumi\Naumi.exe`。
- **基线与分支**：
  - 基线 SHA（`origin/main`）：`956a713`（`Merge codex/desktop-skill-share: peer skill sharing by flower name`）
  - 任务分支与 worktree：`codex/t3-multi-agent-runtime` @ `E:\Workspace\naumi-t3-agents`（合并推送主线后清理）
  - 功能迭代计数：+1（需同步关注 3 模块同步阈值）

## 公共接口、依赖方向、数据/状态/事务归属

- **智能认证真源（`authMode: 'auto' | 'native' | 'shared'`，默认 `'auto'`）**：
  - `'auto'`（默认）：探测到本机 CLI 已登录/已配置（如 Claude OAuth、Codex 账号或自定义 Provider、OMP/Pi 本机模型）时自动走 **BYOS 本机原生登录**（完整保留本机订阅、Skills、MCP 与模型）；未检测到本机登录态时自动回退 **Naumi 全局共享 Key/URL**（通过本地回环多协议桥接零配置工作）。
  - 弹窗与设置页均支持对任意引擎一键切换 `智能自动 | CLI 登录 | 共享 Key`。
- **常驻双向会话与实时交互契约**：
  - `GET /naumi/harnesses/events?sessionId=...`（owner-only SSE，写入后即时 `res.flush?.()` 防压缩缓冲）：推送 `hello`、`turn_update`、`interaction_request`、`interaction_resolved`、`turn_completed`、`turn_idle`、`probe_updated`。
  - `POST /naumi/harnesses/interaction`（owner + `x-naumi-harnesses: 1` + 同源校验）：将用户在审批/提问卡片的选择实时回传至正在等待的 Codex `app-server` / Claude `control_request` / Pi & OMP `extension_ui_request` / ACP 进程。
  - `POST /naumi/harnesses/steer`（owner + CSRF）：向运行中的 Codex（`turn/steer`）或 Pi / OMP（`steer`）常驻会话发送实时纠偏引导。
  - `POST /naumi/harnesses/session`：扩展支持 `reasoningEffort`、`permissionOverride`、`authMode` 与 `resetRemoteSession`（同时回收暖池进程）。
- **原生界面槽位复用（零另造输入器/零覆盖已有占用槽位）**：
  - `conversation.hero.options`（新线程 Hero 引擎条，不替换 `hero.agentPreset`）
  - `conversation.input.left`（输入框内联引擎+模型+档位切换胶囊与自适应视口 Popover）
  - `conversation.input.dock`（仅外部引擎执行中或待审批时显示的实时工具卡片、Steer 栏与审批/提问卡片）
  - `conversation.chat.turnTail`（已完成轮次的引擎徽章、耗时/Token 统计与可展开工具/文件跳转抽屉）
  - `settings.section`（`id: 'harnesses'`，已由 `native-settings-extension.mjs` v4 放行）

## 本次实现与迁移状态

- 完整实现核心四引擎（Codex / Claude Code / Pi / OMP）常驻双向运行时、智能 BYOS/共享双轨认证、实时工具流与交互审批、动态模型/档位联动与设置页放行。
- 完全向后兼容既有 `naumi-harnesses.json`（自动升级 `version: 2`，旧会话数据无损）及 `native-settings-extension` v1/v2/v3 升级迁移。

## 验证命令、结果及证据层级

1. **包闭合审计与单元/集成回归（代码与接口层）**：
   - `node scripts/audit-enterprise-package.mjs`：`PACKAGE_CLOSURE {"files":646,"status":"PASS"}`（exit 0）。
   - `node --test tests/naumi-multi-harness.test.mjs tests/naumi-settings.test.mjs tests/naumi-model-reasoning.test.mjs tests/naumi-skydive.test.mjs tests/naumi-side-chat.test.mjs desktop/tests/policy.test.cjs`：全绿通过（exit 0）。
2. **本机四大真实 CLI 常驻双轮端到端实测（真实子进程 + 协议桥接层，零付费消耗）**：
   - 实时探测验证：`claude v2.1.358`（Claude OAuth，3 模型）、`codex v0.180.0`（本机 Codex Provider，18 模型）、`pi v1.8.0`（未登录自动回退共享）、`omp v18.1.19`（本机模型 `tdh/gpt-5.6-luna`）。
   - 连续双轮对话验证同一常驻 PID 复用：`REAL_CLI_CODEX PASS`（`app-server`，`warmSamePid: true`）、`REAL_CLI_CLAUDE PASS`（双向 `stream-json`，`warmSamePid: true`）、`REAL_CLI_PI PASS`（`--mode rpc`，`warmSamePid: true`）、`REAL_CLI_OMP PASS`（`--mode rpc`，`warmSamePid: true`），汇总 **`REAL_PERSISTENT_4CLI_SUMMARY 4/4`**（exit 0）。
   - `supervised` 审批模式参数实测（真实 `claude`、`codex`、`omp`）：**`SUPERVISED_SUMMARY 3/3`**（exit 0）。
3. **真实 Naumi Web 应用 Playwright 交互与视觉自审（隔离运行态 UI 层）**：
   - 启动真实 `dsh web` + 生产级 `native-composer` / `native-agent-mentions` / `native-settings v4` 补丁，使用 Chromium 实际操作：
     - 验证 `/naumi/harnesses` 返回 `200`（修复历史 `404` 根因）；
     - 验证 Hero 新线程引擎条展示与一键切换至 Codex；
     - 审阅截图发现并修复 3 项体验问题（Hero 页 Popover 向上溢出视口改为动态夹紧/翻转、过滤 Codex 内部非法 `persistent` 档位、微调 Hero 条紧凑度与 Gemini 无凭据态文案一致）；
     - 通过真实 Naumi 输入框驱动真实 `pi --mode rpc` 完成回复并渲染 `conversation.chat.turnTail`（`Pi fixture-model 共享 Key 882ms 66 tok`）；
     - 验证设置页显示全部 6 项（`通用设置 / 模型连接 / 多引擎 Harness / 记忆 / MCP / 安卓`）且无水平溢出；
     - 汇总：**`PLAYWRIGHT_REAL_NAUMI_UI_AUDIT=PASS`**（0 pageerror，exit 0）。

## 未完成项与下一步

- **待发版生效**：本次改动已合入 `main` 并推送至 `origin/main`；本机运行中的 `C:\Program Files\Naumi\Naumi.exe`（`v0.4.49`）未被覆盖或重启，如需在桌面端安装包生效，下一步从 `main` 固定提交构建并发布下一正式版（如 `v0.4.50`）即可。
- **可选延伸**：如后续希望把特定 Naumi **Bot** 绑定为 Codex / Claude Code / Pi / OMP 驱动，可直接复用本次的 `MultiHarnessService` 绑定层扩展。
- **回滚路径**：对主线合并提交执行 `git revert -m 1 <merge-sha>` 即可完整回退，用户既有会话与本地 CLI 配置不受任何影响。
