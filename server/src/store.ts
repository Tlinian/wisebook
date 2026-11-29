import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { AppError } from './errors.ts';

export class Store {
  db: DatabaseSync;
  key: Buffer;
  constructor(path: string, keyHex: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.key = Buffer.from(keyHex, 'hex');
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, subject TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS bindings(user_id TEXT PRIMARY KEY REFERENCES users(id), ez_uid TEXT UNIQUE NOT NULL, token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS budgets(user_id TEXT NOT NULL REFERENCES users(id), month TEXT NOT NULL, cents INTEGER NOT NULL, PRIMARY KEY(user_id,month));
      CREATE TABLE IF NOT EXISTS operations(user_id TEXT NOT NULL REFERENCES users(id), key TEXT NOT NULL, digest TEXT NOT NULL,
        state TEXT NOT NULL, response TEXT, PRIMARY KEY(user_id,key));`);
  }
  user(subject: string): string {
    const existing = this.db.prepare('SELECT id FROM users WHERE subject=?').get(subject);
    if (existing) return String(existing.id);
    const id = randomUUID();
    this.db.prepare('INSERT INTO users(id,subject) VALUES(?,?)').run(id, subject);
    return id;
  }
  session(userId: string): string {
    return this.createSession(userId).token;
  }
  createSession(userId: string): { token: string; expiresAt: number } {
    this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + 7 * 86400_000;
    this.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(this.hash(token), userId, expiresAt);
    return { token, expiresAt };
  }
  authMethod(userId: string): 'xhs' | 'development' | 'unknown' {
    const row = this.db.prepare('SELECT subject FROM users WHERE id=?').get(userId);
    if (String(row?.subject).startsWith('xhs:')) return 'xhs';
    if (row?.subject === 'dev:local') return 'development';
    return 'unknown';
  }
  authenticate(token: string): string {
    const row = this.db.prepare('SELECT user_id FROM sessions WHERE hash=? AND expires>?').get(this.hash(token), Date.now());
    if (!row) throw new AppError(401, 'UNAUTHORIZED', '登录已过期，请重新登录');
    return String(row.user_id);
  }
  revoke(token: string) { this.db.prepare('DELETE FROM sessions WHERE hash=?').run(this.hash(token)); }
  hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
  seal(userId: string, value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(userId));
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }
  unseal(userId: string, encoded: string): string {
    const bytes = Buffer.from(encoded, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(userId)); cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
  }
  bind(userId: string, ezUid: string, token: string) {
    const owner = this.db.prepare('SELECT user_id FROM bindings WHERE ez_uid=?').get(ezUid);
    if (owner && owner.user_id !== userId) throw new AppError(409, 'ALREADY_BOUND', '此账本已绑定其他用户');
    const existing = this.db.prepare('SELECT ez_uid FROM bindings WHERE user_id=?').get(userId);
    if (existing && existing.ez_uid !== ezUid) throw new AppError(409, 'REBIND_UNSUPPORTED', '更换账本需先迁移预算与提交记录');
    this.db.prepare(`INSERT INTO bindings VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET token=excluded.token`)
      .run(userId, ezUid, this.seal(userId, token));
  }
  binding(userId: string): string | null {
    const row = this.db.prepare('SELECT token FROM bindings WHERE user_id=?').get(userId);
    return row ? this.unseal(userId, String(row.token)) : null;
  }
  budget(userId: string, month: string): number | null {
    const row = this.db.prepare('SELECT cents FROM budgets WHERE user_id=? AND month=?').get(userId, month);
    return row ? Number(row.cents) : null;
  }
  setBudget(userId: string, month: string, cents: number) {
    this.db.prepare(`INSERT INTO budgets VALUES(?,?,?) ON CONFLICT(user_id,month) DO UPDATE SET cents=excluded.cents`)
      .run(userId, month, cents);
  }
  claim(userId: string, key: string, digest: string): string | null {
    // The insert precedes all upstream writes, including after process restarts.
    const added = this.db.prepare(`INSERT OR IGNORE INTO operations VALUES(?,?,?,'pending',NULL)`).run(userId, key, digest);
    if (added.changes) return null;
    return this.previous(userId, key, digest);
  }
  previous(userId: string, key: string, digest: string): string | null {
    const row = this.db.prepare('SELECT * FROM operations WHERE user_id=? AND key=?').get(userId, key);
    if (!row) return null;
    if (row.digest !== digest) throw new AppError(409, 'KEY_REUSED', '这次提交的内容已改变，请核实后重新提交');
    if (row.state !== 'done') throw new AppError(409, 'WRITE_UNCERTAIN', '正在核对记账结果，请先刷新账单，勿重复提交');
    return String(row.response);
  }
  complete(userId: string, key: string, response: unknown) {
    this.db.prepare("UPDATE operations SET state='done',response=? WHERE user_id=? AND key=?")
      .run(JSON.stringify(response), userId, key);
  }
  reject(userId: string, key: string) {
    this.db.prepare("DELETE FROM operations WHERE user_id=? AND key=? AND state='pending'").run(userId, key);
  }
  close() { this.db.close(); }
}
