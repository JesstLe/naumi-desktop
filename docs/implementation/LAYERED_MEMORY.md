# Naumi 三层分级记忆系统（线程 / 工作区 / Bot 记忆）实现与交接

## 模块与职责

为 Naumi 建立「**全局共享 + 线程按工作区隔离 + Bot 独立可控继承**」的三层记忆系统，解决普通线程无持久化记忆、以及线程与 Bot 记忆边界不清的问题：

1. **我的记忆（全局共享，`scope: 'user'`）**：跨所有普通线程和开启继承的 Bot 共享用户长期背景与通用沟通偏好。
2. **工作区记忆（线程独立，`scope: 'workspace'`）**：按本地工作区目录规范化路径哈希（`ws:<sha256-24>`）隔离，仅该工作区内的普通线程可读可写，不会跨工作区或泄露到无关 Bot。
3. **Bot 记忆（Bot 独立，`scope: 'bot'`）**：继续由既有权威存储 `EmployeeStore`（`employees.sqlite`）独占维护，按 `botId` 严格隔离；每个 Bot 额外拥有 `inheritGlobal` 开关（默认开启），可随时关闭对「我的记忆」的继承。
4. **优先级规则**：当前轮次用户指令与工具权限 > 当前 Bot 记忆（Bot 会话）或当前工作区记忆（普通线程） > 我的记忆（全局共享）。
5. **自动获取与管理入口**：支持对话内显式口令（`记住我的偏好：…`、`全局记住：…`、`本项目记住：…`、`工作区记住：…`、`记住：…`、`忘记记忆：…`）、原生工具（`naumi_memory_search/save/forget`）、轮次结束后轻量自动提炼（默认高置信自动生效并可一键撤销，支持切换为「待我确认」或关闭），以及统一的 **设置 → 记忆** 三层管理面板与输入框上方轻提示回执条。

## 公共接口、依赖方向、数据/状态/事务归属

- **存储真源与边界**：
  - `plugins/naumi-enterprise/memory-store.js`（`MemoryStore`）：独占 `<DSH_HOME>/naumi/memory.sqlite`（WAL + `synchronous=FULL` + `0o600` + symlink 防护），负责 `user` / `workspace` 两层记忆、记忆设置（`enabled` / `autoExtract` / `extractMode`）、工作区登记表 `workspaces`、Bot 继承偏好 `bot_preferences`、审计 `events` 与幂等 `operations`。
  - `plugins/naumi-enterprise/employee-store.js`（`EmployeeStore`）：保持 `bot` 层记忆、Bot 档案、同步与维护链路的唯一权威真源，未变更其 Schema，未写入任何合成记录。
  - 跨层移动（`MemoryService.move`）采用「目标先建 + 来源软删 + 失败补偿回滚」模式，保证跨库移动（`memory.sqlite` ↔ `employees.sqlite`）一致且可审计。
- **服务端接口与运行时挂接**：
  - `plugins/naumi-enterprise/memory.js`（`MemoryService`、`createLayeredMemoryTools`、`installMemory`）：
    - 注入 `naumi:memory-policy` 与 `naumi:memory-context` 系统提示上下文；
    - 为 lead/root Agent 注册 `naumi_memory_search`、`naumi_memory_save`、`naumi_memory_forget`（严格校验 Thread/Bot 作用域边界与非 subagent 权限）；
    - 监听 `session/event`（`user/message` / `turn/start` / `turn/end`）与 `session/disposed`，执行显式指令写入及轮次后轻量提炼（`purpose: 'memory-extraction'`，最低 `reasoningEffort`，无工具调用，不写入会话 JSONL，14s 超时，全局并发上限 2，跳过子代理、后台任务、群成员会话与关闭 `autoLearning` 的 Bot）；
    - 注册本机 Owner 鉴权 + 同源头校验（`x-naumi-memory: 1`，`Cache-Control: private, no-store`）路由：`GET/POST /naumi/memory`、`GET/POST /naumi/memory/receipts`、`GET/POST /naumi/memory/settings`。
  - `plugins/naumi-enterprise/bots.js`：`installBots` 的 `onReady` 向 `host.js` 暴露 `getEmployeeStore` / `getEmployeeService` 供 `MemoryService` 委托读写 Bot 记忆。
  - `plugins/naumi-enterprise/host.js`：安装 `installMemory`、注册静态资产 `memory-model.js` / `memory.js` / `memory.css` 并注入 CSS。
  - `plugins/naumi-enterprise/package.json`：将 `memory-store.js` 与 `memory.js` 加入 `files` 发布闭包清单。
  - `desktop/scripts/prepare-runtime.mjs`：`scanRuntimeInventory` 新增 `memory.sqlite(-wal|-shm)` 隐私拦截规则，防止用户本地记忆库被打包泄露。
- **前端复用与原生扩展点**：
  - `scripts/native-settings-extension.mjs`：升级为 `Naumi employee settings presentation v3`，将 `settings.section` 白名单扩展为 `["general", "memory", "models", "mcp", "android"]`，并支持从 `v1` 与 `v2` 无损迁移回 `SETTINGS_UPSTREAM_SHA`。
  - `plugins/naumi-enterprise/assets/memory-model.js`：纯客户端 API 封装、中文错误映射、跨层移动目标计算与有界轮询回执 Store（`createMemoryReceiptStore`）。
  - `plugins/naumi-enterprise/assets/memory.js` & `memory.css`：复用原生 `settings.section`（`id: 'memory'`, `order: 15`）、`settings.section.icon` 与 `conversation.input.dock`（`id: 'naumi-memory-receipt'`, `order: 32`），保留原有 Bot 侧边栏高级管理入口不变。
  - `plugins/naumi-enterprise/client.js`：在非 `platformPreview` 模式下按需加载 `installMemoryUI`。

## 本次实现与迁移状态

- **基线提交**：`e1f26337ed614f6741c66502242e2285a32ff71b`（`origin/main`）
- **任务分支 / 工作目录**：`codex/layered-memory-system`（独立 worktree `E:/Workspace/naumi-layered-memory`）
- **明确不改的内容**：未修改 `employee-store.js` Schema、`bot-groups.js`、`bot-group-service.js`、`bot-task-*`、`native-composer-extension.mjs`、`node_modules/` 及共享工作区中他人未提交改动；未触碰本机正在运行的 `Naumi.exe`（端口 3080）。
- **迁移状态**：
  - `memory.sqlite` 为新建用户态数据库（Schema v1），首次访问自动初始化，无存量破坏性迁移。
  - `native-settings-extension.mjs` 已兼容 `v1` 和 `v2` 向上迁移至 `v3`，可逆恢复原始 `SETTINGS_UPSTREAM_SHA`。

## 验证命令、结果及证据层级

1. **单元、集成与回归测试（本机隔离临时目录 + 假 LLM）**：
   - 命令：`node --test tests/naumi-memory.test.mjs tests/naumi-settings.test.mjs tests/naumi-next-reply.test.mjs tests/naumi-employees.test.mjs tests/naumi-employee-continuity.test.mjs tests/naumi-employee-experience.test.mjs tests/naumi-memory-maintenance.test.mjs tests/naumi-enterprise.test.mjs tests/naumi-context-ui.test.mjs tests/naumi-group-work-indicator.test.mjs`
   - 结果：87/87 通过（退出码 0），覆盖 `MemoryStore` CRUD/CAS/幂等/密钥拦截/持久化、`parseExplicitMemoryInstruction`、`parseExtractedMemories` 原话落地校验、`MemoryService` 三层隔离与跨层移动、自动提炼与 `extractMode`、`naumi_memory_*` 作用域边界、Owner HTTP 鉴权/同源校验、`memory-model.js`、`native-settings-extension` v1/v2→v3 迁移、以及全部既有 Bot 记忆/连续性/预测/群聊回归。
2. **插件包闭包与桌面策略回归**：
   - 命令：`node scripts/audit-enterprise-package.mjs`；`node --test desktop/tests/policy.test.cjs desktop/tests/backend.test.cjs desktop/tests/linked-service.test.cjs`
   - 结果：包闭包校验通过，51/51 桌面测试通过（退出码 0）；`scanRuntimeInventory` 已验证拦截 `memory.sqlite(-wal|-shm)`。
3. **隔离真实 DSH Web + 本地环回 SSE 模型 + Playwright Chromium 端到端 UI 验收**：
   - 命令：`node scripts/verify-memory-ui.mjs`
   - 结果：19/19 项检查全部通过，0 个页面错误（退出码 0），覆盖：
     - 显式指令写入 → 输入框上方回执条 → 一键撤销并软删除；
     - 自然对话自动提炼工作区+全局记忆 → 回执条 `[查看]` 直达 **设置 → 记忆**；
     - **设置 → 记忆** 三层切换、密钥拦截报错、新增/置顶、工作区→全局跨层移动、Bot 记忆管理与 `继承我的全局记忆` 开关；
     - 切换「待我确认」模式 → 琥珀色建议回执条 → 行内 `[记住]` 生效；
     - 真实 LLM 请求上下文拦截验证：`workspace-alpha` 仅见 Alpha+全局、`workspace-beta` 仅见全局、Bot 开启继承见 Bot+全局且不见 Alpha、关闭继承后隐藏全局并保留 Bot 专属记忆；
     - 360px 窄屏无横向溢出，全部 7 张截图经视觉核验并完成窄屏标签与动效打磨复测。
   - **证据层级说明**：以上均在独立临时 `DSH_HOME`、随机环回端口与本地模拟 SSE 模型下完成，不代表已完成正式桌面安装包构建或已热加载到用户当前运行的 `Naumi.exe`。

## 未完成项与下一步

- **当前未执行项（超出本任务范围）**：未打包桌面端 EXE 安装程序，未重启或覆盖用户本机运行中的 `C:\Program Files\Naumi\Naumi.exe`（端口 3080）。
- **后续可选增强**：如需在已安装桌面版体验，可按项目发布流程从 `main` 重新执行 `scripts/sync-naumi.mjs` 或构建新版本安装包；如需支持「按工作区关闭全局记忆继承」或记忆导出/导入，可在现有 `workspaces` 表与 `MemoryService` 契约上增量扩展。
