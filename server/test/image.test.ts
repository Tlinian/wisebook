import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { receiptImage, MAX_IMAGE_BYTES } from '../src/image.ts';
import { buildApp } from '../src/app.ts';
import { Store } from '../src/store.ts';
import { EzBookkeeping } from '../src/ezbookkeeping.ts';
import { configSchema } from '../src/config.ts';

const boundary = 'wisebook-image-boundary';
const upload = (bytes: Buffer, field = 'image', filename = 'receipt.png') => Buffer.concat([
  Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`),
  bytes, Buffer.from(`\r\n--${boundary}--\r\n`)
]);
test('receipt upload validates decoded content and dimensions, strips metadata and does not trust filename or MIME', async () => {
  const png = await sharp({ create: { width: 2400, height: 1000, channels: 3, background: '#fff' } }).png().withMetadata().toBuffer();
  const clean = await receiptImage(png); const metadata = await sharp(clean).metadata();
  assert.equal(metadata.format, 'jpeg'); assert.equal(metadata.width, 2000);
  assert.equal(metadata.exif, undefined); assert.equal(metadata.icc, undefined);
  for (const bad of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>'), Buffer.from('not an image')]) {
    await assert.rejects(receiptImage(bad), (e: { code: string }) => e.code === 'INVALID_IMAGE');
  }
  await assert.rejects(receiptImage(Buffer.alloc(MAX_IMAGE_BYTES + 1)), (e: { status: number }) => e.status === 413);
});

test('image draft HTTP authenticates first, forwards only user image/token, rejects invalid uploads, never writes a transaction', async () => {
  const key = '43'.repeat(32); const store = new Store(':memory:', key); const alice = store.user('alice');
  store.bind(alice, 'ez-alice', 'private-alice'); const session = store.session(alice);
  let calls = 0; let fail = false;
  const ledger = new EzBookkeeping('http://ledger.test', async (input, init) => {
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer private-alice');
    const url = String(input);
    if (url.endsWith('recognize_receipt_image.json')) {
      calls++; assert.ok(init!.body instanceof FormData);
      const image = (init!.body as FormData).get('image') as File;
      assert.equal(image.type, 'image/jpeg'); assert.equal(image.name, 'receipt.jpg');
      assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).format, 'jpeg');
      assert.equal(new Headers(init?.headers).get('Content-Type'), null);
      if (fail) throw new Error('PRIVATE_PROVIDER_KEY');
      return Response.json({ success: true, result: { type: 3, sourceAmount: 2345, comment: '测试午饭' } });
    }
    if (url.endsWith('accounts/list.json')) return Response.json({ success: true, result: [{ id: '1', name: '零钱', currency: 'CNY' }] });
    if (url.endsWith('transaction/categories/list.json')) return Response.json({ success: true, result: { '2': [{ id: '2', name: '正餐', type: 2 }] } });
    throw new Error('Draft must never call a write endpoint');
  });
  const app = await buildApp(configSchema.parse({ NODE_ENV: 'test', DATABASE_PATH: ':memory:', TOKEN_ENCRYPTION_KEY: key }), { store, ledger });
  const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#fff' } }).png().toBuffer();
  const headers = { authorization: 'Bearer ' + session, 'content-type': 'multipart/form-data; boundary=' + boundary };
  const request = { method: 'POST' as const, url: '/api/drafts/image', headers, payload: upload(png) };
  try {
    assert.equal((await app.inject({ ...request, headers: { 'content-type': headers['content-type'] } })).statusCode, 401);
    assert.equal(calls, 0);
    const result = await app.inject(request); assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().draft.amountCents, 2345); assert.equal(result.json().needsConfirmation, true);
    assert.equal(result.json().draft.accountId, ''); assert.equal(result.json().draft.categoryId, '');
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM operations').get()!.n, 0);
    assert.equal((await app.inject({ ...request, payload: upload(Buffer.from('bad')) })).statusCode, 400);
    assert.equal((await app.inject({ ...request, payload: upload(png, 'unexpected') })).statusCode, 400);
    assert.equal((await app.inject({ ...request, remoteAddress: '127.0.0.3', payload: upload(png, 'file') })).statusCode, 200);
    const huge = await app.inject({ ...request, payload: upload(Buffer.alloc(MAX_IMAGE_BYTES + 1)) });
    assert.equal(huge.statusCode, 413, huge.body);
    // Five-per-minute rate limit includes rejected inputs; use a fresh peer for upstream failure coverage.
    fail = true;
    const failed = await app.inject({ ...request, remoteAddress: '127.0.0.2' });
    assert.equal(failed.statusCode, 502); assert.ok(!failed.body.includes('PRIVATE_PROVIDER_KEY'));
  } finally { await app.close(); }
});
