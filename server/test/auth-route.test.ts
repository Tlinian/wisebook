import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.ts';
import { configSchema } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { XhsIdentity } from '../src/xhs.ts';

test('official code exchange establishes an isolated expiring session; failed codes and old dev sessions cannot authenticate', async () => {
  const key = '34'.repeat(32);
  const config = configSchema.parse({ NODE_ENV: 'production', DATABASE_PATH: ':memory:',
    TOKEN_ENCRYPTION_KEY: key, XHS_APP_ID: 'official-app', XHS_APP_SECRET: 'private-app-secret' });
  const store = new Store(':memory:', key);
  const oldDevToken = store.session(store.user('dev:local'));
  const used = new Set<string>();
  const identity = new XhsIdentity(config.XHS_APP_ID, config.XHS_APP_SECRET, async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/token')) return Response.json({ success: true, code: 0,
      data: { access_token: 'PRIVATE_APP_TOKEN', expire_in: 7200 } });
    const code = url.searchParams.get('code')!;
    if (used.has(code) || code === 'bad-code') return Response.json({ success: false, code: 123, msg: 'PRIVATE_UPSTREAM_ERROR' });
    used.add(code);
    return Response.json({ success: true, code: 0, data: {
      openid: code.startsWith('alice') ? 'PRIVATE_ALICE_OPENID' : 'PRIVATE_BOB_OPENID', session_key: 'PRIVATE_SESSION_KEY'
    } });
  });
  const onboarding = { async ensure(userId: string) { store.bind(userId, userId, 'PRIVATE_LEDGER_TOKEN'); } };
  const app = await buildApp(config, { store, identity, onboarding });
  try {
    const forged = await app.inject({ method: 'POST', url: '/api/auth/xhs', payload: { code: 'alice-1', openid: 'forged' } });
    assert.equal(forged.statusCode, 400); assert.equal(used.size, 0);
    const first = await app.inject({ method: 'POST', url: '/api/auth/xhs', payload: { code: 'alice-1' } });
    assert.equal(first.statusCode, 200);
    const alice = first.json();
    assert.equal(alice.authMethod, 'xhs'); assert.equal(alice.ledgerReady, true);
    assert.ok(alice.expiresAt > Date.now());
    assert.equal(first.headers['cache-control'], 'no-store'); assert.ok(!first.body.includes('PRIVATE_'));
    const again = (await app.inject({ method: 'POST', url: '/api/auth/xhs', payload: { code: 'alice-2' } })).json();
    assert.equal(again.userId, alice.userId); assert.notEqual(again.token, alice.token);
    const bob = (await app.inject({ method: 'POST', url: '/api/auth/xhs', payload: { code: 'bob-1' } })).json();
    assert.notEqual(bob.userId, alice.userId);
    const me = await app.inject({ url: '/api/me', headers: { authorization: 'Bearer ' + alice.token } });
    assert.deepEqual(me.json(), { userId: alice.userId, authMethod: 'xhs', ledgerReady: true });
    assert.equal((await app.inject({ method:'PUT',url:'/api/budget',headers:{authorization:'Bearer '+alice.token},payload:{month:'2026-11',amountCents:10000} })).statusCode,200);
    for (const code of ['bad-code', 'alice-1']) {
      const denied = await app.inject({ method: 'POST', url: '/api/auth/xhs', payload: { code } });
      assert.equal(denied.statusCode, 401); assert.ok(!denied.body.includes('PRIVATE_'));
    }
    assert.equal((await app.inject({ url: '/api/me', headers: { authorization: 'Bearer ' + oldDevToken } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/auth/dev', payload: { secret: 'anything' } })).statusCode, 404);
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: 'Bearer ' + alice.token } });
    assert.equal((await app.inject({ url: '/api/me', headers: { authorization: 'Bearer ' + alice.token } })).statusCode, 401);
    assert.equal((await app.inject({ url: '/api/me', headers: { authorization: 'Bearer ' + bob.token } })).statusCode, 200);
    store.db.prepare('UPDATE sessions SET expires=0 WHERE hash=?').run(store.hash(bob.token));
    assert.equal((await app.inject({ url: '/api/me', headers: { authorization: 'Bearer ' + bob.token } })).statusCode, 401);
  } finally { await app.close(); }
});
