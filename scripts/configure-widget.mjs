import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseEnv } from 'node:util';
const root = fileURLToPath(new URL('../', import.meta.url));
const mode = process.argv[2];
const source = path.join(root, 'apps/xhs-widget');
if (mode === 'dev') {
  process.loadEnvFile(path.join(root, 'server/.env'));
  if (process.env.NODE_ENV === 'production' || !process.env.DEV_LOGIN_SECRET) throw new Error('Enable local dev login in server/.env first');
  const apiBase = process.env.WISEBOOK_DEV_API_URL || 'http://127.0.0.1:3000';
  const response = await fetch(apiBase + '/api/auth/dev', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: process.env.DEV_LOGIN_SECRET }) });
  if (!response.ok) throw new Error('Local server login failed');
  const session = await response.json();
  await writeFile(path.join(source, 'config.local.js'),
    'export default ' + JSON.stringify({ apiBase, devSession: session.token }) + ';\n');
  console.log('Configured local widget. User ID for ledger binding: ' + session.userId);
  console.log('Local token is in ignored config.local.js; do not upload this source folder.');
} else if (mode === 'xhs' || mode === 'tunnel') {
  const credentials = parseEnv(await readFile(path.join(root, '.local/xhs-login.env'), 'utf8'));
  const appId = process.env.WISEBOOK_XHS_APP_ID || credentials.XHS_APP_ID;
  if (!appId || !/^[a-f0-9]{24}$/.test(appId)) throw new Error('Set the preview AppID in .local/xhs-login.env');
  let apiBase = mode === 'tunnel' ? process.env.WISEBOOK_TUNNEL_API_URL : process.env.WISEBOOK_XHS_API_URL;
  if (mode === 'tunnel' && !apiBase) throw new Error('Set WISEBOOK_TUNNEL_API_URL to the development tunnel URL');
  if (!apiBase) {
    const processes = JSON.parse(await readFile(path.join(root, '.local/device-test/processes.json'), 'utf8'));
    apiBase = processes.apiBase;
  }
  const url = new URL(apiBase);
  const local = /^(192\.168\.|10\.)/.test(url.hostname) || /^172\.(1[6-9]|2\d|3[01])\./.test(url.hostname) || ['localhost', '127.0.0.1'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && (local || mode === 'tunnel'))) ||
      url.username || url.password || url.search || url.hash || (mode !== 'tunnel' && url.pathname !== '/')) throw new Error('Use a clean HTTPS origin, private HTTP origin, or development tunnel URL');
  const output = path.join(root, mode === 'tunnel' ? '.local/widget-tunnel-preview' : '.local/widget-xhs-login');
  await mkdir(output, { recursive: true });
  for (const name of ['app.js', 'app.json', 'app.css', 'lib', 'pages']) {
    await cp(path.join(source, name), path.join(output, name), { recursive: true });
  }
  await writeFile(path.join(output, 'config.local.js'),
    'export default ' + JSON.stringify({ apiBase: url.origin + (mode === 'tunnel' ? url.pathname.replace(/\/+$/, '') : ''), appId }) + ';\n');
  await writeFile(path.join(output, 'project.config.json'), JSON.stringify({
    compileType: 'miniwidget', libVersion: '3.152.1', appid: appId, projectName: 'wisebook-xhs-login',
    setting: { minified: true, urlCheck: mode !== 'tunnel', useNewCompiler: true },
    packOptions: { ignore: [], include: [] }
  }, null, 2));
  console.log('XHS-login preview sources: ' + output);
  console.log('No development session or AppSecret is included. Configure and restart the server before real login.');
  if (mode === 'tunnel') console.log('Development preview only: HTTP tunnel and disabled IDE URL checks are not production release settings.');
} else if (mode === 'release') {
  const appId = process.env.WISEBOOK_XHS_APP_ID;
  if (!appId || !/^[a-f0-9]{24}$/.test(appId)) throw new Error('Set WISEBOOK_XHS_APP_ID to the production widget AppID');
  const apiBase = process.env.WISEBOOK_PUBLIC_API_URL;
  if (!apiBase) throw new Error('Set WISEBOOK_PUBLIC_API_URL to the deployment API URL');
  const url = new URL(apiBase);
  const allowHttp = process.env.WISEBOOK_ALLOW_HTTP_RELEASE === '1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowHttp)) throw new Error('Use HTTPS; explicit HTTP export requires WISEBOOK_ALLOW_HTTP_RELEASE=1');
  if (url.username || url.password || url.search || url.hash) throw new Error('Use a clean API URL without credentials, query or fragment');
  const output = path.join(root, '.local/widget-release');
  await mkdir(output, { recursive: true });
  // Copy a fixed allowlist; no dev config, IDE credentials or research artifacts are included.
  for (const name of ['app.js', 'app.json', 'app.css', 'lib', 'pages']) {
    await cp(path.join(source, name), path.join(output, name), { recursive: true });
  }
  await writeFile(path.join(output, 'config.local.js'),
    'export default ' + JSON.stringify({ apiBase: url.origin + url.pathname.replace(/\/+$/, ''), appId }) + ';\n');
  await writeFile(path.join(output, 'project.config.json'), JSON.stringify({
    compileType: 'miniwidget', libVersion: '3.152.1', appid: appId, projectName: 'wisebook-release',
    setting: { minified: true, urlCheck: true, useNewCompiler: true },
    packOptions: { ignore: [], include: [] }
  }, null, 2));
  console.log('Production widget sources: ' + output);
  console.log('Import this folder in the official IDE, configure the AppID and compile before publishing.');
  if (url.protocol === 'http:') console.log('HTTP export requested. Platform URL checks remain enabled; upload, runtime and review acceptance are unverified.');
} else throw new Error('Usage: node scripts/configure-widget.mjs dev|xhs|tunnel|release');
