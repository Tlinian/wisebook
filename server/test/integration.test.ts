import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.ts';
import { configSchema } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { EzBookkeeping } from '../src/ezbookkeeping.ts';
import type { Fetcher } from '../src/ezbookkeeping.ts';

const key = '12'.repeat(32);
const config = configSchema.parse({ NODE_ENV: 'test', DATABASE_PATH: ':memory:', TOKEN_ENCRYPTION_KEY: key });
const input = { type: 'expense', amountCents: 3200, date: '2026-11-29', accountId: '1', categoryId: '2', note: '午饭' };
const responseRow = { id: '101', type: 3, time: 1795924800, sourceAccountId: '1', sourceAmount: 3200, categoryId: '2', comment: '午饭' };

function fixture() {
  let writes = 0; let lostResponse = false;
  const users: string[] = [];
  const fetcher: Fetcher = async (url, init) => {
    const headers = new Headers(init?.headers);
    const token = headers.get('Authorization'); users.push(token || '');
    assert.equal(headers.get('X-Timezone-Offset'), '480');
    const path = new URL(String(url)).pathname;
    let result: unknown;
    if (path.endsWith('/accounts/list.json')) result = [{ id: '1', name: '零钱', currency: 'CNY' }];
    else if (path.endsWith('/transaction/categories/list.json')) result = { '2': [{ id: '2', name: '餐饮', type: 2 }] };
    else if (path.endsWith('/transactions/add.json')) {
      writes++;
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.type, 3); assert.equal(payload.sourceAmount, 3200);
      assert.equal(typeof payload.sourceAccountId, 'string');
      assert.equal(payload.utcOffset, 480); assert.ok(payload.clientSessionId);
      if (lostResponse) throw new Error('connection dropped after commit');
      result = responseRow;
    } else if (path.endsWith('/transactions/list/by_month.json')) result = { items: writes ? [responseRow] : [], totalCount: writes ? 1 : 0 };
    else if (path.endsWith('/users/profile/get.json')) result = { username: 'local-test' };
    else throw new Error('Unexpected upstream endpoint: ' + path);
    return Response.json({ success: true, result });
  };
  return { ledger: new EzBookkeeping('http://ledger.test', fetcher), users,
    writes: () => writes, loseResponse: () => { lostResponse = true; } };
}
test('authenticated writes are isolated, cents map to upstream, duplicate submissions return the same record', async () => {
  const store = new Store(':memory:', key); const f = fixture();
  const a = store.user('alice'); const b = store.user('bob');
  store.bind(a, 'ez-alice', 'alice-private-token'); store.bind(b, 'ez-bob', 'bob-private-token');
  const alice = store.session(a); const bob = store.session(b);
  const app = await buildApp(config, { store, ledger: f.ledger });
  try {
    assert.equal((await app.inject({ method: 'GET', url: '/api/dashboard' })).statusCode, 401);
    const request = { method: 'POST' as const, url: '/api/transactions', payload: input,
      headers: { authorization: 'Bearer ' + alice, 'idempotency-key': 'record-one-00000001' } };
    const first = await app.inject(request); assert.equal(first.statusCode, 200, first.body);
    const second = await app.inject(request); assert.deepEqual(second.json(), first.json()); assert.equal(f.writes(), 1);
    const conflict = await app.inject({ ...request, payload: { ...input, amountCents: 3300 } });
    assert.equal(conflict.statusCode, 409); assert.equal(f.writes(), 1);
    await app.inject({ method: 'PUT', url: '/api/budget', headers: { authorization: 'Bearer ' + alice }, payload: { month: '2026-11', amountCents: 10000 } });
    const dashboard = await app.inject({ method: 'GET', url: '/api/dashboard?month=2026-11', headers: { authorization: 'Bearer ' + alice } });
    assert.equal(dashboard.statusCode, 200, dashboard.body); assert.equal(dashboard.json().remainingCents, 6800);
    const aliceCalls = f.users.length;
    const other = await app.inject({ method: 'GET', url: '/api/dashboard?month=2026-11', headers: { authorization: 'Bearer ' + bob } });
    assert.equal(other.json().budgetCents, null);
    assert.ok(f.users.slice(aliceCalls).every(t => t === 'Bearer bob-private-token'));
    assert.throws(() => store.bind(b, 'ez-alice', 'anything'));
    const stored = store.db.prepare('SELECT token FROM bindings WHERE user_id=?').get(a)!;
    assert.ok(!String(stored.token).includes('alice-private-token'));
    assert.throws(() => store.unseal(b, String(stored.token)));
    const invalid = await app.inject({ ...request, payload: { ...input, date: '2026-02-30' } });
    assert.equal(invalid.statusCode, 400);
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: 'Bearer ' + alice } });
    assert.equal((await app.inject({ url: '/api/me', headers: { authorization: 'Bearer ' + alice } })).statusCode, 401);
  } finally { await app.close(); }
});
test('ambiguous upstream write is never resent, even after a service restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wisebook-')); const file = join(dir, 'test.db');
  const store = new Store(file, key); const f = fixture(); f.loseResponse();
  const userId = store.user('alice'); store.bind(userId, 'alice', 'private-token'); const token = store.session(userId);
  const request = { method: 'POST' as const, url: '/api/transactions', payload: input,
    headers: { authorization: 'Bearer ' + token, 'idempotency-key': 'ambiguous-00000001' } };
  const app = await buildApp(config, { store, ledger: f.ledger });
  const first = await app.inject(request); assert.equal(first.statusCode, 409); assert.equal(f.writes(), 1);
  await app.close();
  const reopened = await buildApp(config, { store: new Store(file, key), ledger: f.ledger });
  try {
    const retry = await reopened.inject(request);
    assert.equal(retry.statusCode, 409); assert.equal(retry.json().error.code, 'WRITE_UNCERTAIN');
    assert.equal(f.writes(), 1);
  } finally { await reopened.close(); rmSync(dir, { recursive: true, force: true }); }
});
test('production rejects development authentication and unbound users cannot access a ledger', async () => {
  assert.equal(configSchema.safeParse({ NODE_ENV: 'production', TOKEN_ENCRYPTION_KEY: key, XHS_APP_ID: 'app', XHS_APP_SECRET: 'secret', DEV_LOGIN_SECRET: 's'.repeat(32) }).success, false);
  const store = new Store(':memory:', key); const token = store.session(store.user('new'));
  const app = await buildApp(config, { store, ledger: fixture().ledger });
  try {
    assert.equal((await app.inject({ method: 'POST', url: '/api/auth/dev', payload: { secret: 'x' } })).statusCode, 404);
    const result = await app.inject({ url: '/api/catalog', headers: { authorization: 'Bearer ' + token } });
    assert.equal(result.statusCode, 409); assert.equal(result.json().error.code, 'LEDGER_NOT_BOUND');
  } finally { await app.close(); }
});
