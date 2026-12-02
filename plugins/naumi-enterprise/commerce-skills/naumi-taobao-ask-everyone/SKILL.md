---
name: naumi-taobao-ask-everyone
description: 淘宝自动问大家。用户给商品提问、批量问题、查询问大家、发起回答邀请或查看提问台账时使用。使用Naumi当前会话内置浏览器；先预检与展示具体清单，用户确认后串行填写提交，逐条记录真实结果。
---

# 淘宝问大家

本技能已内置，无需安装其他客户端、浏览器驱动或开发环境。复用 `naumi_browser` 与 `naumi_commerce`，不使用其他应用的tab/evaluate/CDP，不导出Cookie、不索取聊天中的密码。先阅读内置 `naumi-browser` 技能，再读 [原生操作流程](references/native-browser.md)。

1. **明确任务**：接受商品ID或链接；提取商品 `id`/`refId`，不是 `skuId`。用户只要求查看时只读，不准备发布。只有一个账号时直接复用当前内置浏览器，不强迫用户选座席。切换外部已连接页或其他淘宝账号前需用户明确选择，不自动多开账号扩量。
2. **预检**：直接问题调用 `naumi_commerce(action=ask_validate,itemId,question)`；批量CSV/JSON使用当前workspace文件 `input`。模板见 [导入模板](templates/questions-import.csv)。复用 [问题内容指南](references/content-guide.md)，准备或生成的问题必须逐条展示。对网页现有问题与本账号台账去重，posted或unknown记录不重发。
3. **确认门**：展示每条「商品ID/商品名 × 完整问题」，标出重复/校验问题。等待用户本轮明确“确认/发吧”后才进入填写与提交；修改清单后重新确认。请求“内置这个技能”或“看看效果”不授权发布。
4. **同账号串行**：生成并保留operationId UUID，调用 `naumi_commerce(action=browser_acquire,kind=ask,operationId)`。只有owned=true才操作；busy不等于已排队，不抢占、不绕过。每条提交之间至少20秒；该间隔不是规避限额，也不保证平台接受。先观察页面，再填写/提交，之后观察真实结果；不用页内脚本或私有接口。连续3条明确失败停止。
5. **逐条入账**：只有页面明确出现“已向买过的人发起了回答邀请”或原生可核对的等价成功回执才调用 `ask_record`，status=posted，receipt写可见原文。失败写failed；未提交写skipped；超时/取消/回执不明写unknown，绝不再点一次凑成功。此工具只记账，不会发布。
6. **收尾**：先停止/观察原页面，再 `browser_release` 原operationId，status=complete/blocked/unknown并写receipt。报告成功/失败/未知/跳过的精确条数；出现验证、登录失效、RGV587或滑块立即停止，交给用户处理，不自动重试、不换账号绕过。

台账由当前Naumi账号隔离保存，更新技能/软件不删除台账。`ask_history`读当前账号记录；损坏时保留原件和备份并报错，不当成空历史。不存在自动发回答、点赞、删帖或修改评价的步骤。

示例用户请求：`给这些商品准备问大家问题，先让我确认清单。`
