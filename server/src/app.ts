import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z, ZodError } from 'zod';
import type { Config } from './config.ts';
import { centsSchema, chinaDate, monthSchema, summarize, transactionSchema } from './domain.ts';
import { AppError, UpstreamError } from './errors.ts';
import { EzBookkeeping } from './ezbookkeeping.ts';
import { Store } from './store.ts';
import { XhsIdentity } from './xhs.ts';
import { recognitionDraft } from './recognition.ts';
import { monthlyReport } from './report.ts';
import { RecurringExpenses, recurringId, recurringSchema } from './recurring.ts';
import { MAX_IMAGE_BYTES, receiptImage } from './image.ts';
import { Imports, importKind, importId, importSelection } from './imports.ts';
import { FeedbackBox, feedbackSchema, feedbackStatus, authorizeFeedbackAdmin } from './feedback.ts';
import { LedgerOnboarding } from './onboarding.ts';

export async function buildApp(config: Config, dependencies: {
  store?: Store; ledger?: EzBookkeeping; identity?: XhsIdentity;
  onboarding?: { ensure(userId: string): Promise<void>; close?(): Promise<void> };
} = {}) {
  const store = dependencies.store ?? new Store(config.DATABASE_PATH, config.TOKEN_ENCRYPTION_KEY);
  const ledger = dependencies.ledger ?? new EzBookkeeping(config.EZBOOKKEEPING_URL);
  const identity = dependencies.identity ?? new XhsIdentity(config.XHS_APP_ID, config.XHS_APP_SECRET);
  const recurring = new RecurringExpenses(store, ledger);
  const imports = new Imports(store, ledger);
  const feedback = new FeedbackBox(store);
  const onboarding = dependencies.onboarding ?? new LedgerOnboarding(store, ledger);
  // Access logging is disabled to keep login codes, notes and authorization headers out of logs.
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024, trustProxy: false });
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 0, parts: 1 } });
  let recurringTimer: ReturnType<typeof setInterval> | undefined;
  const scheduleImports = () => { void imports.run().catch(() => { console.error('Import worker failed; check database availability.'); }); };
  const scheduleRecurring = () => { void recurring.run().catch(() => { console.error('Recurring expense worker failed; check database availability.'); }); scheduleImports(); };
  app.addHook('onReady', async () => {
    if (config.NODE_ENV !== 'test') {
      recurringTimer = setInterval(scheduleRecurring, 60_000);
      recurringTimer.unref();
      scheduleRecurring();
    }
  });
  app.addHook('onClose', async () => {
    if (recurringTimer) clearInterval(recurringTimer);
    await recurring.running;
    await imports.running;
    await onboarding.close?.();
    store.close();
  });
  app.addHook('onSend', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ error: { code: 'INVALID_INPUT', message: '请检查金额、日期和必填内容' } });
    if (error instanceof AppError) return reply.code(error.status).send({ error: { code: error.code, message: error.message } });
    const status = error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number'
      ? error.statusCode : 500;
    return reply.code(status).send({ error: { code: status === 429 ? 'RATE_LIMITED' : 'REQUEST_FAILED',
      message: status === 429 ? '操作太频繁，请稍后重试' : '请求未完成，请稍后重试' } });
  });
  const identify = (authorization: string | undefined) => {
    if (!authorization?.startsWith('Bearer ')) throw new AppError(401, 'UNAUTHORIZED', '请先登录');
    const userId = store.authenticate(authorization.slice(7));
    if (store.authMethod(userId) === 'development' && (config.NODE_ENV === 'production' || !config.DEV_LOGIN_SECRET)) {
      throw new AppError(401, 'UNAUTHORIZED', '请使用小红书重新登录');
    }
    return userId;
  };
  const credentials = (authorization: string | undefined) => {
    const userId = identify(authorization);
    const token = store.binding(userId);
    if (!token) throw new AppError(409, 'LEDGER_NOT_BOUND', '账本暂不可用，请联系支持');
    return { userId, token };
  };
  app.get('/health', async () => ({ status: 'ok' }));
  app.post('/api/feedback', { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }, async req => {
    const userId = identify(req.headers.authorization);
    const parsed = feedbackSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'INVALID_FEEDBACK', '请填写 1～1000 字意见，联系方式不超过 100 字');
    return feedback.submit(userId, parsed.data);
  });
  // HTML parsers normalize line endings before checking inline CSP hashes.
  const adminPage = readFileSync(new URL('./feedback-admin.html', import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
  const script = adminPage.match(/<script>([\s\S]*?)<\/script>/)![1];
  const style = adminPage.match(/<style>([\s\S]*?)<\/style>/)![1];
  const cspHash = (s: string) => "'sha256-" + createHash('sha256').update(s).digest('base64') + "'";
  app.get('/admin/feedback', async (_req, reply) => {
    return reply.header('Content-Security-Policy', "default-src 'none'; script-src " + cspHash(script) + '; style-src ' + cspHash(style) + "; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
      .header('Referrer-Policy', 'no-referrer').header('X-Content-Type-Options', 'nosniff').header('X-Frame-Options', 'DENY')
      .type('text/html; charset=utf-8').send(adminPage);
  });
  app.get('/api/admin/feedback', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async req => {
    authorizeFeedbackAdmin(config.FEEDBACK_ADMIN_TOKEN, req.headers.authorization);
    const query = z.object({ status: z.enum(['all', 'new', 'done']).default('all'), page: z.coerce.number().int().min(1).max(100000).default(1) }).strict().parse(req.query);
    return feedback.list(query.status, query.page);
  });
  app.post('/api/admin/feedback/:id/state', async req => {
    authorizeFeedbackAdmin(config.FEEDBACK_ADMIN_TOKEN, req.headers.authorization);
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { status } = z.object({ status: feedbackStatus }).strict().parse(req.body);
    return feedback.update(id, status);
  });
  app.post('/api/auth/xhs', { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }, async req => {
    const { code } = z.object({ code: z.string().min(1).max(512) }).strict().parse(req.body);
    const userId = store.user(await identity.exchange(code));
    await onboarding.ensure(userId);
    return { ...store.createSession(userId), userId, ledgerReady: !!store.binding(userId), authMethod: 'xhs' };
  });
  if (config.NODE_ENV !== 'production' && config.DEV_LOGIN_SECRET) {
    app.post('/api/auth/dev', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async req => {
      const { secret } = z.object({ secret: z.string().max(256) }).strict().parse(req.body);
      const input = Buffer.from(secret); const expected = Buffer.from(config.DEV_LOGIN_SECRET);
      if (input.length !== expected.length || !timingSafeEqual(input, expected)) throw new AppError(401, 'UNAUTHORIZED', '登录失败');
      const userId = store.user('dev:local');
      return { ...store.createSession(userId), userId, ledgerReady: !!store.binding(userId), authMethod: 'development' };
    });
  }
  app.get('/api/me', async req => {
    const userId = identify(req.headers.authorization);
    if (store.authMethod(userId) === 'xhs') await onboarding.ensure(userId);
    return { userId, ledgerReady: !!store.binding(userId), authMethod: store.authMethod(userId) };
  });
  app.post('/api/auth/logout', async req => {
    identify(req.headers.authorization); store.revoke(req.headers.authorization!.slice(7));
    return { success: true };
  });
  app.get('/api/catalog', async req => {
    const { token } = credentials(req.headers.authorization); return ledger.catalog(token);
  });
  app.get('/api/dashboard', async req => {
    const { userId, token } = credentials(req.headers.authorization);
    const { month } = z.object({ month: monthSchema.default(chinaDate().slice(0, 7)) }).parse(req.query);
    const transactions = await ledger.list(token, month);
    return { ...summarize(transactions, month, store.budget(userId, month)),
      transactions: transactions.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 50) };
  });
  app.put('/api/budget', async req => {
    const { userId } = credentials(req.headers.authorization);
    const body = z.object({ month: monthSchema, amountCents: centsSchema }).strict().parse(req.body);
    store.setBudget(userId, body.month, body.amountCents); return { success: true };
  });
  app.get('/api/reports/monthly', async req => {
    const { userId, token } = credentials(req.headers.authorization);
    const { month } = z.object({ month: monthSchema.default(chinaDate().slice(0, 7)) }).strict().parse(req.query);
    if (month > chinaDate().slice(0, 7)) throw new AppError(400, 'FUTURE_REPORT', '请选择本月或以前的月份');
    const [transactions, categories] = await Promise.all([ledger.list(token, month), ledger.reportCategories(token)]);
    return monthlyReport(transactions, categories, month, store.budget(userId, month));
  });
  app.get('/api/recurring-expenses', async req => {
    const { userId } = credentials(req.headers.authorization);
    return { items: recurring.list(userId) };
  });
  app.post('/api/recurring-expenses', async req => {
    const { userId, token } = credentials(req.headers.authorization);
    const { id, ...rule } = recurringSchema.extend({ id: recurringId }).parse(req.body);
    const result = await recurring.create(userId, token, id, rule);
    if (config.NODE_ENV !== 'test') scheduleRecurring();
    return result;
  });
  app.put('/api/recurring-expenses/:id', async req => {
    const { userId, token } = credentials(req.headers.authorization);
    const { id } = z.object({ id: recurringId }).parse(req.params);
    const { enabled, ...rule } = recurringSchema.extend({ enabled: z.boolean() }).parse(req.body);
    const result = await recurring.update(userId, token, id, rule, enabled);
    if (config.NODE_ENV !== 'test') scheduleRecurring();
    return result;
  });
  // Native request implementations differ in PATCH support; the widget uses POST.
  app.route({ method: ['PATCH', 'POST'], url: '/api/recurring-expenses/:id/state', handler: async req => {
    const { userId } = credentials(req.headers.authorization);
    const { id } = z.object({ id: recurringId }).parse(req.params);
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    const result = recurring.setEnabled(userId, id, enabled);
    if (config.NODE_ENV !== 'test') scheduleRecurring();
    return result;
  } });
  // Keep the initial HTTP contract for existing API clients.
  app.patch('/api/recurring-expenses/:id', async req => {
    const { userId } = credentials(req.headers.authorization);
    const { id } = z.object({ id: recurringId }).parse(req.params);
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    const result = recurring.setEnabled(userId, id, enabled);
    if (config.NODE_ENV !== 'test') scheduleRecurring();
    return result;
  });
  app.delete('/api/recurring-expenses/:id', async req => {
    const { userId } = credentials(req.headers.authorization);
    const { id } = z.object({ id: recurringId }).parse(req.params);
    return recurring.remove(userId, id);
  });
  app.post('/api/transactions', async req => {
    const { userId, token } = credentials(req.headers.authorization);
    const input = transactionSchema.parse(req.body);
    const key = z.string().regex(/^[a-zA-Z0-9_-]{16,80}$/).parse(req.headers['idempotency-key']);
    const digest = store.hash(JSON.stringify(input));
    const previous = store.previous(userId, key, digest);
    if (previous) return JSON.parse(previous);
    await ledger.validate(token, input);
    const raced = store.claim(userId, key, digest);
    if (raced) return JSON.parse(raced);
    try {
      const result = await ledger.create(token, input, `${userId}:${key}`);
      store.complete(userId, key, result); return result;
    } catch (error) {
      if (error instanceof UpstreamError && error.definitive) { store.reject(userId, key); throw error; }
      throw new AppError(409, 'WRITE_UNCERTAIN', '正在核对记账结果，请先刷新账单，勿重复提交');
    }
  });
  app.post('/api/drafts/text', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async req => {
    const { token } = credentials(req.headers.authorization);
    const { text } = z.object({ text: z.string().trim().min(1).max(500) }).strict().parse(req.body);
    const raw = await ledger.recognize(token, text);
    return recognitionDraft(raw, await ledger.catalog(token));
  });
  app.post('/api/drafts/image', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    onRequest: async req => { credentials(req.headers.authorization); },
  }, async req => {
    const { token } = credentials(req.headers.authorization);
    if (!req.isMultipart()) throw new AppError(400, 'INVALID_IMAGE_UPLOAD', '请选择一张票据图片上传');
    let bytes: Buffer | undefined;
    try {
      for await (const part of req.parts()) {
        // Some XHS clients ignore uploadFile.name and use the literal "file" field.
        if (part.type !== 'file' || !['image', 'file'].includes(part.fieldname)) throw new AppError(400, 'INVALID_IMAGE_UPLOAD', '每次仅支持一张图片');
        bytes = await part.toBuffer();
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      const code = (error as { code?: string }).code;
      if (code === 'FST_REQ_FILE_TOO_LARGE') throw new AppError(413, 'IMAGE_TOO_LARGE', '请选择不超过 6 MB 的图片');
      throw new AppError(400, 'INVALID_IMAGE_UPLOAD', '每次仅支持一张图片，请重新选择');
    }
    if (!bytes) throw new AppError(400, 'INVALID_IMAGE_UPLOAD', '请选择一张票据图片上传');
    const clean = await receiptImage(bytes);
    const raw = await ledger.recognizeImage(token, clean);
    const result = recognitionDraft(raw, await ledger.catalog(token));
    result.warnings.push('请核对实付金额、日期和交易状态；当前每张图片只记一笔，多笔账单请逐笔截取');
    return result;
  });
  app.get('/api/imports', async req => {
    const { userId } = credentials(req.headers.authorization); return { items: imports.recent(userId) };
  });
  app.get('/api/imports/:id', async req => {
    const { userId } = credentials(req.headers.authorization);
    return imports.get(userId, z.object({ id: importId }).parse(req.params).id);
  });
  app.post('/api/imports/parse', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    onRequest: async req => { credentials(req.headers.authorization); },
  }, async req => {
    const { userId, token } = credentials(req.headers.authorization);
    const query = z.object({ kind: importKind, filename: z.string().min(1).max(160).optional() }).strict().parse(req.query);
    if (!req.isMultipart()) throw new AppError(400, 'INVALID_UPLOAD', '请先选择账单文件或截图');
    let bytes: Buffer | undefined; let filename = '';
    try {
      for await (const part of req.parts()) {
        if (part.type !== 'file' || !['image', 'file'].includes(part.fieldname)) throw new AppError(400, 'INVALID_UPLOAD', '每次仅支持一个文件');
        bytes = await part.toBuffer(); filename = query.filename || part.filename;
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      if ((error as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new AppError(413, 'FILE_TOO_LARGE', '请选择不超过 6 MB 的文件');
      throw new AppError(400, 'INVALID_UPLOAD', '文件上传未完成，请重新选择');
    }
    if (!bytes?.length) throw new AppError(400, 'INVALID_UPLOAD', '请先选择账单文件或截图');
    if (query.kind === 'screenshot') bytes = await receiptImage(bytes);
    return imports.prepare(userId, token, bytes, query.kind, filename);
  });
  app.post('/api/imports/:id/confirm', { bodyLimit: 256 * 1024 }, async req => {
    const { userId, token } = credentials(req.headers.authorization);
    const result = await imports.submit(userId, token, z.object({ id: importId }).parse(req.params).id, importSelection.parse(req.body));
    if (config.NODE_ENV !== 'test') scheduleImports();
    return result;
  });
  app.post('/api/imports/:id/retry', async req => {
    const { userId } = credentials(req.headers.authorization);
    const result = imports.retry(userId, z.object({ id: importId }).parse(req.params).id);
    if (config.NODE_ENV !== 'test') scheduleImports();
    return result;
  });
  return app;
}
