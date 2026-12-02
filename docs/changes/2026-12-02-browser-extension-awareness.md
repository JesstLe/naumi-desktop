# 店透视与 Agent 的能力状态对齐

## 模块与职责

基线main9bf650c9b300610438c379fb35fa36ba2613add7，codex/browser-awareness-20261202及独立D:/NaumiBuilds/browser-awareness-20261202。只负责原生浏览器插件只读观察、Agent提示/Skill与实际包验收；不改官方插件、会员额度、用户原profile、47或NAS。共享原删除与未提交内容保留。

## 调研与接口归属

截图中Agent按通用嵌入浏览器假设答不支持扩展；当前工具和Skill没有店透视说明，BrowserTools没有插件状态读接口，而管理页有全局snapshot聚合loaded计数。基线61测试PASS；原源码三项缺口已用fake browser fixture实际复现（BASELINE_GAP.log），不靠重发用户任务重现。

复用BrowserExtensions的账号注册/原生session和Guests的当前标签、现有bridge/naumi_browser，不新建扩展加载器、不改UI。新增action=extensions，state/snapshot附扩展状态；Agent读取元数据白名单，无Cookie、账号目录、权限清单、原始错误或密钥。BrowserExtensions.agentSnapshot只匹配当前partition和真实guest.session，并与Electron getAllExtensions读回交叉确认，不复用其它工作区全局loaded计数。读操作不调用prepare/ensureDefaults/安装/启停或重载。

## 状态与迁移

Naumi内核能力、随包、安装、启用、当前标签加载、页面入口、网站登录、插件会员分别表述。required Agent context在普通线程/Bot现有prompt生命周期注入事实与观察规则，既有历史无需清空；工具description与原naumi-browser Skill同步。不靠替换模型输出掩盖旧答复。

外部Chrome/Edge插件清单不可观测则unknown，不借内置状态；旧桥接缺action、无桌面桥接、损坏注册、无当前标签保持unknown，不推断unsupported。用户停用/移除保留，官方额度无变化。网站/插件登录不由安装状态或初始占位推断。对应systemPrompt上下文是能力规则，不伪造当前加载事实或真实模型智能验收。

## 验收与发布

集中模块测试与全仓、实际原生AgentLoop+合成供应商读当前插件、真实安装包复用标准门禁。新增manifest.browserExtensionObservation=protocol1/current-tab/extensions/required-context，实际EXE门禁需三项Agent检查与installer/asar/guidance/skill/tool SHA绑定；缺回执阻止发布。0.4.24计划从固定main唯一构建，原0.4.23保留。结果随实测补录，不把本地夹具等同淘宝登录/官方会员实际业务。

## 用户可复用提示

```text
检查当前内置浏览器的店透视状态，区分已安装、启用、当前标签已加载和网页入口；再按当前页面证据核对网站与插件登录，不安装、启停或提交业务。
```

### 集中结果

基线61/61PASS，三项缺口真实复现；新增只读状态/外部/旧桥接/隐私/权限生命周期和包门禁覆盖后71/71PASS（SLICE_FINAL.log）。首轮测试用错defineTool的parameters.properties层级，原fail1保留，修正夹具断言后通过。全仓1340/1340PASS/0skip/exit0（FULL.log）。

原生桌面AgentLoop+合成供应商9checks PASS；进一步提供原0.4.23官方CRX真实副本，在当前原生标签读回店透视5.0.6 installed=true/enabled=true/loaded=true/loadState=loaded，无error，required context进入真实请求。仅本地合成页面，没有把loaded当作淘宝已登录/会员可用。首次source fixture把builtinRoot设junction，被原完整性保护正确拒绝，保留NATIVE_BUILTIN_FIRST；改为真实独立复制后NATIVE_BUILTIN9PASS，保护不降级。

完成一个完整缺陷切片（计数1），刷新主线后普通整合；实际安装包/公网和旧版更新验收继续按同一标准门禁完成并追加，不二次构建同包，不重跑真实付费请求。

### 最终包验收与外部夹具收敛

运行代码固定main9aba2a0e4fb034c92a2d9ffefd5e38d7334f77c9，0.4.24唯一installer530090000B/SHA2564d473344f363d87f3c24336d96898b0b2516a4718105bd71bc4804eb86081679。真实EXE模型4配置/12场景、浏览器13（包括新增Agent3）、原官方API51通过；真实原生Agent已读到本页店透视5.0.6 installed/enabled/loaded均true、error=null，siteLogin/pluginMembership仍not_checked，不冒称会员功能已测。

首轮标准build生成包后，既有市场/operations外部夹具第三次冷启动在DOM已就绪而main boot finally尚未设置__naumiTest时抢读，真实exit1保留BUILD_FIRST/PACKAGED_FIRST。仅修外部验证器等待真正test hook，10秒有界，不创建/伪造global，不改app或原包。新增ready延迟/缺失失败测试，相关73项PASS；同一包完整复验后结果追加。未重构第二包，未付费调用。

## 公开交付与收口

0.4.24已正式发布 https://github.com/JesstLe/naumi-desktop/releases/tag/v0.4.24 ，tag精确运行main9aba2a0e4fb034c92a2d9ffefd5e38d7334f77c9；验收器main2951b7847166540a03ea1a15b91ece4b1ef63baa只改外部脚本/测试/文档，不更改已构建installer。独立stable全46266runtime文件SHA、EXE/asar、模型4配置/12场景、浏览器13含Agent3/官方API51、市场6/commerce5/operations6严格门禁通过。同一真实EXE冷重启复验通过，未二次build。真实合法隔离账号client/service0.4.24与15目录通过，0paid；未改原profile/原程序。

公网匿名默认TLS完整GET530090000B，SHA256/SHA512及latest.yml/说明一致；旧0.4.23真实EXE同原home/会话默认更新源发现并下载24 ready，installRequested=false，原应用未安装/重启。0.4.23包保留；没有操作47/NAS或解除官方额度。

最终source快照固定2951b78，22路径SHA、MODIFIED_FILE.zip/DIFF_FILE.patch/VERIFICATION.txt/可执行ROLLBACK.sh保存在D:/NaumiDiagnostics/browser-awareness-20261202；副本rollback-source-r2真实逆转22文件、原61测试和三项缺口复现通过，修改版ZIP保持新实现。稳定交付D:/NaumiReleases/0.4.24，evidence镜像原始回执。原始失败/夹具修正分层留存，不把控制供应商原生链通过宣称所有真实模型语义或会员业务通过。普通Git合推并只清理本任务已合干净分支/worktree；先unlink两依赖junction，保留共享dirty与其他资源。纯文档收尾无新功能迭代或build。

