// Local test-only admin helper. Never called by a public HTTP route.
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { parseEnv } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { configSchema } from '../server/src/config.ts';
import { Store } from '../server/src/store.ts';
import { EzBookkeeping } from '../server/src/ezbookkeeping.ts';
import { chinaDate } from '../server/src/domain.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const userId = z.uuid().parse(process.argv[2]);
const config = configSchema.parse(parseEnv(await readFile(path.join(root, '.local/device-test/server.env'), 'utf8')));
if (config.NODE_ENV === 'production' || config.EZBOOKKEEPING_URL !== 'http://127.0.0.1:18080' ||
    path.resolve(config.DATABASE_PATH) !== path.join(root, '.local/device-test/wisebook.db')) {
  throw new Error('This helper is restricted to the isolated local device-test environment.');
}
const store = new Store(config.DATABASE_PATH, config.TOKEN_ENCRYPTION_KEY);
try {
  const user = store.db.prepare('SELECT subject FROM users WHERE id=?').get(userId);
  if (!user || !String(user.subject).startsWith('xhs:' + config.XHS_APP_ID + ':')) throw new Error('Select a verified user of the configured XHS application.');
  if (store.binding(userId)) throw new Error('This user already has a ledger; no changes made.');
  const username = 'xhsdevice' + randomBytes(6).toString('hex');
  const response = await fetch(config.EZBOOKKEEPING_URL + '/api/register.json', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: randomBytes(24).toString('hex'), nickname: '智账登录测试账本',
      email: username + '@example.com', language: 'zh-Hans', defaultCurrency: 'CNY', categories: [] }),
    signal: AbortSignal.timeout(15000), redirect: 'error'
  });
  const registration = z.object({ success: z.literal(true), result: z.object({ token: z.string().min(1) }) }).safeParse(await response.json());
  if (!response.ok || !registration.success) throw new Error('Local test ledger registration failed.');
  const token = registration.data.result.token;
  const ledger = new EzBookkeeping(config.EZBOOKKEEPING_URL);
  for (const [name, childName, type] of [['餐饮', '正餐', 2], ['交通', '地铁公交', 2], ['购物', '日用消费', 2], ['收入', '工资收入', 1]] as const) {
    const parent = await ledger.call<{ id: string }>(token, 'transaction/categories/add.json', { name, type, parentId: '0', icon: '1', color: '339966' });
    await ledger.call(token, 'transaction/categories/add.json', { name: childName, type, parentId: parent.id, icon: '1', color: '339966' });
  }
  await ledger.call(token, 'accounts/add.json', { name: '测试零钱', type: 1, category: 1, icon: '1',
    color: '339966', currency: 'CNY', balance: '0', balanceTime: Math.floor(Date.now() / 1000) });
  const profile = await ledger.profile(token);
  const catalog = await ledger.catalog(token);
  if (profile.username !== username || !catalog.accounts.length || !catalog.categories.length) throw new Error('New local ledger validation failed.');
  store.bind(userId, username, token);
  store.setBudget(userId, chinaDate().slice(0, 7), 10000);
  console.log('Independent local test ledger bound to verified XHS user ' + userId + '; initial test budget CNY 100.00. No credentials printed.');
} finally { store.close(); }
