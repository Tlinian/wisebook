import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LedgerOnboarding } from '../src/onboarding.ts';
import { Store } from '../src/store.ts';
import { EzBookkeeping } from '../src/ezbookkeeping.ts';
import { AppError } from '../src/errors.ts';
import { buildApp } from '../src/app.ts';
import { configSchema } from '../src/config.ts';
import { XhsIdentity } from '../src/xhs.ts';

const key = 'a7'.repeat(32);
type Category = { id: string; name: string; type: number; subCategories: Category[] };
type Remote = { username: string; password: string; groups: Record<string, Category[]>;
  accounts: { id: string; name: string; currency: string }[]; normal: string; api: string };
function fixture() {
  const users = new Map<string, Remote>();
  const control = { loseRegistration: false, loseCategory: false, loseAccount: false, unavailable: false,
    gate: undefined as Promise<void> | undefined, registrations: 0, apiTokens: 0 };
  let sequence = 0;
  const ledger = new EzBookkeeping('http://ledger.test', async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const ok = (result: unknown) => Response.json({ success: true, result });
    const denied = () => Response.json({ success: false, errorMessage: 'PRIVATE_PROVIDER_ERROR' }, { status: 400 });
    if (path === '/api/register.json') {
      if (users.has(body.username)) return denied();
      const remote = { username: body.username, password: body.password, groups: {}, accounts: [],
        normal: 'PRIVATE_NORMAL_' + users.size, api: 'PRIVATE_API_' + users.size };
      users.set(body.username, remote); control.registrations++;
      if (control.gate) await control.gate;
      if (control.loseRegistration) { control.loseRegistration = false; throw Error('response lost'); }
      return ok({ token: remote.normal, need2FA: false, needVerifyEmail: false });
    }
    if (path === '/api/authorize.json') {
      const remote = users.get(body.loginName);
      return remote && remote.password === body.password ? ok({ token: remote.normal, need2FA: false }) : denied();
    }
    const token = new Headers(init?.headers).get('authorization')?.slice(7);
    const remote = [...users.values()].find(u => u.normal === token || u.api === token);
    if (!remote) return denied();
    if (path.endsWith('/users/profile/get.json')) return ok({ username: remote.username });
    if (path.endsWith('/transaction/categories/list.json')) return ok(remote.groups);
    if (path.endsWith('/transaction/categories/add.json')) {
      const item = { id: String(++sequence), name: body.name, type: body.type, subCategories: [] };
      if (body.parentId === '0') (remote.groups[String(body.type)] ??= []).push(item);
      else {
        const parent = Object.values(remote.groups).flat().find(c => c.id === body.parentId);
        assert.ok(parent); parent.subCategories.push(item);
      }
      if (control.loseCategory) { control.loseCategory = false; throw Error('category response lost'); }
      return ok(item);
    }
    if (path.endsWith('/accounts/list.json')) {
      if (control.unavailable) return Response.json({ success: false }, { status: 503 });
      return ok(remote.accounts);
    }
    if (path.endsWith('/accounts/add.json')) {
      const account = { id: String(++sequence), name: body.name, currency: body.currency };
      assert.equal(body.balance, '0'); remote.accounts.push(account);
      if (control.loseAccount) { control.loseAccount = false; throw Error('account response lost'); }
      return ok(account);
    }
    if (path.endsWith('/tokens/generate/api.json')) {
      assert.equal(body.password, remote.password); assert.equal(body.expiredInSeconds, 0);
      control.apiTokens++; return ok({ token: remote.api });
    }
    throw Error('Unexpected ledger write: ' + path);
  });
  return { ledger, users, control };
}

test('first login creates isolated zero-balance ledgers once under concurrency, keeps credentials encrypted and sets no invented budget', async () => {
  const store = new Store(':memory:', key), f = fixture(), setup = new LedgerOnboarding(store, f.ledger);
  try {
    const alice = store.user('xhs:app:alice'), bob = store.user('xhs:app:bob');
    await Promise.all([setup.ensure(alice), setup.ensure(alice), setup.ensure(bob)]);
    assert.equal(f.control.registrations, 2); assert.equal(f.control.apiTokens, 2);
    assert.notEqual(store.binding(alice), store.binding(bob));
    assert.equal(store.budget(alice, '2026-11'), null);
    assert.equal(store.db.prepare('SELECT count(*) n FROM operations').get()!.n, 0);
    for (const remote of f.users.values()) {
      assert.equal(remote.accounts.length, 1); assert.equal(remote.accounts[0].name, '零钱');
      assert.equal(Object.values(remote.groups).flatMap(c => c.flatMap(x => x.subCategories)).length, 7);
      const row = store.db.prepare('SELECT * FROM ledger_onboarding WHERE username=?').get(remote.username)!;
      assert.notEqual(row.password, remote.password); assert.equal(row.completed, 1); assert.equal(row.token, null);
    }
    await setup.ensure(alice); assert.equal(f.control.registrations, 2); assert.equal(f.control.apiTokens, 2);
    const legacy = store.user('xhs:app:legacy'); store.bind(legacy, 'old-book', 'old-private-token');
    await setup.ensure(legacy); assert.equal(store.binding(legacy), 'old-private-token'); assert.equal(f.control.registrations, 2);
    await assert.rejects(setup.ensure(store.user('dev:local')), (e: AppError) => e.status === 403);
  } finally { await setup.close(); store.close(); }
});

test('lost registration response recovers via the same saved credentials without creating another ledger', async () => {
  const store = new Store(':memory:', key), f = fixture(); f.control.loseRegistration = true;
  const setup = new LedgerOnboarding(store, f.ledger);
  try {
    const user = store.user('xhs:app:user'); await setup.ensure(user);
    assert.ok(store.binding(user)); assert.equal(f.control.registrations, 1); assert.equal(f.users.size, 1);
  } finally { await setup.close(); store.close(); }
});

test('partial initialization survives database reopen and a lost category response without duplicate accounts or categories', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'wisebook-onboarding-')), file = join(directory, 'test.db');
  let store = new Store(file, key); const f = fixture(); f.control.loseCategory = true;
  let setup = new LedgerOnboarding(store, f.ledger);
  try {
    const user = store.user('xhs:app:user');
    await assert.rejects(setup.ensure(user), (e: AppError) => e.code === 'LEDGER_SETUP_FAILED');
    assert.equal(store.binding(user), null); await setup.close();
    // A dead worker's lease and an expired temporary token must both recover.
    store.db.prepare('UPDATE ledger_onboarding SET lease_owner=?,lease_until=? WHERE user_id=?').run('dead-worker', Date.now()-1, user);
    [...f.users.values()][0].normal = 'PRIVATE_RENEWED_NORMAL';
    store.close();
    store = new Store(file, key); setup = new LedgerOnboarding(store, f.ledger); await setup.ensure(user);
    const remote = [...f.users.values()][0];
    assert.equal(f.control.registrations, 1); assert.equal(remote.accounts.length, 1);
    assert.equal(remote.groups['2'].filter(c => c.name === '餐饮').length, 1);
    assert.equal(remote.groups['2'][0].subCategories.filter(c => c.name === '正餐').length, 1);
    assert.ok(store.binding(user));
  } finally { await setup.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('an account creation whose response is lost is discovered on retry instead of creating a second account', async () => {
  const store = new Store(':memory:', key), f = fixture(); f.control.loseAccount = true;
  const setup = new LedgerOnboarding(store, f.ledger), user = store.user('xhs:app:user');
  try {
    await assert.rejects(setup.ensure(user), (e: AppError) => e.code === 'LEDGER_SETUP_FAILED');
    assert.equal(store.binding(user), null); await setup.ensure(user);
    assert.equal([...f.users.values()][0].accounts.length, 1); assert.equal(f.control.registrations, 1);
    assert.ok(store.binding(user));
  } finally { await setup.close(); store.close(); }
});

test('a durable lease prevents another initializer writing the same ledger while one request is in flight', async () => {
  const store = new Store(':memory:', key), f = fixture(); let release!: () => void;
  f.control.gate = new Promise<void>(resolve => { release = resolve; });
  const first = new LedgerOnboarding(store, f.ledger), second = new LedgerOnboarding(store, f.ledger);
  const user = store.user('xhs:app:user'), pending = first.ensure(user);
  try {
    await assert.rejects(second.ensure(user), (e: AppError) => e.code === 'LEDGER_SETUP_BUSY');
    release(); await pending; await second.ensure(user); assert.equal(f.control.registrations, 1);
  } finally { release(); await first.close(); await second.close(); store.close(); }
});

test('official login prepares a ledger before issuing a session; failure can retry and old unbound sessions recover through me', async () => {
  const store = new Store(':memory:', key), f = fixture(); f.control.unavailable = true;
  const config = configSchema.parse({ NODE_ENV: 'test', TOKEN_ENCRYPTION_KEY: key, XHS_APP_ID: 'app', XHS_APP_SECRET: 'secret' });
  const identity = new XhsIdentity('app', 'secret', async input => {
    const url = new URL(String(input));
    return url.pathname.endsWith('/token') ? Response.json({ success: true, code: 0, data: { access_token: 'PRIVATE_APP_TOKEN', expire_in: 7200 } })
      : Response.json({ success: true, code: 0, data: { openid: 'PRIVATE_USER' } });
  });
  const app = await buildApp(config, { store, ledger: f.ledger, identity });
  try {
    const failed = await app.inject({ method: 'POST', url: '/api/auth/xhs', payload: { code: 'first-code' } });
    assert.equal(failed.statusCode, 503); assert.equal(failed.json().error.code, 'LEDGER_SETUP_FAILED');
    assert.equal(store.db.prepare('SELECT count(*) n FROM sessions').get()!.n, 0); assert.ok(!failed.body.includes('PRIVATE_'));
    f.control.unavailable = false;
    const login = await app.inject({ method: 'POST', url: '/api/auth/xhs', payload: { code: 'new-code' } });
    assert.equal(login.statusCode, 200); assert.equal(login.json().ledgerReady, true); assert.ok(!login.body.includes('PRIVATE_'));
    assert.equal(f.control.registrations, 1);
    const restoredUser = store.user('xhs:app:old-unbound'), restoredSession = store.session(restoredUser);
    const me = await app.inject({ url: '/api/me', headers: { authorization: 'Bearer ' + restoredSession } });
    assert.equal(me.statusCode, 200); assert.equal(me.json().ledgerReady, true); assert.ok(store.binding(restoredUser));
    assert.equal(f.control.registrations, 2);
  } finally { await app.close(); }
});
