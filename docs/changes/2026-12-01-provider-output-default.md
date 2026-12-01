# 内置模型普通回答不再附加固定输出上限

## 模块与职责

用户要求移除输出上限，而不是隐藏截断提示。基线`0e4538f2affa5030a79717647fcb4f5776981c35`，独立分支`codex/provider-output-default-20261201`，工作区`D:/NaumiBuilds/output-default-20261201`。本切片仅模型请求默认预算、包验收与下一版发布；共享checkout原删除及其它未提交内容保留。

## 公共接口、依赖、状态归属

复用PiAiAdapter及供应商公开`onPayload`钩子，普通内置OpenAI协议请求不发送`max_tokens`、`max_completion_tokens`、`max_output_tokens`。不拦截全局fetch、不改SDK私有状态。模型上下文/能力元数据仍用于原生上下文规划；这不是无限上下文或无限生成的承诺。

显式caller maxTokens（内部摘要、诊断等）保留原值；个人配置、旧云模型和Anthropic必填参数不变。四模型代理与本地目录保持。供应商返回length仍保留真实max-tokens状态，不改写成stop；不自动重发或接续付费任务，不改历史。

## 本次实现与迁移状态

固定版本manifest声明`modelControl.outputLimit=provider-default`。真实包门禁检查普通会话五个选项（四代理+一原路径）实际出站参数均无固定上限，而不是仅检查UI。旧包、摘要显式预算分别验证。

## 验证命令、结果及证据层级

基线`node --test --test-concurrency=2 tests/bundled-model-control.test.mjs tests/account-models.test.mjs tests/model-proxy.test.mjs tests/session-routing-identity.test.mjs`，47/47通过，exit0。使用固定官方core做本地网络夹具，0真实模型调用。四工件与私有回执在`D:/NaumiDiagnostics/output-default-20261201`。

## 未完成项与下一步

集中原生SDK/全仓、上下文接续、实际EXE请求与暖升级、独立副本回滚后，固定main构建发布。供应商未设置参数时的默认值/自身硬限由供应商决定，不声称被客户端取消。

## 集中回归

- 原安装0.4.18原生adapter本地捕获：max_completion_tokens=16384；修改后同一原生调用参数三种上限字段均缺省，0网络调用。
- 集中56项通过；补发布门禁后完整1243/1243、0skip、exit0。
- 原生Host大历史与跨重启接续12 checks/13 fixture requests通过，旧UNKNOWN/历史不改。原生引擎已有adapterDefaults来源标记；不再声明defaultMaxTokens后，旧的适配器默认值会在后续请求重新解析，不需要改写历史头。
- 一个新的fable真实最小合成请求已确认构造无上限字段，但TLS ECONNRESET发生在取得HTTP响应前；保留原UUID，未重试，不宣称这次取得供应商成功结果。
