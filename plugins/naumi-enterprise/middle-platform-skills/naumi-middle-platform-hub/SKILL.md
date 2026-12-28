---
name: naumi-middle-platform-hub
description: Naumi 桌面端 (dsh) 与企业中台端云协同操作手册：查经营真利润、拉取企业 AI 技能库、回流本机采集的投流/VOC/选品数据及任务派发。
---

# Naumi 桌面端 × 企业中台端云协同规范（v0.4.29）

当员工需要与 **Naumi 多渠道电商企业中台** 联动时，必须遵循「**本地执行重任务、中台管权限与数据**」的分工原则：

1. **先查连接状态与可用工具**：
   - 调用 `naumi_middle_platform`（`action: "status"`）确认中台连接在线；
   - 调用 `naumi_middle_platform`（`action: "list_tools"`）查看当前员工在 `@MallDataScope` 数据隔离下有权调用的中台原生工具。
2. **同步企业 AI 技能库（人走 Skill 留）**：
   - 调用 `naumi_middle_platform`（`action: "sync_skills"`）可将中台最新沉淀的合规体检、保本 ROI 诊断、爆款主图拆解、竞品差评挖矿等企业技能拉取到本机技能目录复用。
3. **本机 RPA / 浏览器采集结果回流中台**：
   - 在本机浏览器采集完自家淘宝/京东差评或问大家后，通过 `action: "ingest_voc"` 回流中台 VOC 口碑中心；
   - 在本机浏览器采集完竞品淘宝/天猫/京东主评正文与买家实拍图后，通过 `action: "ingest_competitor_reviews"` 幂等回流中台智能评价工作台竞品资料库（可先用 `invoke_tool` 调 `naumi_list_smart_review_items` 确认目标 `platformItemId`，详见 `naumi-competitor-review-collector` 技能）；
   - 在本机采集完京准通/万相台/阿里健康实时推广消耗后，通过 `action: "ingest_ad_spend"` 回流中台重算实时毛利与保本临界 ROI；
   - 在本机采集完生意参谋/京东商智/蝉妈妈趋势与爆款竞品数据后，通过 `action: "ingest_market_intel"` 回流中台选品情报中心。
4. **隐私边界**：
   - 严禁未经用户明确确认自动上传本地私有聊天记录；仅当用户主动要求归档交付成果时，才携带 `confirmArchive: true` 调用 `action: "archive_session"`。
