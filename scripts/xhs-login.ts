import { readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { XhsIdentity } from '../server/src/xhs.ts';
import { configSchema } from '../server/src/config.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const [command, target = 'server/.env'] = process.argv.slice(2);
if (!['check', 'configure'].includes(command)) throw new Error('Usage: node scripts/xhs-login.ts check|configure [server-env-file]');
const credentials = parseEnv(await readFile(path.join(root, '.local/xhs-login.env'), 'utf8'));
const appId = credentials.XHS_APP_ID?.trim();
const secret = credentials.XHS_APP_SECRET?.trim();
if (!appId || !/^[a-f0-9]{24}$/.test(appId) || !secret || /\s/.test(secret)) {
  throw new Error('Fill in the matching XHS_APP_ID and XHS_APP_SECRET in .local/xhs-login.env first; never put the secret in chat or widget sources.');
}
// Verify only the app credential; a successful check is not proof of a user login.
try { await new XhsIdentity(appId, secret).accessToken(); }
catch { throw new Error('XHS application credential check failed. Check the matching AppID/AppSecret and server outbound connectivity. No server configuration was changed.'); }
console.log('XHS application credential verified for AppID ' + appId + '. No token or secret is printed.');
if (command === 'configure') {
  const filename = path.resolve(root, target);
  const source = await readFile(filename, 'utf8');
  configSchema.parse({ ...parseEnv(source), XHS_APP_ID: appId, XHS_APP_SECRET: secret, DEV_LOGIN_SECRET: '' });
  const preserved = source.split(/\r?\n/).filter(line => !/^\s*(?:export\s+)?(?:XHS_APP_ID|XHS_APP_SECRET|DEV_LOGIN_SECRET)\s*=/.test(line));
  await writeFile(filename, preserved.join('\n').trimEnd() + '\nXHS_APP_ID=' + appId +
    '\nXHS_APP_SECRET=' + JSON.stringify(secret) + '\nDEV_LOGIN_SECRET=\n', { mode: 0o600 });
  console.log('Configured ' + filename + '. Restart that service to activate. Development login will be disabled.');
}
