# 智账 Wisebook

智账是运行在小红书小组件中的智能记账工具。它负责小红书身份登录、账本初始化、记账交互和消费分析；账本数据由自托管的 ezBookkeeping 保存。

## 当前状态

- 小红书正式版本：`0.1.0`，已通过审核并发布。
- 首次使用小红书登录会自动创建独立账本、人民币「零钱」账户和常用收支分类。
- 当前公网入口仍是本机服务经 SSH 反向隧道暴露，适合开发和小范围试用；本机需要持续开机、联网并运行服务。
- 当前入口：`http://YOUR_SERVER_HOST/wisebook`。这是 HTTP 联调入口，不代表生产环境 HTTPS 已完成。
- 核心检查：`npm run check` 通过，服务器测试覆盖自动开户、登录会话、记账、预算、月报、固定支出、AI 草稿、导入和反馈。

## 功能

- 小红书正式登录、会话恢复和退出撤销
- 首次登录自动开户，用户之间账本隔离
- 收入、支出、账户、分类、预算和最近账单
- 本月账单报告：收支结余、分类占比、近 7 天支出和最大单笔
- 每月固定支出：支持开始月份、暂停、恢复、修改和删除
- AI 一句话识别：生成可编辑草稿，确认后才入账
- 拍照或截图识别：单笔及多笔结果均需核对
- 微信／支付宝 CSV、XLSX 导入，支持批次恢复和重复提示
- 意见反馈箱及本地管理员查看页面

图片识别和 AI 文字识别只在用户主动操作后发送到已配置的模型服务。结构化账单文件在智账服务端解析；原始文件不落盘。模型、服务器和存储费用由部署者承担。

## 架构

```text
小红书小组件
       │ HTTP API
       ▼
智账服务端（Fastify + SQLite）
       │ API Token
       ▼
ezBookkeeping 2.2.0
```

生产部署建议把智账 API 放在受信任证书保护的 HTTPS 反向代理后面，并让 ezBookkeeping 只监听回环地址或内部网络。当前仓库附带的 Windows 方案是：

```text
小红书 → Nginx /wisebook/ → SSH 反向隧道 → 本机 3000 → 本机 ezBookkeeping
```

目录说明：

- `apps/xhs-widget/`：小红书小组件单页源码
- `server/`：Node.js / TypeScript / Fastify / SQLite 服务端
- `deploy/windows/`：Windows 反向隧道任务脚本
- `docs/api.md`：智账 API 说明
- `docs/architecture.md`：数据归属和安全边界
- `docs/publishing.md`：小红书上传、审核和发布记录
- `docs/tunnel-deployment.md`：本机运行和服务器转发
- `research/`：市场、开源项目和上游接口调研

## 本地开发

环境要求：Node.js `24.12+`，以及可访问的 ezBookkeeping `2.2.0`。

```powershell
npm ci
npm run setup:local
npm run dev
```

`setup:local` 会创建被 Git 忽略的服务端环境文件和随机密钥，不会覆盖已有配置。需要开发预览时，另开终端执行：

```powershell
npm run widget:dev
```

开发配置只用于本机测试，不要把生成的 `.local/`、`*.env`、数据库或会话文件上传到 Git。

## 正式小红书登录

应用凭证只放在服务端环境中，不下发 AppSecret、`session_key` 或 ezBookkeeping 令牌。

1. 在被 Git 忽略的 `.local/xhs-login.env` 填写 `XHS_APP_ID` 和 `XHS_APP_SECRET`。
2. 执行 `npm run xhs:check` 验证凭证。
3. 执行 `npm run xhs:configure -- .local/device-test/server.env` 写入隔离测试服务，或省略路径写入 `server/.env`。
4. 执行 `npm run widget:xhs` 生成正式登录预览目录，并用小红书开发者工具的「预览」测试。

首次登录会在 ezBookkeeping 内自动创建用户。ezBookkeeping 需要启用注册和 API Token，但注册接口只能留在内网，不能通过智账公网入口暴露。

## 服务器穿透

本机运行、云服务器仅转发的完整步骤见 [`docs/tunnel-deployment.md`](docs/tunnel-deployment.md)。Windows 任务名为 `WisebookReverseTunnel`：

```powershell
Get-ScheduledTask -TaskName WisebookReverseTunnel
Start-ScheduledTask -TaskName WisebookReverseTunnel
```

隧道任务不负责启动智账和 ezBookkeeping。关机、睡眠、断网或本机进程停止时，小组件无法访问账本；服务恢复后固定支出会按既有规则补记到期月份。

## AI 和账单导入

在被 Git 忽略的 `.local/ai-recognition.env` 配置 OpenAI 兼容服务：

```text
AI_BASE_URL=https://example.invalid/v1
AI_MODEL=your-model
AI_API_KEY=do-not-commit-this
```

然后执行 `npm run ai:configure` 并重启 ezBookkeeping。模型只接收用户主动识别的文字、图片和当前账户／分类名称；识别结果先作为草稿展示，用户确认后才写账。

账单导入支持微信 CSV／XLSX 和支付宝 CSV。文件由用户主动选择后解析，单批限制和不支持的格式见小组件页面及 [`docs/api.md`](docs/api.md)。

## 测试与检查

```powershell
npm run check
npm test
```

专项联调命令需要隔离的本地 ezBookkeeping 和对应测试配置：

```powershell
npm run smoke:ez
npm run smoke:ai -- <测试用户ID>
npm run smoke:image -- <测试用户ID>
npm run smoke:imports
```

完整结果和仍待外部验证的项目记录在 [`docs/validation.md`](docs/validation.md)。

## 许可证

本仓库原创代码以 [Apache License 2.0](LICENSE) 发布。该许可证允许使用、修改和再分发，但再分发时须保留许可证和版权声明，并遵守 Apache 2.0 的专利条款。

仓库依赖和集成的软件仍按各自许可证提供。ezBookkeeping 是独立的 MIT 项目；小红书平台、接口、名称和图标不属于本仓库许可证授予范围。使用前请分别遵守其服务条款、商标规则和第三方模型服务条款。
