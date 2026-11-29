# 小组件 HTTPS 检查

核对日期：2026-11-30。适用于「小组件」，不套用「小程序」的网络配置规则。

## 官方依据

- [小组件网络使用说明](https://miniapp.xiaohongshu.com/doc/DC956503)：页面当前在「1. 服务器域名配置」下明确写着「不做限制」。
- [xhs.request](https://miniapp.xiaohongshu.com/doc/DC531914)：发起 HTTPS 网络请求。
- [xhs.uploadFile](https://miniapp.xiaohongshu.com/doc/DC956772)：客户端发起 HTTPS POST 请求。

因此，先前将小程序「合法域名白名单」要求直接用于本项目的说明不准确，已更正。官方文档不限制服务器域名，不等于已验证所有 IP 证书在客户端或提审流程中的兼容性。

## 当前结果

- `http://YOUR_SERVER_HOST/wisebook/health`：200，`{"status":"ok"}`。
- `https://YOUR_SERVER_HOST/wisebook/health`：8 秒超时，没有通过 HTTPS 检查。未关闭证书验证。
- 服务器 443 端口原有其他业务，智账尚未配置该 HTTPS 入口；不能直接将现有地址的 http 改成 https 即宣称通过。
- `.local/widget-tunnel-preview` 是关闭 IDE URL 检查的开发预览，不是严格网络验证结果。

## 验收方法

1. 给智账配置 HTTPS 入口。使用域名时，证书需覆盖该域名；保持纯 IP 时，需要受信任 CA 签发、SAN 明确包含该 IP 的证书。证书须在有效期内、证书链完整。
2. 在电脑和手机浏览器打开 HTTPS 健康检查地址，不允许忽略证书警告。电脑也可用 `curl.exe -v --connect-timeout 5 --max-time 15 https://YOUR_SERVER_HOST/wisebook/health` 检查，不使用 `-k`。
3. 开发者工具开启 URL／TLS／HTTPS 证书校验，取消「不校验」选项，再编译对应 AppID 的预览；不能沿用关闭校验的隧道配置作为通过依据。
4. 手机使用移动网络验证登录、查询账本、文字识别、图片上传和文件上传；逐项检查 HTTP 状态、证书、超时及接口错误。
5. 最终以对应小组件的上传、提审及审核结果确认发布可用性。

域名能让 HTTPS 配置更常规；如坚持不用域名，可评估受信任 IP 证书，再完成严格校验和真机验证。
