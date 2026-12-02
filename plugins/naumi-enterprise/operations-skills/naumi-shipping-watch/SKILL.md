---
name: naumi-shipping-watch
description: 检查订单、超时未发货、缺货、负责人分组、催办清单时使用。只读导出文件与本地台账，不修改订单、不发送催办消息。
---

# 聚水潭未发货巡检

使用内置naumi_operations，params是JSON对象字符串；不要安装运行时、调用开发机路径、复制登录态或绕过原生工具权限。

先shipping_inspect检查input的CSV/TSV/JSON/XLSX；多sheet必须明确sheet。识别真实表头，不猜字段。params可给columns映射，普通数量和总库存不能替代pending_qty/available_qty。长订单号数值失真或公式隔离，不修造。

shipping_run要求params显式scope、asOf、snapshotAt和rules：mode=report_only、timezone=Asia/Shanghai、platform_wait_hours、eligible_statuses、near_deadline_hours、historical_days、max_snapshot_age_hours以及team_rules_confirmed=true。小时门槛由团队确认，不默认12/18属于平台政策。owners是平台/店铺/标签/问题类型/负责人的明确映射；缺负责人为待分派，冲突不猜名字。导出快照晚于核对时刻拒绝，过旧快照标待刷新。缺失于筛选导出不结案，旧快照不能回灌新台账。

需要在线导出时只用当前会话naumi_browser并取得本次授权：只筛选、读取、下载，不改订单。用naumi_commerce browser_acquire(kind=review)在同账号串行，结束原批次。验证码/登录失效停；不换账号/私有接口绕过。工具返回HTML/MD/JSON/CSV/XLSX真实文件路径，区分需处理、未分派、待核实、已关闭和异常输入行。shipping_status按同一scope查本地台账。生成清单不等于已经催办。
