import * as api from '../../lib/api.js';
const PENDING_STORAGE = 'wisebook.pending.v1';
function chinaDate() { return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); }
function money(cents) { return cents === null || cents === undefined ? '—' : (cents / 100).toFixed(2); }
function parseCents(value) {
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value)) throw new Error('请输入最多两位小数的金额');
  const parts = value.split('.');
  const result = Number(parts[0]) * 100 + Number(((parts[1] || '') + '00').slice(0, 2));
  if (result > 1000000000) throw new Error('金额超出范围');
  return result;
}
function key() { return 'wb_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2); }
function followingMonth(month) { const parts = month.split('-').map(Number); return new Date(Date.UTC(parts[0], parts[1], 1)).toISOString().slice(0, 7); }
function confirmAction(title, content) { return new Promise(resolve => xhs.showModal({ title, content,
  success: result => resolve(!!result.confirm), fail: () => resolve(false) })); }
Page({
  data: {
    feedbackOpen: false, feedbackContent: '', feedbackContact: '', feedbackBusy: false, feedbackPending: false, feedbackError: '', feedbackNotice: '',
    month: chinaDate().slice(0, 7), date: chinaDate(), type: 'expense', amount: '', note: '', text: '',
    accounts: [], accountNames: [], accountIndex: 0, categories: [], categoryNames: [], categoryIndex: 0,
    allCategories: [], transactions: [], budgetAmount: '', loading: true, saving: false,
    recognizing: false, choosingImage: false, imagePath: '', imageName: '',
    budgetSaving: false, error: '', notice: '', pending: false, aiDraft: false, aiSource: '', recognitionWarnings: '',
    authState: 'checking', authMethod: '', userId: '', signingOut: false,
    expense: '—', income: '—', today: '—', remaining: '—', dailyAvailable: '—', budget: '未设置',
    remainingDays: null, dailyApprox: false, dailyRemainder: '0.00',
    reportOpen: false, reportMonth: chinaDate().slice(0, 7), report: null, reportLoading: false, reportError: '',
    importOpen: false, importBusy: false, importError: '', importKind: 'wechat', importFile: null, importBatch: null,
    importRows: [], importVisible: [], importRecent: [], importPage: 0, importPages: 0, importEditing: -1, importEdit: null,
    importSelected: 0, importExpense: '0.00', importIncome: '0.00', importPending: false,
    importAccount: 0, importExpenseCategory: 0, importIncomeCategory: 0, importExpenseNames: [], importIncomeNames: [],
    recurringOpen: false, recurringItems: [], recurringLoading: false, recurringError: '', recBusy: false,
    recFormOpen: false, recEditingId: '', recName: '', recAmount: '', recDayIndex: 0,
    recDays: Array.from({ length: 31 }, (_, i) => '每月 ' + (i + 1) + ' 日'),
    recStartMonth: chinaDate().slice(0, 7), recNextMonth: followingMonth(chinaDate().slice(0, 7)),
    recAccountIndex: 0, recCategoryIndex: 0, recCategories: [], recCategoryNames: [], recPending: false
  },
  onLoad() {
    this.active = true;
    this.pendingSubmission = null;
    if (api.hasSession()) this.load();
    else this.setData({ authState: 'anonymous', loading: false });
  },
  onUnload() { this.active = false; },
  resetLedger() {
    this.reportRequestId = (this.reportRequestId || 0) + 1;
    this.recurringRequestId = (this.recurringRequestId || 0) + 1;
    this.imageRequestId = (this.imageRequestId || 0) + 1;
    this.importRequestId = (this.importRequestId || 0) + 1;
    this.pendingFeedback = null;
    this.pendingImport = null;
    this.pendingRecurring = null;
    this.pendingSubmission = null;
    this.storageKey = null;
    this.setData({ feedbackOpen: false, feedbackContent: '', feedbackContact: '', feedbackBusy: false, feedbackPending: false, feedbackError: '', feedbackNotice: '', accounts: [], accountNames: [], categories: [], categoryNames: [], allCategories: [],
      transactions: [], accountIndex: 0, categoryIndex: 0, pending: false, amount: '', note: '', text: '', aiDraft: false, aiSource: '', recognitionWarnings: '',
      imagePath: '', imageName: '', choosingImage: false, recognizing: false,
      importOpen: false, importBusy: false, importError: '', importFile: null, importBatch: null, importRows: [], importVisible: [], importRecent: [], importPending: false, importEditing: -1, importEdit: null,
      budgetAmount: '', expense: '—', income: '—', today: '—', remaining: '—', dailyAvailable: '—', budget: '未设置',
      remainingDays: null, dailyApprox: false, dailyRemainder: '0.00',
      reportOpen: false, reportMonth: chinaDate().slice(0, 7), report: null, reportLoading: false, reportError: '',
      recurringOpen: false, recurringItems: [], recurringLoading: false, recurringError: '', recBusy: false,
      recFormOpen: false, recEditingId: '', recName: '', recAmount: '', recPending: false,
      recAccountIndex: 0, recCategoryIndex: 0, recCategories: [], recCategoryNames: [] });
  },
  async signIn() {
    if (this.data.loading || this.data.signingOut) return;
    this.resetLedger();
    this.setData({ authState: 'authenticating', loading: true, error: '', notice: '' });
    try {
      await api.login();
      if (this.active) await this.load();
    } catch (error) {
      if (this.active) this.setData({ authState: 'anonymous', loading: false, error: error.message });
    }
  },
  async signOut() {
    if (this.data.loading || this.data.saving || this.data.recognizing || this.data.choosingImage || this.data.budgetSaving || this.data.signingOut || this.data.recBusy || this.data.importBusy || this.data.feedbackBusy) return;
    this.setData({ signingOut: true, error: '' });
    try {
      await api.logout();
      if (!this.active) return;
      this.resetLedger();
      this.setData({ authState: 'anonymous', authMethod: '', userId: '', notice: '已退出登录。' });
    } catch (error) { if (this.active) this.setData({ error: error.message }); }
    finally { if (this.active) this.setData({ signingOut: false }); }
  },
  async load() {
    this.setData({ loading: true, authState: 'checking', error: '' });
    try {
      const me = await api.request('/api/me');
      if (!this.active) return;
      if (me.userId !== this.data.userId) this.resetLedger();
      this.setData({ userId: me.userId, authMethod: me.authMethod || '' });
      if (me.ledgerReady === false) {
        this.resetLedger();
        this.setData({ authState: 'unbound' });
        return;
      }
      this.storageKey = PENDING_STORAGE + '.' + me.userId;
      this.pendingSubmission = xhs.getStorageSync(this.storageKey) || null;
      const catalog = await api.request('/api/catalog');
      if (!this.active) return;
      this.setData({ accounts: catalog.accounts, accountNames: ['请选择账户'].concat(catalog.accounts.map(a => a.name)),
        accountIndex: catalog.accounts.length ? 1 : 0,
        allCategories: catalog.categories });
      const pending = this.pendingSubmission && this.pendingSubmission.body;
      this.selectCategories(pending ? pending.type : this.data.type);
      this.setData({ pending: !!pending });
      if (pending) this.setData({ amount: money(pending.amountCents), date: pending.date, note: pending.note,
        accountIndex: this.data.accounts.findIndex(a => a.id === pending.accountId) + 1,
        categoryIndex: this.data.categories.findIndex(c => c.id === pending.categoryId) + 1 });
      await this.refresh();
      if (this.active) this.setData({ authState: 'ready' });
    } catch (error) {
      if (this.active) {
        this.resetLedger();
        this.setData({ error: error.message, authState: error.status === 401 ? 'anonymous' : 'loadFailed' });
      }
    }
    finally { if (this.active) this.setData({ loading: false }); }
  },
  async refresh() {
    const result = await api.request('/api/dashboard?month=' + this.data.month);
    if (!this.active) return;
    const categoryNames = {};
    this.data.allCategories.forEach(c => { categoryNames[c.id] = c.name; });
    const remainingDays = Number.isInteger(result.remainingDays) && result.remainingDays > 0 ? result.remainingDays : null;
    const remainder = result.remainingCents >= 0 && Number.isInteger(result.dailyAvailableCents) && remainingDays !== null
      ? result.remainingCents - result.dailyAvailableCents * remainingDays : 0;
    this.setData({ expense: money(result.expenseCents), income: money(result.incomeCents),
      today: money(result.todayExpenseCents), remaining: money(result.remainingCents),
      remainingDays, dailyApprox: remainder > 0, dailyRemainder: money(Math.max(0, remainder)),
      dailyAvailable: money(result.dailyAvailableCents), budget: result.budgetCents === null ? '未设置' : money(result.budgetCents),
      budgetAmount: result.budgetCents === null ? '' : money(result.budgetCents),
      transactions: result.transactions.map(t => Object.assign({}, t, {
        amount: money(t.amountCents), sign: t.type === 'expense' ? '−' : '+', categoryName: categoryNames[t.categoryId] || '其他'
      })) });
    this.setData({ report: null });
    if (this.data.reportOpen) await this.loadReport();
  },
  async toggleImports() {
    if (this.data.importBusy) return;
    this.setData({ importOpen: !this.data.importOpen });
    if (this.data.importOpen) await this.loadImports();
  },
  async loadImports() {
    const user = this.data.userId;
    try {
      const result = await api.request('/api/imports');
      if (!this.active || user !== this.data.userId) return;
      this.setData({ importRecent: result.items.map(r => Object.assign({}, r, {
        label: ({wechat:'微信账单',alipay:'支付宝账单',screenshot:'多笔截图'})[r.kind] + ' · ' +
          new Date(r.created + 8 * 3600000).toISOString().slice(0,16).replace('T',' ') + (r.submitted ? ' · 已确认' : ' · 待核对')
      })), importExpenseNames: ['请选择支出分类'].concat(this.data.allCategories.filter(c=>c.type===2).map(c=>c.name)),
      importIncomeNames: ['请选择收入分类'].concat(this.data.allCategories.filter(c=>c.type===1).map(c=>c.name)) });
    } catch(e) { if(this.active && user===this.data.userId)this.setData({importError:e.message}); }
  },
  changeImportKind(e) {
    if(this.data.importBusy)return;
    this.setData({importKind:e.currentTarget.dataset.kind, importFile:null, importError:''});
  },
  async chooseImportFile() {
    if(this.data.importBusy)return;
    const user=this.data.userId, kind=this.data.importKind;
    const serial=(this.importRequestId||0)+1; this.importRequestId=serial;
    this.setData({importBusy:true,importError:''});
    try {
      const result=await new Promise((resolve,reject)=>{
        const options={success:resolve,fail:reject};
        const pending=kind==='screenshot' ? xhs.chooseImage(Object.assign(options,{count:1,sizeType:['compressed'],sourceType:['album','camera']})) :
          xhs.chooseSystemFile(Object.assign(options,{type:'file',extension:kind==='wechat'?['csv','xlsx']:['csv']}));
        if(pending && typeof pending.then==='function')pending.then(resolve,reject);
      });
      if(!this.active||user!==this.data.userId||serial!==this.importRequestId)return;
      const file=(result.tempFiles||[])[0]||{};
      const path=kind==='screenshot' ? (result.tempFilePaths||[])[0]||file.path : file.path;
      const name=kind==='screenshot'?'screenshot.jpg':file.fileName||file.name||'';
      if(!path)throw new Error('未取得文件，请重新选择');
      if(Number(file.fileSize||file.size)>6*1024*1024)throw new Error('请选择不超过 6 MB 的文件');
      if(kind!=='screenshot'&&!(/\.csv$/i.test(name)||(kind==='wechat'&&/\.xlsx$/i.test(name))))throw new Error('请先解压导出文件，再选择 CSV／XLSX 原始账单');
      this.setData({importFile:{path,name,kind},importError:''});
    } catch(e) { if(this.active&&user===this.data.userId&&serial===this.importRequestId&&!/cancel/i.test(e.errMsg||e.message||''))
      this.setData({importError:e.message||e.errMsg||'文件选择未完成；请将账单保存至手机文件后重试'}); }
    finally {if(this.active&&serial===this.importRequestId)this.setData({importBusy:false});}
  },
  async parseImportFile() {
    if(this.data.importBusy||!this.data.importFile)return;
    const user=this.data.userId, file=this.data.importFile;
    const serial=(this.importRequestId||0)+1;this.importRequestId=serial;
    this.setData({importBusy:true,importError:''});
    try {
      const batch=await api.uploadImport(file.path,file.kind,file.name);
      if(!this.active||user!==this.data.userId||serial!==this.importRequestId)return;
      this.displayImport(batch);await this.loadImports();
    }catch(e){if(this.active&&user===this.data.userId&&serial===this.importRequestId)this.setData({importError:e.message});}
    finally{if(this.active&&serial===this.importRequestId)this.setData({importBusy:false});}
  },
  displayImport(batch) {
    const status={draft:'待核对',queued:'等待入账',done:'已入账',failed:'未入账',uncertain:'结果待核对，请勿重复记账'};
    this.pendingImport=xhs.getStorageSync('wisebook.import.pending.v1.'+this.data.userId+'.'+batch.id)||null;
    if(batch.submitted){xhs.removeStorageSync('wisebook.import.pending.v1.'+this.data.userId+'.'+batch.id);this.pendingImport=null;}
    const rows=batch.rows.map(r=>{
      const d=r.savedInput||r.draft;
      const selected=!batch.submitted&&!r.blocked&&!r.possibleDuplicate&&!!d.accountId&&!!d.categoryId;
      return Object.assign({},r,{type:d.type||'expense',amount:money(d.amountCents),date:d.date||'',note:d.note||'',
        accountId:d.accountId||'',categoryId:d.categoryId||'',selected,acceptPossibleDuplicate:false,
        warningText:r.warnings.join('；'),statusText:r.blocked?'跳过':status[r.state]||r.state});
    });
    if(this.pendingImport&&!batch.submitted){
      rows.forEach(r=>{const chosen=this.pendingImport.rows.find(s=>s.index===r.index);r.selected=!!chosen;
        if(chosen)Object.assign(r,chosen.input,{amount:money(chosen.input.amountCents),acceptPossibleDuplicate:chosen.acceptPossibleDuplicate});});
    }
    this.setData({importBatch:batch,importRows:rows,importPage:0,importEditing:-1,importEdit:null,importPending:!!this.pendingImport});
    this.renderImportRows();
  },
  renderImportRows() {
    const rows=this.data.importRows, selected=rows.filter(r=>r.selected&&!r.blocked);
    this.setData({importVisible:rows.slice(this.data.importPage*10,this.data.importPage*10+10).map(r=>Object.assign({},r,{
      accountName:(this.data.accounts.find(a=>a.id===r.accountId)||{}).name||'未选账户',
      categoryName:(this.data.allCategories.find(c=>c.id===r.categoryId)||{}).name||'未选分类',
      warningText:(r.warnings.filter(w=>w!=='请选择记账账户'&&w!=='请选择收支分类').concat(!r.accountId?['请选择记账账户']:[],!r.categoryId?['请选择收支分类']:[])).join('；')
    })),importPages:Math.ceil(rows.length/10),
      importSelected:selected.length,
      importExpense:money(selected.filter(r=>r.type==='expense').reduce((s,r)=>{try{return s+parseCents(r.amount);}catch{return s;}},0)),
      importIncome:money(selected.filter(r=>r.type==='income').reduce((s,r)=>{try{return s+parseCents(r.amount);}catch{return s;}},0))});
  },
  importPageChange(e) {
    const n=this.data.importPage+Number(e.currentTarget.dataset.delta);
    if(n<0||n>=this.data.importPages)return;
    this.setData({importPage:n});this.renderImportRows();
  },
  async openImport(e) {
    if(this.data.importBusy)return;
    const id=e&&e.currentTarget?e.currentTarget.dataset.id:this.data.importBatch&&this.data.importBatch.id;
    if(!id)return;
    const user=this.data.userId;this.setData({importBusy:true,importError:''});
    try{const batch=await api.request('/api/imports/'+id);if(!this.active||user!==this.data.userId)return;
      this.displayImport(batch);if(batch.submitted)await this.refresh();
    }catch(e){if(this.active&&user===this.data.userId)this.setData({importError:e.message});}
    finally{if(this.active&&user===this.data.userId)this.setData({importBusy:false});}
  },
  toggleImportRow(e) {
    if(this.data.importBusy||this.data.importPending||this.data.importBatch.submitted)return;
    const row=this.data.importRows[Number(e.currentTarget.dataset.index)];if(!row||row.blocked)return;
    if(!row.selected&&(!row.accountId||!row.categoryId||!row.amount||!row.date))return this.editImportRow(e);
    if(!row.selected&&row.possibleDuplicate&&!row.acceptPossibleDuplicate){this.setData({importError:'请点「核对」并明确确认这笔疑似重复记录'});return;}
    row.selected=!row.selected;this.setData({importRows:this.data.importRows});this.renderImportRows();
  },
  editImportRow(e) {
    if(this.data.importBusy||this.data.importPending||this.data.importBatch.submitted)return;
    const index=Number(e.currentTarget.dataset.index),r=this.data.importRows[index];if(!r||r.blocked)return;
    const cats=this.data.allCategories.filter(c=>c.type===(r.type==='income'?1:2));
    this.setData({importEditing:index,importEdit:Object.assign({},r,{categoryNames:['请选择分类'].concat(cats.map(c=>c.name)),
      categories:cats,accountIndex:this.data.accounts.findIndex(a=>a.id===r.accountId)+1,categoryIndex:cats.findIndex(c=>c.id===r.categoryId)+1}),importError:''});
  },
  changeImportEdit(e) {
    if(this.data.importBusy||!this.data.importEdit)return;
    const r=Object.assign({},this.data.importEdit),field=e.currentTarget.dataset.field;
    if(['amount','note','date'].indexOf(field)>=0)r[field]=e.detail.value;
    if(field==='type'){r.type=Number(e.detail.value)===1?'income':'expense';r.categories=this.data.allCategories.filter(c=>c.type===(r.type==='income'?1:2));r.categoryNames=['请选择分类'].concat(r.categories.map(c=>c.name));r.categoryIndex=0;}
    if(field==='accountIndex'||field==='categoryIndex')r[field]=Number(e.detail.value);
    this.setData({importEdit:r});
  },
  acceptImportDuplicate() {if(this.data.importEdit)this.setData({importEdit:Object.assign({},this.data.importEdit,{acceptPossibleDuplicate:!this.data.importEdit.acceptPossibleDuplicate})});},
  saveImportEdit() {
    const r=this.data.importEdit;if(!r||this.data.importBusy)return;
    try{
      const a=this.data.accounts[r.accountIndex-1],c=r.categories[r.categoryIndex-1];
      if(!a||!c||parseCents(r.amount)<=0||!/^20\d\d-\d\d-\d\d$/.test(r.date))throw new Error('请补全有效金额、日期、账户和分类');
      if(r.possibleDuplicate&&!r.acceptPossibleDuplicate)throw new Error('请核对重复提示后再选择此笔');
      const rows=this.data.importRows.slice();rows[this.data.importEditing]=Object.assign({},rows[this.data.importEditing],{
        type:r.type,amount:r.amount,date:r.date,note:r.note,accountId:a.id,categoryId:c.id,acceptPossibleDuplicate:!!r.acceptPossibleDuplicate,selected:true});
      this.setData({importRows:rows,importEditing:-1,importEdit:null,importError:''});this.renderImportRows();
    }catch(e){this.setData({importError:e.message});}
  },
  closeImportEdit(){this.setData({importEditing:-1,importEdit:null});},
  changeImportDefaults(e){const f=e.currentTarget.dataset.field;if(['importAccount','importExpenseCategory','importIncomeCategory'].indexOf(f)>=0)this.setData({[f]:Number(e.detail.value)});},
  applyImportDefaults(){
    if(this.data.importBusy||this.data.importPending||!this.data.importBatch||this.data.importBatch.submitted)return;
    const a=this.data.accounts[this.data.importAccount-1],exp=this.data.allCategories.filter(c=>c.type===2)[this.data.importExpenseCategory-1],inc=this.data.allCategories.filter(c=>c.type===1)[this.data.importIncomeCategory-1];
    const rows=this.data.importRows.map(r=>{if(r.blocked)return r;const c=r.type==='income'?inc:exp;return Object.assign({},r,{accountId:a?a.id:r.accountId,categoryId:c?c.id:r.categoryId});});
    this.setData({importRows:rows,importError:''});this.renderImportRows();
  },
  selectImportReady(){
    if(this.data.importBusy||this.data.importPending||this.data.importBatch.submitted)return;
    this.setData({importRows:this.data.importRows.map(r=>Object.assign({},r,{selected:!r.blocked&&!r.possibleDuplicate&&!!r.accountId&&!!r.categoryId&&!!r.date&&Number(r.amount)>0}))});this.renderImportRows();
  },
  async confirmImport(){
    if(this.data.importBusy||!this.data.importBatch||this.data.importBatch.submitted)return;
    const user=this.data.userId,id=this.data.importBatch.id;this.setData({importBusy:true,importError:''});
    try{
      let body=this.pendingImport;
      if(!body){
        const rows=this.data.importRows.filter(r=>r.selected&&!r.blocked);
        if(!rows.length)throw new Error('请先核对并选中要导入的记录');
        body={rows:rows.map(r=>({index:r.index,acceptPossibleDuplicate:!!r.acceptPossibleDuplicate,input:{type:r.type,amountCents:parseCents(r.amount),date:r.date,accountId:r.accountId,categoryId:r.categoryId,note:r.note}}))};
        if(!(await confirmAction('确认导入 '+rows.length+' 笔','支出 ¥'+this.data.importExpense+'，收入 ¥'+this.data.importIncome+'。确认后逐笔入账，请核对日期、金额及重复提示。')))return;
        if(!this.active||user!==this.data.userId)return;
        xhs.setStorageSync('wisebook.import.pending.v1.'+user+'.'+id,body);this.pendingImport=body;this.setData({importPending:true});
      }
      const batch=await api.request('/api/imports/'+id+'/confirm','POST',body);
      if(!this.active||user!==this.data.userId)return;
      this.displayImport(batch);this.setData({notice:'已确认导入，请刷新进度查看逐笔结果。'});await this.loadImports();
    }catch(e){if(this.active&&user===this.data.userId){
      if(e.status>=400&&e.status<500&&e.status!==409&&e.status!==401){xhs.removeStorageSync('wisebook.import.pending.v1.'+user+'.'+id);this.pendingImport=null;this.setData({importPending:false});}
      this.setData({importError:e.message+'；可刷新进度核对本次提交'});
    }}finally{if(this.active&&user===this.data.userId)this.setData({importBusy:false});}
  },
  async retryImport(){
    if(this.data.importBusy||!this.data.importBatch)return;
    const user=this.data.userId;this.setData({importBusy:true,importError:''});
    try{const batch=await api.request('/api/imports/'+this.data.importBatch.id+'/retry','POST',{});if(this.active&&user===this.data.userId)this.displayImport(batch);}
    catch(e){if(this.active&&user===this.data.userId)this.setData({importError:e.message});}
    finally{if(this.active&&user===this.data.userId)this.setData({importBusy:false});}
  },
  toggleFeedback() {
    if(this.data.feedbackBusy)return;
    const open=!this.data.feedbackOpen;
    this.setData({feedbackOpen:open,feedbackError:''});
    if(open){
      this.pendingFeedback=xhs.getStorageSync('wisebook.feedback.pending.v1.'+this.data.userId)||null;
      if(this.pendingFeedback)this.setData({feedbackContent:this.pendingFeedback.content,feedbackContact:this.pendingFeedback.contact,feedbackPending:true});
    }
  },
  inputFeedback(e) {
    if(this.data.feedbackBusy||this.data.feedbackPending)return;
    const field=e.currentTarget.dataset.field;
    if(field==='feedbackContent'||field==='feedbackContact')this.setData({[field]:e.detail.value,feedbackNotice:'',feedbackError:''});
  },
  async submitFeedback() {
    if(this.data.feedbackBusy||!this.data.userId)return;
    const user=this.data.userId,storage='wisebook.feedback.pending.v1.'+user;
    this.setData({feedbackBusy:true,feedbackError:'',feedbackNotice:''});
    try{
      let body=this.pendingFeedback;
      if(!body){
        const content=this.data.feedbackContent.trim(),contact=this.data.feedbackContact.trim();
        if(!content)throw new Error('请填写意见或建议');
        if(content.length>1000||contact.length>100)throw new Error('意见最多 1000 字，联系方式最多 100 字');
        body={requestId:key(),content,contact};
        xhs.setStorageSync(storage,body);this.pendingFeedback=body;this.setData({feedbackPending:true});
      }
      await api.request('/api/feedback','POST',body);
      xhs.removeStorageSync(storage);
      if(!this.active||user!==this.data.userId)return;
      this.pendingFeedback=null;
      this.setData({feedbackPending:false,feedbackContent:'',feedbackContact:'',feedbackNotice:'反馈已收到，谢谢你的建议。'});
    }catch(e){
      if(!this.active||user!==this.data.userId)return;
      if([400,422,429].indexOf(e.status)>=0){xhs.removeStorageSync(storage);this.pendingFeedback=null;this.setData({feedbackPending:false});}
      this.setData({feedbackError:e.message});
    }finally{if(this.active&&user===this.data.userId)this.setData({feedbackBusy:false});}
  },
  async toggleReport() {
    this.setData({ reportOpen: !this.data.reportOpen });
    if (this.data.reportOpen && !this.data.report && !this.data.reportLoading) await this.loadReport();
  },
  async toggleRecurring() {
    this.setData({ recurringOpen: !this.data.recurringOpen });
    if (this.data.recurringOpen) await this.loadRecurring();
  },
  async loadRecurring() {
    const requestId = (this.recurringRequestId || 0) + 1;
    this.recurringRequestId = requestId;
    const userId = this.data.userId;
    this.setData({ recurringLoading: true, recurringError: '' });
    try {
      const result = await api.request('/api/recurring-expenses');
      if (!this.active || requestId !== this.recurringRequestId || userId !== this.data.userId) return;
      const accounts = {}; const categories = {};
      this.data.accounts.forEach(a => { accounts[a.id] = a.name; });
      this.data.allCategories.forEach(c => { categories[c.id] = c.name; });
      const labels = { done: '已入账', failed: '未入账，稍后重试', uncertain: '结果待核对，请勿手动重复记账' };
      this.setData({ recurringItems: result.items.map(item => {
        const latest = item.runs[0];
        const unresolved = item.runs.find(r => r.state === 'uncertain');
        return Object.assign({}, item, { amount: money(item.amountCents),
          accountName: accounts[item.accountId] || '账户不可用', categoryName: categories[item.categoryId] || '分类不可用',
          statusText: latest ? latest.month + ' · ' + (labels[latest.state] || '正在处理') : '从 ' + item.startMonth + ' 开始',
          warningText: unresolved ? unresolved.month + ' 结果待核对，请先查看最近账单；系统不会重复提交。' : '' });
      }) });
      const storage = 'wisebook.recurring.pending.v1.' + userId;
      this.pendingRecurring = xhs.getStorageSync(storage) || null;
      if (this.pendingRecurring && result.items.some(item => item.id === this.pendingRecurring.id)) {
        xhs.removeStorageSync(storage); this.pendingRecurring = null;
        this.setData({ recPending: false, recFormOpen: false });
      } else if (this.pendingRecurring) this.fillRecurring(this.pendingRecurring, true);
    } catch (error) {
      if (this.active && requestId === this.recurringRequestId && userId === this.data.userId) this.setData({ recurringError: error.message });
    } finally {
      if (this.active && requestId === this.recurringRequestId) this.setData({ recurringLoading: false });
    }
  },
  fillRecurring(rule, pending) {
    const categories = this.data.allCategories.filter(c => c.type === 2);
    this.setData({ recFormOpen: true, recEditingId: pending ? '' : (rule.id || ''),
      recName: rule.name || '', recAmount: rule.amountCents ? money(rule.amountCents) : '',
      recDayIndex: (rule.day || 1) - 1, recStartMonth: rule.startMonth || chinaDate().slice(0, 7),
      recNextMonth: followingMonth(chinaDate().slice(0, 7)), recEnabled: rule.enabled !== false,
      recAccountIndex: this.data.accounts.findIndex(a => a.id === rule.accountId) + 1,
      recCategoryIndex: categories.findIndex(c => c.id === rule.categoryId) + 1,
      recCategories: categories, recCategoryNames: ['请选择分类'].concat(categories.map(c => c.name)), recPending: !!pending });
  },
  newRecurring() {
    if (this.data.recBusy || this.data.recPending || this.data.recurringLoading) return;
    this.pendingRecurring = xhs.getStorageSync('wisebook.recurring.pending.v1.' + this.data.userId) || null;
    this.fillRecurring(this.pendingRecurring || {}, !!this.pendingRecurring);
  },
  editRecurring(event) {
    if (this.data.recBusy || this.data.recPending) return;
    const rule = this.data.recurringItems.find(item => item.id === event.currentTarget.dataset.id);
    if (rule) this.fillRecurring(rule, false);
  },
  cancelRecurring() { if (!this.data.recBusy && !this.data.recPending) this.setData({ recFormOpen: false }); },
  changeRecurring(event) {
    if (this.data.recBusy || this.data.recPending) return;
    const field = event.currentTarget.dataset.field;
    if (['recDayIndex', 'recAccountIndex', 'recCategoryIndex'].indexOf(field) >= 0) this.setData({ [field]: Number(event.detail.value) });
    if (field === 'recStartMonth' && !this.data.recEditingId) this.setData({ recStartMonth: event.detail.value.slice(0, 7) });
  },
  async saveRecurring() {
    if (this.data.recBusy || this.data.recurringLoading) return;
    const userId = this.data.userId;
    this.setData({ recBusy: true, recurringError: '' });
    try {
      let body = this.pendingRecurring;
      const editing = this.data.recEditingId;
      if (!body) {
        const account = this.data.accounts[this.data.recAccountIndex - 1];
        const category = this.data.recCategories[this.data.recCategoryIndex - 1];
        if (!account || !category) throw new Error('请选择固定支出的账户和分类');
        const amountCents = parseCents(this.data.recAmount);
        if (amountCents <= 0 || !this.data.recName.trim()) throw new Error('请填写名称及大于零的金额');
        body = { name: this.data.recName.trim(), amountCents, day: this.data.recDayIndex + 1,
          startMonth: this.data.recStartMonth, accountId: account.id, categoryId: category.id };
        const accepted = await confirmAction(editing ? '修改固定支出' : '开启自动记账',
          body.name + '，每月 ' + body.day + ' 日记支出 ¥' + money(amountCents) + '。' +
          (editing ? '修改仅影响尚未生成的账单。' : '从 ' + body.startMonth + ' 开始，本月已到期会立即补记。') + '仅记录账目，不会扣款或缴费。');
        if (!accepted) return;
        if (!this.active || userId !== this.data.userId) return;
        if (editing) body.enabled = this.data.recEnabled;
        else {
          body.id = key();
          xhs.setStorageSync('wisebook.recurring.pending.v1.' + userId, body);
          this.pendingRecurring = body; this.setData({ recPending: true });
        }
      }
      await api.request('/api/recurring-expenses' + (editing ? '/' + editing : ''), editing ? 'PUT' : 'POST', body);
      if (!this.active || userId !== this.data.userId) return;
      xhs.removeStorageSync('wisebook.recurring.pending.v1.' + userId); this.pendingRecurring = null;
      this.setData({ recPending: false, recFormOpen: false, notice: '固定支出已保存，到期后会自动入账。' });
      await this.loadRecurring();
      try { await this.refresh(); } catch { this.setData({ notice: '固定支出已保存，请稍后刷新账单查看执行结果。' }); }
    } catch (error) {
      if (this.active && userId === this.data.userId) {
        if ([400, 401, 422].indexOf(error.status) >= 0) {
          xhs.removeStorageSync('wisebook.recurring.pending.v1.' + userId); this.pendingRecurring = null;
          this.setData({ recPending: false });
        }
        this.setData({ recurringError: error.message });
      }
    } finally { if (this.active && userId === this.data.userId) this.setData({ recBusy: false }); }
  },
  async recurringAction(event) {
    if (this.data.recBusy || this.data.recPending) return;
    const rule = this.data.recurringItems.find(item => item.id === event.currentTarget.dataset.id);
    if (!rule) return;
    const remove = event.currentTarget.dataset.action === 'delete';
    const userId = this.data.userId;
    this.setData({ recBusy: true, recurringError: '' });
    try {
      const accepted = await confirmAction(remove ? '删除固定支出' : rule.enabled ? '暂停自动记账' : '恢复自动记账',
        remove ? '停止后续自动记账，已有账单会保留。正在执行的账单可能仍会入账。' : rule.enabled
          ? '暂停后不再生成新账单。正在执行的账单可能仍会入账。'
          : '从本月继续记账，本月已到期会补记；暂停期间以前月份不补记。');
      if (!accepted || !this.active || userId !== this.data.userId) return;
      await api.request('/api/recurring-expenses/' + rule.id + (remove ? '' : '/state'), remove ? 'DELETE' : 'POST', remove ? undefined : { enabled: !rule.enabled });
      if (!this.active || userId !== this.data.userId) return;
      this.setData({ recFormOpen: false, notice: remove ? '固定支出已删除，已有账单保留。'
        : rule.enabled ? '已暂停，不再生成新的固定支出账单。' : '已恢复，到期后会继续自动记账。' });
      await this.loadRecurring();
    } catch (error) { if (this.active && userId === this.data.userId) this.setData({ recurringError: error.message }); }
    finally { if (this.active && userId === this.data.userId) this.setData({ recBusy: false }); }
  },
  async changeReportMonth(event) {
    const month = event.detail.value.slice(0, 7);
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) || month > chinaDate().slice(0, 7)) return;
    this.setData({ reportMonth: month, report: null });
    await this.loadReport();
  },
  async loadReport() {
    const requestId = (this.reportRequestId || 0) + 1;
    this.reportRequestId = requestId;
    const userId = this.data.userId;
    this.setData({ reportLoading: true, reportError: '', report: null });
    try {
      const result = await api.request('/api/reports/monthly?month=' + this.data.reportMonth);
      if (!this.active || this.reportRequestId !== requestId || this.data.userId !== userId) return;
      const peak = Math.max(0, ...result.daily.map(d => d.amountCents));
      const budgetText = result.budgetCents === null ? '未设置预算' : result.budgetCents === 0
        ? (result.expenseCents > 0 ? '零预算 · 已超出 ¥' + money(result.expenseCents) : '预算 ¥0.00 · 暂无支出')
        : '预算已用 ' + result.budgetUsedPercent + '%' + (result.remainingCents < 0 ? ' · 超出 ¥' + money(-result.remainingCents) : ' · 剩余 ¥' + money(result.remainingCents));
      this.setData({ report: {
        income: money(result.incomeCents), expense: money(result.expenseCents), net: money(result.netCents),
        count: result.expenseCount, incomeCount: result.incomeCount, empty: result.transactionCount === 0,
        budgetText, budgetWidth: result.budgetUsedPercent === null ? (result.expenseCents > 0 && result.budgetCents === 0 ? 100 : 0) : Math.min(100, result.budgetUsedPercent),
        overBudget: result.remainingCents !== null && result.remainingCents < 0,
        categories: result.categories.map(c => Object.assign({}, c, { amount: money(c.amountCents) })),
        daily: result.daily.map(d => ({ date: d.date, label: d.date.slice(5).replace('-', '/'), amount: money(d.amountCents),
          height: peak ? Math.max(d.amountCents > 0 ? 2 : 0, Math.round(d.amountCents * 100 / peak)) : 0 })),
        trendLabel: this.data.reportMonth === chinaDate().slice(0, 7) ? '近 7 天支出 · 本月内' : '月末 7 天支出',
        topCategory: result.topCategory ? result.topCategory.name : '',
        largest: result.largestExpense ? '¥' + money(result.largestExpense.amountCents) + ' · ' + result.largestExpense.date.slice(5) + ' · ' + result.largestExpense.categoryName : ''
      } });
    } catch (error) {
      if (this.active && this.reportRequestId === requestId && this.data.userId === userId) this.setData({ reportError: error.message });
    } finally {
      if (this.active && this.reportRequestId === requestId) this.setData({ reportLoading: false });
    }
  },
  selectCategories(type) {
    const categories = this.data.allCategories.filter(c => c.type === (type === 'expense' ? 2 : 1));
    this.setData({ type, categories, categoryNames: ['请选择分类'].concat(categories.map(c => c.name)), categoryIndex: categories.length ? 1 : 0 });
  },
  input(event) {
    const field = event.currentTarget.dataset.field;
    if (['recName', 'recAmount'].indexOf(field) >= 0 && (this.data.recBusy || this.data.recPending)) return;
    if (['amount', 'note', 'text', 'budgetAmount', 'recName', 'recAmount'].indexOf(field) >= 0) this.setData({ [field]: event.detail.value });
  },
  changeType(event) { if (!this.data.pending && !this.data.saving && !this.data.recognizing) this.selectCategories(event.currentTarget.dataset.type); },
  changeAccount(event) { this.setData({ accountIndex: Number(event.detail.value) }); },
  changeCategory(event) { this.setData({ categoryIndex: Number(event.detail.value) }); },
  changeDate(event) { this.setData({ date: event.detail.value }); },
  async chooseReceipt() {
    if (this.data.choosingImage || this.data.recognizing || this.data.saving || this.data.pending) return;
    if (typeof xhs.chooseImage !== 'function' || typeof xhs.uploadFile !== 'function') {
      this.setData({ error: '当前小红书版本不支持选图上传，请升级后重试。' }); return;
    }
    const userId = this.data.userId;
    this.setData({ choosingImage: true, error: '' });
    try {
      const result = await new Promise((resolve, reject) => {
        const selected = xhs.chooseImage({ count: 1, sizeType: ['compressed'],
          sourceType: ['album', 'camera'], success: resolve, fail: reject });
        // Newer clients/IDE may settle only the Promise; older clients use callbacks.
        if (selected && typeof selected.then === 'function') selected.then(resolve, reject);
      });
      if (!this.active || this.data.userId !== userId) return;
      const file = result.tempFiles && result.tempFiles[0];
      const filePath = result.tempFilePaths && result.tempFilePaths[0] || file && file.path;
      if (!filePath) throw new Error('未取得图片，请重新选择');
      if (file && Number(file.size) > 6 * 1024 * 1024) throw new Error('图片超过 6 MB，请压缩或裁剪后再选择');
      this.setData({ imagePath: filePath, imageName: '已选图片', notice: '图片已选好，点击「识别图片」后才会上传。' });
    } catch (error) {
      if (this.active && userId === this.data.userId && !/cancel|取消/i.test(error.errMsg || error.message || '')) {
        this.setData({ error: error.message || '选图未完成，请重试' });
      }
    } finally { if (this.active && userId === this.data.userId) this.setData({ choosingImage: false }); }
  },
  removeReceipt() { if (!this.data.recognizing) this.setData({ imagePath: '', imageName: '' }); },
  async recognizeReceipt() {
    if (!this.data.imagePath || this.data.pending || this.data.saving || this.data.recognizing || this.data.choosingImage) return;
    const userId = this.data.userId;
    const requestId = (this.imageRequestId || 0) + 1; this.imageRequestId = requestId;
    this.setData({ recognizing: true, error: '', notice: '' });
    try {
      const result = await api.uploadImage(this.data.imagePath);
      if (!this.active || userId !== this.data.userId || requestId !== this.imageRequestId) return;
      this.applyRecognizedDraft(result, '票据／付款截图');
    } catch (error) {
      if (this.active && userId === this.data.userId && requestId === this.imageRequestId) this.setData({ error: error.message });
    } finally {
      if (this.active && requestId === this.imageRequestId) this.setData({ recognizing: false });
    }
  },
  applyRecognizedDraft(result, source) {
    const draft = result.draft;
    this.selectCategories(draft.type);
    this.setData({ amount: draft.amountCents === null ? '' : money(draft.amountCents), date: draft.date,
      note: draft.note, accountIndex: this.data.accounts.findIndex(a => a.id === draft.accountId) + 1,
      categoryIndex: this.data.categories.findIndex(c => c.id === draft.categoryId) + 1,
      aiDraft: true, aiSource: source, recognitionWarnings: (result.warnings || []).join('；'),
      notice: '识别完成，尚未入账。请核对实付金额、日期、账户和分类后保存。' });
  },
  async recognize() {
    if (this.data.recognizing || this.data.pending || !this.data.text.trim()) return;
    this.setData({ recognizing: true, error: '', notice: '' });
    try {
      const result = await api.request('/api/drafts/text', 'POST', { text: this.data.text });
      if (!this.active) return;
      this.applyRecognizedDraft(result, this.data.text);
    } catch (error) { if (this.active) this.setData({ error: error.message }); }
    finally { if (this.active) this.setData({ recognizing: false }); }
  },
  async save() {
    if (this.data.saving) return;
    this.setData({ error: '', notice: '' });
    try {
      let submission = this.pendingSubmission;
      if (!submission) {
        const account = this.data.accounts[this.data.accountIndex - 1];
        const category = this.data.categories[this.data.categoryIndex - 1];
        if (!account) throw new Error('请选择可用账户');
        if (!category) throw new Error('请选择对应的收支分类');
        const amountCents = parseCents(this.data.amount);
        if (amountCents <= 0) throw new Error('金额需要大于零');
        submission = { key: key(), body: { type: this.data.type, amountCents,
          date: this.data.date, accountId: account.id, categoryId: category.id, note: this.data.note } };
        // Persist before the first network write, so reopening cannot silently create a new key.
        xhs.setStorageSync(this.storageKey, submission);
        this.pendingSubmission = submission;
      }
      this.setData({ saving: true, pending: true });
      await api.request('/api/transactions', 'POST', submission.body, submission.key);
      xhs.removeStorageSync(this.storageKey); this.pendingSubmission = null;
      if (!this.active) return;
      this.setData({ pending: false, amount: '', note: '', text: '', imagePath: '', imageName: '', aiDraft: false, aiSource: '', recognitionWarnings: '', notice: '已记好这一笔。' });
      try { await this.refresh(); }
      catch { if (this.active) this.setData({ error: '已保存，统计暂未刷新，请点击刷新账单。' }); }
    } catch (error) {
      if ([400, 401, 422].indexOf(error.status) >= 0) {
        xhs.removeStorageSync(this.storageKey); this.pendingSubmission = null;
        if (this.active) this.setData({ pending: false });
      }
      if (this.active) this.setData({ error: error.message });
    } finally { if (this.active) this.setData({ saving: false }); }
  },
  endPending() {
    if (this.data.saving) return;
    xhs.showModal({ title: '结束本次提交', content: '请先刷新并核对最近账单。若已经记入，请勿再次录入相同消费。确认后将允许开始新的记录。',
      success: result => {
        if (!result.confirm) return;
        xhs.removeStorageSync(this.storageKey); this.pendingSubmission = null;
        this.setData({ pending: false, amount: '', note: '', text: '', aiDraft: false, aiSource: '', recognitionWarnings: '', error: '', notice: '' });
      } });
  },
  async saveBudget() {
    if (this.data.budgetSaving) return;
    this.setData({ error: '', budgetSaving: true });
    try {
      const amountCents = parseCents(this.data.budgetAmount);
      await api.request('/api/budget', 'PUT', { month: this.data.month, amountCents });
      if (this.active) this.setData({ notice: '预算已更新。' });
      await this.refresh();
    } catch (error) { if (this.active) this.setData({ error: error.message }); }
    finally { if (this.active) this.setData({ budgetSaving: false }); }
  }
});
