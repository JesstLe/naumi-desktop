# 修复 ModelRequestTrace 吞掉 IMAGE_OFFLOAD_REQUIRED 及漏分类错误（2026-12-22）

## 模块与职责
- **负责人**：本任务唯一执行方。
- **文件范围**：
  - `plugins/naumi-enterprise/model-failure.js`
  - `plugins/naumi-enterprise/model-request-trace.js`
  - `tests/model-retry.test.mjs`
  - `docs/changes/2026-12-22-model-image-offload-trace.md`
- **明确不改的内容**：不改模型路由配额（`maxRequestImages: 15` / `maxRequestImageBytes: 8 MiB` / `imageOffloadCountQuantum: 5`）、不改框架原生 `@deepseek-ai/dsh-compaction-image-offload` 与 `@deepseek-ai/dsh-llm-retry`、不改受管模型列表/凭据/中台协议、不动共享 checkout 既有未提交状态（`scripts/start-model-gateway.ps1` 与 `evidence/`、`output/`）。
- **基线与分支**：
  - 基线 SHA：`8996e4b49f6817668385f3e91f4468d0538aecd0`（本地 `main` 与 `origin/main` 一致）。
  - 任务分支：`codex/fix-image-offload-trace`，隔离 worktree：`E:/Workspace/naumi-fix-image-offload-trace`。
  - 功能迭代计数：1 个模型请求恢复修复切片。

## 公共接口、依赖方向、数据/状态/事务归属
- 复用框架原生 `@deepseek-ai/dsh-llm` 的 `LlmError`（保留 `failure.offloadImages`）与 `@deepseek-ai/dsh-compaction-image-offload` 的 `agent/request-error`、`compaction/summary-error` 恢复链路；不自写图片卸载逻辑，不绕过 `ModelRequestTrace` 审计库。
- `ModelRequestTrace` 仍是当前账号 `<DSH_HOME>/naumi/model-requests.sqlite` 请求审计元数据的唯一写入方；`IMAGE_OFFLOAD_REQUIRED` 在请求发出前触发，持久化为 `status: 'NOT_SENT'`、`errorCode: 'IMAGE_OFFLOAD_REQUIRED'`、`offloadImages: <正整数>`，不含任何聊天正文、图片内容或密钥。
- `publicModelFailure()` 继续不挂载原始 `cause`，对外仅暴露结构化中文消息、错误码、诊断编号以及 `IMAGE_OFFLOAD_REQUIRED` 必需的整数 `offloadImages`，不向其他错误类型引入额外字段。

## 本次实现与迁移状态
- **根因**：长步数截屏任务（如 `naumi_cua` 连续操作聚水潭超过 15 张截图）触发 `PiAiAdapter` 在发请求前抛出 `LlmError(..., 'IMAGE_OFFLOAD_REQUIRED', { offloadImages })`；`ModelRequestTrace.observe()` 捕获后经 `classifyModelFailure()` / `publicModelFailure()` 重包装时未识别 `IMAGE_OFFLOAD_REQUIRED` 并丢弃 `offloadImages`，改写成 `MODEL_REQUEST_FAILED`，导致原生 `dsh-compaction-image-offload` 无法卸载最旧截图并中断本轮任务。
- **修复**：
  - `plugins/naumi-enterprise/model-failure.js`：
    - 识别 `IMAGE_OFFLOAD_REQUIRED`（`outcome: 'NOT_SENT'`，不进入 `RETRYABLE_FAILURE_CODES`），并在 `classifyModelFailure()` 与 `publicModelFailure()` 中仅针对该错误码保留正整数 `offloadImages`。
    - 将 `STREAM_CLOSED` 并入 `MODEL_CONNECTION_UNKNOWN`（可重试连接中断），与 `MODEL_STREAM_INCOMPLETE` / `TRANSPORT` 一致。
    - 将 HTTP `413` / 请求体超限单独归为 `MODEL_REQUEST_TOO_LARGE`（`REJECTED`，不重试），将 HTTP `400` / `INVALID_REQUEST` 单独归为 `MODEL_INVALID_REQUEST`（`REJECTED`，不重试）；优先级位于 `CONTEXT_WINDOW_EXCEEDED` 与渠道/鉴权错误之后。
  - `plugins/naumi-enterprise/model-request-trace.js`：
    - 处理 `finish` 错误分片时保留正整数 `failure.offloadImages`。
    - 在 `catch` 写入审计记录时，如存在 `failure.offloadImages` 则记录该整数字段。
- **迁移状态**：无数据结构迁移或配置变更，向后兼容现有 `model-requests.sqlite` 表结构。

## 验证命令、结果及证据层级
- **验证命令 1（模型恢复、重试与原生图片卸载集成）**：
  `node --test tests/model-retry.test.mjs tests/model-recovery.test.mjs desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/middle-platform-contract.test.cjs desktop/tests/middle-platform-text.test.cjs desktop/tests/background-and-realtime.test.cjs desktop/tests/embedded-models.test.cjs`
  - **结果**：`76/76 PASS`（exit code `0`）。
  - 覆盖真实挂载 `@deepseek-ai/dsh-compaction-image-offload` + `Session` + `AccountModels` + `createAccountAdapter`（`ModelRequestTrace`）+ 本地 loopback SSE 服务：发送 16 张图片触发 `IMAGE_OFFLOAD_REQUIRED`（0 次上游请求，`NOT_SENT` 写入审计库，`offloadImages: 5`）→ 原生插件追加 `image/offload` 卸载最旧 5 张截图并返回 `{ kind: 'retry' }` → 第二次请求仅携带 11 张图片成功完成（`COMPLETED`）；同时验证 `compaction/summary-error` 路径接受该 `LlmError`。
- **验证命令 2（CUA 图片准入与模型发现回归）**：
  `node --test tests/cua-image-admission.test.mjs tests/naumi-model-discovery.test.mjs`
  - **结果**：`21/21 PASS`（exit code `0`）。
- **证据层级**：本地单元 + 原生插件 loopback 集成测试通过，合入 `main` 并推送 `origin/main`；**尚未构建打包或发布新桌面安装包**（员工端需发布新版或组件更新后生效）。

## 未完成项与下一步
- 本任务仅完成源码修复、回归测试与主线合入；如需下发员工端，需从固定 `main` 提交走标准构建、分发门禁与 Release 发布流程（如 `v0.4.41`）。
- 如需进一步核实原截图诊断编号 `4f5c63cf-6427-4a3c-b9a7-61e78ecdfa7e`，可在事发设备的 `<DSH_HOME>/naumi/model-requests.sqlite` 中按该 `id` 核对 `dispatched` 与 `httpStatus`。
