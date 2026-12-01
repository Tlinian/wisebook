import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

type PageController = {
  toggleFeedback: () => void; submitFeedback: () => Promise<void>; inputFeedback:(e:unknown)=>void;
  data: Record<string, unknown>; active: boolean; pendingSubmission?: unknown;
  setData: (data: Record<string, unknown>) => void;
  load: () => Promise<void>; save: () => Promise<void>; signOut: () => Promise<void>; recognize: () => Promise<void>;
  toggleReport: () => Promise<void>; loadReport: () => Promise<void>; resetLedger: () => void;
  loadRecurring: () => Promise<void>; newRecurring: () => void; saveRecurring: () => Promise<void>;
  fillRecurring: (rule: unknown, pending: boolean) => void;
  recurringAction: (event: unknown) => Promise<void>;
  recognizeReceipt: () => Promise<void>;
  chooseReceipt: () => Promise<void>;
  displayImport: (b: unknown) => void; selectImportReady: () => void; confirmImport: () => Promise<void>;
  toggleImportRow: (e: unknown) => void; chooseImportFile: () => Promise<void>; parseImportFile: () => Promise<void>;
  editImportRow: (e: unknown) => void; acceptImportDuplicate: () => void; saveImportEdit: () => void;
};
function page(request: (...args: unknown[]) => Promise<unknown>, cache: Map<string, unknown>, logout = async () => {}) {
  let result: PageController | undefined;
  const script = readFileSync(new URL('../../apps/xhs-widget/pages/index/index.js', import.meta.url), 'utf8');
  vm.runInNewContext(script.replace(/^import \* as api from .*;\r?\n/, ''), {
    api: { request, logout, uploadImage: (file: string) => request('/api/drafts/image', file), uploadImport: (file: string, kind: string) => request('/api/imports/parse?kind='+kind, file) },
    Page: (definition: PageController) => { result = definition; },
    xhs: { getStorageSync: (key: string) => cache.get(key),
      chooseImage: () => Promise.resolve({ tempFilePaths: ['xhsfile://tmp/receipt.png'], tempFiles: [{ size: 100 }] }),
      chooseSystemFile: () => Promise.resolve({tempFiles:[{path:'xhsfile://tmp/bill.csv',fileName:'bill.csv',fileSize:200}]}),
      uploadFile: () => {},
      setStorageSync: (key: string, value: unknown) => cache.set(key, JSON.parse(JSON.stringify(value))),
      removeStorageSync: (key: string) => cache.delete(key),
      showModal: (options: { success: (result: { confirm: boolean }) => void }) => options.success({ confirm: true }) },
  });
  const controller = result!;
  controller.active = true;
  controller.setData = data => Object.assign(controller.data, data);
  return controller;
}
const dashboard = { expenseCents: 0, incomeCents: 0, todayExpenseCents: 0, remainingCents: null,
  dailyAvailableCents: null, budgetCents: null, transactions: [] };
const catalog = { accounts: [{ id: '1', name: '零钱' }], categories: [{ id: '2', name: '餐饮', type: 2 }] };

test('widget preserves a lost submission across reopening and scopes cached drafts by user', async () => {
  const cache = new Map<string, unknown>(); const writes: unknown[][] = [];
  let user = 'alice';
  const request = async (...args: unknown[]) => {
    const [url] = args;
    if (url === '/api/me') return { userId: user };
    if (url === '/api/catalog') return catalog;
    if (String(url).startsWith('/api/dashboard')) return dashboard;
    writes.push(args);
    throw new Error('connection lost');
  };
  const first = page(request, cache); await first.load(); first.data.amount = '32.01'; first.data.note = '午饭';
  await first.save(); assert.equal(first.data.pending, true);
  const reopened = page(request, cache); await reopened.load();
  assert.equal(reopened.data.amount, '32.01'); assert.equal(reopened.data.note, '午饭');
  await reopened.save();
  assert.equal(writes[0][3], writes[1][3]);
  assert.equal(JSON.stringify(writes[0][2]), JSON.stringify(writes[1][2]));
  assert.equal((writes[0][2] as { amountCents: number }).amountCents, 3201);
  user = 'bob'; const other = page(request, cache); await other.load();
  assert.equal(other.data.pending, false); assert.equal(other.data.amount, '');
});
test('a successful save followed by dashboard failure keeps the committed outcome', async () => {
  const cache = new Map<string, unknown>(); let committed = false;
  const request = async (...args: unknown[]) => {
    const [url] = args;
    if (url === '/api/me') return { userId: 'alice' };
    if (url === '/api/catalog') return catalog;
    if (url === '/api/transactions') { committed = true; return { id: '1' }; }
    if (committed) throw new Error('dashboard down');
    return dashboard;
  };
  const controller = page(request, cache); await controller.load(); controller.data.amount = '32';
  await controller.save();
  assert.equal(controller.data.pending, false); assert.equal(cache.size, 0);
  assert.equal(controller.data.amount, '');
  assert.match(String(controller.data.error), /已保存/);
});

test('incomplete ledger setup gives a retryable error and never shows an admin approval gate or another ledger', async () => {
  const paths: unknown[] = [];
  const controller = page(async (...args) => {
    paths.push(args[0]); return { userId: 'xhs-user', ledgerReady: false, authMethod: 'xhs' };
  }, new Map());
  await controller.load();
  assert.deepEqual(paths, ['/api/me']); assert.equal(controller.data.authState, 'loadFailed');
  assert.match(String(controller.data.error), /准备暂未完成/);
  assert.equal(controller.data.userId, 'xhs-user'); assert.equal(controller.data.authMethod, 'xhs');
  assert.equal(controller.data.remaining, '—'); assert.equal(controller.data.loading, false);
});

test('widget logout clears visible ledger data but retains unresolved submissions for that user', async () => {
  const cache = new Map<string, unknown>(); let offline = true;
  const controller = page(async (...args) => {
    if (args[0] === '/api/me') return { userId: 'alice', ledgerReady: true, authMethod: 'xhs' };
    if (args[0] === '/api/catalog') return catalog;
    if (String(args[0]).startsWith('/api/dashboard')) return dashboard;
    throw new Error('write response lost');
  }, cache, async () => { if (offline) throw new Error('offline'); });
  await controller.load(); controller.data.amount = '32.01'; await controller.save();
  assert.equal(controller.data.pending, true);
  await controller.signOut(); assert.equal(controller.data.authState, 'ready');
  offline = false; await controller.signOut();
  assert.equal(controller.data.authState, 'anonymous'); assert.equal(controller.data.userId, '');
  assert.equal(controller.data.amount, ''); assert.equal((controller.data.accounts as unknown[]).length, 0);
  assert.ok(cache.has('wisebook.pending.v1.alice'));
});

test('widget explains the remaining day count and accounts for cents that cannot be evenly divided', async () => {
  let balance = 10000;
  const controller = page(async (...args) => {
    if (args[0] === '/api/me') return { userId: 'alice' };
    if (args[0] === '/api/catalog') return catalog;
    return { ...dashboard, remainingCents: balance, remainingDays: 2, dailyAvailableCents: Math.floor(balance / 2) };
  }, new Map());
  await controller.load();
  assert.equal(controller.data.remainingDays, 2); assert.equal(controller.data.dailyAvailable, '50.00');
  assert.equal(controller.data.dailyApprox, false);
  balance = 6799; await controller.load();
  assert.equal(controller.data.dailyAvailable, '33.99'); assert.equal(controller.data.dailyApprox, true);
  assert.equal(controller.data.dailyRemainder, '0.01');
});

test('AI results only fill a reviewable draft and require missing account/category selection before any write', async () => {
  const calls: unknown[][] = [];
  const controller = page(async (...args) => {
    calls.push(args);
    if (args[0] === '/api/me') return { userId: 'alice' };
    if (args[0] === '/api/catalog') return catalog;
    if (args[0] === '/api/drafts/text') return { draft: { type: 'expense', amountCents: 3201,
      date: '2026-11-29', note: '午饭', accountId: '', categoryId: '' }, warnings: ['请选择账户和分类'], needsConfirmation: true };
    if (args[0] === '/api/transactions') return { id: '1' };
    return dashboard;
  }, new Map());
  await controller.load(); controller.data.text = '午饭32.01元'; await controller.recognize();
  assert.equal(controller.data.amount, '32.01'); assert.equal(controller.data.aiDraft, true);
  assert.equal(controller.data.aiSource, '午饭32.01元');
  assert.equal(controller.data.accountIndex, 0); assert.equal(controller.data.categoryIndex, 0);
  assert.match(String(controller.data.notice), /尚未入账/);
  assert.equal(calls.filter(c => c[0] === '/api/transactions').length, 0);
  await controller.save(); assert.match(String(controller.data.error), /请选择/);
  assert.equal(calls.filter(c => c[0] === '/api/transactions').length, 0);
  controller.data.accountIndex = 1; controller.data.categoryIndex = 1;
  await controller.save(); assert.equal(calls.filter(c => c[0] === '/api/transactions').length, 1);
  const payload = calls.find(c => c[0] === '/api/transactions')![2] as { amountCents: number; accountId: string; categoryId: string };
  assert.equal(payload.amountCents, 3201); assert.equal(payload.accountId, '1'); assert.equal(payload.categoryId, '2');
  assert.equal(controller.data.aiDraft, false);
});

test('AI failure leaves the existing manual draft unchanged and sends no write', async () => {
  const controller = page(async (...args) => {
    if (args[0] === '/api/me') return { userId: 'alice' };
    if (args[0] === '/api/catalog') return catalog;
    if (args[0] === '/api/drafts/text') throw new Error('AI unavailable');
    if (args[0] === '/api/transactions') throw new Error('Unexpected write');
    return dashboard;
  }, new Map());
  await controller.load(); controller.data.amount = '18.80'; controller.data.note = '原记录'; controller.data.text = '午饭32元';
  await controller.recognize();
  assert.equal(controller.data.amount, '18.80'); assert.equal(controller.data.note, '原记录');
  assert.equal(controller.data.recognizing, false); assert.equal(controller.data.pending, false);
  assert.equal(controller.data.error, 'AI unavailable');
});

const monthly = { incomeCents: 0, expenseCents: 3101, netCents: -3101, transactionCount: 1, expenseCount: 1, incomeCount: 0,
  budgetCents: 10000, budgetUsedPercent: 31, remainingCents: 6899,
  categories: [{ id: '2', name: '正餐', amountCents: 3101, percent: 100 }], daily: [{ date: '2026-11-29', amountCents: 3101 }],
  topCategory: { name: '正餐' }, largestExpense: { amountCents: 3101, date: '2026-11-29', categoryName: '正餐' } };
test('report loads on expansion, contains failures, and drops a response after logout/account reset', async () => {
  let calls = 0; let fail = false; let resolveReport: ((data: unknown) => void) | undefined;
  const controller = page(async () => { calls++; if (fail) throw new Error('report offline');
    if (calls === 3) return new Promise(resolve => { resolveReport = resolve; });
    return monthly;
  }, new Map());
  controller.data.userId = 'alice'; await controller.toggleReport();
  assert.equal(calls, 1); assert.equal(controller.data.reportOpen, true);
  assert.equal((controller.data.report as { expense: string }).expense, '31.01');
  await controller.toggleReport(); assert.equal(controller.data.reportOpen, false);
  await controller.toggleReport(); assert.equal(calls, 1);
  fail = true; await controller.loadReport(); assert.equal(controller.data.report, null);
  assert.equal(controller.data.reportError, 'report offline'); assert.equal(controller.data.reportLoading, false);
  fail = false; const pending = controller.loadReport(); controller.resetLedger(); resolveReport!(monthly); await pending;
  assert.equal(controller.data.report, null); assert.equal(controller.data.reportOpen, false);
});

test('fixed expense settings preserve a lost create across reopening and do not duplicate the template', async () => {
  const cache = new Map<string, unknown>(); const writes: unknown[][] = []; let saved: Record<string, unknown> | null = null;
  const request = async (...args: unknown[]) => {
    if (args[0] === '/api/me') return { userId: 'alice' };
    if (args[0] === '/api/catalog') return catalog;
    if (String(args[0]).startsWith('/api/dashboard')) return dashboard;
    if (args[0] === '/api/recurring-expenses' && args[1] === 'POST') {
      writes.push(args); saved = args[2] as Record<string, unknown>; throw new Error('response lost');
    }
    return { items: [] };
  };
  const first = page(request, cache); await first.load(); first.newRecurring();
  Object.assign(first.data, { recName: '话费', recAmount: '39.01', recAccountIndex: 1, recCategoryIndex: 1 });
  await first.saveRecurring(); assert.equal(first.data.recPending, true);
  const reopened = page(request, cache); await reopened.load(); await reopened.loadRecurring();
  assert.equal(reopened.data.recAmount, '39.01'); assert.equal(reopened.data.recPending, true);
  await reopened.saveRecurring();
  assert.equal(writes.length, 2); assert.equal(JSON.stringify(writes[0][2]), JSON.stringify(writes[1][2]));
  const reconciled = page(async (...args) => args[0] === '/api/recurring-expenses'
    ? { items: [{ ...saved, runs: [{ month: '2026-11', state: 'done' }] }] } : request(...args), cache);
  await reconciled.load(); await reconciled.loadRecurring();
  assert.equal(reconciled.data.recPending, false); assert.equal(cache.has('wisebook.recurring.pending.v1.alice'), false);
  assert.equal((reconciled.data.recurringItems as unknown[]).length, 1);
});

test('fixed expense responses are discarded after reset and unresolved settings do not cross user accounts', async () => {
  const cache = new Map<string, unknown>([['wisebook.recurring.pending.v1.alice', { id: 'fixed_alice_00001', ...{
    name: '话费', amountCents: 3901, accountId: '1', categoryId: '2', day: 1, startMonth: '2026-11' } }]]);
  let finish!: (value: unknown) => void;
  const controller = page(async () => new Promise(resolve => { finish = resolve; }), cache);
  controller.data.userId = 'alice'; const pending = controller.loadRecurring();
  controller.resetLedger(); controller.data.userId = 'bob';
  finish({ items: [{ id: 'alice-rule', runs: [] }] }); await pending;
  assert.equal((controller.data.recurringItems as unknown[]).length, 0);
  controller.newRecurring(); assert.equal(controller.data.recName, ''); assert.equal(controller.data.recPending, false);
});

test('pause and resume use native-compatible POST and refresh persisted state; failure unlocks the action', async () => {
  let enabled = true; let fail = false; const writes: unknown[][] = [];
  const item = { id: 'fixed_phone_00001', name: '话费', amountCents: 1800, day: 1,
    accountId: '1', categoryId: '2', startMonth: '2026-11', runs: [] };
  const controller = page(async (...args) => {
    if (String(args[0]).endsWith('/state')) {
      writes.push(args); assert.equal(args[1], 'POST');
      if (fail) throw new Error('请求未完成，请稍后再试');
      enabled = (args[2] as { enabled: boolean }).enabled; return { success: true };
    }
    return { items: [{ ...item, enabled }] };
  }, new Map());
  controller.data.userId = 'alice'; await controller.loadRecurring();
  const event = { currentTarget: { dataset: { id: item.id, action: 'toggle' } } };
  await controller.recurringAction(event);
  assert.equal(enabled, false); assert.equal((controller.data.recurringItems as { enabled: boolean }[])[0].enabled, false);
  assert.match(String(controller.data.notice), /已暂停/); assert.equal(controller.data.recBusy, false);
  await controller.recurringAction(event);
  assert.equal(enabled, true); assert.match(String(controller.data.notice), /已恢复/);
  fail = true; await controller.recurringAction(event);
  assert.equal(enabled, true); assert.equal(controller.data.recBusy, false);
  assert.match(String(controller.data.recurringError), /请求未完成/); assert.equal(writes.length, 3);
});

test('image recognition generates only an editable draft, preserves manual form on failure and discards stale account responses', async () => {
  const requests: unknown[][] = []; let fail = false; let finish: ((value: unknown) => void) | undefined;
  const result = { draft: { type: 'expense', amountCents: 2345, date: '2026-11-29', accountId: '', categoryId: '', note: '午饭' }, warnings: ['请核对实付金额'] };
  const controller = page(async (...args) => {
    requests.push(args);
    if (fail) throw new Error('image unavailable');
    if (requests.length === 3) return new Promise(resolve => { finish = resolve; });
    return result;
  }, new Map());
  Object.assign(controller.data, { userId: 'alice', imagePath: 'xhsfile://tmp/receipt.png', accounts: catalog.accounts,
    allCategories: catalog.categories, amount: '18.00' });
  await controller.recognizeReceipt();
  assert.equal(controller.data.amount, '23.45'); assert.equal(controller.data.accountIndex, 0);
  assert.equal(controller.data.aiDraft, true); assert.match(String(controller.data.notice), /尚未入账/);
  assert.ok(requests.every(r => r[0] === '/api/drafts/image'));
  fail = true; controller.data.amount = '39.01'; await controller.recognizeReceipt();
  assert.equal(controller.data.amount, '39.01'); assert.equal(controller.data.recognizing, false);
  fail = false; const pending = controller.recognizeReceipt();
  controller.resetLedger(); controller.data.userId = 'bob'; finish!(result); await pending;
  assert.equal(controller.data.amount, ''); assert.equal(controller.data.imagePath, ''); assert.equal(controller.data.aiDraft, false);
});

test('image picker supports Promise-only clients and choosing an image does not upload it', async () => {
  let calls = 0; const controller = page(async () => { calls++; }, new Map());
  Object.assign(controller.data, { userId: 'alice', loading: false });
  await controller.chooseReceipt();
  assert.equal(controller.data.imagePath, 'xhsfile://tmp/receipt.png');
  assert.equal(controller.data.choosingImage, false); assert.equal(calls, 0);
});

const batchFixture = () => ({id:'a'.repeat(64),kind:'wechat',created:1,submitted:false,counts:{total:3,done:0,queued:0,uncertain:0,failed:0},rows:[
  {index:0,draft:{type:'expense',amountCents:2345,date:'2026-11-29',accountId:'1',categoryId:'2',note:'lunch'},warnings:[],blocked:'',state:'draft',possibleDuplicate:false},
  {index:1,draft:{type:'expense',amountCents:100,date:'2026-11-29',accountId:'1',categoryId:'2',note:'duplicate'},warnings:['疑似重复'],blocked:'',state:'draft',possibleDuplicate:true},
  {index:2,draft:{type:'income',amountCents:300,date:'2026-11-29'},warnings:[],blocked:'退款跳过',state:'draft'}]});
test('import review selects only eligible rows, requires duplicate acknowledgement and preserves exact confirmation after a lost reply',async()=>{
  const cache=new Map<string,unknown>(),writes:unknown[]=[];
  const c=page(async(...args)=>{writes.push(args[2]);throw new Error('lost');},cache);
  Object.assign(c.data,{userId:'alice',accounts:catalog.accounts,allCategories:catalog.categories});
  c.displayImport(batchFixture());assert.equal(c.data.importSelected,1);assert.equal(c.data.importExpense,'23.45');
  c.toggleImportRow({currentTarget:{dataset:{index:1}}});assert.equal(c.data.importSelected,1);
  await c.confirmImport();assert.equal(c.data.importPending,true);assert.equal(writes.length,1);
  const next=page(async(...args)=>{writes.push(args[2]);throw new Error('lost');},cache);Object.assign(next.data,{userId:'alice',accounts:catalog.accounts,allCategories:catalog.categories});
  next.displayImport(batchFixture());await next.confirmImport();assert.equal(JSON.stringify(writes[0]),JSON.stringify(writes[1]));
  const other=page(async()=>{},cache);Object.assign(other.data,{userId:'bob',accounts:catalog.accounts,allCategories:catalog.categories});other.displayImport(batchFixture());assert.equal(other.data.importPending,false);
});
test('native system file picker supports Promise-only clients, no upload before explicit parse and stale responses are discarded',async()=>{
  const calls:unknown[]=[];let release!:(b:unknown)=>void;
  const c=page(async(...args)=>{calls.push(args[0]);return new Promise(resolve=>{release=resolve;});},new Map());c.data.userId='alice';
  await c.chooseImportFile();assert.equal(calls.length,0);assert.equal((c.data.importFile as {name:string}).name,'bill.csv');
  const pending=c.parseImportFile();await new Promise(r=>setImmediate(r));c.resetLedger();c.data.userId='bob';release(batchFixture());await pending;
  assert.equal(c.data.importBatch,null);assert.equal((c.data.importRows as unknown[]).length,0);
});

test('feedback retry persists the same request after reopening, isolates users and needs no ledger',async()=>{
 const cache=new Map<string,unknown>(),writes:unknown[]=[];let offline=true;
 const request=async(...args:unknown[])=>{assert.equal(args[0],'/api/feedback');writes.push(args[2]);if(offline)throw new Error('offline');return {id:'saved'};};
 const c=page(request,cache);c.data.userId='alice';c.data.feedbackContent='增加搜索';c.data.feedbackContact='test@example.com';
 await c.submitFeedback();assert.equal(c.data.feedbackPending,true);assert.equal(c.data.feedbackContent,'增加搜索');
 const reopened=page(request,cache);reopened.data.userId='alice';reopened.toggleFeedback();assert.equal(reopened.data.feedbackContent,'增加搜索');
 offline=false;await reopened.submitFeedback();assert.equal(JSON.stringify(writes[0]),JSON.stringify(writes[1]));assert.equal(reopened.data.feedbackPending,false);assert.equal(reopened.data.feedbackContent,'');assert.match(String(reopened.data.feedbackNotice),/已收到/);
 const bob=page(request,cache);bob.data.userId='bob';bob.toggleFeedback();assert.equal(bob.data.feedbackContent,'');
});
test('feedback ignores stale account responses and empty input never sends a request',async()=>{
 let release!:(value:unknown)=>void,writes=0;const cache=new Map<string,unknown>();
 const c=page(async()=>{writes++;return new Promise(r=>{release=r;});},cache);c.data.userId='alice';
 await c.submitFeedback();assert.equal(writes,0);assert.match(String(c.data.feedbackError),/填写/);
 c.data.feedbackContent='feature';const pending=c.submitFeedback();await new Promise(r=>setImmediate(r));c.resetLedger();c.data.userId='bob';release({id:'saved'});await pending;
 assert.equal(c.data.feedbackContent,'');assert.equal(c.data.feedbackNotice,'');assert.equal(c.data.feedbackBusy,false);
});
