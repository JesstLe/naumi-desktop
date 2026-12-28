# Naumi Bot 侧边栏部门/业务分组（Bot Sidebar Sections）实现与交接

## 模块与职责

为左侧 **Bot 导航栏** 提供可折叠的「部门 / 业务线分组」视图组织能力，解决多业务线、多店铺 Bot 平铺难以检索的问题，同时保持所有 Bot 身份、工作区、记忆、任务、群聊及原有拖拽建群/排序逻辑不变：

1. **零侵入默认体验**：未创建任何分组（或切换到「已归档 Bot」视图）时，列表保持原有平铺展示，不增加任何视觉噪音。
2. **主 Bot 置顶与部门分区**：主 Bot（或用户置顶 Bot）默认锚定在顶部分隔线上方；下方按用户创建的部门分组展示，支持折叠/展开、折叠态组内工作红绿点提醒、重命名、上下排序和解散分组（解散只取消分类，将成员移回「未分组」，绝不删除任何 Bot 或群聊）。
3. **三种归类入口**：
   - 单个 Bot / 群聊的 `⋯` 菜单 → **移动到分组**（支持移入、移出或现场「新建分组…」并自动归入）；
   - Ctrl/Shift 多选 Bot 后，在多选操作条点击 **分组** 批量移入；
   - 直接将 Bot 拖拽到某个 **分组标题行**（或「未分组」标题行）放手归类；原有 Bot-on-Bot 拖拽排序与拖拽叠放建群聊（四宫格预览）逐字节保持不变。
4. **搜索自动展开**：搜索关键词匹配成员名或分组名时，自动展开命中的折叠分组并显示命中计数（如 `1/4`），清空搜索后恢复原有折叠状态。

## 公共接口、依赖方向、数据/状态/事务归属

- **Host 持久化真源**：
  - `plugins/naumi-enterprise/bot-sections.js`（`BotSectionsStore`、`installBotSections`）：
    - 独占 `<DSH_HOME>/naumi/bot-sections.json`（原子临时文件 rename、`0o600` 权限、symlink 防护、CAS `revision` 校验、去重与单归属约束：每个 `botId` / `roomId` 至多属于一个分组，最多 40 个分组，同名忽略大小写拦截）。
    - 提供本机 Owner 鉴权 + 同源头校验（`x-naumi-bot-sections: 1`、`Cache-Control: private, no-store`）路由：`GET/POST /naumi/bot-sections`，支持 `create` / `rename` / `toggle` / `reorder` / `assign` / `delete`。
  - `plugins/naumi-enterprise/host.js`：安装 `installBotSections(ctx)` 并注册静态资产 `bot-sections-model.js`。
  - `plugins/naumi-enterprise/package.json`：将 `bot-sections.js` 加入 `files` 发布闭包清单。
  - `desktop/scripts/prepare-runtime.mjs`：`scanRuntimeInventory` 新增 `bot-sections.json` 隐私拦截，防止用户本地部门名随运行时打包泄露。
- **前端展示与状态层**：
  - `plugins/naumi-enterprise/assets/bot-sections-model.js`：纯函数分区布局 `partitionSidebarRows`、归属查询 `sectionForItem`、中文错误映射 `sectionErrorLabel`，以及带 `localStorage` 瞬时缓存和 409 自动重试一次的 `createBotSectionsCatalog`。
  - `plugins/naumi-enterprise/assets/bot-sidebar.js` & `bot-sidebar.css` & `bot-sidebar-model.js`：复用既有 `BotRow`、`Avatar`、`.nx-bot-menu` 与 `transientDragNotice`，增量挂载 `SectionHeader`、`GroupRow`、行内建组/改名表单及多选批量分组入口；严格保留 `bot-chat-model.js` 与 `bot-sidebar.js` 中受 `tests/bot-folder-motion.test.mjs` 保护的 `finishDrop` / `onDragOver..onDragEnd` 原样切片，且窄轨模式（`data-wide=false`）下自动退化为细分隔线，不挤压 36px 头像热区。

## 本次实现与迁移状态

- **基线提交**：`3e0c81f15a61fe782c80352aa0bcaff284acd332`（`origin/main`）
- **任务分支 / 工作目录**：`codex/bot-sidebar-sections`（独立 worktree `E:/Workspace/naumi-bot-sections`）
- **明确不改的内容**：未修改 `bots.js`、`bot-chat-model.js`、`bot-groups.js`、`bot-group-service.js`、`bot-group-store.js`、原生 `finishDrop` / `onDragOver..onDragEnd` 逻辑及他人未提交改动；未触碰运行中的 `Naumi.exe`（端口 3080）。
- **迁移状态**：新建 `<DSH_HOME>/naumi/bot-sections.json`（`version: 1`），缺省文件视为空分组列表，零存量迁移风险。

## 验证命令、结果及证据层级

1. **单元、字节锁定回归与包闭包审计**：
   - 命令：`node --test tests/naumi-bot-sections.test.mjs tests/bot-folder-motion.test.mjs tests/bot-drag-groups.test.mjs tests/naumi-bots.test.mjs tests/naumi-bot-management.test.mjs tests/naumi-thread-bot-separation.test.mjs tests/naumi-unified-chat.test.mjs tests/delivery-ui-polish.test.mjs && node scripts/audit-enterprise-package.mjs`
   - 结果：76/76 通过（含初次包含 `naumi-enterprise.test.mjs` 的 90/90 通过）+ `PACKAGE_CLOSURE PASS`（退出码 0）。验证了持久化、CAS 冲突自动重试、单归属切换、Owner/同源校验、`bot-sections.json` 打包隐私拦截、以及既有拖拽建群/动效/窄轨回归零破坏。
2. **隔离真实 DSH Web + Playwright Chromium 端到端 UI 验收**：
   - 命令：`node scripts/verify-bot-sections-ui.mjs`
   - 结果：18/18 项通过、0 个页面错误（退出码 0），实测覆盖：零分组平铺基线、创建「京东自营」「天猫业务」及同名报错、单个菜单移入、Ctrl 多选批量移入、群聊移入分组、真实拖拽 Bot 到分组标题归类、主管顶部锚定、折叠并刷新持久化、搜索自动展开并显示 `1/4` 命中计数、清空搜索恢复折叠、行内重命名、分组上移、解散分组后保留所有成员于「未分组」。4 张界面截图已逐张视觉核验并完成细节打磨复测。
   - **证据层级说明**：以上均在独立临时 `DSH_HOME` 与随机环回端口下完成，不代表已重新打包桌面 EXE 或已更新本机运行中的 `Naumi.exe`。

## 未完成项与下一步

- **当前未执行项（超出本任务范围）**：未构建桌面端安装包，未重启或覆盖正在运行的 `Naumi.exe`（端口 3080）。
- **后续可选增强**：如业务需要按部门一键发起群聊，可在分组 `⋯` 菜单中增量增加「用组内成员建群」快捷项（复用现有 `groupRequest` 契约）。
