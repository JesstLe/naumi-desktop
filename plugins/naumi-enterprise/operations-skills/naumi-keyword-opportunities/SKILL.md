---
name: naumi-keyword-opportunities
description: 关键词机会、淘宝销量前10、竞品覆盖、标题库匹配、发货地分析、逐词断点恢复时使用。
---

# 关键词机会与竞品采集

使用内置naumi_operations，params是JSON对象字符串；不要安装运行时、调用开发机路径、复制登录态或绕过原生工具权限。

keyword_prepare输入含关键词列的表格；params={column:"关键词",titles:[用户明确标题库],requiredLocation:用户确认地区或null,preserveDuplicates:是否保留重复词}。不把山东或开发机标题库设为所有人的默认值。表格字段与来源明确，重复词是否保留遵用户要求。

在线采集复用naumi-browser技能与naumi_commerce串行批次：仅本次用户明确授权后读淘宝销量排序首页，标广告并排除，保留page_rank、title、payment、shop、location、item_id和https商品链接。验证码/滑块记waiting_validation，不绕过；用户处理后沿原position继续，已完成词不重跑。

每词观测写workspace JSON：position/status/evidence/sort="sales"/page=1/noMore和products。广告is_ad必须已核对boolean，page_rank必须是实际顺序；不足10个且没有明确结束证据不算完整。keyword_record需原operationId和expectedRevision，读取原批次而非新建替代。自然排名与前5/10覆盖由本地工具计算；空白页不是empty。keyword_status/export给next位置与原始证据。工具只保存用户可核对的页面观测，不代表已验证全部站点真实数据。
