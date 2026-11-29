import { z } from 'zod';
import type { Fetcher } from './ezbookkeeping.ts';
import { AppError } from './errors.ts';

const tokenResponse = z.object({ success: z.literal(true), code: z.literal(0),
  data: z.object({ access_token: z.string().min(1), expire_in: z.number().positive() }) });
const sessionResponse = z.object({ success: z.literal(true), code: z.literal(0),
  data: z.object({ openid: z.string().min(1) }) });
export class XhsIdentity {
  appId: string;
  secret: string;
  fetcher: Fetcher;
  cached?: { token: string; expires: number };
  pending?: Promise<string>;
  constructor(appId: string, secret: string, fetcher: Fetcher = fetch) {
    this.appId = appId; this.secret = secret; this.fetcher = fetcher;
  }
  async accessToken(): Promise<string> {
    if (this.cached && this.cached.expires > Date.now()) return this.cached.token;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      const r = await this.fetcher('https://miniapp.xiaohongshu.com/api/rmp/token', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appid: this.appId, secret: this.secret }),
        signal: AbortSignal.timeout(10_000), redirect: 'error',
      });
      if (!r.ok) throw new Error('token unavailable');
      const result = tokenResponse.parse(await r.json());
      this.cached = { token: result.data.access_token,
        expires: Date.now() + Math.max(0, result.data.expire_in - 120) * 1000 };
      return result.data.access_token;
    })();
    try { return await this.pending; } finally { this.pending = undefined; }
  }
  async exchange(code: string): Promise<string> {
    if (!this.appId || !this.secret) throw new AppError(503, 'LOGIN_NOT_CONFIGURED', '登录服务尚未就绪');
    let accessToken: string;
    try { accessToken = await this.accessToken(); }
    catch { throw new AppError(503, 'XHS_LOGIN_UNAVAILABLE', '小红书登录服务暂不可用，请稍后重试'); }
    let response: Response;
    try {
      const url = new URL('https://miniapp.xiaohongshu.com/api/rmp/session');
      url.search = new URLSearchParams({ app_id: this.appId, access_token: accessToken, code }).toString();
      response = await this.fetcher(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
      if (response.status >= 500) throw new Error('session unavailable');
    } catch { throw new AppError(503, 'XHS_LOGIN_UNAVAILABLE', '小红书登录服务暂不可用，请稍后重试'); }
    try {
      if (!response.ok) throw new Error('session rejected');
      const result = sessionResponse.parse(await response.json());
      return `xhs:${this.appId}:${result.data.openid}`;
    } catch {
      // Fetch a fresh app token on the next attempt with a NEW xhs.login code.
      this.cached = undefined;
      throw new AppError(401, 'XHS_LOGIN_FAILED', '登录未完成，请重新尝试');
    }
  }
}
