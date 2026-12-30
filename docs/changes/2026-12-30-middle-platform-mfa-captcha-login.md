# 企业中台登录完整适配钉钉 MFA、受信任设备与安全校验码（428）

## 模块与职责
- **模块**：桌面端企业中台身份认证链路（`desktop/app/identity.cjs`、`desktop/app/identity-runtime.cjs`、`desktop/app/main.cjs`、`desktop/app/preload.cjs`、`desktop/app/identity.html`、`desktop/app/identity.css`、`desktop/app/identity.js`）。
- **核心问题**：企业中台（`https://zt.naumi.top`）对管理/高权限角色或启用钉钉 MFA 的员工在未信任设备首次登录时，`POST /api/auth/login` 返回 `HTTP 200` + `{ code: 200, data: { mfaRequired: true, challengeId, expiresInSeconds, resendCooldownSeconds, trustDays, maskedTarget, reason } }`（不含 `data.token`）；旧版桌面端只检查 `data.token` 字符串，导致直接抛出 `IDENTITY_RESPONSE_INVALID` 并误报为「此地址未提供兼容的 Naumi 认证服务。」；同时未处理连续失败触发的 `code: 428` 算术安全校验码与 `429` 冷却详情。
- **负责人 / 文件范围 / 明确不改内容**：
  - 修改范围：上述 7 个桌面端认证与登录页文件 + `desktop/tests/middle-platform-auth-models.test.cjs` + 本文档。
  - 明确不改：`desktop/app/identity-style/*` 与 `desktop/app/identity-visual.js`（受 `SOURCE.json` SHA256 锁定）、旧版 47 Canvas `IdentitySession` 协议、已安装运行中的本地 `Naumi.exe` 及共享工作区其他未提交文件。

## 基线 SHA、分支与同步记录
- **基线 SHA**：`b0a514987877c9ba7e2289f00157c07ba6a32d2e`（`main` / `origin/main`）
- **任务分支 / worktree**：`codex/middle-platform-mfa-login` @ `E:\Workspace\naumi-desktop-mfa-login`

## 公共接口、依赖方向与数据/状态/事务归属
- **认证会话层（`MiddlePlatformIdentitySession` in `desktop/app/identity.cjs`）**：
  - 拥有中台 JWT（`naumi-middle-platform-auth.json`，DPAPI 加密）及受信任设备凭证库（`naumi-middle-platform-device.vault`，DPAPI 加密、按账号键索引最多保留 24 条、受 `prepare-runtime.mjs` `[^/]*\.vault` 打包隔离规则排除）。
  - `login({ account, password, captchaId?, captchaAnswer? })`：自动附带已保存的 `deviceToken` 与可选 `captchaId`/`captchaAnswer`；识别 `mfaRequired: true` 抛出带受控 `mfa` 负载的 `IDENTITY_MFA_REQUIRED`；识别 `428` 抛出带 `captcha` 的 `IDENTITY_CAPTCHA_REQUIRED`；准确透传 `401`（含升级 `captcha` 与剩余次数）、`429`（含 `retryAfterSeconds`）、`400`（`turnstileRequired` → `IDENTITY_TURNSTILE_REQUIRED`）、`503`（钉钉通道异常 → `IDENTITY_MFA_UNAVAILABLE`），过滤 HTML/JWT 等非安全文本。
  - 新增 `verifyMfa({ challengeId, code, trustDevice, accountHint })` 调用 `POST /api/auth/login/mfa-verify`，成功后加密落盘 JWT + `deviceToken`，按 `400/401/403/429` 准确区分格式错误、可重试错误（剩余次数）与会话失效/5 次耗尽（`mfaSessionExpired: true`）。
  - 新增 `resendMfa({ challengeId })` 调用 `POST /api/auth/login/mfa-resend`，处理重发与 `429` 冷却。
- **运行时状态机（`IdentityRuntime` in `desktop/app/identity-runtime.cjs`）**：
  - 仅在主进程内存中保存 `pendingMfa`（含 `challengeId`、`claimLocal`、`legacyProfileId`、过期与重发时间戳）；`status().pendingMfa` 与抛出的 `err.mfa` 严格剥离 `challengeId`，绝不跨 IPC 暴露给渲染层，也不落盘。
  - 抽取 `_completeAuthenticatedLogin()` 统一处理单步密码登录与 MFA 二次验证成功后的 `legacyAccess`、`migrateLegacyProfile` 与 `bindAccount`，保证勾选「恢复旧版账号」跨 MFA 步骤后无损完成旧版 47 历史会话迁移。
  - 新增 `verifyMfa()`、`resendMfa()`、`cancelMfa()`；`logout()` 与会话过期/耗尽时清理 `pendingMfa`；普通退出保留 `naumi-middle-platform-device.vault` 以便本机受信任免重复验证（服务端强制下线撤销后自动重新触发 MFA）。
- **IPC 与预加载桥（`desktop/app/main.cjs`、`desktop/app/preload.cjs`）**：
  - 新增仅限 `accountPage(e)` 调用的 `naumi:identity-mfa-verify`、`naumi:identity-mfa-resend`、`naumi:identity-mfa-cancel`；通过 `identityErrorPayload()` 向登录页安全透传 `detail`、`mfa`、`captcha`、`retryAfterSeconds`、`mfaSessionExpired`（同步允许 `LEGACY_PROFILE_*` 错误码透传）。
- **登录界面（`desktop/app/identity.html`、`identity.css`、`identity.js`）**：
  - 新增 `#mfa-form`（钉钉通知目标与触发原因横幅、6 位等宽数字验证码输入框 + 智能粘贴提取 6 位码、动态天数「信任此设备」勾选项、Liquid 提交按钮、60s 实时倒计时重发按钮、返回账号登录按钮与状态提示）及 `#captcha-row`（`428` 算术校验码题面 + 答案输入，触发 `428` 时保留已填密码避免重复输入）。
  - 顺带修正 `.auth-smoke .smoke-form-box label.legacy-claim` 复选框对齐样式，消除复选框与文字纵向堆叠的问题。

## 验证命令、结果及证据层级
1. **实时中台契约核验（联调层）**：
   - `GET https://zt.naumi.top/api/auth/security-config` → `{"code":200,"data":{"turnstileEnabled":false,"turnstileSiteKey":"","dingtalkMfaEnabled":true}}`；并核对 `naumi-middle-platform` Java 源码 `AuthController` / `AuthService` / `LoginSecurityService` 请求与响应契约。
2. **单元与集成测试（隔离测试层）**：
   - `node --test desktop/tests/identity.test.cjs desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/legacy-profile-migration.test.cjs desktop/tests/middle-platform-contract.test.cjs desktop/tests/middle-platform-text.test.cjs desktop/tests/backend.test.cjs` → **100/100 PASS**（新增 5 组覆盖 MFA 全流程 + 加密设备凭证 + 次日免密登录、错误重试/重发 429/5 次锁定/取消、MFA + 旧版 47 历史会话迁移、428/401 算术校验码 + 429/400/503/XSS 过滤、preload/IPC/HTML 契约及 `scanRuntimeInventory` 打包排除）。
   - `node scripts/audit-enterprise-package.mjs` → **PASS**（`643` files）。
3. **真实 Chromium 渲染与交互体验自审（隔离 UI 实操层）**：
   - 通过 Playwright 驱动真实 Chrome 加载 `desktop/app/identity.html`，逐态实测并截图核验：428 算术校验码态 → 钉钉 6 位验证码初始态 → 从钉钉通知文本粘贴提取 6 位数字 → 错码提示剩余次数并清空重聚焦 → 倒计时结束重发并切入 60s 冷却与绿色提示 → 返回账号登录保留花名与旧版恢复勾选 → 二次提交验证成功，零 console/page 错误。
   - 审查中实际发现并修复两项真实体验问题：① `maxlength="6"` 截断带中文前缀的钉钉粘贴文本（改为 `maxlength="64"` + `extractOtpCode` 精准提取 6 位码）；② `.auth-form-box label { display: grid }` 覆盖 `.legacy-claim` 导致复选框与文案纵向堆叠（提升选择器优先级改为横向对齐并适配主题勾选色）。

## 发布状态与回滚路径
- **发布状态**：本次仅合入 `main` 并推送 `origin/main`，**尚未重新打包发布桌面端安装包**；员工端已安装的 `v0.4.48` 仍为旧版，需发布新版本安装包（如 `v0.4.49`）后员工升级即可生效。
- **回滚路径**：直接 `git revert` 本次 merge commit 即可无损回退；新生成的 `naumi-middle-platform-device.vault` 不影响旧版读取 `naumi-middle-platform-auth.json`。

## 未完成项与下一步
- 如需让遇到该问题的员工（如 `清风`）立即使用，建议紧接着从 `main` 打包发布 `v0.4.49`（将同时包含上一轮模型推理等级对齐与本次中台钉钉 MFA / 校验码登录修复）。
