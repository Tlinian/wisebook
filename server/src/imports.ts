import { parse } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import { unzipSync } from 'fflate';
import { z } from 'zod';
import { chinaDate, centsSchema, dateSchema, transactionSchema, type Catalog, type TransactionInput } from './domain.ts';
import { AppError, UpstreamError } from './errors.ts';
import type { Store } from './store.ts';
import type { EzBookkeeping } from './ezbookkeeping.ts';

export const importKind = z.enum(['wechat', 'alipay', 'screenshot']);
export const importId = z.string().regex(/^[a-f0-9]{64}$/);
export const importSelection = z.object({ rows: z.array(z.object({
  index: z.number().int().min(0).max(199), input: transactionSchema, acceptPossibleDuplicate: z.boolean().default(false)
}).strict()).min(1).max(200) }).strict();
type DraftRow = { index: number; origin: string; draft: Partial<TransactionInput>; warnings: string[]; blocked: string;
  source: string; possibleDuplicate?: boolean };
type BillRow = { identity: string; type?: 'expense' | 'income'; amountCents?: number; date?: string;
  note: string; accountName: string; categoryName: string; blocked: string; source: string };
const badFile = () => new AppError(422, 'INVALID_BILL_FILE', '请选择对应平台导出的 CSV 或 XLSX 原始账单，压缩包需先解压；不支持任意表格或 PDF');
const clean = (v: unknown) => String(v ?? '').replace(/^\uFEFF/, '').trim();

async function billTable(bytes: Buffer, filename: string): Promise<string[][]> {
  if (/\.xlsx$/i.test(filename)) {
    if (bytes.readUInt16LE(0) !== 0x4b50) throw badFile();
    // Inspect advertised expanded sizes before ExcelJS decodes the ZIP container.
    let expanded = 0; let files = 0;
    unzipSync(bytes, { filter: file => {
      expanded += file.originalSize; files++;
      if (expanded > 30 * 1024 * 1024 || files > 500) throw badFile();
      return false;
    } });
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(new Uint8Array(bytes) as any);
    const sheet = workbook.worksheets[0];
    if (!sheet || sheet.rowCount > 10000 || sheet.columnCount > 60) throw badFile();
    const table: string[][] = [];
    sheet.eachRow({ includeEmpty: true }, row => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, column) => {
        if (cell.type === ExcelJS.ValueType.Formula) throw badFile();
        cells[column - 1] = cell.value instanceof Date
          ? cell.value.toISOString().replace('T', ' ').slice(0, 19) : cell.text;
      }); table.push(cells);
    }); return table;
  }
  if (!/\.csv$/i.test(filename) || bytes.subarray(0, 2).toString() === 'PK') throw badFile();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { text = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
  return parse(text, { bom: true, relax_column_count: true, skip_empty_lines: true, max_record_size: 20000 }) as string[][];
}

export async function parseBill(bytes: Buffer, kind: 'wechat' | 'alipay', filename: string): Promise<BillRow[]> {
  try {
    const table = await billTable(bytes, filename);
    const headerIndex = table.findIndex(row => row.some(c => ['交易时间', '交易创建时间'].includes(clean(c))) &&
      row.some(c => ['金额', '金额(元)', '金额（元）'].includes(clean(c))) && row.some(c => clean(c) === '收/支'));
    if (headerIndex < 0) throw badFile();
    const heading = table.slice(0, headerIndex).flat().join('');
    if (kind === 'wechat' && !heading.includes('微信') || kind === 'alipay' && !heading.includes('支付宝')) throw badFile();
    const headers = table[headerIndex].map(clean); const rows: BillRow[] = []; const seen = new Set<string>();
    for (const cells of table.slice(headerIndex + 1)) {
      const get = (...names: string[]) => { const i = headers.findIndex(h => names.includes(h)); return i < 0 ? '' : clean(cells[i]); };
      const time = get('交易时间', '交易创建时间'); if (!/^\d{4}-/.test(time)) continue;
      if (rows.length >= 200) throw new AppError(400, 'TOO_MANY_IMPORT_ROWS', '一次最多核对 200 笔，请缩短导出账单的时间范围');
      const direction = get('收/支'); const type = direction === '支出' ? 'expense' : direction === '收入' ? 'income' : undefined;
      const status = get('当前状态', '交易状态');
      const amount = get('金额', '金额(元)', '金额（元）').replace(/[¥￥,]/g, '').trim();
      const parts = amount.split('.'); const cents = /^\d{1,10}(\.\d{1,2})?$/.test(amount)
        ? Number(parts[0]) * 100 + Number(((parts[1] || '') + '00').slice(0, 2)) : undefined;
      const date = time.slice(0, 10); const accountName = get('支付方式', '收/付款方式', '资金渠道');
      const categoryName = get('交易分类', '交易类型'); const merchant = get('交易对方');
      const product = get('商品', '商品名称', '商品说明'); const note = [merchant, product, get('备注')]
        .filter(v => v && v !== '/' && v !== '-').join(' · ').slice(0, 255);
      let blocked = !type ? '转账、充值、提现或不计收支，当前跳过' : '';
      if (!['支付成功', '交易成功', '已收钱', '已收入', '已支付', '已转账'].includes(status)) blocked = '退款、失败、关闭或状态不明，当前跳过';
      if (/退款|退还|转账|转帐|充值|提现|还款|零钱通|余额宝/.test(status + categoryName + product)) blocked = '退款或资金划转，当前跳过';
      const currency = get('币种', '货币');
      if (currency && !['CNY','人民币','人民币元'].includes(currency)) blocked = '当前仅支持人民币账单';
      if (!dateSchema.safeParse(date).success || !centsSchema.min(1).safeParse(cents).success) blocked = '日期或金额无效，当前跳过';
      const number = get('交易单号', '交易订单号', '支付宝交易号', '交易号').replace(/\t/g, '').trim();
      const base = number ? `${kind}:id:${number}` : `${kind}:row:${JSON.stringify([time,type,cents,accountName,merchant,product])}`;
      if (number && seen.has(base)) blocked = '文件内交易单号重复，当前跳过'; seen.add(base);
      const occurrence = rows.filter(r => r.identity.startsWith(base + ':occ:')).length;
      rows.push({ identity: base + ':occ:' + (number ? 0 : occurrence), type, amountCents: cents,
        date, note, accountName, categoryName, blocked, source: [time,status,merchant,product].filter(Boolean).join(' · ').slice(0,350) });
    }
    if (!rows.length) throw badFile(); return rows;
  } catch (error) { if (error instanceof AppError) throw error; throw badFile(); }
}

export class Imports {
  store: Store; ledger: EzBookkeeping; running: Promise<void> | null = null;
  constructor(store: Store, ledger: EzBookkeeping) {
    this.store = store; this.ledger = ledger;
    store.db.exec(`CREATE TABLE IF NOT EXISTS import_batches(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL,created INTEGER NOT NULL,selection TEXT);
      CREATE TABLE IF NOT EXISTS import_rows(batch_id TEXT NOT NULL REFERENCES import_batches(id),idx INTEGER NOT NULL,
      origin TEXT NOT NULL,draft TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'draft',input TEXT,message TEXT,
      PRIMARY KEY(batch_id,idx));`);
  }
  get(userId: string, id: string) {
    const batch = this.store.db.prepare('SELECT * FROM import_batches WHERE id=? AND user_id=?').get(id,userId);
    if (!batch) throw new AppError(404,'IMPORT_NOT_FOUND','导入记录不存在');
    for (const row of this.store.db.prepare("SELECT idx,origin,input FROM import_rows WHERE batch_id=? AND state IN ('processing','uncertain')").all(id)) {
      const operation = this.store.db.prepare("SELECT digest FROM operations WHERE user_id=? AND key=? AND state='done'").get(userId,String(row.origin));
      if (operation && row.input && operation.digest === this.store.hash(String(row.input))) {
        this.store.db.prepare("UPDATE import_rows SET state='done',message=NULL WHERE batch_id=? AND idx=?").run(id,Number(row.idx));
      }
    }
    const rows = this.store.db.prepare('SELECT * FROM import_rows WHERE batch_id=? ORDER BY idx').all(id).map(r => ({
      ...JSON.parse(String(r.draft)), state: r.state === 'processing' ? 'uncertain' : String(r.state),
      savedInput: r.input ? JSON.parse(String(r.input)) : null, message: r.message ? String(r.message) : '' }));
    return { id,kind:String(batch.kind),created:Number(batch.created),submitted:batch.selection !== null,rows,
      counts: { total:rows.length, done:rows.filter(r=>r.state==='done').length,
        queued:rows.filter(r=>r.state==='queued').length, uncertain:rows.filter(r=>r.state==='uncertain').length,
        failed:rows.filter(r=>r.state==='failed').length } };
  }
  recent(userId:string) {
    return this.store.db.prepare('SELECT id,kind,created,selection FROM import_batches WHERE user_id=? ORDER BY created DESC LIMIT 5')
      .all(userId).map(r=>({id:String(r.id),kind:String(r.kind),created:Number(r.created),submitted:r.selection!==null}));
  }
  async prepare(userId:string,token:string,bytes:Buffer,kind:z.infer<typeof importKind>,filename:string) {
    const id = this.store.hash(`${userId}:${kind}:` + this.store.hash(bytes.toString('base64')));
    if (this.store.db.prepare('SELECT id FROM import_batches WHERE id=? AND user_id=?').get(id,userId)) return this.get(userId,id);
    const catalog = await this.ledger.catalog(token);
    let source: BillRow[];
    if (kind !== 'screenshot') source = await parseBill(bytes,kind,filename);
    else {
      const raw = z.object({items:z.array(z.object({type:z.number().int(),sourceAmount:z.number().int().safe(),time:z.number().int(),
        sourceAccountId:z.string(),categoryId:z.string(),comment:z.string(),originalSourceAccountName:z.string().default(''),
        originalCategoryName:z.string().default(''),originalSourceAccountCurrency:z.string().default('CNY')})).min(1).max(200)}).parse(
          await this.ledger.parseImport(token,bytes,'ai_image','screenshot.jpg'));
      source = raw.items.map((r,i)=>{
        const instant = new Date(r.time*1000);
        const date = Number.isFinite(instant.getTime()) ? chinaDate(instant) : '';
        return { identity:`screenshot:${id}:${i}`,type:r.type===3?'expense':r.type===2?'income':undefined,
        amountCents:r.sourceAmount,date,note:r.comment.slice(0,255),
        accountName:catalog.accounts.find(a=>a.id===r.sourceAccountId)?.name || r.originalSourceAccountName,
        categoryName:catalog.categories.find(c=>c.id===r.categoryId)?.name || r.originalCategoryName,
        blocked:![2,3].includes(r.type)||!centsSchema.min(1).safeParse(r.sourceAmount).success||!dateSchema.safeParse(date).success||r.originalSourceAccountCurrency!=='CNY' ? '转账、退款、外币或日期金额无效，当前跳过':'',
        source:r.comment.slice(0,350) }; });
    }
    const months = [...new Set(source.filter(r=>!r.blocked).map(r=>r.date!.slice(0,7)))];
    if (months.length>12) throw new AppError(400,'IMPORT_TOO_MANY_MONTHS','一次最多导入 12 个月，请缩短账单范围');
    const existing = (await Promise.all(months.map(m=>this.ledger.list(token,m)))).flat();
    const drafts:DraftRow[]=source.map((r,index)=>{
      const account=catalog.accounts.find(a=>a.name===r.accountName); const category=catalog.categories.find(c=>c.name===r.categoryName&&c.type===(r.type==='income'?1:2));
      const warnings:string[]=[]; if(!account)warnings.push('请选择记账账户'); if(!category)warnings.push('请选择收支分类');
      if(kind==='screenshot')warnings.push('AI 识别，请核对实付金额、日期和交易状态');
      const possibleDuplicate=existing.some(t=>t.date===r.date&&t.type===r.type&&t.amountCents===r.amountCents);
      if(possibleDuplicate)warnings.push('已有同日同额记录，疑似重复，请核对');
      const origin='import_'+this.store.hash(r.identity);
      const operation=this.store.db.prepare('SELECT state FROM operations WHERE user_id=? AND key=?').get(userId,origin);
      return {index,origin,source:r.source,possibleDuplicate,blocked:operation?'此来源交易已导入或待核对，请勿重复':r.blocked,
        warnings,draft:{type:r.type,amountCents:r.amountCents,date:r.date,accountId:account?.id||'',categoryId:category?.id||'',note:r.note}};
    });
    // All parsed drafts persist together; files themselves are never stored.
    this.store.db.exec('BEGIN IMMEDIATE');
    try {
      const added=this.store.db.prepare('INSERT OR IGNORE INTO import_batches VALUES(?,?,?,?,NULL)').run(id,userId,kind,Date.now());
      if(added.changes)for(const row of drafts)this.store.db.prepare('INSERT INTO import_rows(batch_id,idx,origin,draft) VALUES(?,?,?,?)').run(id,row.index,row.origin,JSON.stringify(row));
      this.store.db.exec('COMMIT');
    }catch(e){this.store.db.exec('ROLLBACK');throw e;}
    return this.get(userId,id);
  }
  async submit(userId:string,token:string,id:string,selection:z.infer<typeof importSelection>) {
    const batch=this.get(userId,id);
    const stable=JSON.stringify(selection.rows.slice().sort((a,b)=>a.index-b.index));
    const previous=this.store.db.prepare('SELECT selection FROM import_batches WHERE id=?').get(id)!;
    if(previous.selection!==null){if(previous.selection!==stable)throw new AppError(409,'IMPORT_FROZEN','此导入已确认，请刷新查看结果，不要重复导入');return batch;}
    const catalog=await this.ledger.catalog(token); const seen=new Set<number>();
    for(const row of selection.rows){
      const source=batch.rows[row.index] as DraftRow|undefined;
      if(!source||source.blocked||seen.has(row.index))throw new AppError(400,'INVALID_IMPORT_ROW','请重新核对可导入项目');
      seen.add(row.index);
      if(source.possibleDuplicate&&!row.acceptPossibleDuplicate)throw new AppError(409,'POSSIBLE_DUPLICATE','请先核对疑似重复记录');
      this.validate(catalog,row.input);
    }
    this.store.db.exec('BEGIN IMMEDIATE');
    try{
      const added=this.store.db.prepare('UPDATE import_batches SET selection=? WHERE id=? AND user_id=? AND selection IS NULL').run(stable,id,userId);
      if(added.changes)for(const row of selection.rows)this.store.db.prepare("UPDATE import_rows SET state='queued',input=? WHERE batch_id=? AND idx=? AND state='draft'")
        .run(JSON.stringify(row.input),id,row.index);
      else if(this.store.db.prepare('SELECT selection FROM import_batches WHERE id=?').get(id)!.selection!==stable)throw new AppError(409,'IMPORT_FROZEN','此导入已确认，请刷新查看结果');
      this.store.db.exec('COMMIT');
    }catch(e){this.store.db.exec('ROLLBACK');throw e;}
    return this.get(userId,id);
  }
  validate(catalog:Catalog,input:TransactionInput){
    if(!catalog.accounts.some(a=>a.id===input.accountId)||!catalog.categories.some(c=>c.id===input.categoryId&&c.type===(input.type==='income'?1:2)))
      throw new AppError(422,'INVALID_IMPORT_CATALOG','请选择当前可用的账户与对应收支分类');
  }
  retry(userId:string,id:string){this.get(userId,id);this.store.db.prepare("UPDATE import_rows SET state='queued',message=NULL WHERE batch_id=? AND state='failed'").run(id);return this.get(userId,id);}
  run():Promise<void>{if(this.running)return this.running;this.running=this.execute().finally(()=>{this.running=null;});return this.running;}
  private async execute(){
    const queue=this.store.db.prepare(`SELECT r.*,b.user_id FROM import_rows r JOIN import_batches b ON r.batch_id=b.id WHERE r.state='queued' ORDER BY b.created,r.idx`).all();
    for(const row of queue){
      const userId=String(row.user_id),id=String(row.batch_id),index=Number(row.idx),key=String(row.origin);
      const claimed=this.store.db.prepare("UPDATE import_rows SET state='processing' WHERE batch_id=? AND idx=? AND state='queued'").run(id,index);
      if(!claimed.changes)continue;
      let wrote=false;
      try{
        const token=this.store.binding(userId);if(!token)throw new AppError(409,'LEDGER_NOT_BOUND','账本未开通');
        const input=transactionSchema.parse(JSON.parse(String(row.input)));
        await this.ledger.validate(token,input);
        const digest=this.store.hash(JSON.stringify(input));
        const prior=this.store.previous(userId,key,digest);
        if(!prior){
          const raced=this.store.claim(userId,key,digest);
          if(!raced){wrote=true;const result=await this.ledger.create(token,input,`${userId}:${key}`);this.store.complete(userId,key,result);}
        }
        this.store.db.prepare("UPDATE import_rows SET state='done',message=NULL WHERE batch_id=? AND idx=?").run(id,index);
      }catch(error){
        const uncertain=(wrote&&!(error instanceof UpstreamError&&error.definitive))||(error instanceof AppError&&['WRITE_UNCERTAIN','KEY_REUSED'].includes(error.code));
        if(wrote&&!uncertain)this.store.reject(userId,key);
        this.store.db.prepare('UPDATE import_rows SET state=?,message=? WHERE batch_id=? AND idx=?').run(uncertain?'uncertain':'failed',
          uncertain?'结果待核对，不会自动重写':'未入账，请检查账户、分类或连接后重试',id,index);
      }
    }
  }
}
