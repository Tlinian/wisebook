import test from 'node:test';
import assert from 'node:assert/strict';
import { recognitionDraft } from '../src/recognition.ts';
import { AppError } from '../src/errors.ts';
import { buildApp } from '../src/app.ts';
import { configSchema } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { EzBookkeeping } from '../src/ezbookkeeping.ts';

const now = new Date('2026-11-29T04:00:00Z');
const catalog = { accounts: [{ id: '1', name: '零钱', currency: 'CNY' }],
  categories: [{ id: '2', name: '正餐', type: 2 }, { id: '3', name: '工资', type: 1 }] };

test('AI drafts preserve integer cents and validate account, category direction and date without silently selecting a fallback', () => {
  const expense = recognitionDraft({ type: 3, sourceAmount: 3201, sourceAccountId: '1', categoryId: '2',
    time: Date.parse('2026-11-28T16:00:00Z') / 1000, comment: '午饭' }, catalog, now);
  assert.deepEqual(expense.draft, { type: 'expense', amountCents: 3201, date: '2026-11-29', accountId: '1', categoryId: '2', note: '午饭' });
  assert.equal(expense.needsConfirmation, true); assert.deepEqual(expense.warnings, []);
  const income = recognitionDraft({ type: 2, sourceAmount: 200000, sourceAccountId: '1', categoryId: '3' }, catalog, now);
  assert.equal(income.draft.type, 'income'); assert.equal(income.draft.categoryId, '3');
  const missing = recognitionDraft({ type: 3, sourceAccountId: 'foreign-user-id', categoryId: '3', time: Number.MAX_SAFE_INTEGER }, catalog, now);
  assert.equal(missing.draft.accountId, ''); assert.equal(missing.draft.categoryId, '');
  assert.equal(missing.draft.amountCents, null); assert.equal(missing.draft.date, '2026-11-29');
  assert.equal(missing.warnings.length, 4);
  const foreign = recognitionDraft({ type: 3, sourceAccountId: 'usd' }, { ...catalog,
    accounts: [{ id: 'usd', name: '美元', currency: 'USD' }] }, now);
  assert.equal(foreign.draft.accountId, '');
});

test('unsupported AI transfers and malformed or unsafe amounts fail without returning a savable draft', () => {
  for (const raw of [null, [], { type: 3, sourceAmount: 1.5 }, { type: 3, sourceAmount: -1 },
    { type: 3, sourceAmount: 0 }, { type: 3, sourceAmount: 1000000001 }, { type: 3, sourceAmount: '3201' }]) {
    assert.throws(() => recognitionDraft(raw, catalog, now), (e: unknown) => e instanceof AppError && e.code === 'AI_RESULT_INVALID');
  }
  assert.throws(() => recognitionDraft({ type: 4 }, catalog, now), (e: unknown) => e instanceof AppError && e.code === 'UNSUPPORTED_DRAFT');
});

test('authenticated AI recognition sends only that user ledger token, never writes and handles provider failure safely', async () => {
  const key = '56'.repeat(32); const store = new Store(':memory:', key);
  const alice = store.user('alice'); const bob = store.user('bob');
  store.bind(alice, 'ez-alice', 'alice-private-token'); store.bind(bob, 'ez-bob', 'bob-private-token');
  const session = store.session(alice); let calls = 0; let fail = false;
  const seenTokens: string[] = [];
  const ledger = new EzBookkeeping('http://ledger.test', async (input, init) => {
    const url = new URL(String(input)); seenTokens.push(new Headers(init?.headers).get('Authorization')!);
    if (url.pathname.endsWith('recognize_text.json')) {
      calls++; assert.deepEqual(JSON.parse(String(init?.body)), { text: '午饭32.01元' });
      if (fail) throw new Error('PRIVATE_API_KEY provider error');
      return Response.json({ success: true, result: { type: 3, sourceAmount: 3201, categoryId: '2', sourceAccountId: '1' } });
    }
    if (url.pathname.endsWith('accounts/list.json')) return Response.json({ success: true, result: catalog.accounts });
    if (url.pathname.endsWith('transaction/categories/list.json')) return Response.json({ success: true, result: { '2': [catalog.categories[0]] } });
    throw new Error('Recognition must never call a write endpoint: ' + url.pathname);
  });
  const config = configSchema.parse({ NODE_ENV: 'test', DATABASE_PATH: ':memory:', TOKEN_ENCRYPTION_KEY: key });
  const app = await buildApp(config, { store, ledger });
  const request = { method: 'POST' as const, url: '/api/drafts/text', headers: { authorization: 'Bearer ' + session }, payload: { text: '午饭32.01元' } };
  try {
    assert.equal((await app.inject({ ...request, headers: {} })).statusCode, 401); assert.equal(calls, 0);
    assert.equal((await app.inject({ ...request, payload: { text: '   ' } })).statusCode, 400); assert.equal(calls, 0);
    const recognized = await app.inject(request);
    assert.equal(recognized.statusCode, 200, recognized.body); assert.equal(recognized.json().draft.amountCents, 3201);
    assert.equal(recognized.json().needsConfirmation, true);
    assert.ok(seenTokens.every(t => t === 'Bearer alice-private-token'));
    assert.equal(store.db.prepare('SELECT count(*) AS count FROM operations').get()!.count, 0);
    fail = true; const denied = await app.inject(request);
    assert.equal(denied.statusCode, 502); assert.equal(denied.json().error.code, 'AI_UNAVAILABLE');
    assert.ok(!denied.body.includes('PRIVATE_API_KEY'));
  } finally { await app.close(); }
});
