# 在对话中发布自己的市场作品

## 模块与职责

基线 main/origin/main `313d32edf0c629ac270a57eb158a17185ddd0bc1`。独立 `codex/chat-market-publish-20261201`，`D:/NaumiBuilds/chat-market-publish-20261201`；唯一负责当前对话发布工具、账号绑定、明确文件打包、持久回执及集中验收。共享checkout原删除不改。原生输入区/导航/市场UI保持，不新增第二套发布页面。

## 公共接口、依赖方向、状态与事务归属

- `market-package.js`抽取原`package-market.mjs`明确清单打包能力，CLI及对话复用。只读Agent当前workspace内指定目录的`naumi.market.json`/files或已打包`.naumi-plugin.json`；拒绝链接/越界、私密保留文件、已知密钥、重复路径、过大/坏编码。不递归全盘，不执行待发布代码，不携带聊天、Cookie或作者权限。
- `market-tools.js`通过原生tools/systemPrompt注册准备、发布、查询三工具，Bot/普通线程共用；写操作仅lead/root Session，受已有工具/员工执行门禁。用户明确请求发布才调用，目标含糊先在聊天澄清；不要求新增手动上传步骤。
- `MarketPublisher`本地account-home SQLite只拥有预览快照与发布状态，不写中央metadata或账号/角色。预览30分钟有效，固定digest，最多100条未使用有效预览，过期未使用预览自动清理，已提交快照/回执保留；单包仍2MiB/100files。远端作者、draft revision CAS、版本不可覆盖仍由现有MarketStore负责。
- 原`DesktopMarketTransport → token loopback bridge → MarketSession → 当前Chromium账号市场origin`保持；descriptor新增`accountBinding`，每条准备后请求携带expectedAccount，主进程发包前核对。跨账号、跨Session、切换在途响应拒绝，凭据不进工具/模型/制品。旧桌面无binding时明确要求更新，不降级成未绑定发布。
- `naumi_market_prepare`返回文件名/字节/hash、能力和真实作者，不上传；`naumi_market_publish`沿现成`drafts → publish → GET detail`执行；`naumi_market_publication`只GET核验。没有新增远端endpoint/schema/unit/Nginx，不需要47变更窗。

## 故障、并发与迁移

本地发布intent在每次远端写前持久化。相同UUID或相同账号/内容新UUID不重复提交；SQLite CAS避免并发多写。取消/失联分别保留`UNKNOWN_DRAFT/UNKNOWN_PUBLISH`，不自动重发或改成功。明确draft已ACK且publish未开始时，用户显式重复原UUID可继续尚未开始的阶段，不重存草稿。release已ACK、readback失败记`COMMITTED_VERIFY_PENDING`，后续仅GET验证。未取得原发布回执的UNKNOWN不凭相似标题猜成功。下架的已提交版本记`COMMITTED_NOT_VISIBLE`，不谎称公开。

## 验证命令、结果与证据层级

- 原市场22项PASS。
- 首轮模块35项PASS：快照/当前作者、两阶段、去重、跨Session/账号、源文件防护、失联不重放、提交后核验、版本冲突、并发和取消接续。
- 实际旧Host `verify-market-chat.mjs --baseline --source-root=E:/Workspace/naumi-desktop`：2checks PASS，真实工具目录缺少三工具、零市场写；0真实模型请求。
- 修改Host原生会话链路与最终集中结果完成后补记，不把直接执行tool函数等同于真实AgentLoop验收。
- 公开origin只读`/api/plugin-market/health`200、匿名me401，证明现成市场路由存在；没有代用户发布真实作品。

## 未完成项与下一步

已完成全仓与原生Host链路、副本回滚；固定main包验收与更新发布接续中。只用synthetic本地作品，不为证明功能往真实市场塞测试插件。实际受影响用户自己的作品发布需他们在新客户端明确指定；不混称此功能开发已经发布其作品。

## 可复用调用提示

```text
把我在当前工作区创作的「XXX」插件发布到Naumi市场。
只打包该作品的必要源文件，复用naumi.market.json明确files清单，排除密钥和工作数据。
先naumi_market_prepare核对名称/版本/能力/文件hash，再将原previewId和digest交给naumi_market_publish。
保留稳定operationId；UNKNOWN不重放，用naumi_market_publication查询。
只在读回PUBLISHED后告诉我市场作品ID、版本和digest。
```

## 原生链路修正与集中记录

初轮原生Host确认工具schema可见但执行UNKNOWN_TOOL；原因是`agent/pre-step`注册晚于SDK本轮tools.resolve，不能把direct函数单测当真实验收。已改为生命周期全局注册+原生when条件（lead成员），在resolve时准入；执行时再次核对root，仍服从全局继承工具限制。真实Host再次执行6checks PASS：对话准备→两次现有市场POST→真实SQLite不可变版本/作者/hash→原生持久tool回执→重启无重放→原Session仅GET查询。

最终受影响39项PASS，包括真实managed employee拒绝未授权新工具、subagent不可见发布工具、发布journal私有打包排除。旧模式22项baselinePASS。第一次原生脚本断言错误退出和第二次UNKNOWN_TOOL如实保留；未访问真实用户会话/真实供应商。

全仓集中结果：1266/1266 PASS、0skip、exit0；随后新增真实包回执绑定守卫测试与expectedAccount类型收窄。正式0.4.21包新增marketPublication标记；stock build后必跑真实EXE同一账号对话发布/GET/跨重启门禁，回执绑定安装器SHA和market-tools.js SHA。缺少/旧回执禁止发布。

收尾补验：PREPARED intent 崩溃尚未开始写时，原 UUID 可通过 CAS 启动一次草稿；并发恢复只写一次，UNKNOWN 不放宽。最终定向 53/53 PASS，原生 Host r2 6 checks PASS。

最终源码集中全仓：1268/1268 PASS、0skip、exit0（FULL_FINAL.log）；副本 ROLLBACK.sh 恢复 22 个任务路径后，原市场 22/22 PASS、原 Host baseline 2 checks PASS（工具缺失且零发布）。当前功能副本保持修改。保护证据 D:/NaumiDiagnostics/chat-market-publish-20261201；源包与完整patch/原始SHA清单同处，原生测试未对真实市场写入。

实际安装包首轮：模型选择器四配置/12场景、浏览器门禁通过；对话发布夹具错误地从 Playwright 默认 context 取 Cookie，但主窗口使用独立 Chromium partition，导致 localhost RPC 401/unauthorized，并非市场写失败。夹具改为与原生门禁相同的主窗口同源 RPC，凭据仍留 Chromium。仅验收脚本/本文变更，已构建安装包与运行时源 3ae325c 字节不变，不重建同功能包；修正后重跑六项真实包门禁，回执继续绑定实际 installer/tools SHA。BUILD_FIRST.log 保留 exit1，不改成整体初次通过。

修正后同一实际 EXE 六项发布链路全部通过：packaged=true、marketPosts=2、0真实供应商/0生产写；安装器507554022B/SHA256 beec39aeea4801aa56ca1fae56ecfd87122bcb0213de3101a518c63131a4a065，工具模块SHA256 6463ea32db27accee0a67b48bb2dd342d1fa9e393b23f8061f3a1af6d31c821d。四配置12场景模型与既有插件门禁已通过；真实原合法账号隔离home client/service0.4.21、15目录通过，0paid。只修包外验收工具，不改变runtime3ae325c或已有安装器字节，源码构建首轮exit1与最终门禁PASS分层保留。

## 正式交付收尾

0.4.21 已正式发布 https://github.com/JesstLe/naumi-desktop/releases/tag/v0.4.21，tag/runtime 构建主线 3ae325ca0b367bf89fb7ebeca90025abd202479f；最终包外验收脚本主线 b8989f6dd41c2e14e013ef5b4711775aa5e5285e，仅验证脚本与本文变化，运行模块不变。安装器 507554022B/SHA256 beec39aeea4801aa56ca1fae56ecfd87122bcb0213de3101a518c63131a4a065。匿名完整下载 SHA256/SHA512/bytes 与本地一致，latest.yml/公开说明一致。实际旧0.4.20 EXE 默认feed发现并完整下载0.4.21且校验 ready，未install/未重启用户原客户端。稳定 D:/NaumiReleases/0.4.21；原0.4.20保留。实际稳定目录EXE启动使用原有合法账号的本任务隔离home，client/service0.4.21、15模型，0paid。

本轮无47/NAS/中央状态变更，无生产测试发布，无真实供应商请求。用户自己的实际作品尚未代其发布；功能已随客户端交付，更新后可在原对话显式请求发布。源包/patch/SHA清单、可执行副本回滚与完整测试/上传/公开下载/旧版更新回执位于 D:/NaumiDiagnostics/chat-market-publish-20261201；稳定发行 evidence 同步保留。共享checkout原删除及其他未提交文件不改；只清理本任务worktree/junction与短命分支。
