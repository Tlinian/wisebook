import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
const target = new URL('../server/.env', import.meta.url);
const text = [
  'NODE_ENV=development', 'HOST=127.0.0.1', 'PORT=3000', 'DATABASE_PATH=./data/wisebook.db',
  'TOKEN_ENCRYPTION_KEY=' + randomBytes(32).toString('hex'),
  'DEV_LOGIN_SECRET=' + randomBytes(32).toString('hex'),
  'EZBOOKKEEPING_URL=http://127.0.0.1:8080', 'XHS_APP_ID=', 'XHS_APP_SECRET=', ''
].join('\n');
try {
  await writeFile(target, text, { flag: 'wx', mode: 0o600 });
  console.log('Created server/.env with independent local secrets. Start with npm run dev.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('server/.env already exists; preserved all settings.');
}
