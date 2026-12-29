# 多引擎 Harness 兼容与全局共享 Key/URL 桥接（对标 T3 Code）

## 模块与职责

- **模块**：Naumi Multi-Harness Control Plane（多引擎 Harness 兼容层、本地多协议桥接网关、ACP 通用协议运行时、原生对话流无缝挂载与 UI 切换器）。
- **负责人与文件范围**：
  - 新增后端模块：
    - `plugins/naumi-enterprise/harness-catalog.js`（全系 Harness 目录、PATH 与多路径检测、Windows 嵌套 `.cmd` 包装器递归拆包与版本探测）
    - `plugins/naumi-enterprise/harness-bridge.js`（仅监听 `127.0.0.1` 随机端口的本地多协议桥接网关：OpenAI Chat Completions ↔ OpenAI Responses ↔ Anthropic Messages ↔ Google Gemini 双向流式透明转换，支持 `/m/<model>/...` 路由重写与一次性随机令牌鉴权）
    - `plugins/naumi-enterprise/harness-acp.js`（标准 JSON-RPC 2.0 stdio ACP 客户端：`initialize`、`session/new`、`session/load`、`session/set_model`、`session/prompt`、`session/update`、权限决策与工作区内文件读写边界、`AbortSignal` → `session/cancel` 与进程树清理）
    - `plugins/naumi-enterprise/harness-runners.js`（Claude Code、Codex CLI、Pi、OMP、OpenCode、Cursor Agent、Gemini CLI 及通用 ACP 引擎具体运行驱动与跨引擎会话上下文交接）
    - `plugins/naumi-enterprise/harnesses.js`（持久化配置管理、`llm/stream` 拦截挂载、全局共享凭据解析与 `/naumi/harnesses*` REST API）
  - 新增前端模块：
    - `plugins/naumi-enterprise/assets/harnesses-model.js`
    - `plugins/naumi-enterprise/assets/harnesses.js`
    - `plugins/naumi-enterprise/assets/harnesses.css`
  - 最小增量注册：
    - `plugins/naumi-enterprise/host.js`、`plugins/naumi-enterprise/client.js`、`plugins/naumi-enterprise/package.json`
  - 测试与记录：
    - `tests/naumi-multi-harness.test.mjs`、`docs/changes/2026-12-29-multi-harness-shared-credentials.md`
  - **明确不改的内容**：未修改任何 `@deepseek-ai/*` 原生依赖、未改动现有「模型连接」/受管模型展示契约或原生模型选择器，未触碰共享工作区已有未提交文件，未重启本机运行中的 `Naumi.exe`。
- **基线与分支**：
  - 基线 SHA（`main === origin/main`）：`9b690fda25500f9b356c4b7f4d96c86ce123c939`
  - 任务分支与 worktree：`codex/multi-harness` @ `E:/Workspace/naumi-wt-multi-harness`（合入主线并推送后已清理）
  - 功能迭代计数：+1（本轮自 `v0.4.46` 后第 1 个功能模块）

## 公共接口、依赖方向、数据/状态/事务归属

- **全局共享凭据真源（只需配置一次，全引擎共用）**：
  - `inherit-naumi`（默认）：自动复用 Naumi 当前生效的企业中台 `AccountModels`/`BundledModels` 或用户自配 `llm-pi-ai` 连接；受管中台密钥与内部地址仅停留在服务端桥接进程内存中，API 与前端绝不返回明文或内部路由信息。
  - `shared-custom`：用户只需填写一次 Base URL + API Key（密钥交由现有 `ctx.credentials` 加密存储为 `NAUMI_HARNESS_SHARED_API_KEY`，配置元数据原子写入 `<DSH_HOME>/naumi-harnesses.json`，界面仅返回掩码预览）。
  - 子 CLI 进程仅获得指向 `127.0.0.1:<port>` 的进程级随机临时桥接令牌，不向用户 `~/.claude`、`~/.codex`、`~/.pi`、`~/.omp`、`~/.gemini` 或 `~/.config/opencode` 写入主密钥。
  - 每个外部引擎同时保留独立开关：默认「共享 Key」，也可按需切为「CLI 原生登录」。
- **支持的全部 Harness 引擎（覆盖 T3 Code 全部内置驱动 + OMP + Gemini + 自定义 ACP）**：
  - `naumi`（Naumi 原生，零开销直通 `next()`）
  - 核心编程 CLI：`claude`（Claude Code CLI）、`codex`（Codex CLI）、`pi`（Pi Coding Agent）、`omp`（Oh My Pi）、`opencode`（OpenCode CLI）、`cursor`（Cursor Agent CLI）、`gemini`（Gemini CLI）
  - T3 生态与 ACP：`copilot`（GitHub Copilot CLI）、`kiro`（Kiro CLI）、`fx`（FX CLI）、`muse`（Muse Code）、`antigravity`（Antigravity CLI），以及用户可自由增删的自定义 ACP Agent（`acp:<slug>`）。
- **原生会话与界面复用**：
  - 通过 `scope.on('llm/stream', ..., { prepend: true })` 仅在 `isAgentLoopRequest(options) === true` 且目标会话绑定为非 `naumi` 引擎时接管流式输出，后台辅助请求（标题/下句预测/记忆等）与原生会话完全不受影响。
  - 输出标准 `dsh-llm` 流式分片（`reasoning-delta` + `text-delta` + `usage` + `finish`），直接复用 Naumi 原生输入框（含草稿、IME、附件、排队、停止按钮）、Side Chat 左右双聊、Git Worktree 隔离、轮次检查点回滚、Diff 审阅与桌面完成提醒；同一会话中途切换引擎自动携带最近对话上下文衔接，同一引擎后续轮次自动原生 `--resume` 续接。
  - 入口挂载在原生 `conversation.input.left`（输入框左侧引擎切换胶囊 + 快捷配置弹窗）、`settings.section`（「多引擎 Harness」完整设置页）与 `Ctrl+K` 命令面板。
- **REST API（仅 owner 可访问，写操作强制同源 + `x-naumi-harnesses: 1`）**：
  - `GET /naumi/harnesses`、`POST /naumi/harnesses/probe`、`POST /naumi/harnesses/shared-config`、`POST /naumi/harnesses/session`、`POST /naumi/harnesses/harness-config`、`POST /naumi/harnesses/custom-acp`、`POST /naumi/harnesses/discover-models`、`POST /naumi/harnesses/test`。

## 本次实现与迁移状态

- 完整实现后端目录探测、本地多协议桥接、ACP 运行时、全系 CLI 驱动、原生流拦截与前端交互；完全向后兼容既有会话、工作区与模型配置，无需数据迁移。

## 验证命令、结果及证据层级

1. **单元与集成测试（代码与服务接口层）**：
   - `node --test tests/naumi-multi-harness.test.mjs tests/naumi-skydive.test.mjs tests/naumi-t3-slice1.test.mjs tests/naumi-t3-slice2.test.mjs tests/naumi-t3-slice3.test.mjs tests/naumi-side-chat.test.mjs`：`40/40 PASS`（exit 0）。
   - `node --test tests/model-connections.test.mjs` 与 `node --test desktop/tests/policy.test.cjs`：确认既有模型连接与受管策略契约零回归。
2. **静态语法与企业包闭包审计（打包闭包层）**：
   - `node --check` 覆盖全部新增前后端文件（exit 0）；`node scripts/audit-enterprise-package.mjs`：`PACKAGE_CLOSURE {"files":643,"status":"PASS"}`（exit 0）。
3. **本机真实已安装 CLI 端到端实测（真实子进程 + 本地协议桥接层，零付费消耗）**：
   - 启动仅支持 OpenAI Chat Completions 的本地模拟上游（对 `/v1/messages` 与 `/v1/responses` 返回 404），通过单一共享 Key + URL + `HarnessProtocolBridge` 驱动本机真实安装的 6 个官方 CLI 二进制：
     - `claude`（`2.1.358`）：`POST /m/shared-demo-model/v1/messages?beta=true` → 桥接转译 → `OK_FROM_SHARED_BRIDGE`（PASS）
     - `codex`（`0.180.0`）：`POST /v1/responses` → 桥接自动降级转译 → `OK_FROM_SHARED_BRIDGE`（PASS）
     - `pi`（`1.8.0`）：`POST /v1/chat/completions` → `OK_FROM_SHARED_BRIDGE`（PASS）
     - `omp`（`18.1.19`）：递归拆包 `omp.cmd → bun.cmd → bun.exe` + `models.yml` → `OK_FROM_SHARED_BRIDGE`（PASS）
     - `opencode`（`1.18.27`）：`OPENCODE_CONFIG` → `OK_FROM_SHARED_BRIDGE`（PASS）
     - `gemini`（`0.72.0`）：`GEMINI_CLI_HOME` 隔离 + `POST /m/shared-demo-model/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse` → 桥接转译 → `OK_FROM_SHARED_BRIDGE`（PASS）
   - 汇总：`REAL_CLI_SUMMARY 6/6`（exit 0）。

## 未完成项与下一步

- **已合入主线、尚未发布新安装包**：本次改动已合入 `main` 并推送至 `origin/main`；当前本机已安装运行中的 `C:\Program Files\Naumi\Naumi.exe` 仍为上一正式版 `v0.4.46`。如需打包发布 `v0.4.47` 让桌面端更新生效，告知即可直接触发正式构建与发版。
- **体验验收说明**：已完成全部后端接口、原生流分片组装及 6 个真实本地 CLI 子进程端到端验证；桌面端 Electron 实际渲染页面体验将在下次重启/发版构建后进一步验收。
- **回滚路径**：对主线合并提交执行 `git revert -m 1 <merge-sha>` 即可完整回退，用户会话与工作区不受影响。
