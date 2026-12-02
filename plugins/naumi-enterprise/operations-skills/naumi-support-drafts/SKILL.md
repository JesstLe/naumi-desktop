---
name: naumi-support-drafts
description: 差评后续处理、客户投诉分类、售后待办、客服回复草稿时使用；不自动回复或承诺赔偿。
---

# 售后归类与回复草稿

使用内置naumi_operations，params是JSON对象字符串；不要安装运行时、调用开发机路径、复制登录态或绕过原生工具权限。

先读取用户明确指定的投诉/评价和本店实际售后政策，不编政策或把其他商品的问题判成当前商品。source可以是原报告ID/review_hash或用户提供文件位置。使用现有语义能力拟回复；缺信息时只问必要项。

support_prepare input JSON为{cases:[{caseId,content,source,replyDraft}]}。工具复用现有上下文判定，保存来源、草稿和需核对承诺，返回浅色表格/Markdown/JSON。无replyDraft时仅分类，不凭空声称已生成回复。退款、补偿、医疗功效等承诺明确待人工确认。工具永不点击发送，不改退款/订单状态；回复客户必须用户另行确认具体内容与接收对象，未知发送结果不重放。
