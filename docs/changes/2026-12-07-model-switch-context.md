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
尚待最终全仓、副本回滚、普通 main 合入及固定main的0.4.28构建/真实包验收/发布。功能迭代计数1。不擅自安装或重启原用户程序，不写47/NAS。
