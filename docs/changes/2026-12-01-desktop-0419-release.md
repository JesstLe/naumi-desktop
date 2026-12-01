# Desktop 0.4.19 输出默认策略发布

## 模块与职责

本切片移除内置模型普通回答的固定请求输出上限，保留显式摘要/标题/诊断预算和供应商真实结束状态。原四模型代理、账号登录、模型目录、历史和用户原profile不变。

## 接口、依赖与状态归属

通过公开PiAiAdapter模型描述和供应商onPayload扩展实现；不修改上游SDK私有状态。原生adapterDefaults标记在旧会话下一次请求时重新解析默认值，旧请求历史不回写。普通OpenAI协议请求省略max_tokens/max_completion_tokens/max_output_tokens；不是无限输出或无限上下文承诺。

## 固定源码、构建与发布

- 运行包从当时main固定`630cb602a5c8c693a820bfcbdffb36bec095cbbc`构建；原始完整构建生成包后，首次门禁把标题生成4096预算误分类，exit1原样保留，未发布失败候选。
- 门禁修正固定`03e95f38aa4c60ab20ec5179a7b46f008123a1cb`；相对运行源码只改未打包的`model-proxy-distribution.mjs`和对应测试。应用/核心/安装器字节未修改。相同安装器重新执行完整真实包门禁通过，不把首次build exit1改成exit0。
- 已发布 <https://github.com/JesstLe/naumi-desktop/releases/tag/v0.4.19>；tag指向实际运行包源码630cb60。
- 安装器527628431B，SHA256 `f314cb77f388664fd42f5a575a278490b64f3b1d42fcc78cd07be797868a9721`。现有构建无Authenticode证书，不把hash当签名。
- 稳定交付`D:/NaumiReleases/0.4.19`，0.4.18完整保留。未安装或重启用户原客户端。

## 验证结果及层级

- 原47测试通过；最终1244/1244全仓、0skip、exit0。12文件最终独立副本恢复原字节后47项再次通过。
- 原生Host大历史/摘要/模型切换/跨重启接续12checks/13本地请求通过，0真实供应商调用。
- 真实安装包4种配置、共12场景，41本地推理通过；其中23个普通回答请求无固定输出字段，3个旧版请求有旧上限并在同会话升级接续后去掉。原生标题的4096预算单列，不误作普通回答。
- 实际新EXE合法账号会话副本启动：client/service0.4.19、目录15、本地bundled模式通过，0模型调用，原profile0写。
- 两个独立合成供应商尝试：首条TLS reset未取得HTTP，保留原UUID不重试；另一个备线/新输入请求HTTP200，未发送输出上限字段，stop+DONE+usage完整（46输出token）。不冒称长输出无上游限制。
- 45692运行文件逐项hash与manifest一致；凭据只在两个预期defaults资源，Git/日志/EXE/asar无意外明文副本。
- 发布上传201、GitHub资产digest/notes/tag重开一致。匿名GitHub302后，以默认TLS进行CDN完整GET，字节/SHA256/SHA512与公开latest.yml一致；未改系统网络。此前独立代理GET握手失败保留。

## 明确保留的未完成验收

旧0.4.18真实EXE隔离会话使用未改默认更新源，已发现0.4.19并开始下载，但限时检查结束仍downloading，exit1；未记ready或已安装，partial保留，测试进程已正常退出。默认镜像下载速度问题不混为输出策略失败，也不在本轮扩大修改更新器。直接公开安装包已有完整GET校验。

证据`D:/NaumiReleases/0.4.19/evidence/`；私有原始诊断`D:/NaumiDiagnostics/output-default-20261201`。四工件、原/改/回滚命令和实际字面输出详见VERIFICATION.txt。后续文档提交不重建或改写已发布包。
