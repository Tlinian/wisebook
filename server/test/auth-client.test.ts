import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

type Reply = { statusCode: number; data?: unknown };
type Request = { url: string; method: string; data?: unknown; header: Record<string, string> };
type Auth = { request: (...args: unknown[]) => Promise<unknown>; login: () => Promise<unknown>;
  logout: () => Promise<void>; hasSession: () => boolean; uploadImage: (filePath: string) => Promise<unknown>; uploadImport: (filePath:string,kind:string,filename:string)=>Promise<unknown> };
const config = { apiBase: 'https://wisebook.test', appId: 'test-app' };
const fresh = (userId = 'alice', token = 'session-new') => ({ userId, token, expiresAt: Date.now() + 3600000 });
function client(cache: Map<string, unknown>, handler: (req: Request) => Promise<Reply> | Reply,
  platformLogin = () => ({ code: 'one-time-code' }), customConfig = config) {
  let result: Auth | undefined;
  const source = readFileSync(new URL('../../apps/xhs-widget/lib/api.js', import.meta.url), 'utf8');
  vm.runInNewContext(source.replace(/^import config from .*;\r?\n/, '')
    .replace(/export \{[^}]+\};/, 'capture({request, login, logout, hasSession, uploadImage, uploadImport});'), {
    URL, config: customConfig, capture: (api: Auth) => { result = api; },
    xhs: {
      getStorageSync: (key: string) => cache.get(key),
      setStorageSync: (key: string, value: unknown) => cache.set(key, JSON.parse(JSON.stringify(value))),
      removeStorageSync: (key: string) => cache.delete(key),
      login: ({ success, fail }: { success: (r: unknown) => void; fail: () => void }) => {
        try { success(platformLogin()); } catch { fail(); }
      },
      uploadFile: (req: Request & { success: (r: Reply) => void; fail: () => void }) => {
        Promise.resolve().then(() => handler(req)).then(req.success, req.fail);
      },
      request: (req: Request & { success: (r: Reply) => void; fail: () => void }) => {
        Promise.resolve().then(() => handler(req)).then(req.success, req.fail);
      }
    }
  });
  return result!;
}
const storageKey = 'wisebook.session.v1.test-app.https://wisebook.test';

test('official widget login coalesces requests, persists only its session, and restores per app and API', async () => {
  const cache = new Map<string, unknown>(); let codes = 0; let exchanges = 0;
  const handler = (req: Request) => {
    if (req.url.endsWith('/api/auth/xhs')) {
      exchanges++; assert.equal(JSON.stringify(req.data), JSON.stringify({ code: 'one-time-code' }));
      assert.equal(req.header.Authorization, undefined);
      return { statusCode: 200, data: { ...fresh(), session_key: 'NEVER_SAVE', access_token: 'NEVER_SAVE' } };
    }
    assert.equal(req.header.Authorization, 'Bearer session-new');
    return { statusCode: 200, data: { userId: 'alice' } };
  };
  const api = client(cache, handler, () => { codes++; return { code: 'one-time-code' }; });
  assert.equal(api.hasSession(), false);
  await Promise.all([api.request('/api/me'), api.request('/api/catalog')]);
  assert.equal(codes, 1); assert.equal(exchanges, 1);
  assert.deepEqual(Object.keys(cache.get(storageKey) as object).sort(), ['expiresAt', 'token', 'userId']);
  assert.ok(!JSON.stringify([...cache.values()]).includes('NEVER_SAVE'));
  const reopened = client(cache, handler, () => { throw new Error('must restore'); });
  assert.equal(reopened.hasSession(), true); await reopened.request('/api/me');
  assert.equal(client(cache, handler, undefined, { ...config, appId: 'other-app' }).hasSession(), false);
  assert.equal(client(cache, handler, undefined, { ...config, apiBase: 'https://other.test' }).hasSession(), false);
});

test('expired server sessions renew once across concurrent calls and preserve the write key', async () => {
  const cache = new Map<string, unknown>([[storageKey, fresh('alice', 'old')]]);
  let codes = 0; const writeKeys: string[] = [];
  const api = client(cache, req => {
    if (req.url.endsWith('/api/auth/xhs')) return { statusCode: 200, data: fresh() };
    if (req.url.endsWith('/api/transactions')) writeKeys.push(req.header['Idempotency-Key']);
    return req.header.Authorization === 'Bearer old' ? { statusCode: 401 } : { statusCode: 200, data: {} };
  }, () => { codes++; return { code: 'new-code' }; });
  await Promise.all([api.request('/api/transactions', 'POST', { amountCents: 3201 }, 'same-record-key-001'), api.request('/api/catalog')]);
  assert.equal(codes, 1);
  assert.deepEqual(writeKeys, ['same-record-key-001', 'same-record-key-001']);
  const denied = client(new Map(), req => req.url.endsWith('/api/auth/xhs')
    ? { statusCode: 200, data: fresh() } : { statusCode: 401 });
  await assert.rejects(denied.request('/api/me'), (e: { status?: number }) => e.status === 401);
  assert.equal(denied.hasSession(), false);
});

test('an account change during renewal never retries an old transaction under the new user', async () => {
  const cache = new Map<string, unknown>([[storageKey, fresh('alice', 'old')]]); let writes = 0;
  const api = client(cache, req => {
    if (req.url.endsWith('/api/auth/xhs')) return { statusCode: 200, data: fresh('bob') };
    writes++; return { statusCode: 401 };
  });
  await assert.rejects(api.request('/api/transactions', 'POST', { amountCents: 3201 }, 'alice-record-key-001'),
    (e: { code?: string }) => e.code === 'ACCOUNT_CHANGED');
  assert.equal(writes, 1);
  assert.equal((cache.get(storageKey) as { userId: string }).userId, 'bob');
});

test('logout revokes the server session and preserves scoped drafts; offline logout is not reported as revoked', async () => {
  const cache = new Map<string, unknown>([[storageKey, fresh()], ['wisebook.pending.v1.alice', { key: 'pending' }]]);
  let offline = true; let revocations = 0;
  const api = client(cache, req => {
    assert.ok(req.url.endsWith('/api/auth/logout'));
    if (offline) throw new Error('network down');
    revocations++; return { statusCode: 200, data: { success: true } };
  });
  await assert.rejects(api.logout()); assert.equal(api.hasSession(), true);
  offline = false; await api.logout();
  assert.equal(revocations, 1); assert.equal(api.hasSession(), false);
  assert.ok(cache.has('wisebook.pending.v1.alice')); assert.ok(!cache.has(storageKey));
});

test('failed platform login stores no session and can be retried explicitly', async () => {
  const cache = new Map<string, unknown>(); let canceled = true; let calls = 0;
  const api = client(cache, () => { calls++; return { statusCode: 200, data: fresh() }; },
    () => { if (canceled) throw new Error('cancel'); return { code: 'valid-code' }; });
  await assert.rejects(api.login()); assert.equal(calls, 0); assert.equal(api.hasSession(), false);
  canceled = false; await api.login(); assert.equal(api.hasSession(), true);
});

test('native image upload parses string JSON without overriding multipart headers and never retries for another account', async () => {
  const cache = new Map<string, unknown>([[storageKey, fresh()]]);
  const api = client(cache, req => {
    assert.equal(req.url, config.apiBase + '/api/drafts/image');
    assert.equal(req.header['Content-Type'], undefined);
    assert.equal(req.header.Authorization, 'Bearer session-new');
    return { statusCode: 200, data: JSON.stringify({ needsConfirmation: true, draft: { amountCents: 2345 } }) };
  });
  assert.equal((await api.uploadImage('xhsfile://tmp/a.png') as { needsConfirmation: boolean }).needsConfirmation, true);
  let uploads = 0;
  const changed = client(new Map([[storageKey, fresh('alice', 'old')]]), req => {
    if (req.url.endsWith('/api/auth/xhs')) return { statusCode: 200, data: fresh('bob') };
    uploads++; return { statusCode: 401, data: '{}' };
  });
  await assert.rejects(changed.uploadImage('xhsfile://tmp/a.png'), /账户已变化/); assert.equal(uploads, 1);
});

test('native bill upload preserves encoded source and filename with auth and multipart boundary generated by client',async()=>{
  const api=client(new Map([[storageKey,fresh()]]),req=>{
    const url=new URL(req.url);assert.equal(url.pathname,'/api/imports/parse');assert.equal(url.searchParams.get('kind'),'wechat');
    assert.equal(url.searchParams.get('filename'),'微信 11月.csv');assert.equal(req.header['Content-Type'],undefined);
    return {statusCode:200,data:JSON.stringify({id:'batch',rows:[]})};
  });
  assert.equal((await api.uploadImport('xhsfile://tmp/bill.csv','wechat','微信 11月.csv') as {id:string}).id,'batch');
});
