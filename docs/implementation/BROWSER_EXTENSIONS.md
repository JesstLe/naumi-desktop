# 内置浏览器插件

## 当前行为（0.4.20）

店透视官方固定CRX随包提供，首次打开内置浏览器时自动安装并加载，不再要求用户先去推荐目录点击安装。仍复用账号隔离、完整签名/SHA、短执行目录及原生浏览器生命周期。用户手动停用/移除的选择保留；其他第三方插件仍通过权限确认添加。以下初期实现记录中的“首次需下载、非预装”属于0.4.17行为，已被本次变更替代。详见 [0.4.20实现和验证](../changes/2026-12-01-browser-direct-continuation.md)。

## 模块与职责

基线 `ee65d25508e250b5cbc08428d615146d86f9631e`，独立分支 `codex/browser-extensions-20261130`。本切片负责Native Browser的扩展包导入、账号内持久管理、按既有工作区partition装载及弹窗。保留原生BrowserBody、导航/页面恢复、Cookie/凭据、Agent工具和登录；不修改模型、版本、feed或当前用户profile。文件归属为desktop browser extension package/manager、原Guests及main/preload的窄接线、既有browser-manager页面、NativeBody包装与browser构建脚本/对应契约测试。

## 调研与复用

Electron44.11.3支持持久session的`session.extensions.loadExtension/removeExtension`，不是完整Chrome。启动必须重新load，不能只写列表。原Guests按账号+工作区hash partition保留登录；沿用原partition和request防护，仅对该session已load的extension URL放行。主程序与账号/业务session不装插件。

店透视官方help.html指向5.0.6 CRX3，2875169B/SHA256 `19ec0b216135fc9c747ba25ff210610c757e62471ce61e7e215c8d3e9b077416`。实际包77文件/约9MB展开。独立Electron实测原包worker启动、popup加载；cookies/downloads/notifications/sessions/webNavigation/declarativeContent不是当前Electron支持API。安装/已加载不等于淘宝真实业务、登录及导出全部兼容，UI/回执保留差异，不补伪API或修改第三方脚本。本轮先以官方包一键安装的内置目录提供店透视，不把官网网页当插件，也不把有权限/更新需求的第三方二进制偷偷预装到每个用户。

## 公共接口与状态

`browser-extension-package.cjs`负责ZIP/CRX2/3有界读取、解压路径/链接/CRC校验、CRX签名校验与公钥身份保持。仅解包副本manifest增加已验证的public key，原scripts不patch。文件夹安装复制成自有不可变hash目录，不依赖原下载目录。

`BrowserExtensions`账号root持有revision/CAS列表与SHA目录；按原Guests partition装载独立storage，加载失败记录错误，不伪称启用完成。新增工作区/重启加载，账号切换卸载旧session。enable/disable/remove串行化；移除仅解除注册/卸载，保留扩展自身数据和源包以便恢复，不删除浏览器Cookie。

安装入口只在可信file管理窗口；本地系统picker选择文件夹/ZIP/CRX，完整manifest权限经确认后安装。内置目录仅固定HTTPS来源+bytes/SHA验证，不任意URL下载、不自动重试或追latest。Agent工具与不可信网页拿不到扩展管理IPC。

## 验证与迁移状态

原浏览器基线32/32 PASS，exit0。集中测试、真实Electron/webview内容注入/重启/隔离/停用和实际店透视兼容层结果完成后补充。用户现用Naumi/Chrome/Edge不重启、不安装插件到原profile；新功能需由固定main的新包或隔离开发实例使用。

## 最终集中验收

- 修改后受影响控制切片 `node --test --test-concurrency=2 desktop/tests/browser-extensions.test.cjs desktop/tests/browser-connect.test.cjs desktop/tests/policy.test.cjs tests/naumi-browser-default.test.mjs tests/naumi-browser-style.test.mjs tests/desktop-update-ui.test.mjs`：62/62、exit0；涵盖ZIP路径/CRC/包大小/资源检查、链接拒绝、CAS并发、完整文件集合hash、加载错误、账号关闭与partition隔离、启停/移除、更新空闲门和原UI契约。
- `node scripts/verify-browser-extensions-native.mjs`：两次真实Electron进程启动，write16+read6=22 checks、exit0。验证真实webview content/background messaging、storage重启保持与工作区隔离、真实popup origin、原app-host阻断、真实管理页/preload启停/480px浅色布局，以及原店透视CRX签名/固定下载路径、真实worker/scripting/content/popup。店透视远端worker配置仅在隔离夹具中重定向为synthetic配置；未访问真实淘宝账号、未做订单/采集或付费操作，不算真实店铺业务验收。
- 店透视原包的`_metadata`由Chromium在加载unpacked时删除，首轮跨进程恢复因此失败；已在导入的执行副本中排除这份Chrome store管理元数据，再建立不变文件inventory，官方脚本不改。CRX3签名仍对原始全部archive验证。实际双进程复测通过，原失败日志保留。
- 初次全仓1195/1196，唯一失败为update gate测试VM没有新增browserPluginBusy变量；已补真实忙态夹具和busy边界断言，未放宽产品门禁。此前原生初次host导航会撤销提前取得lease、初次fixture CORS，以及Windows symlink权限假设失败均留真实日志；只修夹具时序/CORS/用junction验证，不修改生产规则迎合测试。

## 交付边界

本次为源码层和真实隔离Electron验收，不更改已安装0.4.16资源，不热补用户profile，不关闭原Naumi/Chrome/Edge。内置推荐目录提供官方店透视一键安装（首次需下载和权限确认），不是已经给每个用户静默预装，也不声称兼容任意Chrome商店插件。店透视cookies、downloads、notifications、sessions、webNavigation等API及真实商业场景保留未通过状态；管理面板显式呈现部分接口未支持。

四工件、基线逐文件hash、原始日志、官方包/来源pin及副本回滚测试持久保存在 `E:/tmp/naumi-browser-extensions-20261130/`。仅本任务源码/紧凑验收回执提交Git，官方第三方CRX和运行账号数据不提交。回滚仅marked copy执行，恢复原32项测试；当前源码包保持新功能。功能迭代计数：包导入与身份、原生session生命周期、管理UI/toolbar，3模块；最终再次fetch固定main并普通合并。

最终全仓 `node --test --test-concurrency=2 tests/*.test.mjs desktop/tests/*.test.cjs`：1199/1199 PASS、0 skipped、exit0。新增的完整文件集合防漂移与Chromium元数据规范化均在最终源码中。原native BrowserBody真实函数执行验证 `NATIVE_TOOLBAR_PASS callback=1 optional=true originalNavigationRetained=true`、exit0，原导航与可选callback保持。

独立marked副本恢复20文件基线原字节，重新执行原浏览器32项为32/32、exit0，`git apply --check DIFF_FILE.patch`在该恢复副本通过。已保护主checkout原untracked、原账号profile及其他worktree；固定版本构建/现用安装版发布验收仍由唯一发布owner后续执行，不把本次源码/隔离通过写成当前安装已升级。
