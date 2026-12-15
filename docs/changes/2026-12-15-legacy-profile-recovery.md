# 2026-12-15 旧版 47 账号历史会话原地无损恢复与 v0.4.33 升级准备

- 任务负责人：Antigravity
- 任务分支：`codex/legacy-profile-recovery`（worktree：`e:\Workspace\naumi-legacy-profile-recovery`）
- 基线 SHA：本地 `main` 与 `origin/main` 均为 `df5f79c62666e3282fe491ec3d3bdcc3c3b37077`
- 明确文件范围：`desktop/app/legacy-profile-migration.cjs`、`desktop/app/identity.cjs`、`desktop/app/identity-runtime.cjs`、`desktop/app/identity.html`、`desktop/app/identity.css`、`desktop/app/identity.js`、`desktop/app/preload.cjs`、`desktop/app/main.cjs`、`desktop/tests/legacy-profile-migration.test.cjs` 及 `v0.4.33` 版本文件（`CHANGELOG.md`、`desktop/package.json`、`desktop/package-lock.json`、`plugins/naumi-enterprise/product-version.js`、`plugins/naumi-enterprise/middle-platform.js`、`desktop/app/middle-platform.cjs`、`desktop/app/middle-platform-realtime.cjs`、`desktop/app/account-models.cjs`）
- 功能模块迭代计数：1

```text
模块与职责：
desktop/app/legacy-profile-migration.cjs 及 identity / main / preload 协同层：负责发现本机未认领的旧版 47 独立安装账号目录（identity-profiles/<47-hash>），经员工显式确认后将新中台账号（zt.naumi.top）原地绑定到旧目录，并无损合并升级后在临时新目录里产生的新会话与附件。

公共接口、依赖方向、数据/状态/事务归属：
- discoverLegacyProfiles(userData)：只读扫描 identity-profiles/* 中 issuer=https://47.105.59.142、subject.type=naumi-email-v1 且包含实际会话/Bot/工作区数据的非符号链接目录，返回脱敏元数据（profileId、email、sessionCount、hasBots、lastActiveAt）。
- migrateLegacyProfile({ userData, origin, publicSubject, ztProfileId, legacyProfileId, fault })：崩溃可恢复原子事务：
  1) 校验非符号链接、归属合法（旧 47 或本账号中断重试）、两侧 harness 均无存活后端 PID；
  2) no-clobber 合并 zt 新目录 sessions/ 与 attachments/ 及 storages/workspace.json（写入 workspace.pre-migration.json 备份，保留原 defaultWorkspaceId）；
  3) 原子写入 legacyRoot/identity-migration-receipt.json -> 原子更新 legacyRoot/identity-owner.json -> 原子写入 ztRoot/identity-profile-link.json。
- bindAccount(...)：仅在中台模式下读取并严格校验 identity-profile-link.json（目标非符号链接且 identity-owner.json 完全匹配当前中台主体），解析后返回原 legacyProfileId 与 legacyRoot，使 DSH workspace.json、sessions 目录名、desktop-instance.json homeHash、Bot/记忆、browser-plugins 及内置浏览器 Cookie 分区全部原样保留。
- preload.cjs 新增 migrateLegacyProfile / dismissLegacyProfile 两个白名单 IPC；main.cjs 在 boot() 恢复已登录中台态且存在未忽略的旧 47 数据时自动展示恢复页，并在运行时切换时遵循 assertAccountIdle -> performMaintenance('quiesce') -> stopBackend -> migrate -> reboot 顺序。

本次实现与迁移状态：
已完成核心迁移事务、登录勾选恢复、已升级用户启动弹窗恢复与账号管理补恢复界面及 v0.4.33 版本升级。即将合并至 main 并构建正式安装包与端到端验收。

验证命令、结果及证据层级：
1. 语法核验与打包闭包（静态/契约层）：
   node --check desktop/app/{legacy-profile-migration.cjs,identity.cjs,identity-runtime.cjs,identity.js,main.cjs,preload.cjs} -> exit 0；
   node scripts/audit-enterprise-package.mjs -> PACKAGE_CLOSURE files=598 status=PASS。
2. 单元与故障恢复测试（局部单元/集成层）：
   node --test（12 个测试文件，含新建 desktop/tests/legacy-profile-migration.test.cjs 覆盖发现、首次登录迁移、已升级用户新会话无损合并、三处故障点崩溃重试幂等、跨账号抢占拒绝、运行中后端拦截、篡改链接 fail-closed、暂不恢复后手动补恢复）-> 156/156 pass，0 fail。

未完成项与下一步：
- 合并至 main 固定基线后构建 v0.4.33 中台常驻正式版 NSIS 安装包，执行真机 E2E 验收（含旧 47 profile 打包实测）并发布带强制更新的 GitHub Release v0.4.33。
```
