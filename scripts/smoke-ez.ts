import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { buildApp } from '../server/src/app.ts';
import { configSchema } from '../server/src/config.ts';
import { EzBookkeeping } from '../server/src/ezbookkeeping.ts';
import { Store } from '../server/src/store.ts';
import { chinaDate } from '../server/src/domain.ts';
import { RecurringExpenses } from '../server/src/recurring.ts';

const url = process.env.EZ_SMOKE_URL ?? 'http://127.0.0.1:18080';
if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Smoke tests may only create disposable accounts on localhost');
const username = 'smoke' + randomBytes(6).toString('hex');
const password = randomBytes(24).toString('hex');
const registered = await fetch(url + '/api/register.json', { method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Timezone-Offset': '480' },
  body: JSON.stringify({ username, password, nickname: 'SmokeTest', email: username + '@example.com',
    language: 'zh-Hans', defaultCurrency: 'CNY', categories: [] }) });
const registration = await registered.json() as { success: boolean; result: { token: string } };
assert.equal(registration.success, true, 'Local disposable account registration failed');
const token = registration.result.token;
const ledger = new EzBookkeeping(url);
const rootCategory = await ledger.call<{ id: string }>(token, 'transaction/categories/add.json',
  { name: '餐饮', type: 2, parentId: '0', icon: '1', color: '339966' });
const child = await ledger.call<{ id: string }>(token, 'transaction/categories/add.json',
  { name: '午饭', type: 2, parentId: rootCategory.id, icon: '1', color: '339966' });
const account = await ledger.call<{ id: string }>(token, 'accounts/add.json',
  { name: '测试现金', type: 1, category: 1, icon: '1', color: '339966', currency: 'CNY', balance: '0', balanceTime: Math.floor(Date.now() / 1000) });
assert.equal((await ledger.profile(token)).username, username);
const config = configSchema.parse({ NODE_ENV: 'test', TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  DATABASE_PATH: ':memory:', EZBOOKKEEPING_URL: url });
const store = new Store(':memory:', config.TOKEN_ENCRYPTION_KEY);
const userId = store.user('smoke:local'); store.bind(userId, username, token);
const session = store.session(userId);
const app = await buildApp(config, { store, ledger });
try {
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('No local listening socket');
  const base = 'http://127.0.0.1:' + address.port;
  assert.equal((await fetch(base + '/health')).status, 200);
  const headers = { Authorization: 'Bearer ' + session, 'Content-Type': 'application/json',
    'Idempotency-Key': 'smoke-record-00000001' };
  const date = chinaDate(); const month = date.slice(0, 7);
  const body = JSON.stringify({ type: 'expense', amountCents: 3201, date,
    accountId: account.id, categoryId: child.id, note: '测试午饭' });
  const first = await fetch(base + '/api/transactions', { method: 'POST', headers, body });
  assert.equal(first.status, 200, 'Real upstream write failed: ' + await first.clone().text());
  const a = await first.json();
  const retry = await fetch(base + '/api/transactions', { method: 'POST', headers, body });
  assert.deepEqual(await retry.json(), a);
  const budget = await fetch(base + '/api/budget', { method: 'PUT', headers, body: JSON.stringify({ month, amountCents: 10000 }) });
  assert.equal(budget.status, 200);
  const summary = await fetch(base + '/api/dashboard?month=' + month, { headers });
  assert.equal(summary.status, 200, await summary.clone().text());
  const data = await summary.json() as { expenseCents: number; remainingCents: number; transactions: unknown[] };
  assert.equal(data.expenseCents, 3201); assert.equal(data.remainingCents, 6799); assert.equal(data.transactions.length, 1);
  const recurring = new RecurringExpenses(store, ledger);
  const fixed = { id: 'smoke-fixed-00000001', name: '测试话费', amountCents: 3901,
    day: Number(date.slice(8)), startMonth: month, accountId: account.id, categoryId: child.id };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(base + '/api/recurring-expenses', { method: 'POST', headers, body: JSON.stringify(fixed) });
    assert.equal(response.status, 200, 'Recurring template creation failed');
    await recurring.run();
  }
  const reportResponse = await fetch(base + '/api/reports/monthly?month=' + month, { headers });
  assert.equal(reportResponse.status, 200);
  const report = await reportResponse.json() as { expenseCents: number; remainingCents: number; expenseCount: number };
  assert.equal(report.expenseCents, 7102); assert.equal(report.remainingCents, 2898); assert.equal(report.expenseCount, 2);
  assert.equal(recurring.list(userId)[0].runs[0].state, 'done');
  for (const enabled of [false, false, true, false]) {
    const stateResponse = await fetch(base + '/api/recurring-expenses/' + fixed.id + '/state', {
      method: 'POST', headers, body: JSON.stringify({ enabled }) });
    assert.equal(stateResponse.status, 200);
    const settings = await (await fetch(base + '/api/recurring-expenses', { headers })).json() as { items: { enabled: boolean }[] };
    assert.equal(settings.items[0].enabled, enabled);
  }
  await recurring.run();
  assert.equal((await ledger.list(token, month)).length, 2);
  console.log('PASS: real ezBookkeeping v2.2.0 authenticated HTTP write, retry, monthly report and budget.');
  console.log('PASS: fixed expense generated once after two runs; 2 total expenses = 71.02 yuan, budget remaining = 28.98 yuan.');
  console.log('PASS: POST pause/retry/resume/pause persisted, and rerunning after pause created no additional bill.');
  console.log('Only a disposable localhost test account was created; no personal ledger was read.');
} finally { await app.close(); }
