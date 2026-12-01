# 智账架构与首版边界

采用小红书原生单页小组件 + Node.js / TypeScript 服务端 + ezBookkeeping v2.2.0。

## 数据归属

| 数据 | 唯一写入位置 |
|---|---|
| 收入、支出、账户、分类 | ezBookkeeping |
| 小红书用户映射、智账会话、每人账本令牌 | 智账 SQLite |
| 月预算、提交去重状态 | 智账 SQLite |
| 每月固定支出模板、逐月执行状态 | 智账 SQLite；生成的账目仍只存 ezBookkeeping |
| 表单草稿、未确认提交编号 | 小组件设备缓存；不是账本来源 |

小组件只访问智账 API，不能访问 ezBookkeeping 令牌、AppSecret 或小红书 session_key。每位智账用户绑定独立 ezBookkeeping 用户，禁止共享总账本令牌。绑定由服务端在验证小红书身份后自动完成，CLI 可维护已有绑定；没有面向公网的“传 userId 绑定”接口。

```mermaid
flowchart LR
    A[小红书单页] -->|智账会话| B[智账 API]
    B -->|code 换 openid| C[小红书服务端 API]
    B --> D[(智账 SQLite：身份、预算、幂等状态)]
    B -->|按用户选择独立令牌| E[ezBookkeeping v2.2.0]
    E --> F[(账目、账户、分类)]
    E -->|仅主动识别时调用| G[配置的模型服务]
```

## 已实现

- 小组件单页：一句话识别、确认表单、手工收入/支出、今日/月支出、月收入、月预算、预算剩余、日均可花、最近 50 笔、刷新。
- 登录：小组件明确登录入口、按 AppID/API 隔离的会话恢复、到期重登、退出撤销；服务端官方 code2Session、应用 access_token 缓存与并发合并、自动建账及 7 天随机会话。账户变化时不将原用户待提交账目重发给新账户。
- 原始账本令牌按用户使用 AES-256-GCM 加密，AAD 为智账用户 ID；会话令牌只存 SHA-256。
- 账目创建前检查账户属于此用户、币种为 CNY、分类与收支方向一致。
- 预算与汇总使用整数分；日期固定 Asia/Shanghai；无预算时不显示虚构余量；超预算日均显示 0，同时保留负数余额。
- 同一提交编号对应同一请求体；已完成提交直接返回原结果；不确定提交保留状态并拒绝自动重发。
- 非生产环境可显式启用一个本地开发用户；生产配置拒绝启用该入口。
- 月度报告基于完整月份流水，以整数分计算收支、结余、分类占比、近 7 天趋势及最大单笔；隐藏历史仍计入，前端使用原生视图及 CSS 图表，不增加图表库。
- 固定支出由 `RecurringExpenses` 管理，Fastify 启动及每分钟调度，关闭时等待正在执行的任务再关闭数据库。模板按用户隔离，账户令牌沿用已有加密绑定；每个模板/月通过 SQLite 主键及条件更新保留执行权。暂停、恢复、软删除及编辑均保留已完成去重状态。
- 自动写入前校验当前账户/分类；明确未写入的失败 5 分钟后重试，结果不明或进程在执行中崩溃则停留待核对，避免跨进程短期上游去重失效后重复写账。执行快照保留当时金额/日期/账户/分类，已执行记录不随模板修改。

## 当前限制

这是一套可运行的开发基础，不是已审核上线的产品。

1. 新用户首次登录自动建账，私有 ezBookkeeping 服务需允许注册及 API 令牌。`ledger_onboarding` 表保存加密随机凭证与初始化进度、持久化租约；已创建账号、分类、账户可在响应丢失或重启后恢复。初始化完成后才签发就绪会话，不写入虚构消费或默认预算；已有绑定直接沿用。
2. ezBookkeeping v2.2.0 的 `recognize_text.json` 一次返回一笔，首版界面明确逐笔输入。单笔图片和多笔截图已通过独立识别入口接入；微信／支付宝文件经本地确定性解析进入同一核对列表。语音、退款关系、转账录入、修改删除尚未接入。
3. 开发会话版本已通过官方 IDE 编译及开发预览下的真机手工记账，9.23 KB 编译包；新增正式登录版本已在官方 IDE 编译为 10.63 KB，并完成手机真实身份交换。均使用当前授权的「价明白」AppID 开发预览，未提审。
4. 当前真实登录与账本服务仍在隔离本地测试环境，通过服务器 HTTP 穿透访问。独立「智账」AppID 手机登录及手工记账已通过；首次自动建账已通过真实账本服务与隔离身份验证，其他手机新用户首次开通及正式提审仍待验证。`scripts/provision-device-ledger.ts` 保留为测试管理辅助脚本，正常用户不需要调用。
5. AI 通过 ezBookkeeping 的 `openai_compatible` 提供方调用模型，本地真实识别、HTTP 草稿及手机核对后保存联调已通过。其他部署需单独配置模型及证书信任。结果经过整数分、当前用户人民币账户、分类方向和日期校验；缺失项目提示人工核对，不回退到假识别。
6. 首版只聚合人民币收支。转账、余额调整不计入消费；外币不混加。隐藏的人民币账户仍计入历史消费。
7. 当前为单实例 SQLite 架构，access_token 内存缓存适合单实例；多副本需要共享令牌缓存、分布式刷新锁和数据库迁移。
8. 启用识别前应确认所用模型服务的数据处理设置。智账默认关闭请求访问日志，但上游 ezBookkeeping/模型服务的日志策略需要单独配置。
9. 固定支出需要服务持续运行，当前本地电脑关闭时不执行，启动后补记到期月份。只记录设定金额，不对接运营商/水电供应商，不执行付款；不支持变量账单自动拉取、节假日调整、到期提醒或自动对账销账。暂停/删除无法撤回已经开始的写入，结果不明需人工核对。

## 提交失败的处理

服务端先持久化 `pending`，再请求 ezBookkeeping。若响应丢失，无法仅凭网络超时判断是否已经写入，保留 `pending`，返回 `WRITE_UNCERTAIN`。同一编号不自动重发，避免 ezBookkeeping 的进程内短期去重失效后重复记账。

小组件在发出请求前保存编号与完整请求体。重新打开后仍使用原编号，核对账单后才允许用户主动结束本次提交。已完成的结果可在服务重启后返回。后续应加入运营核对工具及自动对账，不将其伪装成完整的跨服务原子事务。

## 已核实的上游接口

| 用途 | 官方接口 |
|---|---|
| 小红书取应用凭证 | `POST https://miniapp.xiaohongshu.com/api/rmp/token`，body `{appid, secret}` |
| 小红书换用户身份 | `GET https://miniapp.xiaohongshu.com/api/rmp/session?app_id=...&access_token=...&code=...` |
| 账本身份核验 | `GET /api/v1/users/profile/get.json`，返回 username，没有公开 uid |
| 账户/分类 | `GET /api/v1/accounts/list.json` 返回数组；`GET /api/v1/transaction/categories/list.json` 返回按类型键 `1`/`2`/`3` 分组的分类树 |
| 月账目 | `GET /api/v1/transactions/list/by_month.json?year=...&month=...`，result 为 `{items,totalCount}` |
| 新建账目 | `POST /api/v1/transactions/add.json` |
| 单笔文字识别 | `POST /api/v1/llm/transactions/recognize_text.json` |

ezBookkeeping 头为 `Authorization: Bearer <per-user-token>`，`X-Timezone-Offset: 480`，`X-Timezone-Name: Asia/Shanghai`。支出 type=3、收入 type=2；人民币金额按整数分传递，ID 为字符串。

依据：[小组件文件规范](https://miniapp.xiaohongshu.com/doc/DC602239)、[xhs.login](https://miniapp.xiaohongshu.com/doc/DC109866)、[code2Session](https://miniapp.xiaohongshu.com/doc/DC196813)、[应用调用凭证](https://miniapp.xiaohongshu.com/doc/DC917802)、[ezBookkeeping v2.2.0 源码](https://github.com/mayswind/ezbookkeeping/tree/v2.2.0)。

## 导入边界

单笔图像复用 ezBookkeeping 图片识别，批量图像复用其 `transactions/parse_import.json` 的 `ai_image`；不调用上游整批写入。CSV/XLSX 使用智账确定性解析器，以保留原始状态、交易号、退款／转账跳过规则，上游现有导入器的负支出退款语义未直接套入当前正数收支模型。文件不发送给 AI。

`import_batches/import_rows` 保存核对草稿、冻结选择、逐行执行状态；`operations` 继续承担耐久幂等保留位。部分成功后仅重试明确失败项，结果不明需要人工查账。系统只显示最近 5 批，数据库保留全部草稿与执行历史以维持去重，暂无清除／修正失败项／核销不明结果的用户管理界面。界面使用原生系统文件选择；没有调用需要额外工单权限的 `chooseWeChatFile`。

## 意见反馈箱

`feedback` 表独立于账本，记录内部 user_id、请求去重键、内容、选填联系方式、状态和创建／更新时间。用户端只提供提交，管理员端通过独立 FEEDBACK_ADMIN_TOKEN 读取和切换状态；不使用用户账本权限作管理授权。用户内容只作文本显示，后台使用 CSP、不缓存、密钥仅在内存；页面不读取其他用户会话。当前本机测试启用管理员访问，正式部署需配置自己的密钥与 HTTPS。
