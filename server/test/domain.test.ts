import test from 'node:test';
import assert from 'node:assert/strict';
import { dateSchema, flattenAccounts, summarize, transactionSchema } from '../src/domain.ts';

test('money is integer cents and calendar dates reject rollover', () => {
  assert.equal(dateSchema.safeParse('2026-02-29').success, false);
  assert.equal(dateSchema.safeParse('2028-02-29').success, true);
  assert.equal(dateSchema.safeParse('2026-13-01').success, false);
  assert.equal(transactionSchema.safeParse({ type: 'expense', amountCents: 0.1, date: '2026-11-29', accountId: '1', categoryId: '2' }).success, false);
});
test('budget uses China midnight and includes today in remaining days', () => {
  const rows = [{ id: '1', type: 'expense' as const, amountCents: 3201, date: '2026-11-29',
    accountId: '1', categoryId: '2', note: '' }];
  const result = summarize(rows, '2026-11', 10000, new Date('2026-11-28T16:00:00Z'));
  assert.equal(result.todayExpenseCents, 3201);
  assert.equal(result.remainingDays, 2);
  assert.equal(result.dailyAvailableCents, 3399);
  assert.equal(summarize(rows, '2026-11', 100, new Date('2026-11-29T05:00:00Z')).dailyAvailableCents, 0);
  assert.equal(summarize(rows, '2026-11', null).remainingCents, null);
  assert.equal(summarize(rows, '2026-10', 100, new Date('2026-11-29T05:00:00Z')).dailyAvailableCents, null);
});
test('hidden CNY accounts stay in historical totals, foreign currency never gets summed into CNY', () => {
  const accounts = [{ id: '1', name: '旧账户', currency: 'CNY', hidden: true }, { id: '2', name: 'USD', currency: 'USD' }];
  assert.equal(flattenAccounts(accounts).length, 0);
  assert.deepEqual(flattenAccounts(accounts, true).map(a => a.id), ['1']);
});

test('daily allowance counts calendar days including today across midnight, month end and leap February', () => {
  const beforeMidnight = summarize([], '2026-11', 10000, new Date('2026-11-29T15:59:59Z'));
  assert.equal(beforeMidnight.remainingDays, 2); assert.equal(beforeMidnight.dailyAvailableCents, 5000);
  const monthEnd = summarize([], '2026-11', 10000, new Date('2026-11-29T16:00:00Z'));
  assert.equal(monthEnd.remainingDays, 1); assert.equal(monthEnd.dailyAvailableCents, 10000);
  const nextMonth = summarize([], '2026-11', 10000, new Date('2026-11-30T16:00:00Z'));
  assert.equal(nextMonth.remainingDays, null); assert.equal(nextMonth.dailyAvailableCents, null);
  const first = summarize([], '2026-11', 10000, new Date('2026-10-31T16:00:00Z'));
  assert.equal(first.remainingDays, 30);
  assert.ok(first.dailyAvailableCents! * first.remainingDays! <= first.remainingCents!);
  assert.ok(first.remainingCents! - first.dailyAvailableCents! * first.remainingDays! < first.remainingDays!);
  assert.equal(summarize([], '2028-02', 10000, new Date('2028-02-28T04:00:00Z')).remainingDays, 2);
  assert.equal(summarize([], '2028-02', 10000, new Date('2028-02-29T04:00:00Z')).remainingDays, 1);
});
