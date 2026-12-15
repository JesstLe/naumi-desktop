# 2026-12-15 修复中台版仍可误入旧「连接企业」页面且无法返回

- 任务负责人：Antigravity
- 任务分支：`codex/fix-legacy-connect-screen`（worktree：`e:\Workspace\naumi-fix-connect-screen`）
- 基线 SHA：本地 `main` 与 `origin/main` 均为 `4ad8e9962ffb89feb4a52992c635f6bf5e7af8c5`
- 明确文件范围：`desktop/app/enterprise-defaults.cjs`、`desktop/app/main.cjs`、`desktop/app/preload.cjs`、`desktop/app/startup.js`、`desktop/app/connect.js`、`desktop/tests/middle-platform-auth-models.test.cjs`、`docs/changes/2026-12-15-fix-legacy-connect-screen.md`
- 功能模块迭代计数：1

```text
模块与职责：
desktop/app 启动与连接设置路由模块（enterprise-defaults.cjs、main.cjs、preload.cjs、startup.js、connect.js）：负责决定是否允许旧版 47 企业协作连接页（connect.html）及其恢复/返回行为。

公共接口、依赖方向、数据/状态/事务归属：
- enterprise-defaults.cjs 新增纯函数 legacyEnterpriseConnectionAllowed({ isolated, middlePlatformModels, authMode })，统一判定是否允许进入旧版企业地址配置页；仅 isolated 且非中台模式（!middlePlatformModels && authMode !== 'middle-platform'）返回 true。
- main.cjs 向主窗口 webPreferences.additionalArguments 透传 --naumi-middle-platform（中台版开启），并在 naumi:connection-state / naumi:connection-settings / naumi:enterprise-connect / boot() 统一遵守上述门禁；naumi:connection-state 附加 canResume: Boolean(identityRuntime?.active)；naumi:connection-resume 允许已登录或 isolated 会话直接回到 startup.html 并重新 boot()。
- preload.cjs 检测到 --naumi-middle-platform 时不再暴露 window.naumiDesktop.connectionSettings，直接复用 plugins/naumi-enterprise/client.js 既有条件渲染，在不改动 client.js 字节等价契约的前提下自动隐藏「系统连接」页中的旧版「连接设置」按钮。
- startup.js 在报错页仅当 window.naumiDesktop.connectionSettings 存在且 state.available 为真时才显示「连接设置」按钮。
- connect.js 当 !state.available && state.canResume 时自动调用 resumeWorkspace() 脱困；当 state.configured || state.canResume 时均展示「返回工作台」按钮，避免已登录用户陷入无出口页面。
- 不修改任何本地持久化配置文件格式或用户数据目录。

本次实现与迁移状态：
已完成代码修复与单元测试补充，未改动旧版 47 / 独立企业协作测试链路。本次仅合入 main 代码主线，尚未构建/发布新版安装包（线上运行版本仍为 v0.4.30）。

验证命令、结果及证据层级：
1. 静态语法与打包闭包核验（静态/打包契约层）：
   node --check desktop/app/enterprise-defaults.cjs desktop/app/main.cjs desktop/app/preload.cjs desktop/app/startup.js desktop/app/connect.js -> exit 0
   node scripts/audit-enterprise-package.mjs -> PACKAGE_CLOSURE files=598 status=PASS
2. 单元与契约测试（局部单元/集成层）：
   node --test desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/enterprise47.test.cjs desktop/tests/enterprise.test.cjs desktop/tests/workspaces.test.cjs desktop/tests/identity.test.cjs desktop/tests/host-paths.test.cjs desktop/tests/policy.test.cjs desktop/tests/updates.test.cjs desktop/tests/background-and-realtime.test.cjs tests/naumi-context-ui.test.mjs tests/desktop-update-ui.test.mjs
   结果：122/122 pass，0 fail（覆盖中台门禁、preload 条件暴露、client.js 字节等价契约、connect.js 兜底及旧版 47 回归）。

未完成项与下一步：
- 本次变更尚未打包发布至 GitHub Releases / 自动更新源；如需向终端员工推送修复，需从 main 固定提交构建并发布下一版本（如 v0.4.31）并完成真机打包验收。
- 对仍滞留在 v0.2.x 等极早期老版本的用户，需升级至新版安装包（v0.4.30 起才内置强制更新器）。
```
