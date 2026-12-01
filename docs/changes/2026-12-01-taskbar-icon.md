# Windows 任务栏图标与通知验收的 Shell 状态

## 模块与职责

基线 `c2f546f39832169d4bf1b675efce36c031d2a6f9`；独立 `codex/taskbar-icon-20261201`。用户补图是任务栏通用图标，不是网页底部品牌图。本任务仅修复本机一个失效入口和通知验收脚本，不修改发布包、模型、业务数据库或原客户端进程。

## 调研与实际原因

- 已安装0.4.20 EXE及app.asar完整SHA与稳定发布包相同；EXE资源图标为N，asar中ICO/PNG在实际Electron44均可成功解码，不是品牌资源丢失。
- 公共桌面、公共开始菜单均指向 `C:/Program Files/Naumi/Naumi.exe`，图标和AppUserModelID正确。
- 用户级开始菜单 `Naumi.lnk` 也使用 `com.naumi.desktop`，但指向已清理的 `D:/NaumiBuilds/browser-direct-continuation-20261201/runtime/naumi-desktop-release/win-unpacked/Naumi.exe`，icon为空。其最后写入14:52:27与上一轮实际插件通知验收吻合。用户级入口会覆盖正确的公共入口。
- 仅隔离Electron userData并不隔离Windows Shell。真实通知注册会按EXE名称写入用户开始菜单；仅改app.setName/AUMID也未阻止同名入口写入。两轮真实包失败已保留，测试自身的确切改动均按SHA恢复，未冒称零Shell写入。

## 公共接口、依赖与事务归属

复用Electron shell.readShortcutLink、现有Notification与ExtensionAPI。新test-only `notification-test-identity.cjs` 使用独立AUMID，并在通知前快照Naumi/当前EXE对应的精确链接。结束时仅恢复目标为本测试EXE、AppID为本次随机命名空间、且当前字节CAS仍匹配的测试注册；其他管理员/用户改动不覆盖。恢复后逐字节验证，只通知对应Shell条目，不清全局缓存、不重启Explorer。

测试脚本在打开浏览器之前建立外层保护，API runner建立内层保护；成功和失败均执行收尾。`temporaryRegistrations` 与 `productionShortcutRestored` 如实报告临时Shell写入，不能用最终字节相同声称过程中从未写入。

## 实现与验证

本机只修复用户开始菜单这一个失效Naumi链接：target/cwd/icon改为现有安装，AppUserModelID保持，原字节及SHA备份。实际客户端PID36292与已签名核实的后端PID40324保持，未关闭会话或重启原应用。

- 原回归5项中4PASS/1FAIL，复现缺少通知保护。
- 最终7项定向测试PASS，覆盖原入口保持、自身注册恢复、原来无文件时清理、异主/并发漂移拒绝、独立命名与脚本接入时序。
- 独立真实Windows通知显示成功；实际0.4.20 EXE原插件API51项、原生界面10项PASS；API内层实际观察1次临时注册并恢复，外层结束零漂移。0真实供应商请求，未用空实现伪装通知成功。
- 快捷方式副本回滚恢复原始SHA，正式入口及MODIFIED_FILE保持修复后字节。原始坏入口只在副本恢复，不回灌到用户开始菜单。

## 交付与下一步

四制品 `D:/NaumiDiagnostics/taskbar-icon-20261201/{MODIFIED_FILE.lnk,DIFF_FILE.json,VERIFICATION.txt,ROLLBACK.sh}`，另存实际包回执、原失败和源代码差异。本切片是本机入口修复及test-only防复发，不修改0.4.20安装器或发布新版本。任务栏最终像素未再截取；已验证的是链接归属、真实图标资源、精确刷新请求与运行进程保持。
