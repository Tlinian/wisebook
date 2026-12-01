import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Store } from './store.ts';
import { EzBookkeeping } from './ezbookkeeping.ts';
import { AppError } from './errors.ts';

const defaults: [string, string, number][] = [
  ['餐饮', '正餐', 2], ['交通', '交通出行', 2], ['购物', '日用消费', 2],
  ['生活', '水电话费', 2], ['其他支出', '其他消费', 2],
  ['收入', '工资收入', 1], ['收入', '其他收入', 1],
];
const categoriesSchema = z.record(z.string(), z.array(z.object({
  id: z.string(), name: z.string(), type: z.number(),
  subCategories: z.array(z.object({ id: z.string(), name: z.string(), type: z.number() })).optional(),
})));
const authSchema = z.object({ success: z.literal(true), result: z.object({
  token: z.string().min(1), need2FA: z.literal(false).optional(), needVerifyEmail: z.literal(false).optional(),
}) });
type Setup = { username: string; password: string; token: string | null; api_token: string | null; attempted: number };

// A durable username/password lets retries recover a registration whose response was lost.
// The upstream is private; only verified Xiaohongshu identities may invoke this workflow.
export class LedgerOnboarding {
  pending = new Map<string, Promise<void>>();
  store: Store;
  ledger: EzBookkeeping;
  constructor(store: Store, ledger: EzBookkeeping) {
    this.store = store; this.ledger = ledger;
    store.db.exec(`CREATE TABLE IF NOT EXISTS ledger_onboarding(
      user_id TEXT PRIMARY KEY REFERENCES users(id), username TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL, token TEXT, api_token TEXT, attempted INTEGER NOT NULL DEFAULT 0,
      lease_owner TEXT, lease_until INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0
    )`);
  }
  async ensure(userId: string): Promise<void> {
    if (this.store.binding(userId)) return;
    if (this.store.authMethod(userId) !== 'xhs') throw new AppError(403, 'INVALID_LEDGER_OWNER', '请使用小红书身份登录');
    const existing = this.pending.get(userId);
    if (existing) return existing;
    const task = this.prepare(userId);
    this.pending.set(userId, task);
    try { await task; } finally { if (this.pending.get(userId) === task) this.pending.delete(userId); }
  }
  async close() { await Promise.allSettled(this.pending.values()); }
  private async prepare(userId: string) {
    const db = this.store.db;
    const owner = randomUUID();
    db.prepare(`INSERT OR IGNORE INTO ledger_onboarding(user_id,username,password) VALUES(?,?,?)`)
      .run(userId, 'wb' + randomBytes(12).toString('hex'), this.store.seal(userId, randomBytes(32).toString('hex')));
    const acquired = db.prepare(`UPDATE ledger_onboarding SET lease_owner=?,lease_until=?
      WHERE user_id=? AND lease_until<=?`).run(owner, Date.now() + 120_000, userId, Date.now());
    if (!acquired.changes) throw new AppError(503, 'LEDGER_SETUP_BUSY', '正在准备你的账本，请稍后重试');
    const heartbeat = setInterval(() => {
      db.prepare('UPDATE ledger_onboarding SET lease_until=? WHERE user_id=? AND lease_owner=?')
        .run(Date.now() + 120_000, userId, owner);
    }, 30_000);
    heartbeat.unref();
    try {
      if (this.store.binding(userId)) return;
      const saved = db.prepare('SELECT * FROM ledger_onboarding WHERE user_id=?').get(userId) as unknown as Setup;
      const password = this.store.unseal(userId, saved.password);
      const save = (column: 'token' | 'api_token', value: string) => {
        db.prepare(`UPDATE ledger_onboarding SET ${column}=? WHERE user_id=? AND lease_owner=?`)
          .run(this.store.seal(userId, value), userId, owner);
      };
      const authorize = () => this.auth('authorize.json', { loginName: saved.username, password });
      let token = saved.token ? this.store.unseal(userId, saved.token) : '';
      if (token) {
        try { await this.ledger.profile(token); } catch { token = await authorize(); save('token', token); }
      } else {
        if (saved.attempted) { try { token = await authorize(); } catch { /* Retry the same username only. */ } }
        if (!token) {
          db.prepare('UPDATE ledger_onboarding SET attempted=1 WHERE user_id=?').run(userId);
          try {
            token = await this.auth('register.json', { username: saved.username, password, nickname: '智账账本',
              email: saved.username + '@users.wisebook.invalid', language: 'zh-Hans', defaultCurrency: 'CNY', categories: [] });
          } catch { token = await authorize(); }
        }
        save('token', token);
      }
      const profile = await this.ledger.profile(token);
      if (profile.username !== saved.username) throw new Error('Unexpected ledger owner');

      // Always query before creating, including after a restart or an ambiguous response.
      const groups = categoriesSchema.parse(await this.ledger.call(token, 'transaction/categories/list.json'));
      for (const [parentName, childName, type] of defaults) {
        const roots = groups[String(type)] ??= [];
        let parent = roots.find(c => c.name === parentName);
        if (!parent) {
          const added = z.object({ id: z.string() }).parse(await this.ledger.call(token, 'transaction/categories/add.json',
            { name: parentName, type, parentId: '0', icon: '1', color: '339966' }));
          parent = { ...added, name: parentName, type, subCategories: [] }; roots.push(parent);
        }
        if (!parent.subCategories?.some(c => c.name === childName)) {
          const added = z.object({ id: z.string() }).parse(await this.ledger.call(token, 'transaction/categories/add.json',
            { name: childName, type, parentId: parent.id, icon: '1', color: '339966' }));
          (parent.subCategories ??= []).push({ ...added, name: childName, type });
        }
      }
      const accounts = z.array(z.object({ id: z.string(), name: z.string(), currency: z.string() }))
        .parse(await this.ledger.call(token, 'accounts/list.json'));
      if (!accounts.some(a => a.name === '零钱' && a.currency === 'CNY')) {
        await this.ledger.call(token, 'accounts/add.json', { name: '零钱', type: 1, category: 1, icon: '1',
          color: '339966', currency: 'CNY', balance: '0', balanceTime: Math.floor(Date.now() / 1000) });
      }
      const catalog = await this.ledger.catalog(token);
      if (!catalog.accounts.length || !catalog.categories.some(c => c.type === 1) || !catalog.categories.some(c => c.type === 2)) {
        throw new Error('Incomplete ledger initialization');
      }
      let apiToken = saved.api_token ? this.store.unseal(userId, saved.api_token) : '';
      if (!apiToken) {
        apiToken = z.object({ token: z.string().min(1) }).parse(await this.ledger.call(token, 'tokens/generate/api.json',
          { password, expiredInSeconds: 0 })).token;
        save('api_token', apiToken);
      }
      if ((await this.ledger.profile(apiToken)).username !== saved.username) throw new Error('Unexpected API token owner');
      db.exec('BEGIN IMMEDIATE');
      try {
        this.store.bind(userId, saved.username, apiToken);
        db.prepare('UPDATE ledger_onboarding SET completed=1,token=NULL,api_token=NULL WHERE user_id=?').run(userId);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    } catch {
      throw new AppError(503, 'LEDGER_SETUP_FAILED', '账本准备暂未完成，请稍后重试');
    } finally {
      clearInterval(heartbeat);
      db.prepare('UPDATE ledger_onboarding SET lease_owner=NULL,lease_until=0 WHERE user_id=? AND lease_owner=?').run(userId, owner);
    }
  }
  private async auth(path: string, body: unknown): Promise<string> {
    const r = await this.ledger.fetcher(this.ledger.baseUrl + '/api/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Timezone-Offset': '480' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15_000), redirect: 'error',
    });
    if (!r.ok) throw new Error('Ledger authorization unavailable');
    return authSchema.parse(await r.json()).result.token;
  }
}
