# 桌面端 7 天离线宽限、后台保活与运行中失效自动重登交接记录

## 模块与职责

- **模块**：中台身份离线宽限与保活（`desktop/app/identity.cjs`）、动态模型 7 天离线宽限与失效回调（`desktop/app/account-models.cjs`）、主进程保活定时/休眠唤醒与运行中自动切回登录页（`desktop/app/main.cjs`）、模型刷新错误中文提示（`plugins/naumi-enterprise/account-models.js`）。
- **目标**：配合中台 90 天滑动续期，彻底解决常驻托盘客户端隔夜或跑长期任务时因会话短 TTL 过期被打断，以及运行期间遇到真失效时停留在工作台满屏报英文 `ACCOUNT_MODEL_LOGIN_REQUIRED` 的体验问题。

## 公共接口、依赖方向、数据/状态/事务归属

- **7 天离线故障宽限**：
  - `MiddlePlatformIdentitySession` 的 `MP_IDENTITY_GRACE_MS` 与 `AccountModelsSession` 的 `MP_OUTAGE_GRACE_MS` 同步由 `24h` 调整为 `7 天`（`7 * 24 * 60 * 60 * 1000`），`MP_MAX_TTL_MS` 放宽至 `7 天 + 10 分钟`。
  - 中台临时失联、超时或 `5xx` 时，无论运行中还是冷启动均由本地 DPAPI 加密缓存兜底最长 7 天；一旦中台在线并返回明确的 `401` / `403`（过期/停用/撤权），仍立即清空本地缓存与令牌，绝不放行。
- **后台静默保活**：主进程新增 `startKeepaliveIfNeeded`（每 2 小时静默调用 `identityRuntime.client.inspect()` 触发中台 `/api/auth/me` 续期并刷新本地 `verifiedAt`），并在 `watchPowerRecovery` 休眠/锁屏唤醒与 `mpRealtime.onUnauthorized` 时联动探测。
- **运行中真失效自动引导重登**：`AccountModelsSession` 新增可选 `onAuthExpired(code)` 回调，仅在明确 `401` / `403` 时触发（离线/5xx 绝不触发）；`main.cjs` 的 `handleRuntimeAuthExpired(code)` 串行化执行停止实时通道/保活、清理失效凭据、保留全部本地会话与工作区，并将窗口切回 `identity.html` 显示明确中文提示。
- **错误文案中文化**：`plugins/naumi-enterprise/account-models.js` 的 `classifyRefreshError` 直接映射 `ACCOUNT_MODEL_LOGIN_REQUIRED` / `ACCOUNT_MODEL_ACCOUNT_DISABLED` 等错误码为中文文案。

## 本次实现与迁移状态

- **基线与分支**：基线 `origin/main` `bd1a66f`，独立分支 `codex/long-lived-session-grace`（worktree `E:\Workspace\naumi-desktop-long-grace`），当日合入 `main` 并清理分支与 worktree。
- **修改文件**：`desktop/app/identity.cjs`、`desktop/app/account-models.cjs`、`desktop/app/main.cjs`、`plugins/naumi-enterprise/account-models.js`、`desktop/tests/middle-platform-auth-models.test.cjs`、`tests/model-retry.test.mjs`。
- **迁移状态**：完全向后兼容，无需用户数据迁移；与中台 `codex/sliding-token-90d` 独立兼容（中台上线前客户端 2 小时保活已能为在线长期任务续期）。

## 验证命令、结果及证据层级

- **静态检查 + 单元测试 + 企业包审计（代码与模块级）**：
  - `node --check desktop/app/identity.cjs desktop/app/account-models.cjs desktop/app/main.cjs`：exit 0。
  - `node --test desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/identity.test.cjs desktop/tests/updates.test.cjs tests/model-retry.test.mjs tests/account-models.test.mjs tests/naumi-context-ui.test.mjs`：88/88 PASS（覆盖 6 天离线冷/热恢复、超 7 天 fail-closed、`onAuthExpired` 仅在 401/403 触发、中文错误提示）。
  - `node scripts/audit-enterprise-package.mjs`：`PACKAGE_CLOSURE {"files":598,"status":"PASS"}`。

## 未完成项与下一步

- 本次仅完成源码合入与单测验证，**尚未**构建与发布新桌面安装包（当前线上最新版本为 `0.4.39`）。待确认发布时机后可升版至 `0.4.40`（或通过组件更新/整包发布）推送全员。
