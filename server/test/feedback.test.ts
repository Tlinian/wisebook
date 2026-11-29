import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { Store } from '../src/store.ts';
import { FeedbackBox,feedbackSchema } from '../src/feedback.ts';
import { buildApp } from '../src/app.ts';
import { configSchema } from '../src/config.ts';
import { EzBookkeeping } from '../src/ezbookkeeping.ts';
import { AppError } from '../src/errors.ts';
const encryptionKey='ad'.repeat(32),adminKey='test-feedback-admin-'.repeat(3);
const body={requestId:'feedback-test-00000001',content:'希望增加分类搜索\n还有夜间模式',contact:'test@example.com'};

test('feedback persists without a ledger binding, scopes duplicate keys by user and limits new submissions per hour',()=>{
 const dir=mkdtempSync(join(tmpdir(),'wisebook-feedback-')),path=join(dir,'db.sqlite');
 let store=new Store(path,encryptionKey);
 try{
  const alice=store.user('alice'),bob=store.user('bob'),box=new FeedbackBox(store);
  const first=box.submit(alice,feedbackSchema.parse(body),10000000);
  assert.deepEqual(box.submit(alice,body,10000001),first);
  assert.throws(()=>box.submit(alice,{...body,content:'different'}),(e:AppError)=>e.code==='FEEDBACK_CONFLICT');
  const other=box.submit(bob,body,10000002);assert.notEqual(first.id,other.id);
  for(let i=2;i<=5;i++)box.submit(alice,{...body,requestId:'feedback-test-0000000'+i},10000003+i);
  assert.throws(()=>box.submit(alice,{...body,requestId:'feedback-test-00000006'},10000020),(e:AppError)=>e.status===429);
  assert.equal(box.list('new',1).total,6);box.update(first.id,'done');assert.equal(box.list('done',1).total,1);
  store.close();store=new Store(path,encryptionKey);const reopened=new FeedbackBox(store);
  assert.equal(reopened.list('all',1).counts.pending,5);assert.equal(reopened.list('done',1).items[0].content,body.content);
  assert.equal(reopened.submit(alice,{...body,requestId:'feedback-test-00000006'},13600030).status,'new');
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('feedback API rejects anonymous/invalid data, admin key is separate from user sessions and list/state require authorization',async()=>{
 const store=new Store(':memory:',encryptionKey),user=store.user('xhs:test:user'),session=store.session(user);
 const ledger=new EzBookkeeping('http://unused.test',async()=>{throw new Error('Feedback must not call ledger');});
 const app=await buildApp(configSchema.parse({NODE_ENV:'test',TOKEN_ENCRYPTION_KEY:encryptionKey,FEEDBACK_ADMIN_TOKEN:adminKey}),{store,ledger});
 const headers={authorization:'Bearer '+session},admin={authorization:'Bearer '+adminKey};
 try{
  assert.equal((await app.inject({method:'POST',url:'/api/feedback',payload:body})).statusCode,401);
  for(const value of [{...body,content:'  '},{...body,content:'x'.repeat(1001)},{...body,contact:'x'.repeat(101)},{...body,userId:'spoof'}]){
   assert.equal((await app.inject({method:'POST',url:'/api/feedback',headers,payload:value})).statusCode,400);
  }
  const first=await app.inject({method:'POST',url:'/api/feedback',headers,payload:body});assert.equal(first.statusCode,200,first.body);
  const again=await app.inject({method:'POST',url:'/api/feedback',headers,payload:body});assert.deepEqual(first.json(),again.json());
  const id=first.json().id;
  for(const authorization of [undefined,headers.authorization,'Bearer wrong-key']){
   const h=authorization?{authorization}:{};
   assert.equal((await app.inject({url:'/api/admin/feedback',headers:h})).statusCode,401);
   assert.equal((await app.inject({method:'POST',url:'/api/admin/feedback/'+id+'/state',headers:h,payload:{status:'done'}})).statusCode,401);
  }
  const list=await app.inject({url:'/api/admin/feedback?status=new&page=1',headers:admin});assert.equal(list.statusCode,200,list.body);assert.equal(list.json().total,1);
  assert.equal(list.json().items[0].userId,user);assert.equal(list.json().items[0].content,body.content);
  assert.equal((await app.inject({method:'POST',url:'/api/admin/feedback/'+id+'/state',headers:admin,payload:{status:'done'}})).statusCode,200);
  assert.equal((await app.inject({url:'/api/admin/feedback?status=done',headers:admin})).json().total,1);
  assert.equal((await app.inject({method:'POST',url:'/api/admin/feedback/'+id+'/state',headers:admin,payload:{status:'new'}})).statusCode,200);
  assert.equal((await app.inject({method:'POST',url:'/api/admin/feedback/'+id+'/state',headers:admin,payload:{status:'delete'}})).statusCode,400);
  assert.equal((await app.inject({url:'/api/admin/feedback?page=-1',headers:admin})).statusCode,400);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM operations').get()!.n,0);
  const html=await app.inject('/admin/feedback');assert.equal(html.statusCode,200);assert.match(String(html.headers['content-security-policy']),/frame-ancestors 'none'/);
  assert.ok(!html.body.includes(adminKey));assert.ok(!html.body.includes(body.content));assert.equal(html.headers['cache-control'],'no-store');
  assert.ok(!html.body.includes('\r'),'Serve normalized LF HTML so browser CSP hashes match on Windows');
  const script=html.body.match(/<script>([\s\S]*?)<\/script>/)![1];new Script(script);
  for(const tag of ['script','style']){
   const inline=html.body.match(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>'))![1].replace(/\r\n?/g,'\n');
   assert.ok(String(html.headers['content-security-policy']).includes(createHash('sha256').update(inline).digest('base64')),tag+' CSP must match browser-normalized text');
  }
 }finally{await app.close();}
});

test('admin disabled by default; feedback remains accepted and supports pagination',async()=>{
 const store=new Store(':memory:',encryptionKey),user=store.user('alice'),box=new FeedbackBox(store);
 const app=await buildApp(configSchema.parse({NODE_ENV:'test',TOKEN_ENCRYPTION_KEY:encryptionKey}),{store});
 try{
  assert.equal((await app.inject('/api/admin/feedback')).statusCode,503);
  for(let i=0;i<32;i++)box.submit(user,{...body,requestId:'feedback-pagination-'+i},i*3600001);
  assert.equal(box.list('all',1).items.length,30);assert.equal(box.list('all',2).items.length,2);
  assert.equal(box.list('all',2).items[0].request_key,undefined);
  assert.throws(()=>box.update('missing','done'),(e:AppError)=>e.status===404);
 }finally{await app.close();}
});
