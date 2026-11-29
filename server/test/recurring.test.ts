import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { EzBookkeeping } from '../src/ezbookkeeping.ts';
import { RecurringExpenses, dueDate } from '../src/recurring.ts';
import type { TransactionInput } from '../src/domain.ts';
import { AppError, UpstreamError } from '../src/errors.ts';
import { buildApp } from '../src/app.ts';
import { configSchema } from '../src/config.ts';

const encryptionKey = '76'.repeat(32);
const now = new Date('2026-11-29T04:00:00Z');
const rule = { name: '话费', day: 28, startMonth: '2026-11', amountCents: 3901, accountId: '1', categoryId: '2' };
function harness(path = ':memory:') {
  const store = new Store(path, encryptionKey); const user = store.user('xhs:test:user');
  store.bind(user, 'ez-user', 'test-token');
  const ledger = new EzBookkeeping('http://not-used.test'); const writes: TransactionInput[] = [];
  ledger.validate = async () => {};
  ledger.create = async (_token, input) => { writes.push(input); return { ...input, id: String(writes.length) }; };
  const service = new RecurringExpenses(store, ledger);
  return { store, user, ledger, writes, service };
}

test('fixed expenses use Shanghai dates, clamp month ends and include each due month once after downtime', async () => {
  const { store, user, service, writes } = harness();
  try {
    assert.equal(dueDate('2027-02', 31), '2027-02-28'); assert.equal(dueDate('2028-02', 31), '2028-02-29');
    await service.create(user, 'test-token', 'fixed_phone_00001', { ...rule, day: 31 }, now);
    // A lost creation response is still idempotent when retried after the calendar changes.
    await service.create(user, 'test-token', 'fixed_phone_00001', { ...rule, day: 31 }, new Date('2027-01-01T04:00:00Z'));
    assert.equal(service.list(user).length, 1);
    await service.run(now); assert.equal(writes.length, 0);
    await service.run(new Date('2026-11-30T15:59:59Z')); assert.equal(writes.length, 1);
    await service.run(new Date('2027-02-28T04:00:00Z'));
    assert.deepEqual(writes.map(w => w.date), ['2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28']);
    assert.ok(writes.every(w => w.type === 'expense' && w.amountCents === 3901));
    await service.run(new Date('2027-02-28T04:00:00Z')); assert.equal(writes.length, 4);
  } finally { store.close(); }
});

test('durable monthly reservations prevent duplicate writes across workers, restarts and uncertain outcomes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wisebook-recurring-')); const db = join(dir, 'db.sqlite');
  const first = harness(db); const second = harness(db);
  try {
    await first.service.create(first.user, 'test-token', 'fixed_phone_00002', rule, now);
    let release!: () => void;
    first.ledger.create = async (_token, input) => {
      first.writes.push(input); await new Promise<void>(resolve => { release = resolve; });
      throw new UpstreamError('response lost');
    };
    const pending = first.service.run(now);
    await new Promise(resolve => setImmediate(resolve));
    await second.service.run(now); assert.equal(second.writes.length, 0);
    release(); await pending;
    assert.equal(first.service.list(first.user)[0].runs[0].state, 'uncertain');
    await second.service.run(now); assert.equal(second.writes.length, 0);
    first.store.close(); second.store.close();
    const restarted = harness(db);
    try {
      await restarted.service.run(now); assert.equal(restarted.writes.length, 0);
      // A crash after reservation is also conservatively unresolved, never retried.
      restarted.store.db.prepare("UPDATE recurring_runs SET state='processing'").run();
      await restarted.service.run(now); assert.equal(restarted.writes.length, 0);
      assert.equal(restarted.service.list(restarted.user)[0].runs[0].state, 'uncertain');
    } finally { restarted.store.close(); }
  } finally {
    // close() was already called above on the successful path.
    try { first.store.close(); } catch {} try { second.store.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

test('edits affect ungenerated months, pause/resume skips older paused months, deletion retains posted bills', async () => {
  const { store, user, service, writes } = harness();
  try {
    await service.create(user, 'test-token', 'fixed_phone_00003', rule, now);
    await service.run(now);
    await service.update(user, 'test-token', 'fixed_phone_00003', { ...rule, amountCents: 5000 }, true, now);
    await service.run(now); assert.equal(writes.length, 1); assert.equal(writes[0].amountCents, 3901);
    service.setEnabled(user, 'fixed_phone_00003', false, now);
    await service.run(new Date('2027-01-31T04:00:00Z')); assert.equal(writes.length, 1);
    service.setEnabled(user, 'fixed_phone_00003', true, new Date('2027-02-28T04:00:00Z'));
    await service.run(new Date('2027-02-28T04:00:00Z'));
    assert.equal(writes.length, 2); assert.equal(writes[1].date, '2027-02-28'); assert.equal(writes[1].amountCents, 5000);
    service.remove(user, 'fixed_phone_00003'); await service.run(new Date('2027-03-31T04:00:00Z'));
    assert.equal(writes.length, 2); assert.deepEqual(service.list(user), []);
    assert.equal(store.db.prepare("SELECT count(*) AS n FROM recurring_runs WHERE state='done'").get()!.n, 2);
  } finally { store.close(); }
});

test('definitive failures retry after five minutes and corrected templates are used, validation failures never write', async () => {
  const { store, user, ledger, service, writes } = harness();
  try {
    await service.create(user, 'test-token', 'fixed_phone_00004', rule, now);
    ledger.validate = async () => { throw new AppError(422, 'INVALID_ACCOUNT', 'hidden'); };
    await service.run(now); assert.equal(writes.length, 0);
    assert.equal(service.list(user)[0].runs[0].state, 'failed');
    ledger.validate = async () => {};
    await service.run(new Date(now.getTime() + 60_000)); assert.equal(writes.length, 0);
    await service.update(user, 'test-token', 'fixed_phone_00004', { ...rule, amountCents: 6000 }, true, now);
    ledger.create = async () => { throw new UpstreamError('definitive rejection', true); };
    await service.run(now); assert.equal(service.list(user)[0].runs[0].state, 'failed');
    ledger.create = async (_token, input) => { writes.push(input); return { ...input, id: 'ok' }; };
    await service.run(new Date(now.getTime() + 301_000));
    assert.equal(writes.length, 1); assert.equal(writes[0].amountCents, 6000);
    assert.equal(service.list(user)[0].runs[0].state, 'done');
  } finally { store.close(); }
});

test('recurring HTTP isolates users, rejects invalid schedules and is idempotent on creation', async () => {
  const { store, user, ledger } = harness();
  const other = store.user('xhs:test:other'); store.bind(other, 'ez-other', 'other-token');
  const app = await buildApp(configSchema.parse({ NODE_ENV: 'test', DATABASE_PATH: ':memory:', TOKEN_ENCRYPTION_KEY: encryptionKey }), { store, ledger });
  const headers = { authorization: 'Bearer ' + store.session(user) };
  const otherHeaders = { authorization: 'Bearer ' + store.session(other) };
  const month = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
  const body = { ...rule, startMonth: month, id: 'fixed_phone_00005' };
  try {
    assert.equal((await app.inject({ url: '/api/recurring-expenses' })).statusCode, 401);
    const post = () => app.inject({ method: 'POST', url: '/api/recurring-expenses', headers, payload: body });
    assert.equal((await post()).statusCode, 200); assert.equal((await post()).statusCode, 200);
    assert.equal((await app.inject({ url: '/api/recurring-expenses', headers })).json().items.length, 1);
    assert.equal((await app.inject({ url: '/api/recurring-expenses', headers: otherHeaders })).json().items.length, 0);
    for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
      const result = await app.inject({ method, url: '/api/recurring-expenses/' + body.id, headers: otherHeaders,
        ...(method === 'DELETE' ? {} : { payload: method === 'PATCH' ? { enabled: false } : { ...rule, startMonth: month, enabled: true } }) });
      assert.equal(result.statusCode, 404);
    }
    for (const patch of [{ day: 32 }, { amountCents: 0 }, { startMonth: '2020-01' }, { accountId: 'bad' }]) {
      assert.equal((await app.inject({ method: 'POST', url: '/api/recurring-expenses', headers,
        payload: { ...body, id: 'fixed_invalid_00001', ...patch } })).statusCode, 400);
    }
    assert.equal((await app.inject({ method: 'POST', url: '/api/recurring-expenses', headers, payload: { ...body, amountCents: 9999 } })).statusCode, 409);
    const stateUrl = '/api/recurring-expenses/' + body.id + '/state';
    assert.equal((await app.inject({ method: 'POST', url: stateUrl, headers: otherHeaders, payload: { enabled: false } })).statusCode, 404);
    for (const enabled of [false, false, true]) {
      assert.equal((await app.inject({ method: 'POST', url: stateUrl, headers, payload: { enabled } })).statusCode, 200);
      assert.equal((await app.inject({ url: '/api/recurring-expenses', headers })).json().items[0].enabled, enabled);
    }
    assert.equal((await app.inject({ method: 'POST', url: stateUrl, headers, payload: { enabled: 'false' } })).statusCode, 400);
  } finally { await app.close(); }
});

test('server startup runs due expenses without a widget request and shutdown waits for the reserved write', async () => {
  const { store, user, service, ledger, writes } = harness();
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  await service.create(user, 'test-token', 'fixed_startup_00001', { ...rule, startMonth: today.slice(0, 7), day: Number(today.slice(8)) });
  let release!: () => void;
  ledger.create = async (_token, input) => {
    writes.push(input); await new Promise<void>(resolve => { release = resolve; }); return { ...input, id: 'startup' };
  };
  const app = await buildApp(configSchema.parse({ NODE_ENV: 'development', DATABASE_PATH: ':memory:', TOKEN_ENCRYPTION_KEY: encryptionKey }), { store, ledger });
  await app.ready();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 1);
  const closing = app.close(); release(); await closing;
});
