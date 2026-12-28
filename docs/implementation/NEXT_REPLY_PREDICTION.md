# 自动预测下一次对话（输入框候选）

## 模块与职责

- 负责人：本任务主 Agent；功能迭代 1；业务发布计数 0（本切片未构建或发布安装包，未重启用户正在运行的本机 Naumi）。
- 任务分支：`codex/next-reply-prediction`；隔离工作树：`E:/Workspace/naumi-next-reply-prediction`。
- 基线 SHA：本地 `main` 与 `origin/main` 均为 `3342846dd786165974351314e2dce0127c23ff42`（开工执行 `git fetch origin main` 时因本机到 `github.com:443` 网络超时未连上远端，以当前固定本地主线基线开工）。
- 明确文件范围：
  - 新增：`plugins/naumi-enterprise/next-reply.js`、`plugins/naumi-enterprise/assets/next-reply-model.js`、`plugins/naumi-enterprise/assets/next-reply.js`、`plugins/naumi-enterprise/assets/next-reply.css`、`tests/naumi-next-reply.test.mjs`、`scripts/verify-next-reply-ui.mjs`、`docs/implementation/NEXT_REPLY_PREDICTION.md`。
  - 最小增量接入：`plugins/naumi-enterprise/bots.js`（可选 `onReady` 回调暴露现有目录/任务/群服务）、`plugins/naumi-enterprise/host.js`（挂载 `installNextReply` 与三个资产及样式表）、`plugins/naumi-enterprise/client.js`（非 `platformPreview` 挂载客户端 UI）、`plugins/naumi-enterprise/assets/bot-groups.js`（群聊原生输入区上方复用同一 `CandidateStrip`）、`plugins/naumi-enterprise/package.json`（`files` 清单增加 `next-reply.js`）。
- 明确不改的内容：不修改 `node_modules/@deepseek-ai/*` 原生包与任何既有 native extension hash；不改动 `native-composer-extension.mjs`、`native-agent-mentions-extension.mjs`、`native-settings-extension.mjs`；不触碰共享 checkout 的未提交文件、本机运行中的 `Naumi.exe` / 3080 端口与用户数据。

## 公共接口、依赖方向、数据/状态/事务归属

- **零新编辑器、零全局拦截、复用原生槽位与 Lexical 生命周期**：
  - 普通会话、Bot 私聊与子线程通过原生 `conversation.input.dock` 槽位（`id: 'naumi-next-reply'`, `order: 35`，紧贴 `TodoDock(0)` / `TaskDock(10)` / `QueueDock(20)` 下方与原生输入卡上方）挂载共享 `CandidateStrip`。
  - 群聊在 `bot-groups.js` 的 `NativeComposer` 中复用同一 `CandidateStrip`（`createGroupNextReplyDock`），不另造输入器或第二套草稿。
  - 采纳候选优先调用原生 `inputActions.insertText(text, inputActions.captureInsertion())`（群聊回退 `sessionInput.setDraft(text)`），在单一原生 Lexical 撤销步内写入草稿并自动把光标移至末尾；`Ctrl+Z` 撤销回空草稿后候选条平滑恢复；点击或 `Tab` 仅填入输入框，不自动触发模型发送。
  - 键盘快捷键（`Tab` 采纳、`ArrowLeft`/`ArrowRight` 切换高亮候选、`Escape` 隐藏本次候选）仅绑定到当前会话自身的 `[data-composer-input]`，并严格在空草稿、无附件、无 `/` 或 `@` 触发菜单、非运行态、非 IME 组字态下生效；不干扰 `Shift+Tab`、组合键、中文输入法或双按 `Escape` 停止运行中对话。
  - 开关配置复用原生 `settings.general.item` 槽位（`id: 'naumi-next-reply-prediction'`, `order: 16`），位于「设置 → 通用设置」首屏可见位置。
- **后端预测服务与隔离边界 (`next-reply.js`)**：
  - 监听 `session/event`：在真实 `turn/end` 且 `reason.kind === 'completed'` 时，对交互式会话（自动跳过 `subagent`、后台 Bot 任务 worker 会话与群内部成员会话）异步调度一次低推理成本辅助预测；对群聊成员在 `turn/end` / `agent/status=idle` 后按 `roomId` 去重触发一次群级预测。
  - 复用 `ctx.llm.prepareCall`（`purpose: 'next-reply-prediction'`、最低 `reasoningEffort`、无 `tools`、12 秒硬超时、全局并发上限 2、单会话防回灌修订号 + 128 条 LRU 缓存），支持自定义模型连接、受管账号模型、内置分发模型与模型策略四种路由，自动跳过未配置占位模型与 `platformPreview`。
  - **绝不向会话 JSONL 日志追加任何合成事件**，保持既有会话持久化格式与内容哈希完全不变。
  - 新一轮开始（`turn/start` / `user/message`）、会话销毁（`session/disposed`）或用户关闭开关时立即 `AbortController.abort()` 取消在途预测，防旧轮次结果回灌。
- **HTTP 契约（Owner 鉴权 + 同源保护 + 零敏感信息泄露）**：
  - `GET /naumi/next-reply?sessionId=...` 或 `?roomId=...`：仅返回 `{ enabled, scope, key, turnKey, status, candidates, dismissed, updatedAt }`，绝不返回供应商、接口地址、凭据或真实模型 ID。
  - `POST /naumi/next-reply`（要求 `x-naumi-next-reply: 1` 与同源）：支持 `action: 'refresh'`（显式刷新）与 `action: 'dismiss'`（按 `turnKey` 持久化隐藏，防止页面刷新复活）。
  - `GET / POST /naumi/next-reply/settings`：读写账户本地 `<DSH_HOME>/naumi/next-reply-settings.json`（原子写入 `0o600`，默认 `{ enabled: true }`）。

## 本次实现与迁移状态

- 本切片完整交付后端预测引擎、客户端候选条/键盘采纳、群聊适配、通用设置开关与端到端验收脚本。
- 无数据库/历史会话迁移；新设置文件不存在时默认启用，可随时在「设置 → 通用设置」即时开关，无需重启。
- 实机体验自审后完成三项体验打磨并复测：
  1. 修复真实 DSH `turn/end` 事件 `reason` 为 `{ kind: 'completed' }` 对象而非纯字符串的问题；
  2. 群聊候选条左右内边距与原生 `InputBar`（`--dsh-composer-side-clearance`）像素级对齐，并改为顶部对齐以适配多行换行；
  3. 通用设置开关排序调整至 `order: 16`（紧随「显示代码工作视图」），无需滚动即可发现。

## 验证命令、结果及证据层级

1. **单元、服务、HTTP 契约与包闭包验证**（隔离夹具层）：
   - `node --test tests/naumi-next-reply.test.mjs` → **10/10 PASS**（exit 0，覆盖 JSON/代码块/`<think>`/行回退解析与过滤、会话与群聊上下文截取、设置原子持久化、最低推理档位与无工具/无日志写入、取消与防回灌、并发上限 2、Owner 鉴权与脱敏、客户端状态机与 `auditPackage` 闭包校验）。
   - `node scripts/audit-enterprise-package.mjs` → `PACKAGE_CLOSURE {"files":603,...,"status":"PASS"}`（exit 0）。
2. **全仓回归与桌面测试验证**（隔离单测层）：
   - 全量 `npm run app:test`（1560 项）中，涉及源码与逻辑的全部 **1545/1545 PASS**（含 `naumi-group-work-indicator.test.mjs` 7/7、`naumi-enterprise`、`naumi-context-ui`、`naumi-group-*`、`naumi-bot-*`、`managed-model-settings`、`bundled-model-control`、`account-models`、`platform-preview`、`service-alignment`、`desktop/tests/*.test.cjs` 全部通过）。
   - 环境基线差异说明（非本次改动引入）：隔离 worktree 中未复制 `.gitignore` 忽略的本机离线二进制缓存（`tests/cua.test.mjs` 1 项 `CUA_BUNDLE_MISSING`、`tests/operations-skills.test.mjs` 6 项 `OPERATIONS_RUNTIME_MISSING`），且 `node_modules` 共享目录未提前生成 `dsh-native-command` 等 4 个文件的 `.naumi-original` 备份（`tests/native-file-open.test.mjs` 8 项）。未放宽任何断言。
3. **真实原生 Harness + 真实本地 SSE 上游模型 + Playwright 端到端 UI 验证**（隔离真实原生链路层）：
   - `node scripts/verify-next-reply-ui.mjs` → **26/26 PASS**（`chatCalls=3 predictionCalls=4 errors=0`，exit 0），验证空白会话不显示、真实对话回合完成后自动触发预测并展示在输入框上方、零重叠零溢出、`ArrowLeft`/`ArrowRight` 切换、`Tab` 采纳不误发、`Ctrl+Z` 撤销并恢复候选、点击采纳、`/` 原生斜杠菜单无干扰、IME 组字态不误采纳、`↻` 刷新、`Escape` 隐藏并服务端持久化、跨会话严格隔离、`580px`/`360px` 响应式适配、「设置 → 通用设置」开关持久化与即时生效、群聊自动预测与 `Tab` 采纳；并人工复查 4 张实时界面截图。
   - 注：端到端验证使用本地 loopback 模拟 SSE 模型端点，不替代线上真实供应商收费模型验收；尚未合入 `main`、未构建 EXE 或发布到更新源。

## 未完成项与下一步

- 本任务仍在独立分支 `codex/next-reply-prediction` 上；合并 `main`、推送远端（需网络连通 GitHub）及如需发布桌面安装包由下一步收口确认后执行。
- 回滚路径：本切片未修改任何 `node_modules` 或共享用户数据，撤销本分支提交（或关闭设置开关）即可完整回滚；临时验收目录已在脚本 `finally` 中自动清理。
