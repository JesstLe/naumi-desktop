# 原生只读评价采集

复用当前会话的naumi_browser，state→navigate→snapshot→当前selector点击评价区/按时间排序→snapshot。每次页面变化重新观察，不猜固定DOM坐标。淘宝URL为https://item.taobao.com/item.htm?id=<商品ID>；天猫URL为https://detail.tmall.com/item.htm?id=<商品ID>。只从用户已授权的当前商品出发；不把登录账户当作企业后台权限。

只读实际可见评论，不合成、修改、发布评价。平台隐藏/限制部分评论时记录范围与不完整，不能用接口200或空白页证明零差评。保留首评/追评/商家回复，去重同条；不带出买家账号、Cookie、电话等非必要字段。

同一Naumi账号的在线问大家与巡检通过本地batch串行准入，busy由原任务结束后再开始；不抢占失联任务。所有真实浏览器操作仍经原生工具权限与当前会话生命周期。技能指令和本地batch不是网页代码沙箱，也不能替代网站授权。
