---
name: naumi-tmall-review-monitor
description: 淘宝/天猫差评巡检与长期评价台账。查看历史、导入CSV/JSON、分析差评、按商品ID查当前评价时使用。默认离线；本次用户明确要求线上巡检后，使用Naumi内置浏览器串行读取页面，不修改或生成买家评价。
---

# 差评巡检

复用原评价判定、导入、语义复核及长期台账，原生 `naumi_commerce` 工具负责本地处理。无需Codex、外部Chrome/CDP或额外安装Node/Excel库；使用软件内置环境。不读个人商品清单或原开发机配置。

## 数据源

- 查看此前结果：`review_history`，items为商品ID（空格或逗号分隔）；没有历史就如实说明，不自动联网。
- 用户提供CSV/JSON：`review_import`，input是当前workspace内明确文件，reviewLimit是要求的条数。用户没指定时只问一次每商品需要最近多少条（1~100）；有明确数就不重复问。参考 [导入模板](templates/review-import-template.csv)。
- 本次用户明确要求“去淘宝/天猫查看当前评论、在线巡检”才进行下面在线流程；仅商品ID不是浏览器许可。

## 在线流程

使用 `naumi_browser`；先读取内置 `naumi-browser` 技能及 [采集流程](references/native-browser.md)。生成稳定operationId，调用 `browser_acquire(kind=review)`；仅owned=true继续，busy不冒称已排队，不另起外部浏览器绕过。使用当前会话浏览器打开商品，snapshot核对商品/评价区域；按网站真实排序/翻页/滚动收集实际可见评论，保留原文、日期、追评、商家回复及来源。用户本地登录，验证立即停。

将本次实际观测逐条保存为workspace JSON（items包含item_id/product_title/product_image/current_count/recent_reviews；每条content/review_date/kind/reply），再 `review_import`。这是“网页观测转录→本地文件入账”，报告的文件导入层级不得改称接口采集证明。未展示的图片/评论不猜，不抓取Cookie或私有网页请求，不执行任意JS。缺总数/页面不完整时保留PENDING/不完整证据，不造0、不提交伪完整台账。

只有确认“按时间排序”才能称“最近N条”；否则说本次可见范围、排序未确认。实际不足N条且未发现差评时结论必须“未确认”，不是无差评；100+保持截断口径。完整性和报告格式见 [报告契约](references/report-contract.md)。

停止/观察原页面后，用原operationId `browser_release`，complete/blocked/unknown写真实receipt。验证码/登录过期/安全验证立即结束本轮，不重试、不改评价、不绕过平台限制。

## 分析与交付

规则是初判，不把“曾经担心/别人产品问题/最终已解决”一律判成当前商品差评。需要语义复核时读 [分析契约](references/analysis-contract.md)，按review_hash制作analysis JSON，再 `review_analyze`（input为分析文件，operationId为原reportId），不得虚构评论。

工具返回当前Naumi账号私有目录中的CSV、Markdown、XLSX及报告路径。在对话中交付真实文件；XLSX浅色表头、筛选、冻结首行、差评高亮，不含宏/可执行公式。跨日追加、同日快照替换，升级不清历史。不同Naumi账号的台账互不混用，原个人版台账不静默迁移。

示例用户请求：`导入这份评价表，每个商品检查20条并整理差评台账。`
