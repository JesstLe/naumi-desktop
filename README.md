# Naumi

Naumi 企业协作工作台，支持本机 Web 与 Windows 桌面端。仓库：<https://github.com/JesstLe/naumi-desktop>

## 快速开始

```powershell
npm ci --no-audit --no-fund   # 安装锁定版本的依赖
npm start                     # 后台启动 Web 工作台 http://127.0.0.1:3080
npm stop                      # 校验 PID 后停止
npm run verify                # HTTP 健康检查
```

- `Start-Naumi.ps1 -Open`：后台启动并打开带本次启动令牌的浏览器入口；数据在 `.dsh`（不入 Git）。
- `Start-NaumiDesktop.ps1`：启动 Windows 桌面端（Electron + NSIS 安装器）。
- 自定义 URL、API Key 与模型分组在 设置 → 模型连接 配置，凭据/会话/日志均不入 Git。

## 企业中台单次文本问答

在 Windows 桌面端的「设置 → 企业中台」绑定员工账号。在会话输入框输入 `/enterprise` 查看中台已标价的对话模型，再输入 `/enterprise 模型ID 问题`。模型 ID 使用目录中的实际值。发送前核对中台地址、文本和积分标价；选择「取消」不会调用模型。

只发送本次文本（最多 1200 字符），不发送历史、附件或工具。命令和结果由当前 DSH 会话记录，不改变默认模型。实际 Token、扣费和余额以中台回执为准。中台仅返回连通提示也可能扣分，结果不明时先核对账本，不要直接重发。

独立文本验证版没有预置模型，无需操作“请选择模型”。如果 `/enterprise` 弹出参数补全，先按 Esc 收起，再按 Enter 查看目录。验证版沿用桌面登录，使用独立数据目录，不替代正式版的 Agent 和工具调用。可在 `desktop` 下运行 `npm run build:platform-preview`，然后在仓库根运行 `node scripts/verify-platform-preview.mjs` 验收。详见[验证范围与限制](docs/changes/2026-12-14-platform-preview.md)。

## 桌面端构建与发布

```powershell
cd desktop
npm ci        # 桌面端依赖（electron / electron-builder / electron-updater）
npm run build     # 构建安装器（runtime/naumi-desktop-release/）
npm test          # 桌面端测试；仓库根 npm run app:test 为全量回归
npm run release   # 构建 + 更新日志注入 + 发布 GitHub Release（更新源）
```

- 自动更新：客户端默认经国内镜像检查与下载（镜像失效自动回退 GitHub 直连），
  下载完成后弹窗展示 [CHANGELOG.md](CHANGELOG.md) 对应版本的更新日志。
- 发布只从 main 构建固定版本；详见 [docs/implementation/DESKTOP_AUTO_UPDATE.md](docs/implementation/DESKTOP_AUTO_UPDATE.md)。

## 文档

- 开工前：[AGENTS.md](AGENTS.md)、[协作与交接说明](docs/AGENT_COLLABORATION.md)
- 部署与运维：[DEPLOYMENT.md](DEPLOYMENT.md)、[VERIFICATION.txt](VERIFICATION.txt)
- 模块实现记录：[docs/implementation/](docs/implementation/)、变更记录：[docs/changes/](docs/changes/)
- 定制范围与验收：[docs/implementation/NAUMI_CUSTOMIZATION.md](docs/implementation/NAUMI_CUSTOMIZATION.md)
- 模型路由：[CCSWITCH.md](CCSWITCH.md)（仅版本化凭据引用，密钥在本地应用目录）

## 上游与许可

本项目在 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)
基础上定制，运行包与其许可声明通过 npm 依赖与各 `NOTICE.md` 保留；Naumi 定制部分见模块文档。
