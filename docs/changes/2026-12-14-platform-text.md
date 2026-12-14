# 2026-12-14 企业中台单次文本命令

## 模块与职责

桌面端单独负责；codex/platform-text，E:/Workspace/naumi-desktop-platform-text。开工/收口本地 main e627d805adb262bbfe9621613bc0dc44bd578a54；origin/main ab663cc6b16d8062fea5485e6c8bf3d817544796。基于本地已合入的身份与目录切片继续，保留共享目录原有脚本删除。累计切片 2，发布 0。中台只读 efb4bfbacd339f85cdff46019618d57ada403e41。

## 公共接口、依赖与状态

DSH commands 注册 /enterprise。无参数读取模型标价，指定模型和文本时由原生命令管理输入、取消和会话回执。MiddlePlatformRuntime 走原有认证回环桥接，MiddlePlatformSession 持有凭据，主进程用系统弹窗让用户核对地址、模型、标价和单次文本。仅向 /api/open/v1/chat/completions 发送一个 user 消息及模型和 stream=false，不复制输入器、不挂入 Agent 工具清单，不访问历史和附件。

确认前后重新校验 CHAT 资格、标价和绑定。每个桌面中台会话一次只允许一个请求，进程内最近 1024 个已发送命令 ID 防重，不是跨重启幂等保证。超时、中断和未知回执均不自动重发。只展示中台 usage 与 naumi_credits，不在本地修改余额。中台未提供冻结报价，二次检查无法消除服务端变价竞态。网关仅回连通提示时仍可能扣分，明确标为失败并显示账务回执。

## 验证结果

- `node --test desktop/tests/middle-platform*.test.cjs tests/naumi-enterprise.test.mjs tests/desktop-update-ui.test.mjs tests/model-recovery.test.mjs`：63/63，无跳过。包含真实 Cordis/CommandRuntime 注册、命令记录、实际本机桥接、合成网关、取消、换绑、并发、变价、401/402/403/502、重复命令和不完整回执。
- `node scripts/audit-enterprise-package.mjs` 返回 PASS，`node --check desktop/app/main.cjs` 通过。独立 Electron 44.11.3 实测原生费用确认组件，修正窗口定位、CommandLink 触发和验证程序退出时序后，取消/确认分别 false/true，退出 0。未使用真实凭据或付费接口。

## 未完成与下一步

命令是显式单次问答，不等于原生 Agent 路由迁移。当前网关不回传工具调用和完整模型能力，保留原有模型和打包约束。尚未核验正式 EXE 的命令发现、真实企业账户扣退费及整包无密钥。待有授权且支持原生工具回执、上下文规格和多模态的接口，再切换完整会话和发行包。
