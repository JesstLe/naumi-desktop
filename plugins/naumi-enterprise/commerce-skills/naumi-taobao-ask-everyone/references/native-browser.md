# Naumi 原生浏览器流程

所有操作复用 `naumi_browser`。先state，navigate到 `https://web.m.taobao.com/app/mtb/ask-everyone/list?refId=<商品ID>`，snapshot看当前页面。缺少标题/问题区域时不认定“0问”；检查商品是否匹配。页面显示登录时让用户在本地完成登录；验证码、二次验证由用户处理。Cookie留在原Chromium partition，不读document.cookie、不复制浏览器profile。

使用最新snapshot中的selector/ref执行click、fill、press，翻页/滚动后重新观察。先读取现有问题。用户确认前不点击发布/邀请；确认后在网站现有提问表单填写，核对完整文本，再点击一次提交。只在可见真实成功回执后记posted；回执缺失或超时记unknown并停止，不通过再次提交验证。

同账号仅一个原生批次，使用naumi_commerce的browser_acquire/release。它是本地串行准入，不是网站授权、不代替原生工具权限，也不是自动后台排队。失联批次不自动抢占；原Session核对页面已停止后才能结束。退出保留用户页面和登录态。
