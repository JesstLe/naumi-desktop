# 安卓工作区

模块与职责：按需Android组件、独立AVD生命周期、会话独占操作、原生侧栏界面及Agent工具。
负责人：本任务主代理，无子代理。基线main/origin/main `308eb2ff141ee2574a411c48e753dc08584f0dcc`；独立`codex/android-workspace-20261204` / `C:/NaumiBuilds/android-workspace-20261204`。

## 调研与架构

- 复用原生sidebarRightTabs/slot和会话header，不复制输入区/会话/浏览器执行链；新增安卓页不改变浏览器或导航。
- Agent沿用Harness原生MCP工具投影、附件入库和既有权限链，工具`naumi_android`，独立filesystem skill provider。
- 官方组件从`dl.google.com/android/repository/`按固定bytes/SHA256下载，首次显式阅读并接受SDK许可；不把完整SDK/系统镜像塞进主安装器。官方仓库XML给SHA1，构建调研另独立完整下载核SHA1后固定SHA256。
- Windows x64 + WHPX，Android15 API35 AOSP x86_64，2.5GiB RAM/4核/720×1280，6GiB稀疏数据分区；不预装Play服务或承诺ARM-only App兼容。
- UI用真实screencap画面呈现，点击/滑动/中文输入通过结构化ADB。不是视频级帧率；无后台屏幕遥测。
- 真机发现/明确选择保留，USB授权需在手机完成；首版不做局域网扫描或自动配对。

## 公共接口、依赖方向、状态归属

- `/naumi/android`：connection.admit owner-only；POST同源专用header、严格schema、大小上限。APK上传单独媒体类型、显式会话租约、256MiB上限。
- `android-components.js`管许可/下载/hash/有界解压/组件锁；用已随包隔离Python的zipfile提取，不额外安装解释器。
- `android-runtime.js`管独立AVD/设备选择/租约/一次性截图坐标/操作journal，不接受任意shell。设备路径只允许`/sdcard/Download/Naumi/<filename>`，本地工具文件限当前工作区。
- 组件在本机共享受管components目录；AVD/账号授权/操作回执在当前DSH_HOME/naumi/android，升级不清空。安装器不打包任何个人设备数据。
- 每次写操作先持久化UNKNOWN，原UUID不可重放；成功只证明设备命令完成，不证明业务提交成功。日志不存输入文字、截图、XML、APK内容。
- 输入组件源码自有：仅shell/privileged DUMP权限发送者能触发Unicode输入，默认只在受管模拟器安装/启用；不改真机输入法。

## 实现与迁移状态

功能实现完成，迭代计数3（组件、运行时/Agent、原生界面）。2026-12-04再次fetch，origin/main仍为`308eb2ff`，未涉及并行主线变更。已于2026-12-04正式发布0.4.26；原用户profile及47/NAS不变。

### 真实验收修正

- 官方模拟器会将Android15数据盘下限设为6GiB，并要求首次创建时至少7.2GiB空闲；组件下载、解压及初次AVD合计预算设为16GiB，首次启动另查8GiB，已有AVD启动查1GiB。不会压缩/清理用户其他文件。
- 不启用QuickbootFileBacked，避免冷启动仍创建2.5GiB RAM快照；无wipe-data。退出先Android sync，再guest reboot -p，并观察受管进程停止；原console emu kill在本机真实冷重启试验中出现已安装App丢失，保留失败证据，没有靠重装冒充数据保留。
- 组件inventory绑定到随源码固定SHA，不信可被替换的INSTALLED自报清单；独立ADB端口用共享组件目录的账号namespace claim避免哈希碰撞/误连别人的server。
- UI轮询和输入共用单飞约束，APK选择等待读请求结束，不丢弃启动完成瞬间点击。只有完成的临时上传APK被释放；未知上传保留但有256MiB单项/512MiB目录上界和1GiB剩余空间检查。
- 原生设置shell曾只显示general/models/mcp，已通过原pin可逆薄扩展加入android，旧v1扩展能迁移到v2而保留真正上游backup，未改其他设置服务。
- 真实EXE发布gate固定APK/运行时/界面hash并绑定本次安装器；官方模拟器安装、中文、重启数据保留、Agent工具/图片、匿名拒绝必须通过。原模型/市场/浏览器门禁保留。
- 上版0.4.25已完成退役模型恢复，mandatory-previous夹具区分“旧退役路由迁移”和“已恢复选择跨版本保持”，不声称从0.4.25再次迁移旧路由，不改历史回执。

## 验证命令、结果及证据层级

- 初次基线专项因隔离目录缺少ignored的ops-python运行时失败（OPERATIONS_RUNTIME_MISSING），保留BASELINE.log；补齐既有固定构建输入后集中复验，不改原业务逻辑。
- 证据目录`C:/NaumiDiagnostics/android-workspace-20261204`。

## 未完成与下一步

真实模块已通过12项安卓/8项Harness原生/11项UI；原集中专项48/48，清理边界新增3项后安卓专项29/29，全仓最终1390/1390通过。main整合、最终标准包、GitHub更新源发布及真实旧0.4.25默认feed下载ready均完成。

未验：真实USB手机、无线配对、商业App登录/淘宝/千牛、ARM-only/Play服务App；首版不声称这些业务已兼容。Google大包下载会受用户网络影响，产品保留固定官方域名/TLS/hash与显式断点重试，不硬编码开发机器临时DoH IP。

### 正式包门禁退出修正（2026-12-04）

首包13项安卓功能均通过，但整次标准构建因验收清理ETIMEDOUT退出1，原日志及RESULT封存于私有PACKAGE_FIRST，未发布。实际诊断确认Windows上本fixture独立ADB守护进程继承Electron调试连接；Electron已exit0，但Playwright等待连接关闭。仅关闭stdout/stderr不足，已保留该失败诊断。

修正仅涉及发布验收：标记独立fixture，按其Android home SHA重新核ADB_OWNERS归属，要求实际devices表为空，然后精确指定本fixture端口关闭其ADB server，再等真实EXE及host自然退出。缺marker/错namespace/任何device或offline均拒绝关闭；不操作全局5037或用户设备，不改产品运行时。PASS回执移至完整清理后，且发布guard新增cleanShutdown=true门禁。新增三项边界测试，随后重跑实际包安卓门禁。首包本身和原失败证据保留。

包门禁清理修正结果：29/29安卓边界专项通过；旧首包用修正后的完整安卓门禁真实复验14项并自然exit0，结果包含cleanShutdown=true；0供应商调用。最终将从新固定main重新标准构建，不将这次窄复验当新主线正式发版。

## 0.4.26正式交付（2026-12-04）

- 功能提交61073aa，首main a603922；发布验收窄修cb7b85f普通合main，固定构建源码e4cca08347f2f4019a5c6a058a9484569347d2bb，tag v0.4.26精确指向同SHA。发布后的本节仅文档收口，不重建已发布安装器。
- 标准命令`npm --prefix desktop run build`最终exit0，46299 runtime文件闭包通过；mandatory previous真实0.4.25、四配置原生会话/模型/历史、浏览器插件、市场/运营Skills及新增安卓实际EXE14项（含cleanShutdown）全部通过，0真实供应商请求。
- 正式安装器530207238B / SHA256 `143ae82687de7e2e3bf84ef6c5d211dda7f888783b494f5280c4ee6f570c3435`；稳定交付`E:/NaumiReleases/0.4.26`。2026-12-04T09:10:02Z发布非draft/非prerelease，Release/CHANGELOG/latest.yml更新说明一致。
- 匿名默认TLS完整GET安装器SHA256/SHA512/bytes及latest.yml全字节相等。真实旧0.4.25合法账号隔离副本默认feed发现0.4.26并下载校验ready，未install或重启用户原客户端。真实新EXE客户端/服务0.4.26、14目录项和安卓入口通过。
- 证据`C:/NaumiDiagnostics/android-workspace-20261204/{BUILD_FINAL.log,PACKAGE_SECRET_SCAN.json,PUBLIC_DOWNLOAD.json,ACTUAL_0426_PUBLIC.json,ACTUAL_PREVIOUS_UPDATER.json}`；最终实际包安卓回执及PNG另保存在稳定目录evidence。
- 测试副本首次移动触发home绑定拒绝，保留ACTUAL_FINAL/R2失败；仅对独立副本显式重绑两homeHash，UUID/key保持，原源文件SHA不变。额外hidden页面截图超时保留原记录，不冒充新PASS；正式包中文画面截图已真正打开核验。
- rollback在另一隔离副本执行，41条CAS恢复到308eb2f基线后43/43通过，原modified源文件与制品保留；这是开发副本回滚证明，不是回滚用户数据或撤回正式版本。
- 普通登录/会话/模型直连/浏览器保留；没有47/NAS、真实付费调用、原profile、原程序安装/重启操作。首次许可、16GiB空间及WHPX/硬件虚拟化门禁保留。
