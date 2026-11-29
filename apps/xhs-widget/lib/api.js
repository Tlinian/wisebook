import config from '../config.local.js';
const SESSION_STORAGE = 'wisebook.session.v1.' + (config.appId || '') + '.' + config.apiBase;
let session = null;
let restored = false;
let loginPending = null;
let generation = 0;

function transport(path, method, data, token, key) {
  return new Promise((resolve, reject) => {
    xhs.request({
      url: config.apiBase + path, method: method || 'GET', data,
      timeout: 80000,
      header: Object.assign({ 'Content-Type': 'application/json' },
        token ? { Authorization: 'Bearer ' + token } : {}, key ? { 'Idempotency-Key': key } : {}),
      success(result) {
        if (result.statusCode >= 200 && result.statusCode < 300) return resolve(result.data);
        const detail = result.data && result.data.error;
        const error = new Error(detail ? detail.message : '请求未完成，请稍后重试');
        error.status = result.statusCode;
        error.code = detail && detail.code;
        reject(error);
      },
      fail() { reject(new Error('连接中断，请检查网络后重试')); }
    });
  });
}
function clearSession() {
  generation++;
  session = null;
  restored = true;
  try { xhs.removeStorageSync(SESSION_STORAGE); } catch {}
}
function readSession() {
  if (config.devSession) return { token: config.devSession, authMethod: 'development' };
  if (!restored) {
    restored = true;
    try {
      const saved = xhs.getStorageSync(SESSION_STORAGE);
      if (saved && typeof saved.token === 'string' && saved.token && typeof saved.userId === 'string' && saved.userId &&
          typeof saved.expiresAt === 'number' && saved.expiresAt > Date.now() + 30000) session = saved;
    } catch {}
  }
  if (session && session.expiresAt <= Date.now() + 30000) clearSession();
  return session;
}
function hasSession() { return !!readSession(); }
function login() {
  const current = readSession();
  if (current) return Promise.resolve(current);
  if (loginPending) return loginPending;
  const started = generation;
  const pending = new Promise((resolve, reject) => {
    xhs.login({ success(result) {
      if (result && typeof result.code === 'string' && result.code) resolve(result.code);
      else reject(new Error('未取得小红书登录凭证，请重新登录'));
    }, fail() { reject(new Error('小红书登录未完成，请重试')); } });
  }).then(code => transport('/api/auth/xhs', 'POST', { code }))
    .then(async result => {
      if (!result || typeof result.token !== 'string' || !result.token ||
          typeof result.userId !== 'string' || !result.userId ||
          typeof result.expiresAt !== 'number' || result.expiresAt <= Date.now()) {
        throw new Error('登录响应异常，请重新登录');
      }
      if (started !== generation) {
        try { await transport('/api/auth/logout', 'POST', {}, result.token); } catch {}
        throw new Error('本次登录已结束，请重新登录');
      }
      session = { token: result.token, userId: result.userId, expiresAt: result.expiresAt };
      try { xhs.setStorageSync(SESSION_STORAGE, session); } catch {}
      return session;
    });
  loginPending = pending;
  pending.then(() => { if (loginPending === pending) loginPending = null; },
    () => { if (loginPending === pending) loginPending = null; });
  return pending;
}
function request(path, method, data, key, retried) {
  return login().then(identity => transport(path, method, data, identity.token, key).catch(error => {
    if (error.status === 401 && !config.devSession) {
      // An old response must not discard a freshly renewed session.
      if (readSession() && readSession().token === identity.token) clearSession();
      if (!retried) return login().then(next => {
        if (identity.userId && next.userId !== identity.userId && path !== '/api/me') {
          const changed = new Error('登录账户已变化，请刷新账本后重试');
          changed.code = 'ACCOUNT_CHANGED';
          throw changed;
        }
        return request(path, method, data, key, true);
      });
    }
    throw error;
  }));
}
async function logout() {
  const current = readSession();
  if (config.devSession) throw new Error('开发预览会话不能切换账户，请使用小红书登录预览');
  if (current) {
    try { await transport('/api/auth/logout', 'POST', {}, current.token); }
    catch (error) { if (error.status !== 401) throw error; }
  }
  clearSession();
}
function upload(path, filePath, retried) {
  return login().then(identity => new Promise((resolve, reject) => {
    // uploadFile builds its own multipart Content-Type and boundary.
    xhs.uploadFile({ url: config.apiBase + path, filePath, name: 'image', timeout: 80000,
      header: { Authorization: 'Bearer ' + identity.token },
      success(result) {
        let data = result.data;
        if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return reject(new Error('上传返回异常，请重试')); } }
        if (result.statusCode >= 200 && result.statusCode < 300) return resolve(data);
        const detail = data && data.error;
        const error = new Error(detail ? detail.message : '上传未完成，请稍后重试');
        error.status = result.statusCode; error.code = detail && detail.code;
        reject(error);
      }, fail() { reject(new Error('文件上传中断，请检查网络或上传域名配置后重试')); }
    });
  }).catch(error => {
    if (error.status === 401 && !config.devSession) {
      if (readSession() && readSession().token === identity.token) clearSession();
      if (!retried) return login().then(next => {
        if (identity.userId && next.userId !== identity.userId) throw new Error('登录账户已变化，请刷新账本后重新选择文件');
        return upload(path, filePath, true);
      });
    }
    throw error;
  }));
}
function uploadImage(filePath) { return upload('/api/drafts/image', filePath); }
function uploadImport(filePath, kind, filename) { return upload('/api/imports/parse?kind=' + encodeURIComponent(kind) + '&filename=' + encodeURIComponent(filename), filePath); }
export { request, login, logout, hasSession, uploadImage, uploadImport };
