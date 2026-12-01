# 智账 HTTP API v0.1

除登录与 `/health` 外，接口使用 `Authorization: Bearer <智账会话>`。会话不是上游账本令牌。错误格式统一为 `{ "error": { "code": "...", "message": "..." } }`，结果均不缓存。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/health` | 进程健康；不代表账本/平台连接正常 |
| POST | `/api/auth/xhs` | `{code}` 验证身份并自动准备独立账本，再返回 `{token,expiresAt,userId,ledgerReady:true,authMethod:"xhs"}`；expiresAt 为 Unix 毫秒，7 天有效 |
| POST | `/api/auth/dev` | 显式启用的非生产开发入口，body `{secret}`；否则路由不存在 |
| POST | `/api/auth/logout` | 撤销当前会话 |
| GET | `/api/me` | 返回 `{userId,ledgerReady,authMethod}`；旧版未绑定的小红书身份会自动补齐账本，已有绑定直接沿用 |
| GET | `/api/catalog` | 当前用户的可用人民币叶子账户和叶子分类 |
| GET | `/api/dashboard?month=2026-11` | 指定月份收支、预算、日均可花及最近 50 笔；默认当前中国月份 |
| PUT | `/api/budget` | `{month, amountCents}`，每用户每月独立保存；0 表示零预算 |
| GET | `/api/reports/monthly?month=2026-11` | 完整月度报告，默认北京时间当月；拒绝未来月份 |
| GET | `/api/recurring-expenses` | 当前用户固定支出及最近 12 月执行状态；更早的待核对记录也会保留展示 |
| POST | `/api/recurring-expenses` | 新增自动记账模板，客户端提供持久化 `id`，重复提交不会新建第二项 |
| PUT | `/api/recurring-expenses/:id` | 修改模板配置及 `enabled`，仅影响尚未生成账目 |
| PATCH | `/api/recurring-expenses/:id` | `{enabled:boolean}` 暂停/恢复，恢复从当前月继续 |
| POST | `/api/recurring-expenses/:id/state` | `{enabled:boolean}`，小组件使用的暂停/恢复入口，避免原生客户端 PATCH 兼容差异 |
| DELETE | `/api/recurring-expenses/:id` | 软删除模板，保留已生成账目与执行去重记录 |
| POST | `/api/drafts/text` | `{text}`，返回 `{draft,warnings,needsConfirmation:true}`；不写账本 |
| POST | `/api/transactions` | 确认创建一笔；必须携带 `Idempotency-Key` |

新建账目示例：

```json
{
  "type": "expense",
  "amountCents": 3200,
  "date": "2026-11-29",
  "accountId": "123456789",
  "categoryId": "987654321",
  "note": "午饭"
}
```

`type` 为 `expense` 或 `income`，金额为正整数分；账户与分类由 `/api/catalog` 取得，不硬编码 ID。`Idempotency-Key` 为 16～80 位英文字母/数字/下划线/连字符，同一意图重试时保持不变。更换 payload 不得复用编号。

`WRITE_UNCERTAIN` 表示应先核对账本；不重新生成编号自动重试。`LEDGER_NOT_BOUND` 表示用户已登录但账本尚未绑定。`KEY_REUSED` 表示同一编号被用于不同内容。预算和数值汇总不使用模型计算。

登录未配置返回 `503 LOGIN_NOT_CONFIGURED`；应用凭证请求或平台连接不可用返回 `503 XHS_LOGIN_UNAVAILABLE`；用户 code 交换失败返回 `401 XHS_LOGIN_FAILED`，需要新的 `xhs.login` code，不重复使用原 code。停用开发登录后，已有开发身份的会话也无法访问接口。前端会话按 AppID 和 API 地址缓存，退出时撤销当前会话并清除界面数据，按用户保存的未确认草稿保留以供再次登录后核对。

首次登录自动准备人民币「零钱」（初始余额 0）及 7 项常用收支叶子分类，不设置虚构预算或消费。注册、分类、账户和长期 API 令牌全部在服务端创建、校验并绑定；应用前端只获得智账会话。开通失败返回 `503 LEDGER_SETUP_FAILED`，同一身份的初始化租约占用时返回 `503 LEDGER_SETUP_BUSY`；失败不签发新的智账会话，重新登录使用新 code 但恢复同一份持久化账本状态。已有会话通过 `/api/me` 重试即可自动恢复，不需要管理员审批。

文字识别草稿字段与创建账目相同，但缺失金额为 `null`，未匹配的账户/分类 ID 为空字符串；必须补全后再确认提交。服务端只保留当前用户可用的人民币账户及收支方向匹配的分类。日期缺失或不受支持时使用当前北京时间日期，并在 `warnings: string[]` 明确提示。异常金额或结构返回 `502 AI_RESULT_INVALID`，模型/识别服务不可用返回 `502 AI_UNAVAILABLE`，转账等不支持的记录返回 `422 UNSUPPORTED_DRAFT`。识别接口不创建提交记录，也不写账本。

当前单笔和月预算上限均为 1000 万人民币（1,000,000,000 分），接口不接受浮点金额。

日均可花按当月剩余的日历天数均摊，**包含今天**，日期使用 Asia/Shanghai。例如 11 月 29 日到 11 月底为 2 天，剩余 100 元时日均 50 元。`dailyAvailableCents = max(0, floor(remainingCents / remainingDays))`；不能整除到分时，日均金额向下取整，界面标“约”并显示均摊后的余量。过去/未来月份没有当前剩余天数，返回 `remainingDays: null`、`dailyAvailableCents: null`；超预算时余额可为负，日均可花为 0。

## 月度报告

返回 `month,currency,expenseCents,incomeCents,netCents,transactionCount,expenseCount,incomeCount,budgetCents,remainingCents,budgetUsedPercent,categories,daily,topCategory,largestExpense`。金额均为整数分，结余是收入减支出，不代表账户余额。统计完整月度流水，不受最近 50 笔限制；包含隐藏的人民币账户/分类历史，排除外币、转账及余额调整。

`categories` 为前 5 类及「其他分类」，含 `id,name,amountCents,percent`；使用最大余数法将展示百分比合计为 100%。`daily` 为该月内最后最多 7 天，当前月截止今天、历史月截止月末。零支出分类为空；未设或零预算时 `budgetUsedPercent:null`，前端单独说明预算状态。

## 每月固定支出

创建请求：`{id,name,amountCents,accountId,categoryId,day,startMonth}`。`id` 为 16～80 位字母、数字、下划线/连字符；名称 1～40 字，正整数分最高 1,000,000,000 分，`day` 为 1～31，开始月份只接受本月或下月。每人最多 50 个未删除模板。账户/分类必须是当前用户可用的人民币账户、支出分类；不支持自动收入或转账。相同 ID 与相同配置重试返回成功，冲突返回 `409 KEY_REUSED`。

修改请求为上述配置去掉 `id`、加 `enabled:boolean`，`startMonth` 不可修改。暂停及删除无需账户仍有效，便于账户失效时停止自动记录。恢复若原开始月已过去，将开始月推进至当前月，不补此前暂停月份。本月已经完成的同一模板不会再次入账。修改不改写任何已生成账目；尚未成功写入且结果明确的失败月份会使用修改后的配置重试。已开始执行的写入可能在暂停/删除后完成。

后台在启动和每分钟检查到期项目，按北京时间、每模板每月一笔，指定日不存在则取月末，账目日期为到期日，备注为「固定支出 · 名称」。本月创建时已过记账日会补记；服务停机期间在重新启动后补记。记录会进入普通账单、预算及月报，但不执行扣款或缴费。

列表返回 `items:[{id,...配置,enabled,runs:[{month,state,message}]}]`，状态 `done` 已入账、`failed` 明确未入账（5 分钟后重试）、`uncertain` 结果待核对。执行前持久化保留位，多个请求/重启不重复写入；崩溃时的 `processing` 对外也显示 `uncertain`，不会自动重发。当前没有待核对状态的自助销账接口，需人工核对后再通过后续管理工具处理。创建设置的客户端未确认请求按用户持久化，重新打开沿用原 ID。

## 图片与账单导入

- `POST /api/drafts/image`：鉴权 multipart，单一 `image`（兼容 `file`）字段，不超过 6 MiB。JPG／PNG／WebP 按实际内容解码，单帧、最多 2000 万像素，自动旋转并缩至 2000×2000 内、清除元数据后调用上游图片模型。返回 `{draft,warnings,needsConfirmation:true}`，只生成一笔草稿；多笔图片使用批量入口。每分钟 5 次。
- `POST /api/imports/parse?kind=wechat|alipay|screenshot&filename=原文件名`：同样的鉴权 multipart 单文件字段，6 MiB。filename 可省略，默认 multipart 文件名；仅用于格式识别，不作磁盘路径。文件只在内存处理，持久化保存的是待核对行。截图清理后调用 ezBookkeeping `fileType=ai_image`；微信／支付宝确定性解析 CSV／XLSX，避免把结构化账单发送给 AI。最多 200 行、12 个有效账目月份，每分钟 5 次。
- `GET /api/imports`：该用户最近 5 次批次摘要 `{items:[{id,kind,created,submitted}]}`。
- `GET /api/imports/:id`：返回 `{id,kind,created,submitted,rows,counts}`；64 位哈希 ID 绑定用户与文件内容。`rows` 含 `index,draft,warnings,blocked,source,possibleDuplicate,state,savedInput,message`。blocked 非空不可提交，账户／分类为空需补齐，疑似重复需额外确认。
- `POST /api/imports/:id/confirm`：JSON `{rows:[{index,input,acceptPossibleDuplicate:false}]}`，1～200 项；input 与创建一笔相同，金额为整数分。账户／分类属于当前用户且收支方向匹配，索引不能重复。首次确认冻结所选内容，相同内容重试恢复状态，更改返回 `409 IMPORT_FROZEN`。每项独立排队，未选项目不入账，JSON 上限 256 KiB。
- `POST /api/imports/:id/retry`：仅把明确未入账的 failed 项重新排队。done、uncertain 不重写。

行状态 draft／queued／done／failed／uncertain。处理中也保守显示 uncertain；前台可刷新进度。服务启动及每分钟恢复 queued 项，写入前持久化交易源保留位。已有操作结果和输入摘要一致可恢复 done；写入不确定或同源内容冲突不会自动重发。counts 为 total／done／queued／failed／uncertain。

文件按平台交易号去重；无交易号使用原始行属性＋同文件出现次序；截图使用文件哈希与行号。已有同日同额收支显示 possibleDuplicate，默认不选中。不同截图／裁切／平台表示可能无法确定同一笔，需人工核对，不能视作全量自动对账。冻结前编辑仅在客户端保存，刷新恢复服务器原草稿；提交前客户端按用户和批次持久化完整选择，响应丢失后沿用原内容。导入原始文件不落盘，草稿与操作记录随 SQLite 持久保存，暂未提供清除入口。

## 意见反馈

- `POST /api/feedback`：使用智账用户会话，已登录但无账本也可提交。严格 JSON `{requestId,content,contact?}`，requestId 为 16～80 位字母数字／下划线／连字符，content 去空白后 1～1000 字，contact 0～100 字；拒绝客户端传 userId。返回 `{id,status,created}`，created 为 Unix 毫秒。每 IP 每分钟最多 15 次、每用户每小时最多 5 条新反馈；相同用户／requestId／内容返回原结果，不消耗新条数，不同内容返回 409 FEEDBACK_CONFLICT。
- `GET /admin/feedback`：后台静态登录页，无用户反馈或管理员密钥内嵌，no-store、CSP 限制脚本、禁嵌入；用户内容经 textContent 显示，不渲染 HTML。
- `GET /api/admin/feedback?status=all|new|done&page=1`：需要 `Authorization: Bearer <FEEDBACK_ADMIN_TOKEN>`；与用户会话完全独立。返回 `{items,total,page,pageSize:30,counts:{total,pending}}`，items 字段 `id,userId,content,contact,status,created,updated`，不返回平台 openid、账本令牌或用户会话。按 created／id 倒序。每 IP 每分钟最多 30 次。
- `POST /api/admin/feedback/:id/state`：同一管理员鉴权，严格 `{status:'new'|'done'}`，可标记及恢复。无删除、邮件／消息回复功能。

FEEDBACK_ADMIN_TOKEN 未配置时管理员 API 返回 503，错误密钥或普通用户会话返回 401。无跨域许可，管理员密钥不使用 cookie／查询参数，页面内存持有，刷新和退出清除。反馈与选填联系方式持久保存在智账 SQLite，备份该数据库即包含反馈；当前无自动清理或附件上传功能。
