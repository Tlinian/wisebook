import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Store } from '../server/src/store.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const userId = z.uuid().parse(process.argv[2]);
const env = parseEnv(await readFile(path.join(root, '.local/device-test/server.env'), 'utf8'));
const processes = JSON.parse(await readFile(path.join(root, '.local/device-test/processes.json'), 'utf8'));
if (path.resolve(env.DATABASE_PATH) !== path.join(root, '.local/device-test/wisebook.db')) throw new Error('Restricted to local device-test DB');
const store = new Store(env.DATABASE_PATH, env.TOKEN_ENCRYPTION_KEY);
let token = '';
try {
  const user = store.db.prepare('SELECT subject FROM users WHERE id=?').get(userId);
  if (!user || !String(user.subject).startsWith('xhs:' + env.XHS_APP_ID + ':')) throw new Error('Select an existing verified XHS test user');
  token = store.session(userId);
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const getDashboard = async () => {
    const response = await fetch(processes.apiBase + '/api/dashboard', { headers, signal: AbortSignal.timeout(20000) });
    assert.equal(response.status, 200); return await response.json() as { transactions: unknown[] };
  };
  const before = await getDashboard();
  const begin = Date.now();
  const response = await fetch(processes.apiBase + '/api/drafts/text', { method: 'POST', headers,
    body: JSON.stringify({ text: '今天午饭花了32.01元，用测试零钱支付，分类正餐' }), signal: AbortSignal.timeout(80000) });
  assert.equal(response.status, 200, 'AI draft endpoint must return HTTP 200');
  const result = await response.json() as { draft: { type: string; amountCents: number; accountId: string; categoryId: string }; needsConfirmation: boolean; warnings: string[] };
  assert.equal(result.draft.type, 'expense'); assert.equal(result.draft.amountCents, 3201);
  assert.ok(result.draft.accountId); assert.ok(result.draft.categoryId); assert.equal(result.needsConfirmation, true);
  const after = await getDashboard();
  assert.deepEqual(after.transactions, before.transactions, 'Recognition must not change the ledger');
  const summary = { passed: true, syntheticInput: true, amountCents: result.draft.amountCents,
    type: result.draft.type, needsConfirmation: true, unchangedTransactions: true, milliseconds: Date.now() - begin };
  await writeFile(path.join(root, '.local/device-test/ai-validation-result.json'), JSON.stringify(summary));
  console.log(JSON.stringify(summary));
} finally { if (token) store.revoke(token); store.close(); }
