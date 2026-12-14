# 2026-12-14 桌面端切换企业中台认证与 New API 动态模型下发（无内置密钥）

## 模块与职责

- 负责人：当前任务；桌面端分支 `codex/middle-platform-auth-models`，工作树 `E:/Workspace/naumi-desktop-platform-auth`；开工本地 `main` `51d159d597dfbb19d069677f36dd7aecb33499dd`，`origin/main` `ab663cc6b16d8062fea5485e6c8bf3d817544796`（保留共享目录原有未提交变更及前序 4 个本地提交）。
- 联动中台仓库：`E:/Workspace/naumi-middle-platform`（基线 `217c3cb` → 合并 `7b9cebc` + `0a8f84f`），已备份并部署上线到 64 服务器（`https://zt.naumi.top`）及同机内网桥接 `new-api-provisioner`。
- 桌面端变更范围：`desktop/app/{identity,identity-runtime,identity.js,account-models,account-model-retirement,middle-platform,platform-edition,internal-trial,main}.cjs`、`plugins/naumi-enterprise/account-models.js`、`desktop/scripts/{prepare-runtime.mjs,build-desktop.mjs,verify-staged-runtime.cjs}`、`desktop/package.json`、`desktop/tests/middle-platform-auth-models.test.cjs`、`scripts/verify-middle-platform-models.mjs` 与本文。

## 公共接口、依赖方向、数据/状态/事务归属

1. **64 同机 New API 桥接 (`new-api-provisioner`)**：
   - 运行在 64 服务器的 `proxy_default` + `naumi-zt_private` 内网（不暴露公网，强校验 `X-Provision-Secret`）。
   - 未在 New API 注册的新员工：走官方 `POST /api/user/` + `POST /api/user/login` + `GET /api/user/token` + `POST /api/token/` + `POST /api/token/:id/key` 自动建号并签发 `naumi-desktop` 专用令牌。
   - 已在 New API 注册的 158 名同名花名老员工：不改原密码、不碰原 `<花名>-default` Codex 令牌，仅补齐 `access_token` 后通过官方 `/api/token/` 复用/签发 `naumi-desktop` 专用令牌，并实测 `GET /v1/models` 返回实时可用模型列表。
   - 撤权接口 `/revoke`：调用官方 `DELETE /api/token/:id`（由 New API 同步清 Redis 缓存）及按需 `POST /api/user/manage` (`disable`)。
2. **中台后端 (`naumi-middle-platform`)**：
   - 新增 Flyway `V24__user_newapi_binding.sql`（`ai_user_newapi_binding`，AES-256-GCM 加密存令牌，单调递增 `revision`）。
   - 新增 `POST /api/open/desktop/models/bootstrap`：校验 JWT 与 `sys_user.status='0'`，调用 `new-api-provisioner`，按实时可用模型返回 `protocol: 2` / `mode: 'middle-platform-newapi'` 动态路由（保留原有 14 个模型稳定 ID 并新增 `gpt6.3astra`、`GLM Cyber`，附带 `recovery` 退役映射）。
   - 员工停用事件 `EmployeeAccessRevokedEvent` 提交后联动吊销 `naumi-desktop` 令牌并停用对应 New API 账号。
3. **桌面端 (`naumi-desktop`)**：
   - 新增无密钥版本形态 `middle-platform-models`（`npm --prefix desktop run build:middle-platform`）：`personalCredentials: false`，严禁打包 `bundled-models.json` / `embedded-models.json` / `naumi-middle-platform-auth.json`。
   - `MiddlePlatformIdentitySession` 对接 `https://zt.naumi.top`（花名/企业账号 + 密码），JWT 经 Windows DPAPI (`safeStorage`) 加密保存于主进程，fail-closed；登录成功后自动调用 `POST /api/open/desktop/models/bootstrap` 注入原生 `AccountModels` / `PiAiAdapter`（直连 `https://api.tdhcodex.com/v1`，无客户端固定输出上限），并自动以登录 JWT 绑定 `MiddlePlatformSession`（技能同步 + 在线心跳）。
   - 保持产品 UI 契约：受管模型设置页只读且仅返回模型名称与状态（无 URL / Key / wireModel）；模型选择器沿用无供应商抬头规则；`account-model-retirement.cjs` 扩展清理旧 `NAUMI_BUNDLED_*` 遗留引用。

## 本次实现与迁移状态

- 中台侧（64 服务器 `https://zt.naumi.top`）：已备份（`/opt/naumi-zt/backups/pre-newapi-provision-20261214/`）并正式上线 `V24` 与 `new-api-provisioner`，暂未推送 GitHub `origin/main`。
- 桌面端侧：已完成无密钥动态下发改造与隔离预览包验证，预览包已归档至 `E:\NaumiPreviews\middle-platform-models-20261214`（`Naumi.exe` SHA256 `7dbc6875f935bc3fd98f1e203f98803ba6084c46e110f394e543f55c09d158a0`），仅合入本地 `main`，**未推送远端、未发布更新源、未触碰本机已安装 0.4.29 客户端**。
- 本轮功能切片计数：+1；正式发版计数：0。

## 验证命令、结果及证据层级

1. **单元/集成层（中台与桥接）**：
   - `python -m unittest discover -s E:\Workspace\naumi-middle-platform\deploy\new-api-provisioner -v`：5/5 PASS。
   - `mvn -f E:\Workspace\naumi-middle-platform\zhongtai-backend\pom.xml clean package -DskipTests`：exit 0，JAR SHA256 `3bacfa62d6e11cf177fa270798b2348fbe0dd4c66b67bed7539b2ff899e4177c`。
2. **线上真实业务链路层（64 服务器 `https://zt.naumi.top` + `https://api.tdhcodex.com`）**：
   - Flyway V24 迁移 `success=1`，`new-api-provisioner` `/health` 200 OK。
   - 老员工 **`北方`**（New API `id=5`）：花名登录 200 → `bootstrap` 返回 `provisioned=existing`、`routes=16`，个人 Key 调 `https://api.tdhcodex.com/v1/models` HTTP 200（19 models），原 `北方-default` 令牌与密码未变，二次请求幂等。
   - 新员工 **`无涯`**（`userId=84`）：首次 `bootstrap` 自动注册建号返回 `provisioned=created`、`routes=16`，个人 Key 调 `https://api.tdhcodex.com/v1/models` HTTP 200，二次请求返回 `provisioned=existing` 且同 Key。
3. **单元/回归层（桌面端）**：
   - `node --test desktop/tests/identity.test.cjs desktop/tests/middle-platform*.test.cjs desktop/tests/backend.test.cjs desktop/tests/embedded-models.test.cjs tests/platform-preview.test.mjs tests/bundled-model-control.test.mjs tests/model-recovery.test.mjs tests/naumi-enterprise.test.mjs`：136/136 PASS，0 skip。
4. **真实打包 EXE 端到端层（隔离无密钥预览包）**：
   - `npm --prefix desktop run build:middle-platform`：exit 0，46,978 文件逐份哈希通过，闭包 PASS，禁用文件 0，无任何内置 URL/Key 文件。
   - `node scripts/verify-middle-platform-models.mjs`：exit 0；真实 `Naumi.exe` 打开「企业中台登录」页 → 以真实员工 `无涯` 登录 `https://zt.naumi.top` → Windows DPAPI 加密落盘 → 动态下发 16 个模型（含 `claude fable5.2` 1M、`gpt6.3astra` 272K）→ `/naumi/model-connections` 白名单脱敏通过 → `MiddlePlatformSession` 自动以登录态连通 → 退出登录自动清 DPAPI 凭据并停止后端子进程。

## 未完成项与下一步

- 尚未将正式 NSIS 安装包构建脚本的默认版本切至 `middle-platform-models` 或发布 `v0.4.30` 到更新源（待用户亲自体验 `E:\NaumiPreviews\middle-platform-models-20261214\Naumi.exe` 确认后再执行全量 4×12 + 旧版 0.4.29 覆盖升级门禁与正式发版）。
- 尚未把本轮未推送的本地 `main` 提交推送至 GitHub（待确认发版节奏后统一整合推送）。
