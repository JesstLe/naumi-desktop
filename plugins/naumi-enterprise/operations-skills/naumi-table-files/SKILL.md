---
name: naumi-table-files
description: Excel/CSV/TSV/JSON检查、合并、去重、拆分，文件整理、复制、重命名预览与确认执行时使用。
---

# 表格与文件批处理

使用内置naumi_operations，params是JSON对象字符串；不要安装运行时、调用开发机路径、复制登录态或绕过原生工具权限。

table_inspect读取表头、工作表、类型和前5行，不修改原文件；多sheet需明确选择。不执行公式、宏和外链。长编号保留原类型与精度问题，不猜缺失数字。table_merge params={inputs:[明确路径...]}，列名不一致先核对；table_dedup指定keys，不随意丢其他列；table_split指定column。输出在当前账号独立目录，CSV/MD/XLSX/JSON，原文件不改。

文件操作必须先file_plan params={files:[{from:workspace内明确源文件,to:workspace内新目标,mode:"copy"或用户明确要求的"rename"}]}。默认copy，原件保留。不递归枚举整个电脑、不覆盖既有目标、不删除目录或原业务资料。展示完整计划与源hash，用户确认后再file_apply confirmed=true、原operationId和expectedRevision。

执行前再次CAS源dev/inode/size/mtime/hash、拒绝链接和越界；逐文件写前持久化journal，目标独占创建。中断/超时只有已读回项为完成；started未知项进入PENDING_RECOVERY，不自动重试或回滚，不拿同内容文件猜成功。file_status核原计划/状态；保留部分结果供用户确认后处理。
