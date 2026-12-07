# 模型切换上下文交接

## 模块与职责
负责人：本任务唯一执行方。基线 main/origin/main `ff2e2e8f3e07597a959f0a3c87fa851c32f4dcb0`，独立分支 `codex/model-switch-context-20261207` / `C:/NaumiBuilds/model-switch-context-20261207`。仅修改受管模型切换摘要、既有本地检查点及相应集中/原生验收；共享脏内容、原会话与独立 runtime 仓库不改。

## 公共接口、依赖方向、数据/状态/事务归属
继续复用 BasicCompactionEngine 的实例 summarize hook、原生边界/令牌测量、compaction 事件与持久 Session，不覆盖原型、不另建执行器、不跳过目标窗口检查。模型切换不重发旧业务请求，不改真实路由、URL、Key 或代理。

## 调研与实现状态
“切换模型时未能整理上下文，原会话历史已保留”是 MODEL_SWITCH_COMPACTION_FAILED 的包装提示，不是历史被删。原链路在较长历史切换时强制依赖辅助模型摘要；摘要被截断、连接失败或未返回完整正文会中止切换。没有受影响用户原诊断，隔离复现只作为已证代码缺陷，不冒称其唯一实际根因。

已在至少16KiB、无显式专用摘要配置的受管切换中，复用现有有界原文检查点完成最多8KiB本地交接；先 fresh 权限核验，保留原生目标压力校验、原历史、近期 tail 与检索。检查点明确非完整语义摘要，补充有界工具文字回执并保留 UNKNOWN，不带旧工具调用或隐藏思考。多条长记录按预算共同缩放，避免早期文本挤掉最新任务。普通同模型压缩、短输入和显式专用摘要仍保留原有语义摘要及真实错误。

## 验证命令、结果及证据层级
本机私有证据目录 `C:/NaumiDiagnostics/model-switch-context-20261207`。先新增需求回归在原实现复现，再集中模块/全仓与真实 Harness/loopback/持久化重开。结果随实际执行追加，0真实供应商调用。

- 原有 context/session 两模块19/19 PASS（BASELINE.log）。新增需求回归原实现8项中5 FAIL（BASELINE_REPRO.log），真实复现截断/503/超时/空摘要阻断与工具回执未纳入检查点。
- 集中6模块61/61 PASS（MODULE_FINAL.log）。包含 fresh撤权、取消、显式配置/同模型/短输入原失败保持、UTF8/多记录预算、公用实例恢复与原生无压力预算仍拒绝且原请求头不改。
- 真实旧Harness基线8checks/9次loopback：MODEL_SWITCH_COMPACTION_FAILED与原历史79持久事件前缀保持（NATIVE_BASELINE.log）。修改后16checks/4次Host启动/12次loopback/0辅助摘要：目标切换成功、切回、跨重启cloud→bundled继续、原前缀保持、本地compaction来源持久化（NATIVE_MODIFIED.log）。
- 首轮全仓有一项 CUA_BUNDLE_MISSING，原因是隔离工作区复用驱动时多嵌套一层目录；已纠正精确本任务目录并保留原日志 FULL_FIRST.log，不改产品守卫。最终全仓结果后补。
- 版本更新后第一次全仓1419/1420，生成的 product-version.js 尚为27；经原 build-naumi-layout 正式生成器更新为28，保留 FULL_VERSION_FIRST.log。最终全仓1420/1420、0skip、exit0（FULL_FINAL.log）。非通过轮次没有覆盖或计作通过。
- 再次 fetch origin/main 仍为基线ff2e2e8，完成一项功能模块后整合，无同文件并行写入或远端写入。

## 未完成项与下一步
已完成集中/全仓、副本回滚、普通 main 合入与0.4.28实际包发布、匿名完整下载及旧版默认feed下载ready。功能迭代计数1。不擅自安装或重启原用户程序，不写47/NAS。受影响用户原会话的现场升级体验未代替其本人验收。

## 固定源码与发布闭环（2026-12-07）

- 功能提交 `6435b213804d907a5aabd4077bfc5380c32523b9` 普通合入 main `41266dcb7ee1a2067f59b38da0a7390d18b24500`；tag `v0.4.28` 精确指向该固定构建源。后续本节仅文档，不重构安装器。
- 61定向/1420全仓/19原有基线及19副本回滚测试通过；9文件原SHA或不存在状态已恢复于独立副本，实际main/修改制品保留。四工件位于私有证据目录，未向Git提交凭据/会话。
- 标准构建在安装器生成并通过选择器4×12、原生浏览器13、市场6等门禁后被T3重启取消，原exit保持null/UNKNOWN；未虚记整个npm build exit0，也未重新打包。重新pin同一安装器后，剩余Android14项独立exit0，所有既有release assertions重新通过。
- 实际安装器4个修改JS副本字节核对通过；包内Node/Harness16项、12loopback/0辅助摘要、原79持久事件前缀保持。实际新版EXE合法登录隔离副本client/service28、14目录与Agency/Android skills保持。
- 正式发布安装器 534403162B，SHA256 `e89c8563f85665340d865a2eccf98865a25d3ed65c9f7ab7571e22a5cb33445b`。匿名完整GET的bytes/SHA256/SHA512及latest.yml原字节相同；更新说明与CHANGELOG一致。实际旧0.4.27隔离EXE默认更新源发现28并完整下载至ready，未安装/重启用户原程序。
- 稳定交付 `E:/NaumiReleases/0.4.28`，47049文件逐份独立重开SHA256核对；证据 `C:/NaumiDiagnostics/model-switch-context-20261207/RELEASE_FINAL.json`。实际包扫描47047files、预期内置配置1处、非预期明文副本0、代理0。包按明确内置分发契约携带配置，不声称无Key。无签名证书，不声称已代码签名。
- 真实供应商调用/原profile/47/NAS写入均0；不重发旧任务、不清原历史、不将本地节选当完整语义摘要，不把隔离复现称受影响用户唯一根因。
