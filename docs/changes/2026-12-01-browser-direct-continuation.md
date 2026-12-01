# 默认店透视、移除内置模型代理与模型切换接续

## 模块与职责

基线 main/origin/main `e1c8f71d76fc82d1ac522ac60b4d5c82cdbb16b9`。独立分支 `codex/browser-direct-continuation-20261201`，唯一执行/发布工作区 `D:/NaumiBuilds/browser-direct-continuation-20261201`。仅修改浏览器扩展默认安装、模型传输、摘要选择与对应验收；共享工作树既有删除/未提交内容保留。三个功能模块一并集中验证。

## 公共接口、依赖方向、状态与事务归属

- 复用 BrowserExtensions、原账号 installed.json、CAS/串行操作、完整签名/SHA校验、短执行副本与原 browser partition。官方 5.0.6 CRX 随 backend 的 defaults/browser-extensions 提供，开页前安装/加载；不依赖首次联网下载，不改官方脚本。手动停用保留，手动移除记录 suppressedBuiltins，后续启动不擅自装回。加载失败显示失败，仍可正常浏览。
- 移除 bundled 运行链中的 ModelProxy、Mihomo 核心/节点输入/staging；普通模型调用回到原 PiAiAdapter 直连。旧版 EXE 和私有回滚资源保留，新后端丢弃 NAUMI_MODEL_PROXY_*，不改用户 Clash、系统代理或浏览器网络。既有普通输出无固定上限策略保留。
- managedSummary 使用公开 summarizer 钩子。发现旧请求路由仍在目录中就会优先旧模型，即便用户已经切换；旧上游失效会阻塞新模型。无显式摘要配置时改用当前选择，权限仍逐次复核；显式摘要配置保留。原生压缩引擎继续负责原始事件、来源序号、提交与失败。取消/权限/503/截断不冒充摘要成功、不自动重放真实任务。
- MODEL_SWITCH_COMPACTION_FAILED 文案按结构化 cause 分类，不再无条件归因为授权；没有具体原因时保持未确定。

## 实现与迁移状态

新包默认启用官方店透视。安装第三方其他扩展仍走原权限确认。安装记录结构向后兼容，不回写聊天、Cookie、模型历史。截图只含包装错误，本次实证的是可重复的旧上游摘要依赖缺陷，不把它作为受影响用户完整日志的替代。

## 验证命令、结果及证据层级

原69项基线PASS。新增三项需求回归在原实现全部FAIL：默认安装0而预期1、摘要请求旧上游SERVER、旧代理仍被调用。原失败保留于 `D:/NaumiDiagnostics/browser-direct-continuation-20261201/BASELINE_REPRO.log`。

集中验证：`node --test --test-concurrency=2 tests/*.test.mjs desktop/tests/*.test.cjs`；原生 `verify-session-model-recovery.mjs --bundled --allowed-switch`；真实包4配置×12场景及自动插件门禁。正式结果完成后补记，不以静态测试代表发布。

## 未完成项与下一步

待集中/原生/真实EXE验收、固定main构建与发布。全部模型请求使用隔离loopback，不重放用户任务，不追加付费模型调用；不操作47/NAS或原用户profile。四工件与副本回滚将在交付目录重开封存。

## 集中验收记录

- 原生基线 `--bundled --allowed-switch --baseline --source-root=E:/Workspace/naumi-desktop`：7checks、9次loopback请求，真实复现旧路由SERVER导致 MODEL_SWITCH_COMPACTION_FAILED。
- 原生修改 `--bundled --allowed-switch`：12checks、13次loopback请求，通过旧路由不可用→新模型摘要→继续最新任务→切回→cloud/bundled跨重启；0真实供应商请求。
- 全仓 `node --test --test-concurrency=2 tests/*.test.mjs desktop/tests/*.test.cjs`：1239/1239 PASS、0skip、exit0。首轮定向91/92有一项后端fixture启动失败；原日志保留，全仓同用例随后PASS，未为此修改产品分支或放宽断言。
- 功能迭代3；完成后三模块同步fetch仍e1c8f71，工作树未与他项冲突。
- 构建私有模型输入从已发布0.4.19原包读取并验证manifest SHA，15项原值保持；旧临时输入locator已不存在，不猜测或替换内容。新包不再使用任何节点凭据。

## 首包真实升级门禁发现与修正

首个完整构建真实fresh/legacy-first/legacy-r2通过，linked-legacy在0.4.19暖启动后被 `SERVICE_UNKNOWN_EXTRA model-proxy-policy.cjs` 阻止；build exit1，未公开。原安装器与失败日志保留。移除运行模块还需显式升级迁移，不能放宽未知文件守卫。

复用现有 service-code 代码事务，仅允许0.4.20及以后内置enterprise迁移退役三份官方0.4.18/19原字节（两版完整hash相同）；备份→精确CAS→移除，失败/回滚恢复旧字节。用户修改、未知文件、旧目标版本仍拒绝。新增迁移成功/漂移/旧版本/磁盘失败回滚测试。

旧插件EXE门禁另有硬编码0.4.17和旧临时CRX locator，已改成实际manifest版本与随包官方CRX；不修改已打包插件，不降低51项API断言。最终重新从修正后的main构建，不发布首个候选。

## 最终交付

- 实际runtime/tag源码固定main `7a49bf359f5b2e611c7b9626208fdbcf78cfc60f`，已发布 <https://github.com/JesstLe/naumi-desktop/releases/tag/v0.4.20>。后续本记录是文档证据，不重新构建包。
- 新安装器507537912B/SHA256 `6c7bb92ecbf7cdceb95bb345a93bd847b14a2ccba072c9a03c94463c91970116`，稳定路径 `D:/NaumiReleases/0.4.20`；0.4.19原件保留。
- 最终全仓1242/1242 PASS，受影响迁移98/98 PASS。38路径独立副本回滚全部原SHA恢复、原69测试PASS；三项需求探针改版3PASS，回滚后恢复原3FAIL，未回滚main或原用户profile。
- 第二轮固定runtime的压缩进程中断，未生成完整安装器；已逐一验证45682个打包backend文件SHA。保留半zip和首次resume失败，再使用相同win-unpacked走原stock NSIS（含卸载/体积/签名流程）重压缩。最终builder/gates exit0，不把中断记通过。未配置Authenticode证书，不将hash称为签名。
- 真包4配置×12场景、81次loopback请求PASS；75次新版请求均direct，63普通输出探针无隐含上限；3条旧EXE暖会话继续、旧代理确实曾被使用，新版零代理。后台模型管理请求0/付费调用0。
- 真包自动插件10项、原官方API51项PASS；独立真实淘宝匿名9项PASS、runtime/injected true、54DOM标记、无安装点击。正常原账号会话副本client/service0.4.20、15目录PASS；未安装或重启原客户端。
- 包扫描45758文件，节点凭据/代理核心/配置0；模型凭据仅预期bundled-models.json，Git/log/EXE/asar无意外副本。
- GitHub上传真实HTTP201，asset完整digest/公开notes/manifest经重新读回。匿名完整下载、旧默认更新源的最终状态另见稳定目录delivery receipt，未在此预先宣称ready。

最终证据：`D:/NaumiReleases/0.4.20/evidence/`；含MODIFIED_FILE.zip、DIFF_FILE.patch、VERIFICATION.txt和可执行ROLLBACK.sh，以及首包/中断/恢复的分层日志。旧三修复、普通登录、原目录和用户Clash/系统网络保持；0生产47写。
