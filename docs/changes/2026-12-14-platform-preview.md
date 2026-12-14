# 企业中台文本验证版（桌面端）

## 范围与接口缺口

独立工作树 E:/Workspace/naumi-desktop-platform-keyless，codex/platform-keyless。开工本地 main 73cd9d92be8113fbd139c90914259a47b4bf0f28，origin/main ab663cc6b16d8062fea5485e6c8bf3d817544796。中台只读。仅改桌面端构建、启动、企业命令显示与验收。

真实预览 EXE 首条 `/enterprise` 到达本地夹具一次，但 10 秒内没有可见回复。DSH 0.2.2-rc.1 的 `chatViewDefinition.isActive` 排除所有 command，单独注册 `conversation.chat.commandview` 无法让空白会话显示。0.3.0-rc.1 仍有相同条件。沿用原生交付扩展的版本哈希和单锚点检查，只让 enterprise 命令也算聊天活动，命令内容复用按会话注册的 commandview 槽。保留已有命令、输入器、队列及持久化；不改共享依赖。上游开放逐命令可见性配置后撤掉该激活扩展。

## 职责、依赖与迁移状态

- 桌面端任务负责人：Droid。`desktop/app/{platform-edition,internal-trial,backend,main,preload}.cjs` 在单实例锁前比对应用内版本标记和后端清单，隔离 `platform-text-preview` 数据目录，拒绝外部服务根和旧链接，不注册默认系统协议、不启用稳定版更新器、不引导账号模型、不分发内置模型。桌面身份登录不变；中台绑定、票据和费用确认仍由主进程管理。预览后端过滤旧模型环境，停用原有 pi-ai 适配器；这不是网络沙箱。
- `desktop/package.json`、`desktop/scripts/{prepare-runtime.mjs,build-desktop.mjs,verify-staged-runtime.cjs}`：只允许目录构建，使用 `runtime/platform-backend` 和 `runtime/naumi-platform-preview/win-unpacked`，不复用旧包。解决 beforePack 固定旧目录及 electron-builder 叠加资源列表的问题，独立配置只允许两个指定资源映射。正常发行仍要求原模型输入。未调整发布脚本。
- `scripts/native-delivery-extension.mjs`、`plugins/naumi-enterprise/client.js`：打包时处理 staged 副本；原生输入区仅在预览版提示命令用法。原生模型选择器保留位置，空目录仍显示“请选择模型”，不影响命令。命令卡片按会话呈现纯文本和账单，不创建第二条消息或再次调用模型。

## 验收

1. `desktop` 目录 `npm run build:platform-preview`。使用 Node 24.19.0、DSH 0.2.2-rc.1、已有离线 CLI 和浏览器扩展缓存、已校验的 Python/CUA 资源。构建使用独立工作树，未提供内置模型文件。闭包 PASS、禁止路径 0。生成未签名 0.4.29 目录，不是安装器或新版本发布。
2. 仓库根 `node scripts/verify-platform-preview.mjs`。最终包后端清单 46978 项逐文件 SHA 通过，检查额外文件和禁止的配置文件名。真实 EXE、临时用户目录、合成登录与中台回环服务，确认对话框在测试进程中按地址、模型、金额、文本匹配。原生模型 0，首条问答可见，3+4=7 Token、扣 2 余额 8。无参数目录先 Esc 关闭原生参数补全再 Enter，能看到单价；取消、解绑后拒绝都可见。总共 1 次模拟聊天 POST、旧模型网关 0、真实付费 0；关闭后验证子进程退出。
3. 首批 148 项中旧启动条件源码断言失败 1 项；`tests/bundled-model-control.test.mjs` 保留原模式要求并纳入预览分支。`tests/platform-preview.test.mjs` 验证输入冲突、资源、默认门禁、隔离、原生活动判断和依赖漂移。最终 `node --test desktop/tests/backend.test.cjs desktop/tests/middle-platform*.test.cjs tests/platform-preview.test.mjs tests/group-files-output.test.mjs tests/bundled-model-control.test.mjs tests/naumi-employee-package.test.mjs tests/naumi-internal-trial.test.mjs tests/trial-model-upgrade.test.mjs tests/embedded-model-publication.test.mjs tests/desktop-update-ui.test.mjs tests/naumi-enterprise.test.mjs tests/model-recovery.test.mjs` 161/161。`node scripts/audit-enterprise-package.mjs`、主进程和 preload 语法、`git diff --check` 通过。

## 同步和限制

本轮第 3 个功能切片，成功发布 0。合入前刷新两次，origin/main 前后都是 ab663cc6b16d8062fea5485e6c8bf3d817544796，已包含在任务基线；整合远端后本地基线仍为 73cd9d92be8113fbd139c90914259a47b4bf0f28，保留前两次本地提交。仅本地整合，不推送、不发布、不修改中台。验收后整体移动目录到 `E:\NaumiPreviews\platform-text-20261214`，Naumi.exe SHA256 为 `F311B43C8B61D5E095A1624FA7B57764564C42031AD7173ABF89C23C33FFF99A`。

未扫描整个包内任意字节的所有潜在凭据，未以真实员工、供应商或生产积分验收，未验证跨重启回放。当前网关不保留原生工具调用，不能替代正式版普通 Agent、多模态和历史模型。下一步在获授权的测试环境核对账号权限、真实积分账本及会话恢复，不自动切换正式用户。
