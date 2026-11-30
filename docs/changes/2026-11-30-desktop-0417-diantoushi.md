# Desktop 0.4.17 店透视兼容发布

## 模块与职责

本任务唯一负责桌面插件兼容与0.4.17发布，不更动47/NAS、原账号资料或第三方额度。公开版本：<https://github.com/JesstLe/naumi-desktop/releases/tag/v0.4.17>。

## 公共接口、依赖与状态归属

复用Guests、BrowserExtensions、原生tab.actions、账号/工作区partition、Electron session/API。新增API和网络规则薄适配，官方CRX脚本不改。Windows执行目录与原fullSHA安装包分离；account-owner/fullSHA/逐文件inventory验证不变。

## 实现与迁移

版本tag/runtime固定`6d7551de383d9af7c577b9460760b159a304bc40`。原0.4.16和其更新源/交付副本保留。首次1aac47a候选在额外真实插件UI验收发现264字符路径失败，未发布；最终候选短目录165字符实际加载通过。没有额外安装第二版到用户机器；唯一最终公开资产SHA256 `14cd4e7adee83f1bfae03083b97aa71b43b2e3472a497e4e30173e30fa0219d4`，504669372B。现有构建没有配置Authenticode证书，不把完整性hash等同代码签名；店透视原CRX签名另行真实校验。

## 验证结果与层级

- baseline62，集中83，完整1220/1220，exit0；22个源码文件独立副本原字节回滚后baseline62通过。
- 原厂实际content/worker/popup API51，真正XLSX/CSV/Blob导出，download pause/resume/cancel、Cookie/隔离、offscreen、network rules实际拦截/header修改；两进程重启write5/read8与原插件生命周期22均PASS。
- 最终Naumi.exe+app.asar原生交互9项PASS，包含真实管理页“安装”→官方包下载/签名/SHA→已加载；同EXE的API51通过。
- 标准npm full build与mandatory4配置×12真实包场景PASS，实际0.4.16缓存升级/linked-service、15模型/14image+1text、无后台模型下发请求、0真实模型调用。正常合法会话副本实际client/service0.4.17通过。
- GitHub最终release/tag/notes/readback通过；匿名GET完整504669372B及SHA256/SHA512一致。初次TUN上传慢，单一自身进程中止，草稿未公开，保留exit1；同固定资产改用单进程物理接口/默认TLS上传201并核API digest，未改系统代理/路由，之后公开。
- 实际快捷方式仍指`C:/Program Files/Naumi/Naumi.exe` 0.4.16；该EXE用隔离profile副本和默认feed发现0.4.17并下载校验ready。未安装、未重启原客户端、原profile0写。

命令：`node --test --test-concurrency=2 tests/*.test.mjs desktop/tests/*.test.cjs`；`node scripts/verify-diantoushi-restart.mjs`；设置`NAUMI_COMPAT_RELEASE`后`node scripts/verify-diantoushi-native-ui.mjs`；`npm --prefix desktop run build`。

## 完成与后续

公开分发已完成，不把匿名网页/fixture通过说成已登录会员商业任务全部通过。官方会员/次数规则未修改；任意其他Chrome插件不作全API兼容承诺。使用入口：内置浏览器→浏览器插件→店透视→安装并确认权限。

稳定交付与回执：`D:/NaumiReleases/0.4.17/`及`evidence/DELIVERY_RECEIPT.json`。四工件为`evidence/MODIFIED_FILE.zip`、`DIFF_FILE.patch`、`VERIFICATION.txt`、可执行`ROLLBACK.sh`。本次后续文档提交不更改已发布包字节，不触发再次build。
