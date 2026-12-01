# 指定模型的内置代理

## 模块与职责

基线 main/origin/main `ed5e79e658783d93df5621d56bfcc36e44590ec3`。独立分支 `codex/model-proxy-20261201`，工作区 `D:/NaumiBuilds/model-proxy-20261201`。本任务唯一负责传输薄适配、独立核心生命周期、构建门禁及下一版发布。共享 checkout 的原删除和未提交内容保持。

## 公共接口、依赖与状态归属

沿用 BundledModels、PiAiAdapter、原公开 stream/streamSimple 的 fetch 扩展，按 provider + opaque model + origin 精确匹配。非目标模型保留原 fetch；不设全局 dispatcher、环境代理、系统代理、TUN 或 DNS。聊天、Bot、群聊及原生摘要共用同一模型入口。

Mihomo 为独立标准 HTTP CONNECT 子进程，固定上游发行版 1.19.33/SHA，附 GPL 文本和对应源码归档。默认仅 loopback、随机端口、随机进程内认证、供应商域名白名单、其余 REJECT，不开控制API或LAN。监督进程在后端IPC断开时只终止自身子进程并清理自有临时目录。

## 实现与迁移状态

私有输入只包含用户指定订阅的选定 VLESS/Reality 节点，不包含订阅URL、其它订阅、Clash全局配置。构建与发布须显式 ack，manifest 如实记录节点凭据随包分发；凭据可能由安装包提取，不将其描述为不可提取。源代码、日志、公开说明均不含节点认证或模型Key。

现有随包模型URL/Key、目录、名称和历史不变，不恢复后台模型管理。仅新请求采用新连接规则；推理不自动重试、不双发，断流/未知终态保持。

## 验证命令、结果及证据层级

原基线：`node --test --test-concurrency=2 tests/bundled-model-control.test.mjs tests/account-models.test.mjs desktop/tests/backend.test.cjs`，58/58，exit0。原字节/日志保存在 `D:/NaumiDiagnostics/model-proxy-20261201`（受保护ACL）。

## 未完成项与下一步

待集中回归、实际核心无Clash依赖连接、真实EXE/旧版暖升级、失败和硬退出回收、副本回滚、固定main构建及公开feed验收。源码实现不等于已发布。共享47、用户原profile和原Clash不改。

用户追加 fable5.2，最终精确代理名单为 DeepSeek、GLM、Ling、fable5.2 四项；其余选项不变。私有发行输入另存 r3，不覆盖原三项诊断输入。主备选择最新良心云香港/日本，既有Clash选择不改。

## 集中验证更新

- 实际官方核心的loopback集成13项通过：四模型代理/第五直连、并发路由、503/reset不重放、取消、监听认证、核心失效及新请求恢复、后端硬退出和启动中关闭无遗留。
- 全仓1233/1233 PASS，exit0。首次完整验证缺CUA二进制及产品版本生成失败已保留；补齐本独立工作区输入后完整重验通过。
- 良心云三节点GET目录200；正式包仅香港/日本两节点。真实合成请求每次64上限：DeepSeek/Ling完整，GLM length且DONE/usage齐全；fable第一次TLS reset保留，新输入在预热收尾调整后完整。共5个独立推理尝试，无自动重试/原任务回放。
- 正式构建增加MODEL_PROXY私有输入及显式ack，原15目录不变、四个内部标识精确分流；公布前仍待真实安装包门禁。
