# 第四阶段：员工接入演练

负责人 Droid。codex/platform-employee-pilot，E:/Workspace/naumi-desktop-employee-pilot。
本地 main `19a1b8e89b51113222da6f37a880a8ad366c14be`，origin/main `ab663cc6b16d8062fea5485e6c8bf3d817544796`，保留前序三个未推送提交。
仅负责 `scripts/employee-pilot/` 和本文，复用桌面主进程 `MiddlePlatformSession`，不改变发行行为或中台源码。

## 结论

**不放行真实组织同步。** 独立密码预置可避免该员工走统一初始密码路径，但无法保护部门里未预置的成员、避免停用账号恢复、或让既有 JWT 立即失效。64 仍是沙箱，未配置正式密钥及试点部门，未执行写入、调用企业钉钉或付费模型。本次只做联调验证，功能迭代及发布计数不增加。整合前刷新，远端和本地基线均未变。

## 职责和复现

- `scripts/employee-pilot/run.py` 校验 JAR 指纹，使用本地 Docker 的临时 internal 网络、临时 MySQL、Redis 和独立 JRE，无端口映射。只复制服务包、探针和桌面两个模块。迁移后随机初始化合成管理员，禁用其余七个种子账号，退出时移除本次容器、卷和网络。没有生产地址、凭据入口或远端数据库参数。
- `scripts/employee-pilot/probe.mjs` 与测试 API 共用网络命名空间，在容器回环地址模拟钉钉组织、花名和令牌响应。只在这个一次性实例通过 `/api/system/integrations/DINGTALK` 开启模拟正式模式；首次请求先验沙箱不能同步。`/api/system/users`、`/api/system/dingtalk/sync-org`、`/api/auth`、`/api/open` 均由真实中台执行。账号、授权和积分归中台管理，桌面复用 `desktop/app/middle-platform.cjs` 和 `deep-link.cjs`，以临时内存替身代替系统密钥库。不是 Electron 界面或真实钉钉验证。
- 版本：中台 `efb4bfbacd339f85cdff46019618d57ada403e41`，64 与本地 JAR SHA256 均为 `603852ad82aa018c7124ec5ba52c3b078917e393c1f92fec6ac16a818a329908`。需 Python 3（本次 bcrypt 5.0.0），本地 Docker 预置 `mysql:8.0`、`redis:7-alpine`、`node:22-alpine` 和 `run.py` 所列固定 Temurin 21 镜像。脚本不自动拉取。

```powershell
node --check scripts/employee-pilot/probe.mjs
python scripts/employee-pilot/run.py E:/Workspace/naumi-zt-build-efb4bfb/zhongtai-backend/zt-admin/target/zt-admin-1.0.0.jar
```

## 实测与证据边界

两条命令均退出 0。脚本是固定版本行为复现，**包括断言已知风险，退出 0 不是安全放行**。`BLOCKER` 表示原服务风险仍存在，换包要重新审定基线和断言。

1. 显式独立随机密码预置 1 人，重复创建拒绝。PAT 绑定成功，桌面档案为 operator、余额和月额度均为 17；读到 5 项模型、7 项工具，仅为目录。指定非集团根和子部门，关闭离职处理，核对实际部门请求范围及花名数量。员工模拟携带主管标志，调岗并重试后仍同 ID、同密码、同角色。数据库仅 1 条对应身份，累计发放 17，消费 0。另一个创建请求填 0，实际余额及月额度均为 500。
2. 状态接口首尾均确认定时同步关闭。同一实例的同步重叠请求返回 409。未证明多实例互斥或中途异常能完整回滚。十人返回且原试点缺席时，显式 `enableOffboardingSync: false` 保留缺席人，但 **10 人全部自动启用**，实查 9 个 operator、1 个 ops_lead，各发放 1000。重试未新建。源码 `DingTalkOrgSyncService` 新建分支使用固定初始密码，未用该密码尝试登录。
3. 网页登出只令该 JWT 失效。停用后新的密码登录返回业务码 403，PAT 返回 401，桌面在下次请求后解绑，重连被拒；之前已兑换的桌面 SSO JWT 仍能读取 `/api/auth/me`。演练主动对该 JWT 调用 `/api/auth/logout` 后再读 401 并解绑。这不是现有桌面“断开”按钮的远程撤权保证，也不代表能清理其他设备。
4. 再同步恢复了手工停用的账号和未吊销的 PAT。管理员显式吊销 PAT 后再次同步，旧 PAT 仍不可用。未在真实员工、浏览器或真实供应商上做此操作。

## 下一步及停止条件

- 继续保持沙箱、关闭定时同步，不点管理页空请求同步、不用默认创建或重置按钮。正式模式还可能触发 Stream，关闭定时任务不等于禁止其他集成动作。
- 如需先试桌面绑定，单独审批一名测试身份、明确部门与角色、**正数**小额度、有效期和回收人。先核验唯一映射、备份与回退；用受控方式创建独立随机密码，仅发限期 PAT 并退出签发会话，不启用组织同步或 SSO。停用时逐枚吊销，逐会话退出并复验，不能确认所有会话已收回则不放行。此方案不是钉钉免登。不得在聊天、日志或 Git 中传递凭据。
- 真实组织接入另需限定可见范围的企业应用、明确非集团根 ID 和子树名单，审批真实数据写入。默认密码、自动赋权和复活、JWT 撤权、同步前预览和异常回退需要中台方先解决或提供等效保障。桌面不替代服务端授权；没有修改中台源码、生产数据库或网络。
