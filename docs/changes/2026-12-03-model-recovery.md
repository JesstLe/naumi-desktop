# 2026-12-03 内置模型退役与请求恢复

## 模块与职责
负责人：本任务唯一执行方。分支 `codex/model-recovery-20261203`，隔离目录 `D:/NaumiBuilds/model-recovery-20261203`。开工和再次 fetch 的 main/origin main 为 `94739460312d16daebff55512fffa89259eab259`。共享 checkout 既有删除及未跟踪证据保持，嵌套 reasoning 仓库保持。

## 公共接口、依赖方向、数据/状态/事务归属
复用 BundledModels、PiAiAdapter、原生 AgentModel.select / AgentLoop / Session、现有真实 EXE 分发门禁。发行包私有输入负责 14 个有效模型及明确的退役替换 policy；不改 URL/Key，不重新启用后台 catalog/bootstrap/gateway。只对明确退役项迁至 Fable，其他有效 Session 选择不受全局默认变化影响。

请求关联位于当前账号 DSH_HOME/naumi/model-requests.sqlite，0600/WAL，不含消息、提示词、附件、Cookie、Key 或错误原 JSON。元数据关联诊断 UUID、Session、turn/序号、当次冻结的真实 route、HTTP 状态及上游请求编号。此诊断事实不改写 UI 显示名，不进入公共 Git 或分发包。请求头 X-Naumi-Request-Id 与该 UUID 一致。直接 stream 和原生 prepareCall.stream 共用同一观测入口。

## 本次实现与迁移状态
- 新 recovery.version=1，显式 fallback/retired/replacement 均通过 schema；退役项移出目录，不把旧显示项静默重定向成仍存在的另一型号。
- 冷 resume / agent created 在原生请求配置固定前追加 model/selection；插件迁移说明使用 appendPluginRecord 的 ignorable 记录，旧 header、消息和历史不重写。有效选择原样保持。
- 缺渠道503、限流429、授权失败、上游502/其他5xx、连接中断分开呈现。公开 LlmError 不挂原始 cause，防 errorChain 重新泄露原 JSON。保留诊断编号及真实状态，不自动 retry/fallback。
- PiAiAdapter 的 error finish chunk 也作为失败处理；断流/取消/中断结果保留 UNKNOWN，发出前记录失败则不发送。先持久化 UNKNOWN/dispatch 阶段再允许传输；终态记录失败不诱导用户重复已完成请求，原 durable UNKNOWN 保留。
- 真实上一版 EXE 使用自己的旧目录暖机退役 Session 和有效 Astra Session；同 home 新 EXE 自动迁移前者，后者即使默认是 Fable 仍保留。原新目录 wire proof 只统计新 EXE，请求旧 wire 的暖机证据单独保留而非删除。
- modelRecovery 分发门禁绑定本次 installer/四个运行模块的 SHA，覆盖三个暖缓存/linked 升级及真实 AgentLoop 分类失败；缺证据禁止 publish。

## 验证命令、结果及证据层级
本地私有证据：`D:/NaumiDiagnostics/model-recovery-20261203/`。不含真实付费模型请求，不重放受影响用户历史。
- 原基线四模块：38/38 PASS，BASELINE.log。
- 第一轮 47 项发现 SDK error finish 问题后修复；SLICE_R2.log 47/47 PASS。
- 第二轮增加 native Session 恢复测试，暴露夹具 request/header reason 不合法，改为 SDK initial；保留 SLICE_R3/NATIVE_SLICE 原失败。
- 实际 AgentLoop + JSONL cold resume + loopback HTTP + PiAiAdapter：NATIVE_R2.log 1/1 PASS，检查迁移、原 header、503/502/429/trace UUID/turn/end 及无自动重试。
- 新私有构建输入经新 validator 重开：14 models/recovery1；准确 SHA 在受保护 PRIVATE_INPUT_PIN.json。其他有效 route/key/url 均保持。
- 集中全仓、四产物和副本回滚、固定 main、真实包、发布与 updater 尚待本切片后续记录；不把本地测试记为已上线。

## 未完成项与下一步
集中回归后正常合 main/push；仅从固定 main 唯一构建0.4.25，通过旧EXE升级与错误分层门禁、包内敏感文件扫描，发布并验证公开全量下载及旧24默认feed下载ready；不安装/重启用户原客户端，不改47/NAS/旧sidecar。上游拥塞/限流属于实际外部状态，客户端分类与迁移修复不代表供应商已无故障。迭代计数：1个完整模型恢复切片，文档不另计。

集中验证补充：FULL_FINAL.log 全仓1356/1356 PASS（以实际结束回执为准），slice/native见对应日志。代码审查另覆盖在 finish chunk 后结束消费仍记完成、dispatch持久化失败禁止网络，以及进程重开后 UNKNOWN 保持；原失败日志全部保留。当前尚未构建发布。
