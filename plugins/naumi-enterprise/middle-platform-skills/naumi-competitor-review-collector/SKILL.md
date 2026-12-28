---
name: naumi-competitor-review-collector
description: 替代旧 Chrome 扩展，使用 Naumi 内置浏览器（或已连接 Chrome/Edge 标签页）的本机登录态，只读采集淘宝/天猫/京东竞品主评正文与买家实拍图并一键幂等回流至企业中台「智能评价工作台」竞品资料库。仅当用户明确要求采集竞品评价、抓竞品买家秀或回流中台评价素材时使用；严禁替用户发布/提交评价或绕过风控验证码。
---

# 竞品带图评价采集与中台回流

本技能实现「**客户端本机带登录态采集 → 企业中台统一沉淀与 AI 洗稿/69 码保真换图**」的端云闭环，彻底替代旧版 Chrome 扩展与手工导 CSV。

- **唯一真源在企业中台**：69 码产品主档、竞品评价资料库（`mkt_competitor_review`）、已用防重标记、AI 洗稿与 69 码保真 AI 换图均留在中台「增长营销 → 评价上传中心 → 方式 C 一对一智能评价工作台」，不在客户端另建本地主档或本地换图流程。
- **严格只读与合规范畴**：仅采集公开可见的**主评正文**和**主评买家实拍图**，自动剥离追评正文/追评图与买家头像/勋章图标；严禁自动发评、修改评价、抓取 Cookie 或绕过登录墙/验证码/风控。

## 1. 确认中台连通与回流目标

1. 先调用 `naumi_middle_platform`（`action: "status"`）确认当前客户端已连接企业中台；未连接时提示用户在「设置 → 企业中台」完成连接后再试。
2. 确定中台回流目标（`platformItemId` 我方商品 ID，或选品场景的 `compId`）：
   - 若用户已在指令中给出我方商品 ID（例如 `10098234101`），直接使用，不重复追问；
   - 若用户未给出目标商品 ID，调用 `naumi_middle_platform`（`action: "invoke_tool"`, `toolName: "naumi_list_smart_review_items"`, `argumentsJson: "{}"`）查询当前员工有权限的智能评价商品 ID、已绑定 69 码主档与现有库存，展示清单并请用户选定后再回流。

## 2. 本机浏览器只读采集（复用 `naumi_browser`）

先遵循内置 `naumi-browser` 技能边界，仅操作淘宝（`*.taobao.com`）、天猫（`*.tmall.com`）、京东（`*.jd.com`）商品页：

1. **打开并核对商品页**：
   - 若用户提供了竞品链接，调用 `naumi_browser`（`action: "navigate"`, `url: "<竞品链接>"`），再调用 `action: "snapshot"` 核对页面已加载；
   - 若用户已在当前内置浏览器或已连接的 Chrome/Edge 标签页打开了竞品商品页，直接 `action: "state"` + `action: "snapshot"` 核对即可。
2. **风控与登录闸门（遇阻即停）**：
   - 只要页面出现登录墙、扫码登录、滑动验证、安全验证或访问受限（或 `extract_reviews` 返回 `loginRequired: true` / `blocked: true`），**立即停止本轮采集**，明确请用户在浏览器里手动完成登录或验证后再通知继续；绝不自动重试或绕过。
3. **进入完整评价区与带图筛选**：
   - 根据 `snapshot` 看到的真实 selector，点击「查看全部评价 / 商品评价 / 累计评价」；
   - 若用户明确只要带图买家秀（或默认给 69 码 AI 换图准备素材），优先点击页面上真实存在的「图/视频 / 有图评价 / 晒图」筛选标签，并再次 `snapshot` 确认视图切换成功。
4. **提取主评正文与实拍图**：
   - 调用 `naumi_browser`（`action: "extract_reviews"`）执行固定只读提取，直接获取结构化主评列表（每条含 `text`、`rating`、`date`、`images`、`productTitle`）以及 `panelOpen`、`reportedTotal`、`loginRequired`、`blocked`；
   - 若当前提取条数少于用户期望（默认 20 条，优先有图评价），使用 `wheel` 向下滚动评价列表或点击「加载更多 / 下一页」后再次调用 `extract_reviews`，在内存中按 `text + images` 合并去重，直到满足目标条数、翻页见底或出现风控提示。
   - 若未打开「查看全部评价」且仅采到首页少量评价，如实告知用户当前为商品详情页可见范围，不伪造完整数量。

## 3. 幂等回流中台智能评价资料库

1. 清洗并整理待回流列表：
   - 仅保留有正文或有实拍图的条目，按 `text + images` 去重；
   - 若用户要求「只要带图评价」，在回流前过滤掉 `images` 为空的条目；
   - 绝不回传买家昵称、手机号、Cookie 等非必要隐私字段。
2. 构造稳定批次幂等键 `idempotencyKey`（例如 `comprev-<platformItemId>-<YYYYMMDDHHmmss>`），调用 `naumi_middle_platform`：
   ```json
   {
     "action": "ingest_competitor_reviews",
     "payloadJson": "{\"idempotencyKey\":\"comprev-10098234101-20261228101500\",\"platformItemId\":\"10098234101\",\"sourcePlatform\":\"taobao\",\"sourceUrl\":\"https://detail.tmall.com/item.htm?id=...\",\"reviews\":[{\"text\":\"...\",\"rating\":\"5\",\"date\":\"2026-12-20\",\"images\":[\"https://...\"],\"productTitle\":\"...\"}]}"
   }
   ```
   - 若请求超时或网络结果未知，**保留原 `idempotencyKey` 核对或安全重发**（中台按 `idempotencyKey` 幂等返回 `replayed: true`，绝不重复写库）。
3. **向用户汇报实际回执**：
   - 说明目标商品 ID（`platformItemId` / `compId`）、本次采集条数、含图条数、中台回执的新增入库条数（`insertedCount`）与去重跳过条数（`skippedCount`）；
   - 提示用户切回中台「增长营销 → 评价上传中心 → 方式 C 一对一智能评价工作台」点击「刷新」，即可对照我方订单执行 AI 洗稿与 69 码保真 AI 换图，人工核对后再派发 B 端。
