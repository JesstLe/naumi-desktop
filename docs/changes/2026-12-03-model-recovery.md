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

## 真实包与发布收尾
- 运行源码：main `fb312137850946b4700c90e771bf64d71170d7cf`；构建后仅验证脚本/测试修正整合至 `21c161a1b9b8b7125c21bf8b00d173c2d36c09cc`，后者三条路径逐项差异核验，不重建或更改已固定运行包。
- 构建生成46270个运行文件；安装器530101025B，SHA256 `faa5938c6c699e11e4af2364fb88ea8037e8ac9f08f89d0c2595c44315c32bad`。签名证书本机未配置，使用原标准构建链，不宣称代码签名。
- 首次标准构建exit1发生在构建完成后的新门禁，不覆盖原BUILD_EXIT。实际发现并修复三项验证器问题：native notice追加后不能只看最后user定位故障；原生结构化error外壳不等于上游原JSON泄露；renderer出现不能代替主进程backend就绪。各原失败回执及未公开包SHA保留。
- `PACKAGED_R4.log` 完整实际EXE门禁PASS：四配置×十二场景、94次loopback推理、0真实供应商调用；三个真实旧24同home暖缓存/linked升级均将退役Session迁Fable，原header逐字节保持，有效Astra不随默认改变，四类失败均在真实turn/end中带诊断编号并关联本地trace，绝不重试。
- `OTHER_PACKAGE_GATES.log` PASS：浏览器13（含agent3）/官方扩展API51、市场6、commerce5、operations6。包中无代理模块、无后台模型管理请求；14目录/13image+1text。
- 实际账号隔离副本启动client/service25、设置页14模型均configured；不使用原用户profile，0paid。`ACTUAL_0425_PUBLIC.json`。
- `PACKAGE_SECRET_SCAN.json` 46346文件PASS：真实模型凭据仅在预期bundled资源中，Git/日志/其他运行文件无意外副本；不宣称包不带Key。稳定目录 `D:/NaumiReleases/0.4.25` 全inventory读回及所有发布guard PASS，错误恢复proof损坏负例确实阻断publish。
- 集中全仓新增17测试后的`FULL_SERIALIZED.log` 1359/1359 PASS。此前与真实EXE并发时旧hotfix测试真实触发HOTFIX_CLOSE_NAUMI_FIRST而非预期坏文件错误，保留FULL_RELEASE的1358/1359失败，不改既有保护门禁，待自身EXE测试结束串行重跑全通过。模型专项最终55/55 PASS；最终副本回滚19路径/原hash恢复、38/38原测试PASS；修改包保持。
- 2026-12-03T01:58:38Z 正式发布 https://github.com/JesstLe/naumi-desktop/releases/tag/v0.4.25 ，tag精确运行源码fb31213；匿名完整GET bytes/SHA256/SHA512与feed/说明逐字节一致，PUBLIC_DOWNLOAD PASS。真实旧0.4.24默认feed已检测并完整下载0.4.25，SHA512校验后ready；ACTUAL_PREVIOUS_UPDATER PASS，未发起install/重启原程序。
- 无47/NAS/sidecar/中央配置写，不回放客户原失败/UNKNOWN，不把供应商过载/限流声称为客户端已消除。

