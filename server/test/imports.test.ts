import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Imports, parseBill, importSelection } from '../src/imports.ts';
import { Store } from '../src/store.ts';
import { EzBookkeeping } from '../src/ezbookkeeping.ts';
import { AppError, UpstreamError } from '../src/errors.ts';
import { buildApp } from '../src/app.ts';
import { configSchema } from '../src/config.ts';
import type { TransactionInput } from '../src/domain.ts';

const key='31'.repeat(32);
const header='交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注';
const line=(id='wx1',amount='23.45',status='支付成功',direction='支出',product='午饭')=>`2026-11-29 12:30:00,正餐,测试店,${product},${direction},￥${amount},零钱,${status},${id},,/`;
const csv=(lines=[line()])=>Buffer.from('\uFEFF微信支付账单明细\n\n'+header+'\n'+lines.join('\n'));
function harness(path=':memory:') {
  const store=new Store(path,key);const user=store.user('alice');store.bind(user,'ledger','private-token');
  const ledger=new EzBookkeeping('http://unused.test');const writes:TransactionInput[]=[];
  ledger.catalog=async()=>({accounts:[{id:'1',name:'零钱',currency:'CNY'}],categories:[{id:'2',name:'正餐',type:2},{id:'3',name:'工资',type:1}]});
  ledger.list=async()=>[];ledger.validate=async()=>{};
  ledger.create=async(_token,input)=>{writes.push(input);return {...input,id:String(writes.length)};};
  const imports=new Imports(store,ledger);return {store,user,ledger,writes,imports};
}
const selection=(b:ReturnType<Imports['get']>,indices=[0])=>importSelection.parse({rows:indices.map(index=>({index,input:b.rows[index].draft}))});

test('payment CSV preserves cents, validates source, filters refunds/failures/transfers and duplicate transaction IDs',async()=>{
  const rows=await parseBill(csv([line(),line('wx2','5.01','已全额退款','收入'),line('wx3','1','交易关闭'),line('wx4','5','支付成功','/'),line(),line('wx5','0.01')]),'wechat','微信.csv');
  assert.equal(rows[0].amountCents,2345);assert.equal(rows[0].blocked,'');assert.equal(rows[5].amountCents,1);
  assert.ok(rows.slice(1,5).every(r=>r.blocked));
  assert.ok((await parseBill(csv([line('transfer','5','已转账','支出','转账')]),'wechat','bill.csv'))[0].blocked);
  for(const [bytes,kind,name] of [[csv(),'alipay','bill.csv'],[Buffer.from('a,b\n1,2'),'wechat','bill.csv'],[csv(),'wechat','bill.zip']] as const)
    await assert.rejects(parseBill(bytes,kind,name));
  await assert.rejects(parseBill(csv(Array.from({length:201},(_,i)=>line(String(i)))),'wechat','bill.csv'),(e:AppError)=>e.code==='TOO_MANY_IMPORT_ROWS');
  const alipay=Buffer.from('支付宝支付科技有限公司  电子客户回单\n交易时间,交易分类,交易对方,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,备注\n2026-11-29 10:20:00,正餐,测试店,午饭,支出,32.01,余额,交易成功,ali001,测试');
  assert.equal((await parseBill(alipay,'alipay','alipay.csv'))[0].amountCents,3201);
  assert.ok((await parseBill(csv([line('bad','1.234')]),'wechat','b.csv'))[0].blocked);
});

test('XLSX uses actual Excel dates, refuses formulas and invalid ZIP files',async()=>{
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet('账单');ws.addRow(['微信支付账单明细']);ws.addRow(header.split(','));
  ws.addRow([new Date('2026-11-29T12:30:00Z'),'正餐','测试店','午饭','支出',23.45,'零钱','支付成功','wx1','','/']);
  const bytes=Buffer.from(await wb.xlsx.writeBuffer());
  const rows=await parseBill(bytes,'wechat','bill.xlsx');assert.equal(rows[0].date,'2026-11-29');assert.equal(rows[0].amountCents,2345);
  ws.getCell('F3').value={formula:'1+1',result:2};
  await assert.rejects(parseBill(Buffer.from(await wb.xlsx.writeBuffer()),'wechat','bill.xlsx'));
  await assert.rejects(parseBill(Buffer.from('PK-not-a-zip'),'wechat','bad.xlsx'));
});

test('parse is read-only, isolated; confirmation freezes reviewed input and repeated files/orders never write twice',async()=>{
  const h=harness();try{
    const batch=await h.imports.prepare(h.user,'private-token',csv(),'wechat','bill.csv');
    assert.equal(h.writes.length,0);assert.equal(batch.rows[0].draft.amountCents,2345);
    const other=h.store.user('bob');assert.throws(()=>h.imports.get(other,batch.id),(e:AppError)=>e.status===404);
    const body=selection(batch);await h.imports.submit(h.user,'private-token',batch.id,body);
    await h.imports.run();await h.imports.run();assert.equal(h.writes.length,1);
    await h.imports.submit(h.user,'private-token',batch.id,body);assert.equal(h.writes.length,1);
    const again=await h.imports.prepare(h.user,'private-token',csv(),'wechat','bill.csv');assert.equal(again.counts.done,1);
    const overlap=await h.imports.prepare(h.user,'private-token',csv([line(),line('wx2')]),'wechat','overlap.csv');
    assert.ok(overlap.rows[0].blocked);assert.equal(overlap.rows[1].blocked,'');
    const changed=structuredClone(body);changed.rows[0].input.amountCents=3000;
    await assert.rejects(h.imports.submit(h.user,'private-token',batch.id,changed),(e:AppError)=>e.code==='IMPORT_FROZEN');
  }finally{h.store.close();}
});

test('duplicate warning requires explicit acknowledgement; unknown categories cannot be confirmed',async()=>{
  const h=harness();try{
    h.ledger.list=async()=>[{id:'9',type:'expense',amountCents:2345,date:'2026-11-29',accountId:'1',categoryId:'2',note:'existing'}];
    const b=await h.imports.prepare(h.user,'t',csv(),'wechat','bill.csv');assert.equal(b.rows[0].possibleDuplicate,true);
    const body=selection(b);await assert.rejects(h.imports.submit(h.user,'t',b.id,body),(e:AppError)=>e.code==='POSSIBLE_DUPLICATE');
    body.rows[0].acceptPossibleDuplicate=true;body.rows[0].input.categoryId='999';
    await assert.rejects(h.imports.submit(h.user,'t',b.id,body),(e:AppError)=>e.code==='INVALID_IMPORT_CATALOG');
    body.rows[0].input.categoryId='2';await h.imports.submit(h.user,'t',b.id,body);await h.imports.run();assert.equal(h.writes.length,1);
  }finally{h.store.close();}
});

test('partial queue retries definitive failures only and survives restart without replaying ambiguous writes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'wisebook-import-')),path=join(dir,'db.sqlite');const h=harness(path);
  try{
    const b=await h.imports.prepare(h.user,'t',csv([line('one','1'),line('two','2'),line('three','3')]),'wechat','bill.csv');
    h.ledger.create=async(_t,input)=>{h.writes.push(input);if(input.amountCents===200)throw new UpstreamError('rejected',true);if(input.amountCents===300)throw new UpstreamError('lost');return {...input,id:'1'};};
    await h.imports.submit(h.user,'t',b.id,selection(b,[0,1,2]));await h.imports.run();
    const state=h.imports.get(h.user,b.id);assert.equal(state.counts.done,1);assert.equal(state.counts.failed,1);assert.equal(state.counts.uncertain,1);h.store.close();
    const next=harness(path);try{
      next.imports.retry(h.user,b.id);await next.imports.run();assert.equal(next.writes.length,1);assert.equal(next.writes[0].amountCents,200);
      assert.equal(next.imports.get(h.user,b.id).counts.done,2);assert.equal(next.imports.get(h.user,b.id).counts.uncertain,1);
      next.imports.retry(h.user,b.id);await next.imports.run();assert.equal(next.writes.length,1);
    }finally{next.store.close();}
  }finally{try{h.store.close();}catch{}rmSync(dir,{recursive:true,force:true});}
});

test('multibill image delegates official AI import, validates date and blocks non-CNY/transfer rows without writes',async()=>{
  const h=harness();try{
    h.ledger.parseImport=async(_t,bytes,type)=>{assert.equal(type,'ai_image');assert.ok(bytes.length);return {items:[
      {type:3,sourceAmount:2345,time:1795926600,sourceAccountId:'1',categoryId:'2',comment:'午饭'},
      {type:4,sourceAmount:100,time:1795926600,sourceAccountId:'1',categoryId:'2',comment:'转账'},
      {type:3,sourceAmount:100,time:99999999999999,sourceAccountId:'1',categoryId:'2',comment:'invalid'}]};};
    const b=await h.imports.prepare(h.user,'t',Buffer.from('normalized-image'),'screenshot','bill.jpg');
    assert.equal(b.rows.length,3);assert.equal(b.rows[0].blocked,'');assert.ok(b.rows[1].blocked);assert.ok(b.rows[2].blocked);assert.equal(h.writes.length,0);
  }finally{h.store.close();}
});

test('multipart bill API authenticates before parsing and confines batch reads/confirmation to owner',async()=>{
  const h=harness();const app=await buildApp(configSchema.parse({NODE_ENV:'test',TOKEN_ENCRYPTION_KEY:key}),{store:h.store,ledger:h.ledger});
  const session=h.store.session(h.user),bob=h.store.user('bob');h.store.bind(bob,'bob','bob-token');const bobSession=h.store.session(bob);
  const payload=Buffer.concat([Buffer.from('--boundary\r\nContent-Disposition: form-data; name="file"; filename="bill.csv"\r\nContent-Type: text/csv\r\n\r\n'),csv(),Buffer.from('\r\n--boundary--\r\n')]);
  const headers={authorization:'Bearer '+session,'content-type':'multipart/form-data; boundary=boundary'};
  try{
    const unauth=await app.inject({method:'POST',url:'/api/imports/parse?kind=wechat',headers:{'content-type':headers['content-type']},payload});assert.equal(unauth.statusCode,401);
    const parsed=await app.inject({method:'POST',url:'/api/imports/parse?kind=wechat',headers,payload});assert.equal(parsed.statusCode,200,parsed.body);assert.equal(h.writes.length,0);
    const b=parsed.json();const forbidden=await app.inject({method:'GET',url:'/api/imports/'+b.id,headers:{authorization:'Bearer '+bobSession}});assert.equal(forbidden.statusCode,404);
    const confirm=await app.inject({method:'POST',url:'/api/imports/'+b.id+'/confirm',headers:{authorization:headers.authorization},payload:selection(b)});assert.equal(confirm.statusCode,200,confirm.body);
    assert.equal(confirm.json().counts.queued,1);await h.imports.run();assert.equal(h.writes.length,1);
  }finally{await app.close();}
});


test('racing overlapping batches with edited amounts do not misreport a different committed record as done',async()=>{
 const h=harness();try{
  const first=await h.imports.prepare(h.user,'t',csv(),'wechat','a.csv');
  const overlap=await h.imports.prepare(h.user,'t',csv([line(),line('next')]),'wechat','b.csv');
  const edited=selection(overlap);edited.rows[0].input.amountCents=9999;
  await h.imports.submit(h.user,'t',first.id,selection(first));await h.imports.submit(h.user,'t',overlap.id,edited);
  await h.imports.run();assert.equal(h.writes.length,1);assert.equal(h.imports.get(h.user,first.id).counts.done,1);
  assert.equal(h.imports.get(h.user,overlap.id).counts.done,0);assert.equal(h.imports.get(h.user,overlap.id).counts.uncertain,1);
 }finally{h.store.close();}
});
