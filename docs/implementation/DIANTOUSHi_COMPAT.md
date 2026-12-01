# 店透视 5.0.6 兼容与正式发布

## 模块与职责

基线 `6d7f4881da81ba495218d4b0b2247fb21b43e80c`；独立 `codex/diantoushi-compat-20261130`。用户要求从仅能加载推进到店透视实际功能可用，并发布新版。该模块补充Electron缺失的扩展API，仍复用原Guests、BrowserBody、账号/工作区partition、主进程Electron cookies/DownloadItem/Notification/WebFrameMain与native tab actions，不换浏览器、不读取外部浏览器Cookie或改第三方脚本。

## 调研与取舍

已审查 electron-chrome-extensions 4.10.0：支持MV3公开preload，但download方法是noop、吞IPC错误返回undefined、预加载代码默认console打印参数与结果，且冻结chrome对象，扩展handler依赖私有ctx，缺会话dispose。因此直接接入不满足真实导出与凭据日志边界，不复制其执行器或改依赖私有对象。采用Electron `session.registerPreloadScript`（frame + service-worker）、`contextBridge.executeInMainWorld`、worker专属IPC公开接口的窄适配；未向普通页面注入通用IPC。

## 公共接口、状态与权限

- `browser-extension-api.cjs`按原persist partition维护主进程API；每次按真实IPC sender/session/origin反查仍加载的extension及manifest权限。网站、其他session、卸载扩展、伪extension ID不能调用；Cookie host pattern和应用后台origin逐次检查。
- Cookie get/getAll/set/remove/getAllCookieStores/onChanged调用本partition真实cookies；HttpOnly不泄露给document，扩展已授权cookie API依Chrome语义读取。下载使用真实DownloadItem，导出目录为用户Downloads/Naumi；路径穿越/符号链接/覆写已有文件拒绝或唯一命名，不执行文件。读取下载状态、pause/resume/cancel及事件均来自真实item；跨重启在途项记interrupted而非重放。
- 网页Blob/CSV/XLSX直接导出走已登记guest的will-download，保留page来源且不伪称extension直接创建；未知webContents/应用后台仍拒绝。插件管理页增加导出文件夹入口。
- tabs创建/关闭通过原NativeBody的tab.actions，主进程operation UUID确认新tab，原owner/session/partition绑定；window标题/内容/框架读取都限定本partition已注册guest。sessions最近关闭及恢复沿同工作区原生页；webNavigation实际frame inventory和事件。notification使用本机原生事件，失败不返回成功ID。
- preload只适配缺失接口/原生tab语义，保留runtime/storage/scripting/alarms原API；offscreen使用实际隐藏扩展文档，DNR动态/session规则由同partition的webRequest薄适配执行。callback lastError和Promise reject诚实传回；不把空函数当实现。declarativeContent规则保存与实际页面匹配，ShowAction可见性绑定当前tab。
- 原Chrome store未知权限告警仍可能由Electron打印，实际适配覆盖另由原扩展真实调用验证。UI仅在对应适配启用时去除已覆盖接口标记；不删除日志掩饰初始失败。

## 验证与迁移状态

原62项基线通过。官方固定CRX SHA `19ec0b216135fc9c747ba25ff210610c757e62471ce61e7e215c8d3e9b077416`保持；内容、worker/popup脚本不改。实际API runner经原content→worker消息链验证，首轮32项：Cookie、隔离、标签页/恢复、frame、真实CSV/Blob导出、下载控制、系统通知、事件/错误语义、DNR/声明规则均通过。使用明确synthetic值与导出，不读取或发送用户桌面/聊天。

另原始官方远端worker配置及模块在真实淘宝/1688公开首页加载，两个站点都有扩展runtime id、DTS_ISOLATED和真实插入的UI，27个店透视请求均无HTTP4xx/5xx、worker错误0。未使用用户原登录态或付费权限；登录/会员、各平台风控与数据权益仍由原网站决定，不伪造已登录/付费结果。

## 待收口

源码已集中收口，后续固定main、真实包与发布回执记录于本次发布证据。旧0.4.16安装/原profile不热补、不重启；不动47或NAS任务。

## 2026-11-30 次数限制只读调查

用户追加要求自行打开插件并截图找限制。使用真实官方 5.0.6 与实际远端模块，在隔离匿名 partition 查看原 popup、淘宝/1688注入UI、官网会员页与全网淘词；无用户profile读取、无购买、无批量导出、无额度修改。会员页当前可见免费/会员功能及选品池100/500、商品库200/1000、关注店铺100/500等容量差异。其完整HTML还保留上架时间查询15/50/50次每天、全网淘词共3/共3/10次每天、图片检测-/3/3次每天三行；这些行明确带 `vip-hidden` 且 CSS display:none，因此只记录为官网隐藏文案，不冒称当前账号实时执行额度。实际已登录业务每日额度未验证。证据与原截图 `E:/tmp/naumi-diantoushi-quota-20261130/`，不改官方脚本、授权或计数。

## 最终源码验收与发布归属

唯一发布执行权已明确交回本任务；现版fresh GitHub读回0.4.16，新版0.4.17。无47/NAS变更。功能迭代计数3：扩展API、原生标签/导出、规则/重启。合并前fresh origin/main仍6d7f4881da81ba495218d4b0b2247fb21b43e80c。

- 原基线62项PASS；全仓1216项PASS，新增两项最后权限守卫后再集中复核。
- 官方原版CRX真实content/worker/popup链51项PASS，包含原厂XLSX库实际导出字节、真实Cookie/HttpOnly/隔离、tab CRUD/restore、frame、DownloadItem状态控制、Blob/base64导出、系统通知、事件/lastError、真正网络拦截与response header修改、实际offscreen DOM、原alarms/storage/scripting。
- 真实两进程重启：write5状态+read8checks PASS；Cookie/storage/dynamic rule/完成下载原字节保留，session rule不持久；fixture进程退出时在途download重开后BROWSER_RESTARTED/interrupted、未重放。
- 原生Naumi NativeBody/tab.actions 6checks PASS；原扩展生命周期真实双进程22checks PASS。
- 原厂offscreen收到未知action会先答未知action，测试不改第三方脚本；直接hasDocument及实际关闭状态互证。
- DNR仅覆盖已验证的请求匹配、block/allow/redirect/upgradeScheme/modifyHeaders；未知字段、未实现的frame继承条件、复杂非安全正则均写前拒绝，原规则字节保持。无模拟成功或静默拓宽条件；不宣称任意Chrome扩展完整兼容。
- 当前真实官网/淘宝/1688匿名原模块已加载；登录、会员与配额由原厂决定，未做真实账户采集或付费业务。

验证命令：`node --test --test-concurrency=2 tests/*.test.mjs desktop/tests/*.test.cjs`；`node scripts/verify-diantoushi-restart.mjs`；`node scripts/verify-diantoushi-native-ui.mjs`；`node scripts/verify-browser-extensions-native.mjs`；Electron `scripts/verify-diantoushi-api-electron.cjs`。

真实包复核使用`NAUMI_COMPAT_RELEASE=<win-unpacked>`，从实际Naumi.exe+app.asar调用同一原插件API链，并复用包内native Host模块；不替换已打包文件。测试运行器支持导入而不退出宿主；第一次重启夹具把Electron require.main误判为脚本入口而超时，原失败保留，改用argv精确入口后双进程通过。

版本收口记录：升版0.4.17后的首次完整1218项有1项失败，原因是未重新生成tracked `product-version.js`（仍0.4.16），不是放宽断言。已通过既有layout/browser构建脚本生成0.4.17，产品身份定向11项PASS；原失败日志保留。所有发布源码仍以main固定SHA和真实包门禁为准。

## 真实安装包长路径修复（候选未发布）

初包源1aac47a完成标准build/4x12门禁与真实账号15目录；真实插件UI安装额外门禁发现Windows后台脚本路径264字符，原错误“无法加载背景脚本”，同包短目录API51通过。首包保留未公开，不以短路径通过覆盖真实账号路径失败。

新增account-owned `extension-runtime/<owner32>/<digest32>/c`短执行副本：原账号安装记录、fullSHA包、manifest公钥与partition/Cookie/storage不变；创建前后逐文件全SHA/集合、完整owner+digest绑定、拒绝junction/漂移、原包保留。Windows最大执行文件路径写前限制248；不关闭sandbox/校验，不修改第三方脚本。重开继续验证原包和执行副本，不从cache猜成功。

原包额外夹具首次漏了packaged身份绑定、随后缺bundled manifest而走旧cloud分支、Playwright求值上下文无require；均为夹具错误，分别保留并用既有identity/bundled public contracts修复。无产品身份/模型门禁放宽。

## 0.4.20 自动加载交付

官方CRX原字节/SHA保持，改为随包默认安装。实际0.4.20 EXE管理页无需Install点击已加载；真实匿名淘宝网页 extensionId/injected 为true、54个插件标记，0用户profile写/0付费调用。原插件API51项、原生标签/自动加载10项通过。此证据不扩大为真实登录会员权益、所有站点页面或绕过官方额度。

默认安装、禁用/移除持久化及完整包/回滚证据见 `D:/NaumiReleases/0.4.20/evidence/`。普通插件手工安装保持确认流程。
