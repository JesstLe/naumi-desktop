# 2026-12-28 桌面端模型配置长期生效、中台失联零中断与热更新升级交接记录

## 模块与职责

- **模块**：
  - `desktop/app/identity.cjs`（`MiddlePlatformIdentitySession`）：默认移除 7 天本地身份硬死线，区分中台权威 JSON 撤权与代理/Cloudflare 非 JSON 拦截页，有缓存时 5s 快速超时回退本地身份。
  - `desktop/app/account-models.cjs`（`AccountModelsSession`）：中台直连个人 `api.tdhcodex.com` 令牌改为长期有效（默认 10 年安全整数 + `persistent: true`），收紧 401/403 仅认可中台权威 JSON 业务撤权（非 JSON HTML 403/代理页按瞬态故障处理绝不误杀或清缓存），新增冷启动有缓存 `fastFallback`（4s 快速试探、0 重试无感回退缓存）及 `peek()` 内存读取。
  - `desktop/app/tools.cjs`：主进程桥接 `POST /models/bootstrap` 强制开启 `allowGraceFallback: true`（修复此前 `{force:true}` 无回退在中台宕机时返回 503 的缺陷），并支持 `{cachedOnly:true}` 零网络延迟读取主进程已刷新的模型目录。
  - `desktop/app/middle-platform-realtime.cjs` + `desktop/app/main.cjs`：接入 WebSocket `MODELS_UPDATED` 推送回调与休眠/启动后后台静默同步 `syncAccountModelsSilently`，刷新成功后写入无密钥信号文件 `account-models-sync.json`。
  - `plugins/naumi-enterprise/account-models.js`：**彻底解耦对话热路径与中台连通性**——`middle-platform-newapi` 模式下 `llm/stream` 与 `resolveApiKey` 不再同步 `await client.refresh()` 阻塞用户任务，直接用本地已持有的 `sk-...` Key 直连 `api.tdhcodex.com` 并在后台静默刷新；新增 15s 轻量本地 `statSync` 监听 `account-models-sync.json`，毫秒级拉取主进程内存新模型热更新 `llm.registerAdapter`。
  - `desktop/scripts/prepare-runtime.mjs`：将 `account-models-sync.json` 加入 `scanRuntimeInventory` 禁止打包黑名单。
- **关联中台改动**：`E:\Workspace\naumi-middle-platform`（`docs/changes/2026-12-28-tdhcodex-model-sync-and-desktop-push.md`），定时同步 `api.tdhcodex.com` 模型至中台 `ai_model_provider` 并在变更时广播 `MODELS_UPDATED`。

## 公共接口、依赖方向、数据/状态/事务归属

- **安全与撤权双保险**：
  - 中台失联/超时/5xx/Cloudflare HTML 403 时，已登录员工本地 DPAPI 加密持久化的 `api.tdhcodex.com` 专属 `sk-...` Key 与模型路由长期生效、0 任务中断；
  - 员工真实离职/停用时，一方面中台通过 `new-api-provisioner /revoke` 直接在 `api.tdhcodex.com` 侧删除该员工 `naumi-desktop` Key 并停用 New API 账号，另一方面中台在线返回权威 `application/json` 401/403 业务拒绝时客户端仍立即清空本地 DPAPI 凭据与缓存并触发 `onAuthExpired` 回到登录页；
  - 损坏的 `account-models-managed.json`（`repair` 路径）仍严格要求在线中台权威确认，不把损坏状态当作离线授权。
- **跨进程热更新契约**：
  - `account-models-sync.json` 仅包含 `{ version: 1, revision, catalogRevision, updatedAt }`，不含任何令牌、密钥或 URL；
  - 子进程检测到信号更新后调用本地 `POST /models/bootstrap`（`{ cachedOnly: true, force: false }`）热替换路由表，不影响正在执行的流式回合。

## 本次实现与迁移状态

- **基线 SHA**：本地 `main` 与 `origin/main` 均为 `9d0433b4c3ec802572b038b8fb410a8c456f494e`（开工时直连 `github.com:443` 网络超时，基于本地最新 `main` 建分支）。
- **任务分支与 Worktree**：`codex/model-sync-resilience`（`E:/Workspace/naumi-desktop-model-sync-resilience`）。
- **变更文件**：
  - `desktop/app/identity.cjs`
  - `desktop/app/account-models.cjs`
  - `desktop/app/tools.cjs`
  - `desktop/app/middle-platform-realtime.cjs`
  - `desktop/app/main.cjs`
  - `plugins/naumi-enterprise/account-models.js`
  - `desktop/scripts/prepare-runtime.mjs`
  - `desktop/tests/middle-platform-auth-models.test.cjs`
  - `desktop/tests/background-and-realtime.test.cjs`
  - `tests/model-retry.test.mjs`
  - `docs/changes/2026-12-28-model-sync-resilience-and-zero-interrupt.md`
- **迁移与发版状态**：完全向后兼容既有 DPAPI 缓存与用户工作区，无需数据迁移；**尚未执行安装包构建与公开发版**（待用户确认版本号与发布时机）。
- **功能模块迭代计数**：1。

## 验证命令、结果及证据层级

1. **语法静态检查（静态层）**：
   - 命令：`node --check desktop/app/identity.cjs desktop/app/account-models.cjs desktop/app/tools.cjs desktop/app/middle-platform-realtime.cjs desktop/app/main.cjs`
   - 结果：exit 0。
2. **受影响单元与集成回归测试（单元/集成层）**：
   - 命令：`node --test desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/identity.test.cjs desktop/tests/background-and-realtime.test.cjs desktop/tests/middle-platform-contract.test.cjs desktop/tests/middle-platform-text.test.cjs tests/model-retry.test.mjs tests/account-models.test.mjs tests/model-recovery.test.mjs`
   - 结果：**106/106 PASS，0 fail，0 skip**（exit 0；新增覆盖：30 天中台失联冷/热启动零中断、Cloudflare HTML 403 不清缓存不触发撤权、`fastFallback` 0 重试秒启、桥接 `/models/bootstrap` 宕机回退与 `cachedOnly`、中台失联时热路径零阻塞直连 `api.tdhcodex.com` 完成对话流、WS `MODELS_UPDATED` + `account-models-sync.json` 热更新、打包黑名单拦截 `account-models-sync.json`）。
3. **企业包闭包审计（打包契约层）**：
   - 命令：`node scripts/audit-enterprise-package.mjs`
   - 结果：`PACKAGE_CLOSURE {"files":599,...,"status":"PASS"}`（exit 0）。
- **清理说明**：测试期间挂接的临时 `node_modules` junction 已在 `finally` 中通过 `cmd /c rmdir` 卸载，未触碰共享主目录依赖。

## 未完成项与下一步

- **待用户确认后执行**：
  1. 确认发版节奏后从 `main` 固定提交升版（如 `v0.4.45`）并执行 `build:middle-platform` 打包、真 EXE 隔离验收与发布；
  2. 待网络可访问 GitHub 时推送本地 `main` 至远端 `origin/main`。
