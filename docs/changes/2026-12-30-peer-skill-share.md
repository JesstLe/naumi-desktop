# Naumi 桌面端同事按钉钉花名点对点互传技能

## 模块与职责
- **模块**：桌面端主进程技能打包/脱敏/安全安装引擎 + 实时长连接接收 + DSH Agent 工具 + 底部悬浮收件确认卡片 UI。
- **修改范围**：
  - [skill-share.cjs](file:///e:/Workspace/naumi-desktop/desktop/app/skill-share.cjs)：零外部依赖的 POSIX USTAR + PAX UTF-8 `.tgz` 打包/解包引擎（完整保留中文/超长路径与大体积二进制资源，**不限文件大小**）、多根目录本地技能发现、敏感文件跳过（`.env` / `.vault` / `*.pem` / `node_modules` / `.git`）、文本明文密钥扫描（`sk-` / `ghp_` / `naumi-pat-` / JWT / 私钥块，自动豁免占位示例）、接收端 SHA256 强验签 + 防路径穿越/符号链接 + 原子替换与失败回滚。
  - [middle-platform.cjs](file:///e:/Workspace/naumi-desktop/desktop/app/middle-platform.cjs)：新增 `searchColleagues`、`listLocalSkills`、`listInstalledSharedSkills`、`previewSkillShare`、`shareSkill`（强制 `confirmSend === true`，优先 OSS 预签名直传 PUT，无 Content-Type 锁定、无体积上限，离线/无 OSS 小包自动回退 INLINE）、`listSkillSharesInbox`、`listSkillSharesOutbox`、`acceptSkillShare`、`rejectSkillShare`、`cancelSkillShare`。
  - [middle-platform-realtime.cjs](file:///e:/Workspace/naumi-desktop/desktop/app/middle-platform-realtime.cjs)、[main.cjs](file:///e:/Workspace/naumi-desktop/desktop/app/main.cjs)、[preload.cjs](file:///e:/Workspace/naumi-desktop/desktop/app/preload.cjs)：监听 WS `SKILL_SHARED` / `SKILL_SHARE_RESPONDED` 与重连补拉；窗口未聚焦时弹原生 Windows 系统通知；所有新 IPC 动作统一经 `trusted(e)` 鉴权。
  - [middle-platform.js](file:///e:/Workspace/naumi-desktop/plugins/naumi-enterprise/middle-platform.js)、[middle-platform-runtime.js](file:///e:/Workspace/naumi-desktop/plugins/naumi-enterprise/middle-platform-runtime.js)、[SKILL.md](file:///e:/Workspace/naumi-desktop/plugins/naumi-enterprise/middle-platform-skills/naumi-middle-platform-hub/SKILL.md)：挂载 `<home>/shared-skills` 至 `@deepseek-ai/dsh-skill-filesystem` 实现收下即热加载；为 `naumi_middle_platform` 工具新增 `find_colleagues` / `list_local_skills` / `preview_skill_share` / `share_skill` / `list_skill_shares` / `accept_skill_share` / `reject_skill_share`。
  - [skill-share.js](file:///e:/Workspace/naumi-desktop/plugins/naumi-enterprise/assets/skill-share.js)、[skill-share.css](file:///e:/Workspace/naumi-desktop/plugins/naumi-enterprise/assets/skill-share.css)、[host.js](file:///e:/Workspace/naumi-desktop/plugins/naumi-enterprise/host.js)、[client.js](file:///e:/Workspace/naumi-desktop/plugins/naumi-enterprise/client.js)：右下角非阻塞收件确认卡片（无待接收时零渲染；展示发送人花名·部门、文件清单、大小、`纯指令技能` vs `含可执行脚本` 风险徽章、可展开 `SKILL.md` 预览、支持收起为胶囊、「收下并启用 / 覆盖更新并启用」与「忽略」）。

## 基线 SHA 与分支
- **基线 SHA**：`6398eddb434e2c36cf64fb786a8caac8e166d2f5`（`main` / `origin/main`）
- **任务分支 / worktree**：`codex/desktop-skill-share` @ `E:\Workspace\naumi-desktop-skill-share`

## 验证命令、结果及证据层级
1. **单元与端到端集成测试（隔离测试层）**：
   - `node --test desktop/tests/skill-share.test.cjs desktop/tests/middle-platform-auth-models.test.cjs desktop/tests/middle-platform-contract.test.cjs desktop/tests/middle-platform-text.test.cjs desktop/tests/identity.test.cjs`：**64/64 PASS**（含 3.2MB 二进制 + 中文/超长路径 `.tgz` 往返无损、SHA256 篡改/路径穿越/符号链接拦截、明文密钥拦截、OSS 直传 → WS 秒推 → 原子安装/覆盖更新/忽略、回环 Bridge + `MiddlePlatformRuntime` 端到端校验）。
   - `node scripts/audit-enterprise-package.mjs`：`PACKAGE_CLOSURE {"files":645,"status":"PASS"}`。
2. **真实 Chrome 渲染与交互体验自审（隔离 UI 层）**：
   - 通过 Playwright 驱动真实 Chrome 渲染 `skill-share.js` + `skill-share.css`，实操检查 4 个核心状态并截图审查：待确认卡片初始态（42.6 MB 含脚本风险提示 + 附言）→ 展开文件清单与 `SKILL.md` 预览 → 收起为右下角胶囊 → 点击「收下并启用」后弹出绿色生效提示并切入下一条「覆盖更新并启用」纯指令技能卡片，零 console/page 报错。

## 未完成项与上线前提
- **需要双端部署上线后员工侧才可真实互传**：
  1. 企业中台后端（`naumi-middle-platform`）需部署到生产服务器 `https://zt.naumi.top`（自动运行 Flyway `V56__desktop_skill_shares.sql`）；
  2. 桌面端（`naumi-desktop`）需打包发布新版本（如 `v0.4.50`）供员工升级。
