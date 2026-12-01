# 智账 Wisebook

已加入「拍照／截图记一笔」及「账单导入」：单笔图片生成可编辑草稿，微信 CSV／XLSX、支付宝 CSV 和一张多笔截图进入可勾选核对列表，确认后逐项入账。每批最多 6 MB、200 笔、12 个月；退款、失败、转账、外币当前跳过。原始文件不落盘，导入草稿和执行状态保存在智账 SQLite。截图发送至已配置的图像模型，结构化文件在智账本地解析，不发送给模型。

真实单笔／多笔图像模型、一次性测试账本导入去重及官方模拟器文件选择上传已验证；手机三种新入口仍待验收。详见 [验证记录](docs/validation.md)。

新增「本月账单报告」和「每月固定支出」。月报包含收支结余、分类占比、近 7 天支出和最大单笔；固定支出可设置金额、账户、支出分类、每月日期及本月/下月开始，支持修改、暂停、恢复、删除。按北京时间自动记账，不执行实际扣款或缴费；水电费金额浮动时需在下次记账日前修改。

自动记账需要智账与 ezBookkeeping 服务持续运行。本地电脑关机时不执行，重启后补记启用期间已到期月份；暂停后恢复仅从当前月继续，不补记此前暂停月份。31 日遇短月改在月末；已生成账单不被模板修改或删除影响。网络写入结果不确定时保留「待核对」，不自动重写。当前仍为开发预览，手机报告与固定支出验收待完成。

小红书单页小组件 + 智账服务端 + ezBookkeeping v2.2.0。

当前实现手工收支录入、单笔 AI 文字识别、消费统计、月预算、用户隔离与重复提交保护。小红书真实登录、会话恢复及退出撤销已完成手机预览联调，手工记账及预算刷新也已通过；本机 AI 已接入真实兼容模型。首次小红书登录自动创建并绑定独立账本，初始化人民币「零钱」和常用收支分类；预算由用户设置，已有账本继续沿用。当前仍为本地服务加服务器穿透的测试环境，未正式发布。

- `apps/xhs-widget/`：原生单页源码。
- `server/`：Node.js 24.12+ / TypeScript / Fastify / SQLite。
- `docs/architecture.md`：数据归属、接口依据、当前限制。
- `docs/api.md`：智账 API。
- `compose.yaml`：固定 ezBookkeeping 版本与持久卷的部署配置。
- `research/`：先前市场调研和上游接口依据。

## 本地启动

本机运行、云服务器仅作 SSH 穿透的开发联调方式见 [穿透部署说明](docs/tunnel-deployment.md)。当前公网健康检查入口为 `http://YOUR_SERVER_HOST/wisebook/health`；此 HTTP 入口供预览联调，尚不等同于正式小红书发布。

需要 Node.js 24.12+，以及可连接的 ezBookkeeping v2.2.0。以下 PowerShell 命令在仓库根目录执行。

```powershell
npm ci
npm run setup:local
```

该命令创建被 Git 忽略的 `server/.env`，生成两个独立随机密钥，不覆盖已有配置。按需修改 `EZBOOKKEEPING_URL`，再执行：

```powershell
npm run dev
```

在另一个终端执行：

```powershell
npm run widget:dev
```

该命令使用本地开发登录，生成被 Git 忽略的 `apps/xhs-widget/config.local.js`，输出绑定所需的智账用户 ID。仅包含本地测试会话，不含 AppSecret。不要直接上传带开发配置的源目录。

在自己的 ezBookkeeping 中创建测试用户、人民币账户和收支分类，并为该用户生成 API 令牌。在终端中设置 `EZ_BIND_TOKEN`（避免写进提交的文件或命令历史），然后运行：

```powershell
npm run bind -- <上一步的智账用户ID>
Remove-Item Env:EZ_BIND_TOKEN
```

也可以暂时将令牌放进被忽略的 `server/.env` 执行绑定，完成后移除该字段。使用 `npm run users` 列出已创建的内部用户 ID。令牌经过上游身份校验后加密保存在本地数据库。更换令牌可重新绑定相同上游用户，不允许直接切换成另一个人的账本。

使用小红书官方 IDE 创建小组件项目并导入 `apps/xhs-widget`；让 IDE 生成对应 AppID 的 `project.config.json`。HTTP 开发预览通过不代表正式 HTTPS 已就绪。小组件官方「网络使用说明」写明服务器域名配置「不做限制」，请求和上传接口文档要求 HTTPS；不要套用小程序的域名白名单规则。详见 [网络检查说明](docs/network-readiness.md)。

## 连接正式小红书登录

当前 HTTP 穿透方案的上传目录、开发者工具上传与后台提审／发布步骤见 [发布操作说明](docs/publishing.md)。导出目录不代表平台已接受该网络配置，也不代表版本已上传。

正式登录使用 `xhs.login` 获取一次性 code，服务端向小红书换取用户身份，自动准备该身份的独立账本后签发有效期 7 天的智账会话。小组件显示登录入口，重新打开时恢复会话，服务端失效时重新登录；退出会撤销当前服务端会话。旧版尚未绑定的登录会话会在加载时自动补齐账本，不再要求联系管理员。开通失败返回可重试错误，不返回虚假的就绪状态。应用凭证、openid、session_key 和账本令牌不下发到小组件。

本机预览接入步骤：

1. 在 `.local/xhs-login.env` 中填写匹配的 `XHS_APP_ID`、`XHS_APP_SECRET`。该文件被 Git 忽略；密钥不要发到聊天或放进前端。
2. 执行 `npm run xhs:check` 验证应用凭证。通过仅表示应用调用凭证可用，不代表手机用户登录成功。
3. 执行 `npm run xhs:configure -- .local/device-test/server.env` 配置当前隔离测试服务，或不加路径来配置 `server/.env`。该命令先验证凭证，再写入服务端并清空 `DEV_LOGIN_SECRET`，随后需要重启对应服务。原开发会话在新配置下将被拒绝。
4. 执行 `npm run widget:xhs` 生成 `.local/widget-xhs-login`，导入官方 IDE，用“预览”进行手机登录。API 地址默认沿用本机真机测试记录，也可用 `WISEBOOK_XHS_API_URL` 指定；前端导出物不包含开发会话或 AppSecret。
5. ezBookkeeping 内网服务需启用注册和 API 令牌：`EBK_USER_ENABLE_REGISTER=true`、`EBK_SECURITY_ENABLE_API_TOKEN=true`。首次真实登录自动创建独立账本，不会继承其他身份的账本、预算和草稿。服务器生成的随机密码和令牌加密保存，初始化状态持久化；失败或重启后沿用同一账号恢复，已完成的账户和分类不重复创建。管理员 CLI 仍可维护已有绑定，无需向前端提供绑定入口。

正式部署时，在服务端配置 `XHS_APP_ID`、`XHS_APP_SECRET`，将 `NODE_ENV` 设为 `production`，清空 `DEV_LOGIN_SECRET`。配置具有受信任证书的 HTTPS API 地址；小组件官方文档当前对服务器域名配置不做限制，纯 IP HTTPS 的客户端兼容性及提审仍需实际验证。局域网开发预览通过不代表正式环境网络配置完成。

导出干净的发布源码：

```powershell
$env:WISEBOOK_PUBLIC_API_URL = 'https://你的智账API域名'
$env:WISEBOOK_XHS_APP_ID = '你的正式小组件AppID'
npm run widget:release
```

将 `.local/widget-release` 导入官方 IDE，填写自己的 AppID 后编译和真机测试。该目录通过固定白名单复制，不含开发会话。源文件体积检查不替代 IDE 的编译检查或审核。

## ezBookkeeping / Docker

Docker 引擎运行后，可复制 `.env.compose.example` 为根目录 `.env`，填入独立随机密钥及真实平台凭证，执行 `docker compose up -d --build`。两个端口默认只绑定本机；正式入口由 HTTPS 反向代理提供。

自动建账需要私有 ezBookkeeping 服务允许注册，Compose 默认启用 `EZ_ENABLE_REGISTER=true` 和 API 令牌。ezBookkeeping 端口只绑定本机，通过容器内网供智账访问；公网反向代理只转发到智账，不开放 ezBookkeeping 注册和管理入口。

文字识别在 ezBookkeeping 的 **`[ai] transaction_from_ai_text_recognition`** 中启用，并配置 `[llm_text_recognition]` 的提供方、模型和密钥；具体配置见 [官方文档](https://ezbookkeeping.mayswind.net/zh_Hans/)。模型调用费用遵循服务商规则，未配置或调用失败时返回真实错误，不伪造识别结果。

本地测试可在被忽略的 `.local/ai-recognition.env` 填写 `AI_BASE_URL`（例如兼容服务的 `/v1` 地址）、`AI_MODEL`、`AI_API_KEY`，运行 `npm run ai:configure`。该命令生成 `.local/device-test/ezbookkeeping.env`，使用 `openai_compatible` 提供方并保留测试数据库和安全密钥；重启本地账本进程后生效。密钥仅传给 ezBookkeeping，不下发小组件，TLS 校验保持启用。本次服务证书由本机系统信任；其他运行环境需具有相应的证书信任配置。

文字识别每次仅发送主动输入的文字及当前用户的账户、分类名称，返回一笔供核对的草稿；未识别的账户或分类必须手动选择，不默认代填第一项。识别不会写入账本，点击“确认识别结果并记账”后才保存。金额使用整数分校验；日期未识别时明确提示使用今天。文字入口只支持单笔收入/支出；图片单笔和多笔分别使用对应入口。语音、转账和退款关联仍未接入。

`npm run smoke:ai -- <已验证的小红书测试用户ID>` 可在当前隔离本地服务复现真实模型联调：使用虚构的 32.01 元午饭，检查草稿和识别前后账单一致。命令会创建并撤销一次临时测试会话，调用真实模型，可能产生少量模型费用，不创建账目。

## 验证

```powershell
npm run check
npm test
```

检查包括 TypeScript 类型、小组件 JS/JSON 与单页/源码体积约束，以及金额日期、用户隔离、上游字段映射、预算、幂等持久化和平台登录协议测试。实际服务验证与尚未完成的外部联调会记录在 `docs/validation.md`。

当前为开发基础：修改/删除账目、语音、退款关联、自动对账尚待实现。预算统计以服务器确定性计算为准。

## 图片与文件导入

图片模型沿用 `.local/ai-recognition.env`；可选 `AI_IMAGE_MODEL`，未填则使用 `AI_MODEL`，必须实际支持图像。`npm run ai:configure` 会同时配置文字与图片识别，重启隔离账本后生效。`npm run smoke:image -- <小红书测试用户ID>` 只生成草稿、不写账本。

微信／支付宝从各自账单页面导出原始 CSV／XLSX，先解压并保存到手机「文件」，在「账单导入」选择来源与文件，点解析；补齐账户和分类，逐笔核对金额、日期、重复提示后确认。多笔截图使用同一区域的「多笔截图」，不要在单笔入口上传账单列表。支持 UTF-8／GB18030 CSV、微信 XLSX；不支持 ZIP、PDF、任意自制表格或加密工作簿。基础库系统文件选择仍需不同手机验证，没有申请直接从微信选文件的特殊权限。

同一文件重传恢复原批次；有交易号的重叠文件按平台交易号去重，同日同额提示疑似重复并要求明确确认。没有交易号或不同截图之间只能辅助提示，不能保证识别所有重复。确认内容冻结，断网后从「最近 5 次导入」恢复；明确失败可重试，结果不明保留待核对。已入账项不会整批重写，当前没有用户自行销解不明结果的界面。

`npm run smoke:imports` 需要本地允许临时测试注册的 ezBookkeeping，创建一次性测试账户验证文件写入／重叠去重及真实多笔图像解析；需要 `.local/device-test/multi-receipt-sample.png` 虚构样本，可能发生少量模型费用。不能在正式个人账本使用此测试。

## 意见反馈箱

小组件底部「意见反馈箱」支持 1～1000 字意见、选填最多 100 字联系方式，登录后可提交，账本尚未开通也可以使用。每用户每小时最多 5 条；提交失败保留同一请求并支持重试，不重复创建。反馈保存在智账 SQLite，与 ezBookkeeping 账单独立，不发送给模型，不公开给其他用户。

后台地址为智账服务的 `/admin/feedback`（本机：`http://127.0.0.1:3000/admin/feedback`）。首次执行 `npm run feedback:configure` 配置 `server/.env`；当前真机测试环境使用 `node scripts/configure-feedback.mjs .local/device-test/server.env`。脚本生成独立的 `FEEDBACK_ADMIN_TOKEN`，保存到服务端环境与忽略的 `.local/feedback-admin.env`，不会打印密钥，重启所选智账服务生效。打开该本机文件，复制等号后的值到后台访问密钥框即可。密钥不放入小组件、URL 或聊天。

后台支持按时间倒序分页、全部／待处理／已处理筛选和状态切换，显示意见、联系方式、提交时间及内部用户编号。密钥只保留在浏览器当前页面内存，退出或刷新需重新输入。未配置密钥时管理员 API 关闭（503），普通用户会话不能读取反馈列表。部署至服务器时配置 `FEEDBACK_ADMIN_TOKEN`，通过自己的 HTTPS 域名加 `/admin/feedback` 访问；当前仍运行于本机开发服务，尚未部署公网。
