# 六项运营技能完整适配

## 模块与职责

基线eb6d488c677a2ebd2889ecf9a007240897b98e36，独立codex/operations-skills-20261202及D:/NaumiBuilds/operations-skills-20261202。仅本任务技能、共用表格读写、本机账号状态/文件计划、依赖和分发门禁；不操作47/NAS、中央对象、真实ERP/淘宝、钉钉或用户原profile。保留共享删除及未跟踪文件。无子代理/第二发布holder。

## 复用及状态归属

原生skills provider和tools、lead/root及员工权限继承。naumi_operations是固定本地数据适配，不另造浏览器、输入器或消息通道；原naumi_browser/naumi_commerce串行准入/naumi-dingtalk继续复用。六个独立命名技能避免覆盖个人版。原问大家/差评与市场保留。

聚水潭分类/去重/库存口径/时效与账本、SCM字段归属/冲突/证据与revision复用原Python核心，不重写业务算法。独立CPython及openpyxl依赖使用官方HTTPS、完整archive SHA、CPython发布证明摘要及签名核对，固定离线包随软件携带；不依赖用户Python/私有Codex、不在运行时pip/联网下载。来源文件SHA与许可随包。关键词按原契约重做本账号SQLite批次，不连接开发机8875，不固定山东或开发机标题库。

数据由当前DSH_HOME/naumi/commerce/operations拥有。workspace显式输入经路径/链接/大小/变更检查后存内容哈希快照；不同账号不共享。Python异步隐藏进程，不阻塞后端；本地队列串行，SQLite CAS和原SCM锁保留。日报只合并已有本地回执，范围缺失不补造销售指标；售后只保存草稿/来源/需核对承诺，不发消息。

文件处理先预览明确source/destination/hash/metadata，用户确认原plan/revision后才落盘；不覆盖目标，默认copy；显式rename也保留逐步journal。已started但未得原回执只标PENDING_RECOVERY、不重放；部分结果保留，不盲回滚用户文件。

## 实现/迁移与验证

不携带原配置、商品、负责人、订单、台账、Cookie；不自动迁移个人版。XLSX读取隔离、禁公式执行/宏/实体、保留单元格类型及长编号精度问题，多sheet需明确选择；导出复用已内置浅色OOXML，不另造Excel引擎。基线63项通过。完整六模块后集中验证，六项实现后本轮集中刷新origin/main：前/远端/后均eb6d488c677a2ebd2889ecf9a007240897b98e36，功能模块计数6；未倒填第三模块同步。其余验收及未完成项随实际推进补录，不把synthetic演示等于真实平台验收。

## 用户可复用提示

```text
检查这份订单导出，先识别字段与规则，生成按负责人分组的未发货清单，不发送消息。
按这些关键词整理竞品，使用我确认的标题库和地区条件，保留逐词证据和断点。
汇总今天已经确认的巡检和订单回执，生成日报与钉钉草稿，不自动发送。
核对这些商品资料，保留字段来源和待确认项，不提交平台。
分析这些售后问题，按我提供的政策拟回复草稿，不自动承诺退款。
合并这些表格并预览文件整理计划；确认前不要改原文件。
```

## 集中验收进展

- 原实现63项PASS（BASELINE.log），原生旧Host确无六项新技能/0supplier/0market写（NATIVE_BASELINE.log）。
- 初轮新模块与旧commerce集中22项PASS，补文件rename/重复source/目标竞态/部分提交journal/取消、演示排除和非法日期后全仓1326项PASS（FULL_R1.log）。后续新增Python升级pin/实际包tamper/私有数据分发守卫，最终结果另录。
- 原生Host真实AgentLoop：市场6+旧commerce5+新operations6检查PASS（NATIVE_FINAL.log）；六个实际skill正文、六个不同业务action均取得非error持久回执。输出实读CSV/MD/HTML/JSON/XLSX及SCM checkpoint，重启不重放；本地synthetic provider，不调用付费供应商、不上淘宝、不发消息。
- Python首次241文件（含BUNDLE），FILE清单校验绑定当前archives pin SHA；归档官方签名核对不等于已独立完成Sigstore完整trust chain。无依赖开发机Python/服务。
- 文件计划相同source涉rename拒绝；copy独占目标，rename先copy+hash+源CAS再unlink；已写后失败真实PARTIAL/PENDING_RECOVERY不重放，源保留。日报排除明确demo，非法日期拒绝。打包拒账号台账、私有输入和报告。
- 发布0.4.23严格复用标准build的真实EXE门禁，新增operations检查与installer/runtime/6skill/Python pin绑定，不另建第二套启动器。真实平台业务仍未执行，不以夹具声称已发送/已改订单/已上架。

最终源码集中回归：node --test --test-concurrency=2 tests/*.test.mjs desktop/tests/*.test.cjs，1329/1329 PASS/0skip/exit0（FULL_FINAL.log）。原五份上游Python全SHA逐份相等；主线二次fresh仍eb6d488，无其他功能夹带。原生最终17checks（市场6/commerce5/operations6）PASS。

## 实际安装包与门禁收敛

固定运行源码main bcde7ce47a1568dfe38012e4ea7dc4bfc67c8aa2，0.4.23 installer 530084695B/SHA256 5ce060ff4ff2aeea9b82d31948ccdbb1cd0c61c31d6d05610c039198a23bc814。标准build实际生成原包，模型4配置/12场景、浏览器10、市场6、commerce5和operations前5项通过，最后traffic断言误把源码fixture字面ID套到包内真实wire映射，首轮build exit1原记录保留；不是供应商或运行功能失败。

仅修外部验收脚本/其测试：所有provider仍强制loopback、凭据合成，允许模型ID来源绑定当前fixture.wireModels，工具和写次数拒绝守卫不变；增加43项定向回归PASS。不改runtime/installer，不重建包；同一真实EXE重新验收市场6/commerce5/operations6全PASS（PACKAGED_FINAL.log/RESULT.json），每项业务回执非error，cold restart内容SHA无变化、无重放、0真实supplier/0网站/0消息。实际自有隔离合法账号启动client/service0.4.23，15模型及原2+新增6技能真实可见，0paid；原用户profile/process未改。

发布后公网完整GET、旧0.4.22默认更新源下载及最终Git/own-worktree收尾另按真实回执补录，不把当前包级PASS写成已公开。

## 已公开交付 / 最终收口

0.4.23已发布 https://github.com/JesstLe/naumi-desktop/releases/tag/v0.4.23 ，tag精确运行源码bcde7ce47a1568dfe38012e4ea7dc4bfc67c8aa2；包外验收修正main79e736343b319a12c1c0024b67bc5318a4f00030，不改变installer/EXE/runtime。严格独立stable全46264文件SHA、模型4配置/12场景、浏览器10、市场6/commerce5/operations6门禁全PASS。

公网默认TLS匿名完整GET530084695B/SHA256/SHA512及724B latest.yml/公开说明逐字节相等；实际旧0.4.22同home合法隔离账号默认feed发现0.4.23并下载校验ready，installRequested=false，原用户应用未安装/重启。0付费调用/0真实订单改写/0消息发送；本轮无47/NAS/中央操作。旧0.4.22完整包保留。

源码35路径原始/修改SHA、MODIFIED_FILE.zip/DIFF_FILE.patch/VERIFICATION.txt/可执行ROLLBACK.sh均位于D:/NaumiDiagnostics/operations-skills-20261202。最终snapshot固定79e7363；副本rollback-source-r2真实逆转35路径、63旧测试PASS、原生确认六新技能缺失/旧commerce保留，生产数据不回灌，当前modified source ZIP保持新实现。首轮build失败/Windows本地verifier URL错误保留原日志，不改记exit0；同包修正后真实EXE全PASS。稳定交付D:/NaumiReleases/0.4.23及evidence。仅文档收尾不二次build。

功能模块计数6；最终Git普通合推，清理仅本任务已合干净分支/worktree，先unlink两依赖junction，不删共享依赖/dirty或其他项目。不安装定时任务，不迁移个人Skill台账；真实店铺在线采集、订单/消息提交需要对应后续明确业务任务，当前验收是源码/夹具原生链/真实包/公开更新，不冒称真实店铺已执行。
