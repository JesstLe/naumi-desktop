# Agency Agents 中文角色库接入

## 模块与职责
本任务负责固定上游角色库、本地按需检索、单会话角色上下文与原生 Skill 入口。基线 main 1e1fd55da676afb65d2474c1179fa2d77e48f903；独立分支 codex/agency-agents-zh-20261205；无并行写入者。文件限定 agency-agents*、agency-skills、host 注册、package files、导入/验收脚本及对应测试；真实集成暴露原 context-recovery 创建监听器提前结束串行分发，附带一行非 bailing 修复及回归。发布元数据单独记录，不覆盖共享工作树既存删除与 untracked。

## 调研与复用取舍
上游固定 jnMetaCode/agency-agents-zh@2994192a4a95bfafcd3239c72b8d170bf1ceb762。实际 328 个角色、22 个角色部门（strategy 为额外流程文档，不作为角色导入），MIT，保留完整原始 Markdown 与许可；不运行上游安装器/脚本，不导入广告、示例应用或其模型/权限设置。
Harness 0.2.2-rc.1 原生 agentPresets.register 声明的是完整隔离插件树，会 eagerly load，未提供角色文本继承现有 preset 的轻量接口。故不复制328套默认插件/执行器、不改已存在 preset；复用原生 SystemPrompt.context + Session plugin record + Skills provider + defineTool，作为单个按需角色目录。用户原 Bot、模型和权限保留。临时多人任务继续由已有 native subagent/团队工具管理；角色库只是方法与职责材料，不自动开328个员工。

## 公共接口、依赖、状态与事务归属
naumi_agency_agents 提供 search/read/current/activate/clear。只读目录检索返回摘要和分页，read 才载入完整角色。activate/clear 只改调用者自身会话，需 expectedRevision CAS；成功以 sessions.flush 持久化 ACK 为准；未知失败先 current 读回，不盲目重放。选择记录绑定 sessionId，其他会话/分叉不继承，恢复同会话可以读回。活动角色通过原生动态上下文按步装配，原始 {{模板}} 不插值。角色文档不是权限、模型、工具、账号或真实资历授权，不替换产品系统提示、身份和用户任务。

## 当前实现与迁移状态
离线 vendored 角色；单 skill naumi-agency-agents 负责发现，避免把328份正文和完整目录塞入每次请求。生成 pin/index/每文件 SHA，运行读回校验后载入；更新上游是明确固定commit导入，不运行时拉取。

## 验证、未完成与下一步
2026-12-05 集中结果：

- 基线既有 Bot 生命周期 `node --test tests/naumi-bot-runtime.test.mjs`：9/9。新创建事件回归先在原实现复现 1 FAIL：`later native installers must receive the same creation event`；原因是 Cordis serial 对 `true` bail，原 mount 返回 true。修为 block-body 不传递内部布尔值，未更换执行器/SDK。
- `node --test --test-concurrency=2 tests/agency-agents.test.mjs tests/context-recovery.test.mjs tests/naumi-team-panel.test.mjs tests/naumi-bot-runtime.test.mjs`：55 PASS。覆盖328原字节、嵌套游戏角色、索引/许可/正文篡改、原生 Session/Projection、并发CAS、flush未知对账、当前/其他/fork会话隔离、模板括号字面量、Cordis已有/晚创建Agent及卸载。
- `node scripts/verify-agency-agents-native.mjs`：15 checks PASS、15 loopback fixture requests、0真实供应商调用；真实 CLI/AgentLoop/tools/Skill/系统提示/持久化，两个完整Host重启，启用后恢复与清除后继续保持解除；原生 Bot/team 工具仍注册。初次真实失败和标题 helper 先于主请求导致的夹具断言失败独立保留，不把 wire 中虚构 tool_call 当已注册工具。
- `node --test --test-concurrency=2 tests/*.test.mjs desktop/tests/*.test.cjs`：1410 PASS / 0 FAIL。独立worktree使用原依赖junction；CUA/ops-python复用0.4.26已验证发行包只读组件，未改业务代码绕过输入。

本地完整证据目录：`C:/NaumiDiagnostics/agency-agents-zh-20261205`；原 profile 写入0，47/NAS写入0。源代码验收不等于原安装版已加载。按项目正式发版流程处理0.4.27，必须固定main、标准构建原有门禁、包内后端同样15项原生验收、完整下载校验后才记发布。无需用户设置菜单，直接说“用前端开发者角色检查这个页面”或“用中国电商运营专家角色分析这个商品”，助手通过单skill发现目录再按需载入。

迭代计数1；提交前第二次fresh origin/main仍为基线，无外部主线漂移。副本回滚只处理本任务精确文件和校验值，不回写账号数据、不删除会话角色历史。旧安装版无该plugin时忽略ignorable角色记录；历史保留，不自动重演工具或模型请求。
