import { readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const input = parseEnv(await readFile(path.join(root, '.local/ai-recognition.env'), 'utf8'));
const base = new URL(input.AI_BASE_URL?.trim() || 'invalid');
const model = input.AI_MODEL?.trim();
const apiKey = input.AI_API_KEY?.trim();
const imageModel = input.AI_IMAGE_MODEL?.trim() || model;
const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
if ((base.protocol !== 'https:' && !(local && base.protocol === 'http:')) || base.username || base.password || base.search || base.hash) {
  throw new Error('Use an HTTPS model API base URL, or loopback HTTP for a local model. Do not embed credentials in the URL.');
}
if (!model || /[\r\n]/.test(model) || !imageModel || /[\r\n]/.test(imageModel) || !apiKey || /[\r\n]/.test(apiKey)) throw new Error('Fill AI_MODEL and AI_API_KEY in .local/ai-recognition.env.');
if (/\/chat\/completions\/?$/.test(base.pathname)) base.pathname = base.pathname.replace(/\/chat\/completions\/?$/, '/');
const settings = JSON.parse(await readFile(path.join(root, '.local/device-test/settings.json'), 'utf8'));
const env = {
  EBK_SERVER_HTTP_ADDR: '127.0.0.1', EBK_SERVER_HTTP_PORT: '18080',
  EBK_SECURITY_SECRET_KEY: settings.ezSecret,
  EBK_DATABASE_DB_PATH: path.join(root, '.local/device-test/ezbookkeeping.db').replaceAll('\\', '/'),
  EBK_USER_ENABLE_REGISTER: 'true', EBK_LOG_MODE: 'console', EBK_LOG_LEVEL: 'warn', EBK_SERVER_LOG_REQUEST: 'false',
  EBK_SECURITY_ENABLE_API_TOKEN: 'true',
  EBK_AI_TRANSACTION_FROM_AI_TEXT_RECOGNITION: 'true',
  EBK_LLM_TEXT_RECOGNITION_LLM_PROVIDER: 'openai_compatible',
  EBK_LLM_TEXT_RECOGNITION_OPENAI_COMPATIBLE_BASE_URL: base.href,
  EBK_LLM_TEXT_RECOGNITION_OPENAI_COMPATIBLE_API_KEY: apiKey,
  EBK_LLM_TEXT_RECOGNITION_OPENAI_COMPATIBLE_MODEL_ID: model,
  EBK_LLM_TEXT_RECOGNITION_REQUEST_TIMEOUT: '60000',
  EBK_LLM_TEXT_RECOGNITION_SKIP_TLS_VERIFY: 'false',
  EBK_AI_TRANSACTION_FROM_AI_IMAGE_RECOGNITION: 'true',
  EBK_LLM_IMAGE_RECOGNITION_LLM_PROVIDER: 'openai_compatible',
  EBK_LLM_IMAGE_RECOGNITION_OPENAI_COMPATIBLE_BASE_URL: base.href,
  EBK_LLM_IMAGE_RECOGNITION_OPENAI_COMPATIBLE_API_KEY: apiKey,
  EBK_LLM_IMAGE_RECOGNITION_OPENAI_COMPATIBLE_MODEL_ID: imageModel,
  EBK_LLM_IMAGE_RECOGNITION_REQUEST_TIMEOUT: '60000',
  EBK_LLM_IMAGE_RECOGNITION_SKIP_TLS_VERIFY: 'false'
};
await writeFile(path.join(root, '.local/device-test/ezbookkeeping.env'),
  Object.entries(env).map(([name, value]) => name + '=' + JSON.stringify(value)).join('\n') + '\n', { mode: 0o600 });
console.log('Configured local ezBookkeeping text and image recognition. AI_IMAGE_MODEL overrides the image model; otherwise AI_MODEL is reused and must support image input. Restart the tracked ledger process to activate. No secrets printed.');
