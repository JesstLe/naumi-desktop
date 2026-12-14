# 桌面端对齐企业中台：身份与目录

## 模块与职责

桌面端单独实施，分支 codex/desktop-platform-align，工作树 E:/Workspace/naumi-desktop-platform-align。开工及收口 main、origin/main 均为 ab663cc6b16d8062fea5485e6c8bf3d817544796。中台只读参考 efb4bfbacd339f85cdff46019618d57ada403e41。共享目录原有网关脚本删除不纳入。功能切片 1，未发布。

## 公共接口与状态归属

- 复用 settings.section、桌面 preload、MiddlePlatformSession 和原有 DSH 文件技能提供器。设置 → 企业中台输入可信 HTTPS 地址并填写 PAT，或在中台唤起桌面端后于票据有效期内核对免登账号。中台发出的 OPEN_WORKSPACE 不含地址，不能用外部链接指定凭据接收方。收到票据不自动绑定或执行任务。票据兑换返回 JWT 而非 PAT，需确认员工后才通过 safeStorage 保存；Agent 不提供免登及个人资料操作。
- `/api/auth/me` 提供员工、部门、角色及积分；`/api/open/v1/models` 只显示模型目录和标价。工具、技能、心跳用现有接口。授权和积分以中台为准，不在本地维护账本。HTTP 和 AjaxResult 分别判断，401 清除当前绑定，403 不注销其他能力，402 区分额度不足。断开连接是本地解绑，不代表服务端撤销令牌。
- 仅清理清单可证明由同步生成且未经用户修改的技能。更新中途写入失败回滚，切换账号或断开后拒收旧结果。归档仍要求 confirmArchive，改用 `/api/open/desktop/sessions/sync`，校验 synced 和会话标识，不重放未知结果。

## 验证结果

旧测试 9 项通过但归档夹具使用了不存在的路径；替换为实际契约并增加边界测试后修复前 6 项失败。独立工作树初次宿主测试缺少 node_modules，使用主目录已安装依赖后运行：

`node --test desktop/tests/middle-platform*.test.cjs tests/naumi-enterprise.test.mjs tests/desktop-update-ui.test.mjs tests/model-recovery.test.mjs`

58/58 通过。浏览器使用真实设置组件、React 与合成 IPC，验证令牌错误与重试、免登取消与确认、零余额、标价、技能同步、刷新和断开。未在打包 Electron 中实测系统唤起、实际员工权限、上游请求或扣费。

## 迁移边界与下一步

中台 DesktopOpenGatewayController 当前对上游强制 stream=false，只提取 message.content，再生成 finish_reason=stop 的文本回包，不保留 tool_calls。模型列表也不提供上下文、最大输出及图片输入规格。不可据此推断原生 Agent 能力。缺少有效上游时还可能返回连通提示，不能把 200 视为真实模型成功。

保留旧模型、密钥配置和历史会话，不把企业目录挂到 DSH 选择器，不静默切换供应商。待有兼容工具调用及能力元数据的授权接口后，再验证调用和工具回传、停止、历史迁移、积分扣退与无密钥安装包。未修改钉钉组织同步或中台任何文件。
