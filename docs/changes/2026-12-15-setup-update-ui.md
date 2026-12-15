# 安装、卸载和更新界面

负责人：本线程。分支 codex/setup-update-ui，工作树 `E:/Workspace/naumi-setup-ui`。
开工同步后 main 与 origin/main 均为 d6a98aa10131471ce9a57b1149e2f30c81e1950b。

## 模块与职责

- `desktop/installer/{presentation,update-ui}.nsh`、对应位图与 `desktop/scripts/build-installer-ui.mjs`：原生安装、卸载和更新后的启动反馈。
- `plugins/naumi-enterprise/assets/desktop-updates.{js,css}`：侧栏原有更新入口与面板。
- `desktop/app/main.cjs`、`desktop/app/update-notice*`：下载后的普通和强制更新提示。验证范围为对应测试及隔离夹具。

## 公共接口、依赖与状态归属

沿用原生 NSIS 控件、路径检查、安装事务和就绪回执。侧栏复用 `sidebar.footer.action`、`createUpdateStore` 和 `naumiDesktop`。下载、强制策略、空闲检查、重试和退出仍由 `createDesktopUpdates` 和原安装门禁决定。

原 `dialog.showMessageBox` 不支持自定义版式和独立滚动的长更新说明；工作台未登录或未挂载侧栏时也需要提示。改用现有桌面端的本地沙箱子窗口模式，只向通知返回立即重启或稍后，不另建更新器。窗口加载异常回退系统对话框。

## 本次实现与迁移状态

- 去掉左右分栏和 Windows 标准标题栏。原窗口样式为 `0x94ca0844`，只有最小化，没有最大化。保留固定尺寸、品牌、版本、系统菜单和原关闭行为；文件操作过程中不提供关闭命令。安装路径、默认保留数据、卸载、重开、失败和成功仍由原生页面管理。以 `--delete-app-data` 显式要求清除时不再提示保留。
- [四款交互预览](../../design/installer-motion/index.html) 与实际安装器共用同一份 Canvas 实现。每次进入可见安装、卸载或更新进度页，随机选一次方块拼装、黑胶慢放、浮光泡泡或山湖一日。动画不表示真实进度，不参与下载、安装或完成判断。后台下载有真实百分比时才显示数字。响应系统减少动态效果偏好。
- NSIS 静态控件不适合拖动唱片、捏泡泡或拨动山湖时间。`desktop/installer/MotionWindow.cs` 仅在原生进度页下创建临时子控件，不新增安装壳或重写安装事务。内容来自内嵌本地资源，限制导航、无主机对象，窗口消息只处理移动、最小化；子控件随进度页退出，使用独立临时目录。缺少 WebView2 时保留原生动画、拖动区与最小化按钮；重新打开超时后停转，完成页只播放一次勾选动画。静默模式不启动子控件。
- `npm --prefix desktop run installer:ui` 复用现有位图构建和本机 .NET Framework 编译器，生成 `runtime/installer-web`。首次在 Windows 上构建需 pwsh、NuGet Provider 和可访问 NuGet 的网络，或在该目录预置匹配 SHA256 的 Microsoft.Web.WebView2 1.0.3537.50 包。构建期校验固定哈希，随安装器携带 SDK 许可证；用户安装时不联网下载 WebView2。原生单独测试先运行此命令，避免只测到无交互后备路径。
- 侧栏更新入口不挪位；检查、下载、就绪、准备、重启、忙碌、离线使用同一状态流。普通弹窗默认聚焦稍后，强制更新无稍后选项。修复原生关闭、重新打开缺少按钮位图，以及隔离重开夹具缺少服务版本、重复启动日志被覆盖的问题。

## 验证命令、结果及证据层级

- `node --test desktop/tests/installer*.test.cjs desktop/tests/update*.test.cjs tests/desktop-update*.test.mjs`：78/78 通过（包含标题区回归检查）；`node desktop/scripts/verify-installer-path.mjs`：真实 NSIS 路径检查 9/9。
- 在 `desktop/` 下用 `node node_modules/electron/cli.js scripts/verify-installer-motion.cjs` 打开生成页面：四款交互、窄屏、每次单选与保持均通过，随机样本出现四款。首次黑胶拖动释放失败，增加 pointerup、pointercancel 收尾后重验通过。
- `node node_modules/electron/cli.js scripts/verify-update-notice.cjs`：实际 Electron 模态窗口立即重启、稍后、Esc、强制四例通过，验证长文本、焦点和返回值，不执行真实更新。`scripts/render-desktop-updates.mjs` 加隔离 Electron 注入的原生 API 夹具验证侧栏 14 项，包括未知和 62% 进度、不重复检查、忙碌重试、强制、收起、网页卸载监听等。
- `node desktop/scripts/verify-installer-ui.mjs`、同命令加 `--preview`、`node desktop/scripts/verify-update-friendly.mjs` 编译后分别驱动隔离窗口。初期 `NavigateToString` 产生 data URL 被拒、隐藏控制器未显式显示，两项均已改正；最终实际截图看到单画布黑胶及方块，安装、卸载预览、更新均观察到可见 WebView 子控件。新样式 `0x940a0844` 无系统标题栏；确认页最小化、还原、关闭及进度页最小化通过。指定不存在的 WebView2 运行目录仍有原生动效且能完成。更新超时停转、重试、共两次启动、双版本就绪后退出通过。结束后测试动效进程与临时配置目录均为 0。

### 标题区补验

本线程在 `codex/setup-titlebar` 接续同一工作树和切片，基线为本地 main `f86b4aa`，同步前后 origin/main 均为 `30667f6`。原生确认页已实测可拖动；WebView2 会捕获鼠标，原先标题区按下后窗口位移为零。让子控件先释放鼠标再交给系统移动窗口。原生文件页不属于 nsDialogs，无法复用它的点击回调；在原动效宿主里复用最小化位图和同一组窗口命令，仅在浏览器内容未显示时提供原生控件。

重新生成资源后，隔离安装、非破坏卸载预览、更新和缺少 WebView2 四条路径均正常完成。前台真实指针在确认页、交互动效和无 WebView2 进度页分别拖动 40×24 像素，窗口均按对应距离移动。验证了进度页最小化和还原、交互页关闭禁用、确认页关闭取消；更新夹具收到就绪回执后自行退出。自包含预览与内嵌 HTML 的 SHA256 相同。

## 未完成项与下一步

完整分发包、实际产品卸载、UAC、多显示器缩放、真实下载和升级到新版本仍需发布前验收。本次没有修改用户安装或线上更新源。

本切片计数 1。同步记录：d6a98aa → 43c83ac269101f062611d54521ec535e1d2371df（0.4.31）→ 30667f66e2472fa263f266a958d86fa01a7b4de2（仅发布记录）。界面改动不属于已发布的 0.4.31。
