# 图片识别与账单导入接入核验

核验日期：2026-11-29。当前固定依赖 ezBookkeeping v2.2.0。单笔图片、文件导入、多笔截图的开发预览已实现；最新实测范围见 docs/validation.md，手机新增入口仍待验收。

## 上游已核实的能力

| 场景 | 能力及限制 |
|---|---|
| 一张小票、票据、付款详情图 | `POST /api/v1/llm/transactions/recognize_receipt_image.json`，multipart `image`，返回一笔识别结果；没有直接写账本 |
| 多笔交易的账单列表截图 | `POST /api/v1/transactions/parse_import.json`，multipart `file`、`fileType=ai_image`，走 AI 图片批量解析；返回待导入项目，不直接写账本。图片模糊、缺少年份、交易状态等必须人工核对 |
| 微信导出账单 | v2.2.0 源码树包含微信支付 CSV、XLSX 解析器；具体导出版本及字段需用脱敏样例回归 |
| 支付宝导出账单 | 源码树包含支付宝 App/Web CSV 解析器；不是任意 Excel/PDF 或 ZIP 都可直接导入 |
| 批量保存 | `POST /api/v1/transactions/import.json`，支持查询进度；智账使用自己的持久化逐行任务调用单笔创建，处理部分成功与不明结果，不使用上游整批写入 |

上游 `[ai] transaction_from_ai_image_recognition` 默认关闭，图片模型配置独立位于 `[llm_image_recognition]`，必须使用实际支持图像输入的模型；文字模型配置成功不能证明图片输入可用。图片和普通导入默认上限各为 10 MiB，可配置。AI 文字/图片批量路径与原有单笔识别路径不同，不能把批量结果直接塞入现有单笔表单。

单笔图片 handler、批量 import handler、导入器与多笔提示词已核实。当前源码与配置副本保存在 `research/ezbookkeeping-contract/`。GitHub 当时页面显示服务异常，部分新文件通过 jsDelivr 的固定 v2.2.0 源码镜像读取；不执行下载源码。已实测真实单笔／多笔图像模型与虚构文件，未用自动测试导入个人账单。

## 小红书小组件官方接口

- [xhs.chooseImage](https://miniapp.xiaohongshu.com/doc/DC875653)：相册或相机，返回临时图片路径。
- [xhs.uploadFile](https://miniapp.xiaohongshu.com/doc/DC956772)：HTTPS POST，上传本地文件，支持鉴权 header；multipart content-type 由客户端生成，不能自行硬编码 boundary。
- [xhs.chooseSystemFile](https://miniapp.xiaohongshu.com/doc/DC457198)：系统文件选择，提供文件类型和扩展名过滤，返回临时路径、文件名及大小。机型、客户端及当前基础库需真机验证。
- [xhs.chooseWeChatFile](https://miniapp.xiaohongshu.com/doc/DC452217)：从微信选择文件；文档明确要求先通过工单申请权限，不能默认当前 AppID 已获授权。

选图和上传接口均在「小组件」文档下核验；官方文档存在不等于当前预览客户端全部通过。正式部署需配置 HTTPS 上传域名；当前 LAN HTTP 请求通过也不能证明图片上传可用。

## 智账接入设计

沿用小组件 → 智账服务端 → 按用户令牌访问 ezBookkeeping 的结构。密钥继续留在服务端。新增 multipart 上传接口、文件类型/体积/内容校验、识别限流及临时数据清理；现有 Fastify 32 KiB JSON body 限额不适合直接承载图片。

建议三个入口：

1. 拍照/相册记账：单张小票或微信、支付宝付款详情图 → 单笔草稿 → 核对金额/日期/账户/分类 → 现有幂等保存。
2. 账单截图：一张含多笔的截图 → 批量图片解析 → 可编辑、可勾选列表 → 确认入账。缺失日期/账号等明确提示，不擅自补齐。
3. 文件导入：系统选择已导出的微信/支付宝 CSV/XLSX → 确定性解析 → 选择账户与分类映射 → 展示收入/支出/转账/退款/失败或关闭状态 → 勾选确认 → 持久化任务逐项执行。

优先复用账单格式解析，不将结构化账单整份发送给模型。图像识别会把主动选择的图片发送至配置的模型服务，应在上传识别入口明确提示。不能直接读取或后台同步微信/支付宝中的私人交易；用户需要主动截图或导出文件。带密码的压缩包需先解压，任意 PDF 暂不承诺支持。

去重分两层：文件/行稳定编号防止同一导入任务重试，交易号（能获得时）及金额/时间/商户候选匹配提示已有记录；还要处理截图、手工账单与固定支出之间的疑似重复。模糊匹配不能静默删除合法同额交易。每项状态需支持已完成、明确失败、结果不明，批量部分成功后不能重新整批写入。

优先顺序：先单张图片记账，再账单文件导入，最后多笔截图。文件解析准确度通常比从截图猜多行字段更可控；批量能力均需补列表核对和去重，不能直接调用上游导入接口即宣称交付。

## 来源

- [图片识别 handler](https://github.com/mayswind/ezbookkeeping/blob/v2.2.0/pkg/api/large_language_models.go)
- [文件解析和导入 handler](https://github.com/mayswind/ezbookkeeping/blob/v2.2.0/pkg/api/transactions.go)
- [AI 批量导入器](https://github.com/mayswind/ezbookkeeping/blob/v2.2.0/pkg/converters/ai/ai_recognized_transaction_data_importer.go)
- [批量图片提示词](https://github.com/mayswind/ezbookkeeping/blob/v2.2.0/templates/prompt/batch_receipt_image_recognition.tmpl)
- [微信解析器](https://github.com/mayswind/ezbookkeeping/tree/v2.2.0/pkg/converters/wechat)
- [支付宝解析器](https://github.com/mayswind/ezbookkeeping/tree/v2.2.0/pkg/converters/alipay)
- [模型与导入配置](https://github.com/mayswind/ezbookkeeping/blob/v2.2.0/conf/ezbookkeeping.ini)
