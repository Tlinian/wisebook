import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyReport } from '../src/report.ts';
import type { Transaction } from '../src/domain.ts';
import { buildApp } from '../src/app.ts';
import { Store } from '../src/store.ts';
import { configSchema } from '../src/config.ts';
import { EzBookkeeping } from '../src/ezbookkeeping.ts';

const now = new Date('2026-11-29T04:00:00Z');
const row = (id: string, amountCents: number, categoryId = '1', date = '2026-11-29'): Transaction =>
  ({ id, amountCents, categoryId, date, type: 'expense', accountId: '1', note: '' });
test('monthly report counts the full month, keeps exact cents, groups category tail and totals displayed shares to 100%', () => {
  const expenses = Array.from({ length: 61 }, (_, i) => row(String(i), 101, String(i % 7 + 1)));
  const income: Transaction = { ...row('income', 10000), type: 'income' };
  const result = monthlyReport([...expenses, income, row('outside', 99999, '1', '2026-10-31')], [], '2026-11', 5000, now);
  assert.equal(result.expenseCount, 61); assert.equal(result.transactionCount, 62);
  assert.equal(result.expenseCents, 6161); assert.equal(result.incomeCents, 10000); assert.equal(result.netCents, 3839);
  assert.equal(result.budgetUsedPercent, 123); assert.equal(result.remainingCents, -1161);
  assert.equal(result.categories.length, 6); assert.equal(result.categories.at(-1)!.name, '其他分类');
  assert.equal(result.categories.reduce((s, c) => s + c.amountCents, 0), result.expenseCents);
  assert.equal(result.categories.reduce((s, c) => s + c.percent, 0), 100);
  assert.equal(result.daily.length, 7); assert.equal(result.daily[0].date, '2026-11-23');
  assert.equal(result.daily[0].amountCents, 0); assert.equal(result.daily.at(-1)!.amountCents, 6161);
});
test('report handles no spending, zero/unset budgets, historical dates, short month windows and maximum single expense', () => {
  const empty = monthlyReport([], [], '2026-11', null, now);
  assert.deepEqual(empty.categories, []); assert.equal(empty.budgetUsedPercent, null);
  assert.equal(empty.largestExpense, null); assert.equal(empty.topCategory, null);
  assert.ok(empty.daily.every(d => d.amountCents === 0));
  const report = monthlyReport([row('1', 1200), row('2', 3901, '2', '2026-11-01')],
    [{ id: '2', name: '旧餐饮', type: 2, hidden: true }], '2026-11', 0, now);
  assert.equal(report.budgetUsedPercent, null); assert.equal(report.remainingCents, -5101);
  assert.equal(report.largestExpense!.amountCents, 3901); assert.equal(report.largestExpense!.categoryName, '旧餐饮');
  assert.equal(report.topCategory!.name, '旧餐饮');
  assert.equal(monthlyReport([], [], '2026-10', 100, now).daily.at(-1)!.date, '2026-10-31');
  const first = monthlyReport([], [], '2026-11', 100, new Date('2026-11-02T04:00:00Z'));
  assert.equal(first.daily.length, 2); assert.equal(first.daily[0].date, '2026-11-01');
  assert.equal(monthlyReport([], [], '2028-02', null, now).daily.at(-1)!.date, '2028-02-29');
});
test('report endpoint isolates users, includes hidden CNY history, excludes transfers/FX, and uses more than 50 records', async () => {
  const key = '78'.repeat(32); const store = new Store(':memory:', key);
  const alice = store.user('alice'); const bob = store.user('bob');
  store.bind(alice, 'ez-alice', 'alice-token'); store.bind(bob, 'ez-bob', 'bob-token');
  const sessions = { alice: store.session(alice), bob: store.session(bob) };
  store.setBudget(alice, '2026-11', 10000);
  const ledger = new EzBookkeeping('http://ledger.test', async (input, init) => {
    const token = new Headers(init?.headers).get('Authorization'); const url = new URL(String(input));
    if (url.pathname.endsWith('accounts/list.json')) return Response.json({ success: true, result: [
      { id: '1', name: '旧零钱', currency: 'CNY', hidden: true }, { id: '2', name: '美元', currency: 'USD' }
    ] });
    if (url.pathname.endsWith('transaction/categories/list.json')) return Response.json({ success: true,
      result: { '2': [{ id: '3', name: '旧正餐', type: 2, hidden: true }] } });
    assert.ok(url.pathname.endsWith('transactions/list/by_month.json'));
    const rows = token === 'Bearer alice-token' ? Array.from({ length: 60 }, (_, i) => ({ id: String(i + 1), type: 3,
      time: Date.parse('2026-11-29T04:00:00Z') / 1000, sourceAmount: 100, sourceAccountId: '1', categoryId: '3', comment: '' })) : [];
    const extras = [{ id: '100', type: 4, time: 1795924800, sourceAmount: 99999, sourceAccountId: '1', categoryId: '3', comment: '' },
      { id: '101', type: 3, time: 1795924800, sourceAmount: 99999, sourceAccountId: '2', categoryId: '3', comment: '' }];
    return Response.json({ success: true, result: { items: [...rows, ...extras], totalCount: rows.length + extras.length } });
  });
  const app = await buildApp(configSchema.parse({ NODE_ENV: 'test', DATABASE_PATH: ':memory:', TOKEN_ENCRYPTION_KEY: key }), { store, ledger });
  try {
    const url = '/api/reports/monthly?month=2026-11';
    assert.equal((await app.inject({ url })).statusCode, 401);
    const result = await app.inject({ url, headers: { authorization: 'Bearer ' + sessions.alice } });
    assert.equal(result.statusCode, 200, result.body); const report = result.json();
    assert.equal(report.expenseCents, 6000); assert.equal(report.expenseCount, 60);
    assert.equal(report.categories[0].name, '旧正餐'); assert.equal(report.budgetCents, 10000);
    const other = await app.inject({ url, headers: { authorization: 'Bearer ' + sessions.bob } });
    assert.equal(other.json().expenseCents, 0); assert.equal(other.json().budgetCents, null);
    assert.equal((await app.inject({ url: '/api/reports/monthly?month=2100-12', headers: { authorization: 'Bearer ' + sessions.alice } })).statusCode, 400);
  } finally { await app.close(); }
});
