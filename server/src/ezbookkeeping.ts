import { z } from 'zod';
import { chinaDate, flattenAccounts, flattenCategories, toUnix } from './domain.ts';
import type { Account, Catalog, Category, Transaction, TransactionInput } from './domain.ts';
import { AppError, UpstreamError } from './errors.ts';

export type Fetcher = typeof fetch;
const upstreamTransaction = z.object({
  id: z.string(), type: z.number(), time: z.number().int(), sourceAmount: z.number().int().safe(),
  sourceAccountId: z.string(), categoryId: z.string(), comment: z.string(),
});
const categorySchema: z.ZodType<Category> = z.lazy(() => z.object({
  id: z.string(), name: z.string(), type: z.number().int(), hidden: z.boolean().optional(),
  subCategories: z.array(categorySchema).optional(),
}));
export class EzBookkeeping {
  baseUrl: string;
  fetcher: Fetcher;
  constructor(baseUrl: string, fetcher: Fetcher = fetch) {
    this.baseUrl = baseUrl.replace(/\/$/, ''); this.fetcher = fetcher;
  }
  async call<T>(token: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}/api/v1/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
          'X-Timezone-Offset': '480', 'X-Timezone-Name': 'Asia/Shanghai', 'Accept-Language': 'zh-CN' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(path.startsWith('llm/') ? 70_000 : 15_000),
        redirect: 'error',
      });
    } catch { throw new UpstreamError('账本服务暂时无法连接，请稍后重试'); }
    let data: { success?: boolean; result?: T };
    try { data = await response.json() as typeof data; }
    catch { throw new UpstreamError('账本服务返回异常'); }
    if (!response.ok || data.success !== true) {
      // Only a valid rejection envelope is known not to have committed the write.
      throw new UpstreamError('账本未完成请求，请检查账本权限或服务配置',
        response.status >= 400 && response.status < 500 && data.success === false);
    }
    if (data.result === undefined) throw new UpstreamError('账本服务缺少返回结果');
    return data.result;
  }
  async profile(token: string): Promise<{ username: string }> {
    // v2.2.0 exposes the immutable username, not the internal numeric UID.
    return z.object({ username: z.string().min(1).max(32) })
      .parse(await this.call(token, 'users/profile/get.json'));
  }
  async catalog(token: string): Promise<Catalog> {
    const [accounts, categories] = await Promise.all([
      this.call<Account[]>(token, 'accounts/list.json'),
      this.call<unknown>(token, 'transaction/categories/list.json'),
    ]);
    if (!Array.isArray(accounts)) throw new UpstreamError('账本账户信息异常');
    // v2.2.0 groups category trees by type: {"1": [...], "2": [...], "3": [...]}.
    const groups = z.record(z.string(), z.array(categorySchema)).parse(categories);
    return { accounts: flattenAccounts(accounts), categories: flattenCategories(Object.values(groups).flat()) };
  }
  async list(token: string, month: string): Promise<Transaction[]> {
    const [year, m] = month.split('-');
    const { items: rows } = z.object({ items: z.array(upstreamTransaction), totalCount: z.number().int() })
      .parse(await this.call(token, `transactions/list/by_month.json?year=${year}&month=${Number(m)}`));
    // Hidden CNY accounts still count toward historical spending.
    const accounts = await this.call<Account[]>(token, 'accounts/list.json');
    const allowed = new Set(flattenAccounts(accounts, true).map(a => a.id));
    return rows.filter(t => (t.type === 2 || t.type === 3) && allowed.has(t.sourceAccountId))
      .map(t => ({ id: t.id, type: t.type === 3 ? 'expense' : 'income', amountCents: t.sourceAmount,
        date: chinaDate(new Date(t.time * 1000)), accountId: t.sourceAccountId,
        categoryId: t.categoryId, note: t.comment }));
  }
  async reportCategories(token: string): Promise<Category[]> {
    const groups = z.record(z.string(), z.array(categorySchema)).parse(
      await this.call(token, 'transaction/categories/list.json'));
    return flattenCategories(Object.values(groups).flat(), true);
  }
  async validate(token: string, input: TransactionInput) {
    const catalog = await this.catalog(token);
    if (!catalog.accounts.some(a => a.id === input.accountId)) {
      throw new AppError(422, 'INVALID_ACCOUNT', '请选择可用的人民币账户');
    }
    if (!catalog.categories.some(c => c.id === input.categoryId && c.type === (input.type === 'expense' ? 2 : 1))) {
      throw new AppError(422, 'INVALID_CATEGORY', '请选择对应的收入或支出分类');
    }
  }
  async create(token: string, input: TransactionInput, key: string) {
    const row = upstreamTransaction.parse(await this.call(token, 'transactions/add.json', {
      type: input.type === 'expense' ? 3 : 2, categoryId: input.categoryId,
      sourceAccountId: input.accountId, sourceAmount: input.amountCents,
      time: toUnix(input.date), utcOffset: 480, comment: input.note,
      clientSessionId: key, tagIds: [], pictureIds: [],
    }));
    return { ...input, id: row.id };
  }
  async recognize(token: string, text: string): Promise<unknown> {
    // Upstream v2.2.0 recognizes ONE record. It does not provide batch semantics here.
    try { return await this.call(token, 'llm/transactions/recognize_text.json', { text }); }
    catch { throw new AppError(502, 'AI_UNAVAILABLE', 'AI 识别暂不可用，请稍后重试或手工录入'); }
  }
  async recognizeImage(token: string, bytes: Buffer): Promise<unknown> {
    const form = new FormData();
    form.set('image', new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), 'receipt.jpg');
    try {
      const response = await this.fetcher(`${this.baseUrl}/api/v1/llm/transactions/recognize_receipt_image.json`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Timezone-Offset': '480',
          'X-Timezone-Name': 'Asia/Shanghai', 'Accept-Language': 'zh-CN' }, body: form,
        signal: AbortSignal.timeout(70_000), redirect: 'error'
      });
      const data = await response.json() as { success?: boolean; result?: unknown };
      if (!response.ok || data.success !== true || !data.result) throw new Error('Image recognition failed');
      return data.result;
    } catch { throw new AppError(502, 'AI_IMAGE_UNAVAILABLE', '图片识别暂不可用，请检查图片模型配置或稍后重试'); }
  }
  async parseImport(token: string, bytes: Buffer, fileType: string, filename: string): Promise<unknown> {
    const form = new FormData();
    form.set('fileType', fileType);
    if (fileType === 'ai_image') form.set('aiPrompt', '仅提取已成功支付或已到账的人民币收入/支出。排除退款、失败、关闭、待付款、转账、充值、提现和理财划转。使用实付金额，不把合计行当交易。金额或交易日期不清晰的记录请跳过，禁止用今天或当前时间补齐未知日期。每个明细一条。');
    form.set('file', new Blob([new Uint8Array(bytes)]), filename);
    try {
      const response = await this.fetcher(`${this.baseUrl}/api/v1/transactions/parse_import.json`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Timezone-Offset': '480',
          'X-Timezone-Name': 'Asia/Shanghai', 'Accept-Language': 'zh-CN' }, body: form,
        signal: AbortSignal.timeout(fileType === 'ai_image' ? 70_000 : 20_000), redirect: 'error'
      });
      const data = await response.json() as { success?: boolean; result?: unknown };
      if (!response.ok || data.success !== true || !data.result) throw new Error('Parse failed');
      return data.result;
    } catch { throw new AppError(422, 'IMPORT_PARSE_FAILED', fileType === 'ai_image'
      ? '多笔图片识别未完成，请换清晰图片或逐笔截取后重试'
      : '账单解析失败，请选择对应平台原始导出的 CSV／XLSX 文件；压缩包需先解压'); }
  }
}
