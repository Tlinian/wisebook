import { z } from 'zod';
import type { Store } from './store.ts';
import type { EzBookkeeping } from './ezbookkeeping.ts';
import { chinaDate, monthSchema, transactionSchema, type TransactionInput } from './domain.ts';
import { AppError, UpstreamError } from './errors.ts';

export const recurringSchema = transactionSchema.omit({ type: true, date: true, note: true }).extend({
  name: z.string().trim().min(1).max(40), day: z.number().int().min(1).max(31), startMonth: monthSchema,
}).strict();
export const recurringId = z.string().regex(/^[a-zA-Z0-9_-]{16,80}$/);
type Rule = z.infer<typeof recurringSchema>;
type Template = Rule & { id: string; userId: string; enabled: boolean; deleted: number };

export function dueDate(month: string, day: number) {
  const [year, m] = month.split('-').map(Number);
  return `${month}-${String(Math.min(day, new Date(Date.UTC(year, m, 0)).getUTCDate())).padStart(2, '0')}`;
}
export function nextMonth(month: string) {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 7);
}

export class RecurringExpenses {
  store: Store; ledger: EzBookkeeping; running: Promise<void> | null = null;
  constructor(store: Store, ledger: EzBookkeeping) {
    this.store = store; this.ledger = ledger;
    store.db.exec(`CREATE TABLE IF NOT EXISTS recurring_expenses (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), rule TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS recurring_runs (
      template_id TEXT NOT NULL REFERENCES recurring_expenses(id), month TEXT NOT NULL,
      state TEXT NOT NULL, input TEXT NOT NULL, result TEXT, updated INTEGER NOT NULL,
      PRIMARY KEY(template_id,month));`);
  }
  template(id: string, userId?: string): Template {
    const row = this.store.db.prepare('SELECT * FROM recurring_expenses WHERE id=? AND deleted=0').get(id);
    if (!row || (userId && row.user_id !== userId)) throw new AppError(404, 'NOT_FOUND', '固定支出不存在');
    return { ...JSON.parse(String(row.rule)), id, userId: String(row.user_id), enabled: !!row.enabled, deleted: Number(row.deleted) };
  }
  list(userId: string) {
    const rows = this.store.db.prepare('SELECT id FROM recurring_expenses WHERE user_id=? AND deleted=0 ORDER BY rowid DESC').all(userId);
    return rows.map(row => {
      const { userId: _user, deleted: _deleted, ...rule } = this.template(String(row.id), userId);
      const runs = this.store.db.prepare(`SELECT month,state,result FROM recurring_runs WHERE template_id=? AND
        (month IN (SELECT month FROM recurring_runs WHERE template_id=? ORDER BY month DESC LIMIT 12)
        OR state IN ('processing','uncertain')) ORDER BY month DESC`).all(rule.id, rule.id);
      return { ...rule, runs: runs.map(r => ({ month: String(r.month),
        state: r.state === 'processing' ? 'uncertain' : String(r.state),
        message: r.state === 'failed' ? String(r.result) : '' })) };
    });
  }
  async create(userId: string, token: string, id: string, rule: Rule, now = new Date()): Promise<{ success: boolean }> {
    const existing = this.store.db.prepare('SELECT user_id,rule FROM recurring_expenses WHERE id=?').get(id);
    if (existing) {
      if (existing.user_id !== userId || existing.rule !== JSON.stringify(rule)) throw new AppError(409, 'KEY_REUSED', '提交内容已改变，请刷新固定支出列表后重试');
      return { success: true };
    }
    const todayMonth = chinaDate(now).slice(0, 7);
    if (rule.startMonth < todayMonth || rule.startMonth > nextMonth(todayMonth)) {
      throw new AppError(400, 'INVALID_START_MONTH', '请选择本月或下月开始');
    }
    await this.ledger.validate(token, this.input(rule, dueDate(rule.startMonth, rule.day)));
    // A concurrent retry may have inserted this ID while catalog validation was in flight.
    if (this.store.db.prepare('SELECT id FROM recurring_expenses WHERE id=?').get(id)) return this.create(userId, token, id, rule, now);
    const count = Number(this.store.db.prepare('SELECT count(*) AS n FROM recurring_expenses WHERE user_id=? AND deleted=0').get(userId)!.n);
    if (count >= 50) {
      throw new AppError(400, 'TOO_MANY_RULES', '最多可设置 50 项固定支出');
    }
    const added = this.store.db.prepare('INSERT OR IGNORE INTO recurring_expenses(id,user_id,rule) VALUES(?,?,?)')
      .run(id, userId, JSON.stringify(rule));
    if (!added.changes) return this.create(userId, token, id, rule, now);
    return { success: true };
  }
  async update(userId: string, token: string, id: string, rule: Rule, enabled: boolean, now = new Date()) {
    const before = this.template(id, userId);
    if (rule.startMonth !== before.startMonth) throw new AppError(400, 'START_MONTH_IMMUTABLE', '开始月份不能修改，请新建固定支出');
    await this.ledger.validate(token, this.input(rule, dueDate(rule.startMonth, rule.day)));
    // Do not resurrect a deleted template after an asynchronous catalog request.
    const current = this.template(id, userId);
    if (JSON.stringify(current) !== JSON.stringify(before)) throw new AppError(409, 'RULE_CHANGED', '固定支出已变化，请刷新后重新修改');
    if (!current.enabled && enabled && rule.startMonth < chinaDate(now).slice(0, 7)) {
      rule = { ...rule, startMonth: chinaDate(now).slice(0, 7) };
    }
    this.store.db.prepare('UPDATE recurring_expenses SET rule=?,enabled=? WHERE id=? AND user_id=? AND deleted=0')
      .run(JSON.stringify(rule), enabled ? 1 : 0, id, userId);
    // Definitively failed writes may be retried with the corrected rule; uncertain writes never are.
    this.store.db.prepare("UPDATE recurring_runs SET updated=0 WHERE template_id=? AND state='failed'").run(id);
    return { success: true };
  }
  setEnabled(userId: string, id: string, enabled: boolean, now = new Date()) {
    const rule = this.template(id, userId);
    const { id: _id, userId: _user, enabled: _enabled, deleted: _deleted, ...input } = rule;
    if (!rule.enabled && enabled && input.startMonth < chinaDate(now).slice(0, 7)) input.startMonth = chinaDate(now).slice(0, 7);
    this.store.db.prepare('UPDATE recurring_expenses SET rule=?,enabled=? WHERE id=? AND user_id=?')
      .run(JSON.stringify(input), enabled ? 1 : 0, id, userId);
    return { success: true };
  }
  remove(userId: string, id: string) {
    this.template(id, userId);
    this.store.db.prepare('UPDATE recurring_expenses SET enabled=0,deleted=1 WHERE id=? AND user_id=?').run(id, userId);
    return { success: true };
  }
  input(rule: Rule, date: string): TransactionInput {
    return transactionSchema.parse({ type: 'expense', amountCents: rule.amountCents, accountId: rule.accountId,
      categoryId: rule.categoryId, date, note: `固定支出 · ${rule.name}` });
  }
  run(now = new Date()): Promise<void> {
    if (this.running) return this.running;
    this.running = this.execute(now).finally(() => { this.running = null; });
    return this.running;
  }
  private async execute(now: Date) {
    const today = chinaDate(now); const month = today.slice(0, 7);
    const templates = this.store.db.prepare('SELECT id FROM recurring_expenses WHERE enabled=1 AND deleted=0').all();
    for (const row of templates) {
      let rule: Template;
      try { rule = this.template(String(row.id)); } catch { continue; }
      for (let m = rule.startMonth; m <= month; m = nextMonth(m)) {
        // Re-read before each reservation: pauses/deletions take effect for all unstarted occurrences.
        try { rule = this.template(rule.id); } catch { break; }
        if (!rule.enabled) break;
        if (m < rule.startMonth || dueDate(m, rule.day) > today) continue;
        const input = this.input(rule, dueDate(m, rule.day));
        this.store.db.prepare(`INSERT OR IGNORE INTO recurring_runs VALUES(?,?,'queued',?,NULL,0)`)
          .run(rule.id, m, JSON.stringify(input));
        const claimed = this.store.db.prepare(`UPDATE recurring_runs SET state='processing',input=?,updated=?
          WHERE template_id=? AND month=? AND (state='queued' OR (state='failed' AND updated<?))`)
          .run(JSON.stringify(input), now.getTime(), rule.id, m, now.getTime() - 300_000);
        if (!claimed.changes) continue;
        let wrote = false;
        try {
          const token = this.store.binding(rule.userId);
          if (!token) throw new AppError(409, 'LEDGER_NOT_BOUND', '账本未开通');
          await this.ledger.validate(token, input);
          wrote = true;
          const result = await this.ledger.create(token, input, `recurring:${rule.id}:${m}`);
          this.store.db.prepare("UPDATE recurring_runs SET state='done',result=?,updated=? WHERE template_id=? AND month=?")
            .run(JSON.stringify(result), now.getTime(), rule.id, m);
        } catch (error) {
          const uncertain = wrote && !(error instanceof UpstreamError && error.definitive);
          const message = uncertain ? '记账结果待核对，不会自动重复提交' : '未入账，请检查账户、分类或账本连接；系统稍后重试';
          this.store.db.prepare('UPDATE recurring_runs SET state=?,result=?,updated=? WHERE template_id=? AND month=?')
            .run(uncertain ? 'uncertain' : 'failed', message, now.getTime(), rule.id, m);
        }
      }
    }
  }
}
