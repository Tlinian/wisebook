import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Store } from './store.ts';
import { AppError } from './errors.ts';

export const feedbackSchema = z.object({
  requestId: z.string().regex(/^[a-zA-Z0-9_-]{16,80}$/),
  content: z.string().trim().min(1).max(1000),
  contact: z.string().trim().max(100).default(''),
}).strict();
export const feedbackStatus = z.enum(['new', 'done']);
export class FeedbackBox {
  store: Store;
  constructor(store: Store) {
    this.store = store;
    store.db.exec(`CREATE TABLE IF NOT EXISTS feedback(
      id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),request_key TEXT NOT NULL,
      content TEXT NOT NULL,contact TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'new',created INTEGER NOT NULL,updated INTEGER NOT NULL,
      UNIQUE(user_id,request_key));
      CREATE INDEX IF NOT EXISTS feedback_created ON feedback(created DESC,id DESC);
      CREATE INDEX IF NOT EXISTS feedback_user_created ON feedback(user_id,created);`);
  }
  submit(userId: string, body: z.infer<typeof feedbackSchema>, now = Date.now()) {
    const existing = this.store.db.prepare('SELECT * FROM feedback WHERE user_id=? AND request_key=?').get(userId,body.requestId);
    if (existing) {
      if (existing.content !== body.content || existing.contact !== body.contact) throw new AppError(409,'FEEDBACK_CONFLICT','这次反馈内容已改变，请先核实原提交');
      return {id:String(existing.id),status:String(existing.status),created:Number(existing.created)};
    }
    const recent = this.store.db.prepare('SELECT count(*) AS n FROM feedback WHERE user_id=? AND created>?').get(userId,now-3600000)!;
    if (Number(recent.n)>=5) throw new AppError(429,'FEEDBACK_LIMIT','每小时最多提交 5 条反馈，请稍后再试');
    const id=randomUUID();
    this.store.db.prepare('INSERT INTO feedback(id,user_id,request_key,content,contact,created,updated) VALUES(?,?,?,?,?,?,?)')
      .run(id,userId,body.requestId,body.content,body.contact,now,now);
    return {id,status:'new',created:now};
  }
  list(status: 'all'|'new'|'done',page:number) {
    const where=status==='all'?'':' WHERE status=?', params=status==='all'?[]:[status];
    const total=Number(this.store.db.prepare('SELECT count(*) AS n FROM feedback'+where).get(...params)!.n);
    const items=this.store.db.prepare('SELECT id,user_id AS userId,content,contact,status,created,updated FROM feedback'+where+' ORDER BY created DESC,id DESC LIMIT 30 OFFSET ?')
      .all(...params,(page-1)*30);
    const counts=this.store.db.prepare("SELECT count(*) AS total,sum(CASE WHEN status='new' THEN 1 ELSE 0 END) AS pending FROM feedback").get()!;
    return {items,total,page,pageSize:30,counts:{total:Number(counts.total),pending:Number(counts.pending||0)}};
  }
  update(id:string,status:'new'|'done') {
    const result=this.store.db.prepare('UPDATE feedback SET status=?,updated=? WHERE id=?').run(status,Date.now(),id);
    if(!result.changes)throw new AppError(404,'FEEDBACK_NOT_FOUND','反馈不存在');
    return {id,status};
  }
}
export function authorizeFeedbackAdmin(expected:string,authorization:string|undefined) {
  if(!expected)throw new AppError(503,'FEEDBACK_ADMIN_DISABLED','反馈后台尚未配置管理员访问密钥');
  const token=authorization?.startsWith('Bearer ')?authorization.slice(7):'';
  const digest=(v:string)=>createHash('sha256').update(v).digest();
  if(!token||!timingSafeEqual(digest(expected),digest(token)))throw new AppError(401,'ADMIN_UNAUTHORIZED','后台访问密钥不正确');
}
