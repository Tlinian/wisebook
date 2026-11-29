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
const store = new Store(env.DATABASE_PATH, env.TOKEN_ENCRYPTION_KEY); let session = '';
try {
  const user = store.db.prepare('SELECT subject FROM users WHERE id=?').get(userId);
  if (!user || !String(user.subject).startsWith('xhs:' + env.XHS_APP_ID + ':')) throw new Error('Select a verified XHS test user');
  session = store.session(userId); const headers = { Authorization: 'Bearer ' + session };
  const getDashboard = async () => {
    const response = await fetch(processes.apiBase + '/api/dashboard', { headers, signal: AbortSignal.timeout(20000) });
    assert.equal(response.status, 200); return await response.json() as { transactions: unknown[] };
  };
  const before = await getDashboard(); const start = Date.now();
  const form = new FormData();
  form.set('image', new Blob([await readFile(path.join(root, '.local/device-test/receipt-sample.png'))], { type: 'image/png' }), 'receipt-sample.png');
  const response = await fetch(processes.apiBase + '/api/drafts/image', { method: 'POST', headers, body: form, signal: AbortSignal.timeout(80000) });
  const result = await response.json() as { draft?: { amountCents: number; type: string }; needsConfirmation?: boolean; error?: { code: string } };
  const after = await getDashboard(); assert.deepEqual(after.transactions, before.transactions);
  const summary = { http: response.status, code: result.error?.code, draft: result.draft,
    needsConfirmation: result.needsConfirmation, unchangedTransactions: true, milliseconds: Date.now() - start };
  await writeFile(path.join(root, '.local/device-test/image-validation-result.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ...summary, draft: result.draft ? { amountCents: result.draft.amountCents, type: result.draft.type } : undefined }));
  assert.equal(response.status, 200, 'Configured image model must support real image input');
  assert.equal(result.draft!.amountCents, 2345); assert.equal(result.draft!.type, 'expense'); assert.equal(result.needsConfirmation, true);
} finally { if (session) store.revoke(session); store.close(); }
