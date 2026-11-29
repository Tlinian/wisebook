import test from 'node:test';
import assert from 'node:assert/strict';
import { XhsIdentity } from '../src/xhs.ts';
import type { Fetcher } from '../src/ezbookkeeping.ts';

test('XHS uses official token/session field names and coalesces access-token refresh', async () => {
  let tokenCalls = 0;
  const fetcher: Fetcher = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/rmp/token') {
      tokenCalls++; assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init?.body)), { appid: 'app-id', secret: 'app-secret' });
      return Response.json({ success: true, code: 0, data: { access_token: 'access-token', expire_in: 7200 } });
    }
    assert.equal(url.pathname, '/api/rmp/session');
    assert.equal(url.searchParams.get('app_id'), 'app-id');
    assert.equal(url.searchParams.get('access_token'), 'access-token');
    assert.ok(url.searchParams.get('code'));
    return Response.json({ success: true, code: 0, data: { openid: 'user-openid', session_key: 'NEVER_RETURN' } });
  };
  const identity = new XhsIdentity('app-id', 'app-secret', fetcher);
  const results = await Promise.all([identity.exchange('code-one'), identity.exchange('code-two')]);
  assert.deepEqual(results, ['xhs:app-id:user-openid', 'xhs:app-id:user-openid']);
  assert.equal(tokenCalls, 1);
  assert.ok(!results.join().includes('NEVER_RETURN'));
});
test('failed code exchange never accepts client-supplied identity or leaks upstream errors', async () => {
  const identity = new XhsIdentity('app', 'secret', async () => { throw new Error('private secret'); });
  await assert.rejects(identity.exchange('expired-code'), error => error instanceof Error && !error.message.includes('private'));
});

test('a rejected session invalidates the cached app token for a new login code without replaying the old code', async () => {
  let tokens = 0; const codes: string[] = [];
  const identity = new XhsIdentity('app', 'secret', async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/token')) {
      tokens++; return Response.json({ success: true, code: 0, data: { access_token: 'token-' + tokens, expire_in: 7200 } });
    }
    codes.push(url.searchParams.get('code')!);
    return codes.length === 1 ? Response.json({ success: false, code: 1 })
      : Response.json({ success: true, code: 0, data: { openid: 'user' } });
  });
  await assert.rejects(identity.exchange('used-code'));
  assert.equal(await identity.exchange('fresh-code'), 'xhs:app:user');
  assert.equal(tokens, 2); assert.deepEqual(codes, ['used-code', 'fresh-code']);
});
