import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, cp, open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { Store } from '../server/src/store.ts';
import { EzBookkeeping } from '../server/src/ezbookkeeping.ts';
import { chinaDate } from '../server/src/domain.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const [apiBase, appId] = process.argv.slice(2);
if (!apiBase || !appId) throw new Error('Usage: node scripts/device-test.ts http://<computer-LAN-IP>:3000 <test-AppID>');
const targetUrl = new URL(apiBase);
if (targetUrl.protocol !== 'http:' || !/^192\.168\./.test(targetUrl.hostname) || targetUrl.port !== '3000') {
  throw new Error('Device test currently requires a private 192.168.x.x address on port 3000');
}
if (!/^[a-f0-9]{24}$/.test(appId)) throw new Error('Invalid AppID');
const dir = path.join(root, '.local/device-test');
const widget = path.join(root, '.local/device-widget');
await mkdir(dir, { recursive: true }); await mkdir(widget, { recursive: true });
const settingsFile = path.join(dir, 'settings.json');
let settings: { encryptionKey: string; devSecret: string; ezSecret: string; initialized?: boolean };
try { settings = JSON.parse(await readFile(settingsFile, 'utf8')); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  settings = { encryptionKey: randomBytes(32).toString('hex'), devSecret: randomBytes(32).toString('hex'), ezSecret: randomBytes(32).toString('hex') };
  await writeFile(settingsFile, JSON.stringify(settings), { mode: 0o600 });
}
async function start(executable: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, name: string) {
  const out = await open(path.join(dir, name + '.stdout.log'), 'a');
  const err = await open(path.join(dir, name + '.stderr.log'), 'a');
  const child = spawn(executable, args, { cwd, env, windowsHide: true, detached: true, stdio: ['ignore', out.fd, err.fd] });
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref(); await out.close(); await err.close();
  return child.pid!;
}
async function waitFor(url: string) {
  for (let i = 0; i < 30; i++) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Service did not become ready; inspect local device-test logs');
}
const ezRoot = path.join(root, '.local/ezbookkeeping-v2.2.0');
const ezPort = 18080;
const ezUrl = `http://127.0.0.1:${ezPort}`;
let savedLedgerEnv: Record<string, string> = {};
try { savedLedgerEnv = parseEnv(await readFile(path.join(dir, 'ezbookkeeping.env'), 'utf8')); }
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
const ezPid = await start(path.join(ezRoot, 'ezbookkeeping.exe'), ['server', 'run'], ezRoot, {
  ...process.env, EBK_SERVER_HTTP_ADDR: '127.0.0.1', EBK_SERVER_HTTP_PORT: String(ezPort),
  EBK_SECURITY_SECRET_KEY: settings.ezSecret, EBK_DATABASE_DB_PATH: path.join(dir, 'ezbookkeeping.db'),
  EBK_USER_ENABLE_REGISTER: 'true', EBK_SECURITY_ENABLE_API_TOKEN: 'true', EBK_LOG_MODE: 'console',
  ...savedLedgerEnv,
}, 'ezbookkeeping');
await waitFor(ezUrl);
const ledger = new EzBookkeeping(ezUrl);
const db = new Store(path.join(dir, 'wisebook.db'), settings.encryptionKey);
const userId = db.user('dev:local');
try {
  if (!settings.initialized) {
    const username = 'device' + randomBytes(6).toString('hex');
    const result = await fetch(ezUrl + '/api/register.json', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password: randomBytes(24).toString('hex'), nickname: '智账真机测试',
        email: username + '@example.com', language: 'zh-Hans', defaultCurrency: 'CNY', categories: [] }) });
    const registered = await result.json() as { success: boolean; result: { token: string } };
    if (!registered.success) throw new Error('Disposable ledger registration failed');
    const token = registered.result.token;
    for (const [name, childName, type] of [['餐饮', '正餐', 2], ['交通', '地铁公交', 2], ['购物', '日用消费', 2], ['收入', '工资收入', 1]] as const) {
      const parent = await ledger.call<{ id: string }>(token, 'transaction/categories/add.json',
        { name, type, parentId: '0', icon: '1', color: '339966' });
      await ledger.call(token, 'transaction/categories/add.json', { name: childName, type, parentId: parent.id, icon: '1', color: '339966' });
    }
    await ledger.call(token, 'accounts/add.json', { name: '测试零钱', type: 1, category: 1, icon: '1',
      color: '339966', currency: 'CNY', balance: '0', balanceTime: Math.floor(Date.now() / 1000) });
    db.bind(userId, username, token); db.setBudget(userId, chinaDate().slice(0, 7), 10000);
    settings.initialized = true; await writeFile(settingsFile, JSON.stringify(settings), { mode: 0o600 });
  }
  const devSession = db.session(userId);
  const source = path.join(root, 'apps/xhs-widget');
  for (const name of ['app.js', 'app.json', 'app.css', 'pages', 'lib']) {
    await cp(path.join(source, name), path.join(widget, name), { recursive: true });
  }
  await writeFile(path.join(widget, 'config.local.js'), 'export default ' + JSON.stringify({ apiBase: targetUrl.origin, devSession }) + ';\n');
  await writeFile(path.join(widget, 'project.config.json'), JSON.stringify({ compileType: 'miniwidget',
    libVersion: '3.152.1', appid: appId, projectName: 'wisebook-device-test',
    setting: { minified: true, urlCheck: true, useNewDevtools: false, useNewCompiler: true },
    packOptions: { ignore: [], include: [] }, condition: {}, editorSetting: { tabIndent: 'auto', tabSize: 2 }
  }, null, 2));
} finally { db.close(); }
const envFile = path.join(dir, 'server.env');
await writeFile(envFile, [ 'NODE_ENV=development', 'HOST=0.0.0.0', 'PORT=3000',
  `DATABASE_PATH=${path.join(dir, 'wisebook.db').replaceAll('\\', '/')}`, `TOKEN_ENCRYPTION_KEY=${settings.encryptionKey}`,
  `DEV_LOGIN_SECRET=${settings.devSecret}`, `EZBOOKKEEPING_URL=${ezUrl}`, '' ].join('\n'), { mode: 0o600 });
const serverPid = await start(process.execPath, [`--env-file=${envFile}`, 'server/src/index.ts'], root, process.env, 'wisebook');
await waitFor('http://127.0.0.1:3000/health');
await writeFile(path.join(dir, 'processes.json'), JSON.stringify({ ezPid, serverPid, apiBase: targetUrl.origin, widget }));
console.log('Device test prepared. Widget directory: ' + widget);
console.log('Local API: ' + targetUrl.origin + '; test budget: CNY 100.00; isolated disposable ledger.');
console.log('Test processes: ezBookkeeping=' + ezPid + ', Wisebook=' + serverPid);
