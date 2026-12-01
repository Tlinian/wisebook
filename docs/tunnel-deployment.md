# 本机运行、服务器转发

2026-11-30 配置的开发联调入口：`http://YOUR_SERVER_IP/wisebook`。

请求路径：小红书预览 → 服务器 Nginx 的 `/wisebook/` → 服务器回环端口 13300 → 加密 SSH 反向隧道 → 本机 127.0.0.1:3000 → 本机 ezBookkeeping。数据库和模型密钥保留在本机，没有迁移账目到服务器。

## 当前运行方式

- 本机 API 与 ezBookkeeping 沿用 `.local/device-test/processes.json` 记录的服务。
- Windows 任务计划程序 `WisebookReverseTunnel` 在当前用户登录时启动隧道，连接断开后每 10 秒重试；SSH keepalive 为 20 秒、连续 3 次无响应后重连。
- 运行脚本为 `deploy/windows/start-tunnel.ps1`；日志位于 `.local/tunnel/ssh.log`。使用本机已有 SSH 私钥，私钥不上传。
- SSH 主机名通过被 Git 忽略的 `.local/tunnel/server.txt` 配置，也可在启动脚本前设置 `WISEBOOK_TUNNEL_HOST`；不要把个人服务器地址写入已跟踪文件。
- SSH 远端监听仅绑定 `127.0.0.1:13300`，不将转发端口直接开放公网。
- Nginx 在原站点中增加 `include /etc/nginx/wisebook-tunnel-location.conf;`，仅处理 `/wisebook/` 路径。原网站根路径及 443 业务保留；没有安装 Docker 或替换服务器的 Node.js。
- 修改前的 Nginx 配置保存在服务器 `/var/backups/wisebook/`。
- 当前 HTTP 入口屏蔽反馈管理页面和管理员 API；管理反馈仍访问本机 `http://127.0.0.1:3000/admin/feedback`。

查看或启动隧道：

```powershell
Get-ScheduledTask -TaskName WisebookReverseTunnel
Start-ScheduledTask -TaskName WisebookReverseTunnel
```

暂停隧道：

```powershell
Stop-ScheduledTask -TaskName WisebookReverseTunnel
```

任务仅管理隧道，不负责自动启动本机记账服务。本机需持续开机、联网并运行两个服务，关机或睡眠期间入口不可用，固定支出不会执行，服务恢复后按既有规则补记。

## 小组件开发预览

```powershell
$env:WISEBOOK_TUNNEL_API_URL = 'http://YOUR_SERVER_IP/wisebook'
npm run widget:tunnel
Remove-Item Env:WISEBOOK_TUNNEL_API_URL
```

将 `.local/widget-tunnel-preview` 导入小红书开发者工具，以匹配的 AppID 使用普通「预览」。该目录不含开发会话、AppSecret 或模型密钥；开发预览关闭 IDE URL 校验，正式 `widget:release` 仍要求 HTTPS origin，不能将该目录直接作为正式发布包。

## 验证及适用范围

- 公网 `/wisebook/health` 返回 200 和 `{"status":"ok"}`。
- 匿名访问 `/wisebook/api/me` 返回 401，开发登录未开放；管理员路径返回 404。
- 原网站根路径仍返回 200。
- 人为停止唯一的隧道 SSH 子进程后，后台任务自动恢复连接，健康检查再次返回 200。
- 隧道采用 SSH 加密电脑到服务器的连接；当前手机到服务器入口使用 HTTP，仅供开发联调。经 2026-11-30 核对，小组件官方服务器域名配置「不做限制」，请求和上传要求 HTTPS，不套用小程序域名白名单规则；纯 IP HTTPS 的客户端兼容性及提审仍待验证，详见 `docs/network-readiness.md`。
- 沿用的本机服务目前以来源 IP 限流；经隧道的用户共用本机来源，面向多人使用时需要完善可信代理和用户维度限流。
- 2026-11-30 独立「智账」AppID 已经此公网入口完成手机登录和手工记账：用户确认支出 0.01 元，服务端核验 1 条记录、预算剩余 99.99 元。随后新增自动建账流程，真实隔离账本验证通过；其他真实小红书新身份首次自动建账仍待手机验收。
