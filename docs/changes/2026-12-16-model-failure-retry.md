# 模型调用失败自动重试与凭据刷新容错（2026-12-16）

## 模块交接记录

- **模块与职责**：
  - `plugins/naumi-enterprise/account-models.js`：AccountModels / BundledModels 路由重试策略（复用原生 `@deepseek-ai/dsh-llm-retry` + `resolveRetryPolicy`）、中台模型凭据定时刷新重试与未过期缓存保底。
  - `plugins/naumi-enterprise/model-failure.js`：统一归类 `TimeoutError`（`The operation was aborted due to timeout`）、`TRANSPORT` / `ECONNRESET`、断流（`MODEL_STREAM_INCOMPLETE`）、空响应（`EMPTY_RESPONSE`）以及 `ACCOUNT_MODEL_*` 刷新错误，区分可重试瞬态错误与永久性错误。
  - `desktop/app/account-models.cjs`：桌面主进程 `AccountModelsSession.bootstrap()` 对中台 `/api/open/desktop/models/bootstrap` 瞬态超时/5xx 自动重试 1 次，且不误清未过期的有效缓存。
- **公共接口、依赖方向、数据/状态/事务归属**：
  - 100% 复用框架原生 `@deepseek-ai/dsh-llm-retry`（已由 `@deepseek-ai/dsh-base` 默认启用）与原生聊天区 `dsh-client-ui-chat` 的 `RetryNodeView` / `ModelRetryItem`（倒计时、重试次数 `retry/maxRetries`、停止按钮取消均由原生状态机驱动，未自写重试 UI 或旁路循环）。
  - 重试仅发生在 `dsh-agent-loop` 的模型请求失败扩展点 `agent/request-error`，只重试失败的纯推理模型请求，不重放已完成的工具调用；每次重试均生成独立的 `X-Naumi-Request-Id` 写入 `ModelRequestTrace` SQLite 审计库。
  - 永久性错误（401 鉴权失败、402 额度不足、503 `model_not_found`、`CONTEXT_WINDOW_EXCEEDED`、用户主动取消 `ABORTED`、账号停用/登出）不重试；`desktop/tests/middle-platform-text.test.cjs` 的 `/enterprise` 计费命令路径保持不自动重发。
- **本次实现与迁移状态**：
  - 基线 SHA：`948ba076b1eace6ff97d794990d4e2814abc1488`（`origin/main`），独立分支 `codex/model-failure-retry`。
  - 启用 `ACCOUNT_RETRY_POLICY`：`mode: 'normal'`，`maxRetries: 3`，指数退避 `1.5s -> 3s -> 6s`（上限 `15s`，抖动 `±20%`，429 遵循 `Retry-After <= 15s`），覆盖 `MODEL_CONNECTION_UNKNOWN` / `MODEL_UPSTREAM_UNAVAILABLE` / `MODEL_RATE_LIMITED` / `EMPTY_RESPONSE` / `TIMEOUT` / `TRANSPORT` / `SERVER` / `RATE_LIMIT` / `MODEL_STREAM_INCOMPLETE` / `ACCOUNT_MODEL_REFRESH_TIMEOUT` / `ACCOUNT_MODEL_UNAVAILABLE` / `ACCOUNT_MODEL_PROVISION_FAILED`。
  - 根治 `The operation was aborted due to timeout (UNKNOWN)`：修复 `AccountModels.refresh()` 在 `llm/stream` 中间件层因本地桥接/中台临时超时（18s）直接抛出未封装 `TimeoutError` 打断运行中任务的缺陷——现在自动重试 2 次，若仍在有效 TTL 内则无缝沿用当前未过期凭据，仅在真过期且全部重试失败时抛出结构化 `LlmError('...', 'ACCOUNT_MODEL_REFRESH_TIMEOUT')` 并交由 `dsh-llm-retry` 恢复。
- **验证命令、结果及证据层级**：
  - 单元与原生集成验证（含挂载真实 `@deepseek-ai/dsh-llm-retry` + `AccountModels` + `ModelRequestTrace` + 本地 HTTP SSE 模拟服务）：
    `node --test tests/model-retry.test.mjs tests/model-recovery.test.mjs desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/middle-platform-contract.test.cjs desktop/tests/middle-platform-text.test.cjs desktop/tests/background-and-realtime.test.cjs desktop/tests/embedded-models.test.cjs`
  - 结果：`58/58 PASS`（exit code `0`）。
  - 证据层级：本地单元 + 原生插件集成通过并合入 `main`；**尚未打包发布新版桌面安装包**（员工端需发布新版本更新后生效）。
- **未完成项与下一步**：
  - 如需推送给全体员工，需从 `main` 打包发布新桌面版本（如 `v0.4.34`）到 GitHub Release。
