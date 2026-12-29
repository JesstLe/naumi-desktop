# 2026-12-29 模型推理等级与上游供应商对齐

## 模块与职责

- **模块**：
  - `plugins/naumi-enterprise/official-reasoning-specs.json`：扩充并按 2026-12-29 上游官方最新文档核验 60+ 主流推理模型规格（Anthropic Claude Fable 5/5.1/5.2、Mythos 5/5.1/5.2、Opus 5.6/5.5/5/4.8/4.7/4.6/4.5、Sonnet 5.6/5.5/5/4.6、Haiku 5.5；OpenAI GPT-6.3 Astra、GPT-6.2 Astra/Sol、GPT-6.1 Sol/Terra、GPT-6 Astra/Sol/Luna、GPT-5.6 Sol/Terra/Luna/Cyber、GPT-5.5/5.4/5.3/5.2/5.1/5 及 o1/o3/o4-mini；DeepSeek V4.1 Flash / V4 Flash / V4 Pro / Flash；Z.AI GLM-5.4 / 5.3 / 5.3-Flash / 5.2；Kimi K3 / K3.1 Pro；MiniMax M3.1 Flash；xAI Grok 4.7/4.6/4.5/4.3；Google Gemini 4 Argon / 3.8~3.5 Flash / 3.1 Pro）。
  - `plugins/naumi-enterprise/model-reasoning.js`：统一推理档位解析器——新增已知厂商前缀规范化（如 `deepseek/deepseek-v4.1-flash`、`z-ai/glm-5.3-flash`、`anthropic/claude-fable-5.2`，严禁对未知自定义后缀如 `-uncensored`、`[1M]` 模糊猜测）、`effortsToThinkingLevelMap`、`supportedThinkingLevels`、`resolveAccountModelReasoning`（优先显式路由声明 → 官方精确表 → `@earendil-works/pi-ai/providers/all` 内置精确目录回退）。
  - `plugins/naumi-enterprise/account-models.js` + `plugins/naumi-enterprise/bundled-models.js`：修复受管/企业中台/内置模型 `accountProfiles()` 缺失 `thinkingLevelMap`、缺失 `preserveReasoningDefault: true`、忽略显式 `reasoningEfforts` 以及 `anthropic-messages` 缺失 `forceAdaptiveThinking`/`supportsTemperature: false` 的根因；并在 `select(agent)` 与 `ready` 默认选择恢复路径中清理升级前遗留的失效 `reasoningEffort`（如旧版保存的 `minimal` 或不允许关闭模型上的 `off`），防止升级后触发 `UNSUPPORTED_REASONING_EFFORT`。
  - `plugins/naumi-enterprise/handoff.js`：修复 `selectLowestReasoningEffort` 仅读取旧数组 `model.reasoningEfforts` 而不读取原生 `model.reasoning.efforts` 的缺陷。
  - `plugins/naumi-enterprise/harness-bridge.js` + `harnesses.js` + `harness-runners.js`：多引擎协议桥在 Anthropic ↔ OpenAI Chat Completions ↔ OpenAI Responses ↔ Gemini 协议互转时透传推理努力等级；并在外挂 CLI（Claude Code `--effort`、Codex `--effort`、Pi `--thinking`、OMP `--thinking=` 及隔离 `models.json`）透传会话推理档位与 `thinkingLevelMap`。
- **负责人、文件范围与明确不改的内容**：
  - 负责人：当前任务。
  - 仅改动上述 8 个业务文件、`tests/naumi-model-reasoning.test.mjs` 与本文。
  - 保持受管模型设置页隐私白名单契约不变（仅暴露模型显示名与已配置状态，不泄露供应商/URL/协议/`wireModel`/密钥）；保持模型选择器无供应商抬头规则；不触碰共享主目录未提交变更，不重启本机运行中的 `Naumi.exe`。

## 基线、分支与同步记录

- 基线 SHA：本地 `main` 与 `origin/main` 均为 `1200bc0012853906eac061d42180a2e10cc3be96`。
- 任务分支：`codex/align-model-reasoning-levels`；独立 worktree：`E:\Workspace\naumi-desktop-reasoning-align`。
- 功能迭代计数：+1（文档修改不另计）。

## 公共接口、依赖方向与数据/状态/事务归属

- **复用链路**：完全复用既有 `dsh-llm-pi-ai` 的 `PiAiAdapter`、`getSupportedThinkingLevels`、`scripts/native-reasoning-extension.mjs` 的 `preserveReasoningDefault` 扩展，以及原生 `ModelSelect` 推理档位选择器与 Session `model/selection` 持久化，不新增全局拦截或第二套选择器。
- **网关协议安全边界**：
  - 经由 `openai-completions`（如企业中台 `api.tdhcodex.com`）转发时，保持标准 OpenAI `reasoning_effort` 线协议，绝不强行注入仅适用厂商直连的 `thinkingFormat: "zai"` / `"openrouter"`，避免“供应商默认”误发 `thinking: { type: "disabled" }` 导致 400。
  - 经由 `anthropic-messages` 转发时，自动为自适应思考模型补齐 `compat.forceAdaptiveThinking: true`（及上游要求时的 `supportsTemperature: false`），避免发送已弃用的 `budget_tokens`。
  - 通过 `preserveReasoningDefault: true` 确保“供应商默认”（未显式选档位）不发送 `reasoning_effort: "none"` / `thinking: { type: "disabled" }`，仅在用户显式选择关闭且该模型允许关闭时才下发关闭参数。

## 本次实现、兼容与迁移状态

- **向后兼容与旧会话保护**：对已升级用户的既有会话，若历史持久化了对齐后不再支持的 `reasoningEffort`（例如旧版在 `claude-fable-5-2` / `gpt-6.3-astra` 上选过的 `minimal` 或 `off`），`AccountModels.select(agent)`、`BundledModels.select(agent)` 与 `ready` 会在启动/恢复时自动清除该失效档位回到“供应商默认”，不改变所选模型、不触发切模型提示、不重写历史消息。
- **中台联动说明**：本次改造在 Naumi 桌面端已可自洽对齐所有中台当前下发且 `supports_reasoning=1` 的模型；中台仓库 `E:\Workspace\naumi-middle-platform` 另有两点可选增强（本次未修改部署）：① `TdhCodexModelSyncService.CURATED_MODELS` 中 `inclusionai/ling-3.1-flash` 与 `glm-cyber` 当前标记为 `supportsReasoning=false`；② `inferModelDefaults` 仅匹配 `r1/o1/o3/o4/claude/gpt-5/gpt-6/deepseek-v4`，尚未覆盖新同步的 `glm-5/kimi/minimax/gemini/grok/mimo`。如需中台对新同步模型也自动开启推理，可后续在中台补齐并发布。

## 验证命令、结果及证据层级

1. **单元与集成回归层**（隔离 worktree + 真实固定版 `PiAiAdapter` + 本地 HTTP 线协议抓包）：
   - 命令：`node --test tests/naumi-model-reasoning.test.mjs tests/account-models.test.mjs tests/account-model-availability.test.mjs tests/account-model-stream.test.mjs tests/account-model-takeover.test.mjs tests/bundled-model-control.test.mjs tests/managed-model-settings.test.mjs tests/naumi-model-connections.test.mjs tests/naumi-model-specs.test.mjs tests/naumi-model-policy.test.mjs tests/naumi-model-discovery.test.mjs tests/model-output-policy.test.mjs tests/model-retry.test.mjs tests/model-recovery.test.mjs tests/model-picker-distribution.test.mjs tests/harnesses.test.mjs tests/handoff.test.mjs desktop/tests/middle-platform-auth-models.test.cjs`
   - 结果：**186/186 PASS，0 fail，0 skip**（exit 0）。覆盖：官方规格校验、厂商前缀规范化、受管不透明路由对齐（`claude-fable-5-2`、`gpt-6.3-astra`、`gpt-6-sol`、`deepseek/deepseek-v4.1-flash`、`z-ai/glm-5.3-flash`）、“供应商默认”不发 `none`、显式 `off`/`xhigh`/`max` 精确线协议、不支持档位拦截（0 上游请求）、旧会话失效档位自动恢复、`pi-ai` 内置目录回退、多引擎桥四协议推理等级透传、受管设置脱敏白名单。
2. **企业包闭包审计层**：
   - 命令：`node scripts/audit-enterprise-package.mjs`
   - 结果：`PACKAGE_CLOSURE {"files":643,...,"status":"PASS"}`（exit 0）。
3. **发布状态边界**：
   - 本次完成代码实现、单元/集成/线协议验证、包闭包审计、合入 `main` 并推送 `origin/main`；**尚未构建新的桌面安装包或发布 GitHub Release**（本机已运行的 `v0.4.48` 客户端未受影响，需后续按发版流程打包发布才会在线上客户端生效）。

## 回滚路径与资源清理

- 回滚：可对合并提交执行 `git revert -m 1 <merge-sha>`，无数据库或不可逆数据迁移。
- 临时资源：已卸载 worktree 临时 `node_modules` junction 并清理临时 `runtime/` 与独立 worktree/分支，主目录未提交内容保持原样。

## 未完成项与下一步

- 如需立即推送给全员桌面端，可基于最新 `main` 按正式发版流程升版构建安装包并发布 Release。
- 如需让企业中台新同步的 `glm-5`/`kimi`/`gemini`/`grok`/`minimax` 以及 `glm-cyber`/`ling-3.1-flash` 也默认开启推理，可后续在 `E:\Workspace\naumi-middle-platform` 更新 `TdhCodexModelSyncService.java` 并部署中台。
