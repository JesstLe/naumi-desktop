# 2026-12-16 企业中台凭据长周期静默刷新与 24h 故障容错

- 任务负责人：Antigravity
- 任务分支：`codex/resilient-auth-models`（worktree：`e:\Workspace\naumi-resilient-auth-models`）
- 基线 SHA：本地 `main` 与 `origin/main` 均为 `5aa8cb4a9ea69cd6f19967ed058f1d47f67ade34`
- 明确文件范围：`desktop/app/identity.cjs`、`desktop/app/account-models.cjs`、`plugins/naumi-enterprise/account-models.js`、`desktop/app/main.cjs`、`desktop/tests/middle-platform-auth-models.test.cjs`、`tests/model-retry.test.mjs`、`docs/changes/2026-12-16-resilient-auth-models.md`
- 功能模块迭代计数：1

```text
模块与职责：
desktop/app/identity.cjs、desktop/app/account-models.cjs、plugins/naumi-enterprise/account-models.js 与 desktop/app/main.cjs：将中台个人 New API Key 的刷新频率与中台故障容错解耦，避免每 4 分钟高频轮询或中台短时故障导致全员客户端停摆，同时保持 401/403 立即撤权与 DPAPI 加密隔离。

公共接口、依赖方向、数据/状态/事务归属：
- 无需中台服务端改动即可生效；同时客户端对中台下发 expiresAt 的上限放宽至 24 小时 + 10 分钟，向前兼容后续中台调长 TTL。
- desktop/app/identity.cjs（MiddlePlatformIdentitySession）：在 naumi-middle-platform-auth.json 中额外保存 DPAPI 加密的 userCache（{ version: 1, origin, user, verifiedAt }），inspect() 仍优先请求 /api/auth/me；仅在网络超时/5xx 且 24 小时宽限内回退缓存，401/403 立即删文件撤权。旧版 Canvas（IdentitySession）行为不变。
- desktop/app/account-models.cjs（AccountModelsSession）：
  - 中台模式每 1 小时软刷新（nextRefreshAt = max(expiresAt, now + 1h)）、24 小时故障宽限（graceUntil = max(expiresAt, now + 24h)）、故障期间 5 分钟退避冷却（outageCooldownMs）；
  - 通过 safeStorage 将最新中台模型目录与个人 Key 加密持久化到 active.root/account-models-cache.vault（无明文 sk- 落盘），供冷启动 allowGraceFallback: true 时在中台 5xx/超时下应急启动；
  - 收到 401/403 或用户登出（clearCache）立即清空内存与 account-models-cache.vault。
- plugins/naumi-enterprise/account-models.js（AccountModels / installModelClient）：
  - middle-platform-newapi 后台定时检查从 60 秒调整为 15 分钟，且在 1 小时 nextRefreshAt 内不发任何桥接/网络请求；
  - 故障宽限期内使用 5 分钟退避冷却，保证日常对话 0 额外延迟；超 24 小时宽限仍严格抛出 ACCOUNT_MODEL_REFRESH_TIMEOUT。
- desktop/app/main.cjs：向 AccountModelsSession 注入 safeStorage，boot() 启用 allowGraceFallback: true，logout() 清理 cache.vault，休眠唤醒触发非阻塞静默刷新。

本次实现与迁移状态：
已完成代码实现、全量回归与新增边界测试。本次仅合入 main 代码主线，尚未打包发布新安装包（线上运行版本仍为 v0.4.34）。

验证命令、结果及证据层级：
1. 静态语法与包闭包核验（静态/打包契约层）：
   node --check desktop/app/{identity.cjs,account-models.cjs,main.cjs} plugins/naumi-enterprise/account-models.js -> exit 0；
   node scripts/audit-enterprise-package.mjs -> PACKAGE_CLOSURE files=598 status=PASS。
2. 单元与集成测试（局部单元/集成层）：
   node --test desktop/tests/middle-platform-auth-models.test.cjs tests/model-retry.test.mjs tests/account-models.test.mjs desktop/tests/identity.test.cjs desktop/tests/legacy-profile-migration.test.cjs desktop/tests/background-and-realtime.test.cjs desktop/tests/middle-platform-contract.test.cjs desktop/tests/middle-platform-text.test.cjs
   结果：76/76 pass，0 fail（覆盖 1h 静默刷新、24h 中台宕机冷/热启动 DPAPI 兜底、5m 故障冷却零延迟、24h 服务端 expiresAt 兼容、401/403 立即清缓存撤权及超 24h fail-closed）。

未完成项与下一步：
- 如需推送给全体员工，可从 main 固定基线构建并发布 v0.4.35。
```
