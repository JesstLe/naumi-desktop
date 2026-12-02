---
name: naumi-operations-daily
description: 汇总今天运营、问大家、差评巡检、发货异常、竞品批次，生成日报和钉钉草稿时使用。
---

# 运营日报与待办

使用内置naumi_operations，params是JSON对象字符串；不要安装运行时、调用开发机路径、复制登录态或绕过原生工具权限。

daily_report params={date:"YYYY-MM-DD"}；只汇总当前Naumi账号已有回执与台账，标明日期、原来源ID、状态和数据范围。相同范围取最新导出；不把多次相同快照相加，不把unknown/待验证计成功。不伪造销售额、成交量或没获得的数据。

返回Markdown/HTML/CSV/XLSX/JSON和notificationDraft。它们是本地结果，不是钉钉已送达，也不是全店真实实时数据。只有用户另外明确同意具体接收人和正文后，才使用既有naumi-dingtalk技能发送一次并读真实回执；未知不重发。用户另行要求定时才用原生调度，安装本技能不创建计划任务。
