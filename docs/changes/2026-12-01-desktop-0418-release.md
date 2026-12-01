# Desktop 0.4.18 指定模型代理发布

## 模块与职责

本任务唯一完成 DeepSeek、GLM、Ling、fable5.2 的内置连接分流与客户端发布。不部署47，不修改原Clash选择、TUN、系统代理，不安装或重启用户原客户端。运行源码固定 `e091ad5ee2347be1ed873a8800e442338f34ca8a`，功能提交 `56c972cbae75064efd81c4c26277b961164526bb`。

## 接口、依赖、状态归属

沿用原模型目录、URL/Key、opaque ID、PiAiAdapter、stream/streamSimple。四模型在请求级使用独立Mihomo子进程，其他模型保持原路径。普通账号认证仍走原接口；无后台模型目录/权限下发。良心云私有输入只包含香港/日本两节点，不含订阅链接。节点认证随包分发，manifest明确记录 credentialBearing；这不是不可提取的秘密存储。GPL文本和固定上游源码随核心附带。

## 实现、发布及回退状态

- 已发布 <https://github.com/JesstLe/naumi-desktop/releases/tag/v0.4.18>，tag精确指向运行源码。
- 安装器527626651B，SHA256 `06b81291fead70f3ca5c9b89c44b968f1b47e4e751d3043e415263bf5c30c716`。
- 稳定交付 `D:/NaumiReleases/0.4.18`，旧0.4.17完整交付/公开资产保留。
- 现有构建未配置Authenticode证书，不将hash核验说成代码签名。
- 桌面原快捷方式仍指`C:/Program Files/Naumi/Naumi.exe`，0.4.17；未替用户执行安装/重启。

## 验证命令、结果及证据层级

- 原源码58项通过；最终全仓1233/1233、0skip、exit0。集中真实核心覆盖四模型分流/其他模型原路径、并发、reset/503不重放、取消、鉴权、进程硬退出和启动中关闭、下次独立请求恢复。
- 18文件独立副本按SHA CAS恢复原字节，原58项再次通过；未对用户安装或原数据回灌。
- 标准`npm --prefix desktop run build`成功，45690文件逐项重开核hash。实际安装包四配置×12场景、旧0.4.17暖缓存与linked-service升级通过；28个本地推理（20代理/8原路径），0真实供应商调用。安装器内core/config/代码与已验EXE相符。
- 合法普通账号既有会话副本真实启动，client/service均0.4.18，15目录/本地bundled模式通过。原profile保持，既有副本不等于用户已经升级。
- 候选传输真实微型测试5个独立UUID、每次64上限：DeepSeek/Ling完整；GLM max-tokens且DONE/usage齐全，不记内容完整；fable首次TLS重置保留，预热收尾调整后另一个新输入完整。无自动重试/旧任务回放。包门禁使用本地供应商，不把它混称5个真实调用都成功。
- 正式publish显式验证bundled和proxy凭据分发ack及完整包门禁；上传201/GitHub digest与本地SHA一致，公开notes/tag/asset重开一致。
- 实际旧0.4.17 EXE、合法会话隔离副本、未修改默认feed，真实下载到ready。独立读完整下载文件SHA256/SHA512与匿名读取的公开latest.yml一致。专用curl第一条慢传partial、第二条直连TLS reset原样保留，不把它们记为独立curl完整GET成功。
- 包扫描：模型密钥及节点认证只在两个预期defaults资源；Git、日志、EXE/asar无意外明文副本。不把安装器描述为不含凭据。

## 未完成项与后续

发布与默认更新下载已完成；用户是否安装/重启由用户决定。不能从有限合成测试推出所有运营商长期成功率或永久无网络错误。节点仍受原套餐有效期、额度和并发条件约束。本次不调整其他模型、旧UNKNOWN、第三方业务次数或用户任务。

证据：`D:/NaumiReleases/0.4.18/evidence/`；私有原始诊断与节点输入仅保留在受保护 `D:/NaumiDiagnostics/model-proxy-20261201`，不进入Git。四工件为该诊断目录的 `MODIFIED_FILE.zip`、`DIFF_FILE.patch`、`VERIFICATION.txt`、`ROLLBACK.sh`，交付目录另有已重开副本。
