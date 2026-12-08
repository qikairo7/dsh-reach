import { ProviderRequestError, readResponseText } from '../../http.ts';

export interface XhsBody {
  success?: boolean;
  code?: number;
  msg?: string;
  message?: string;
  data?: unknown;
}

export class XhsError extends Error {
  code: string;
  constructor(message: string, code = 'XHS_ERROR') {
    super(message);
    this.name = 'XhsError';
    this.code = code;
  }
}

export const upstreamChanged = (detail?: string): XhsError =>
  new XhsError(`小红书上游已变，等待移植更新${detail ? `：${detail}` : ''}`, 'XHS_UPSTREAM_CHANGED');

const NOTE_WEB = 'https://www.xiaohongshu.com';

export function verifyUrl(status: number, verifyUuid: string, verifyType: string | null): string {
  const query = new URLSearchParams({
    redirectPath: `${NOTE_WEB}/explore`,
    verifyUuid,
    ...(verifyType === null ? {} : { verifyType }),
    verifyBiz: String(status),
  });
  return `${NOTE_WEB}/website-login/captcha?${query}`;
}

function checkStatus(res: Response): void {
  if (res.status === 461 || res.status === 471) {
    const type = res.headers.get('verifytype');
    const uuid = res.headers.get('verifyuuid');
    const link = uuid === null ? null : verifyUrl(res.status, uuid, type);
    throw new XhsError(`小红书要求人机验证（HTTP ${res.status}）${link === null ? '' : `，验证链接：${link}`}`, 'XHS_CAPTCHA');
  }
  if (res.status === 406 || res.status === 429) {
    throw new XhsError(`小红书拒绝了请求（HTTP ${res.status}），请稍后再试`, 'XHS_RATE_LIMITED');
  }
}

export async function readJson(res: Response): Promise<XhsBody> {
  checkStatus(res);
  let text: string;
  try {
    text = await readResponseText(res, { provider: 'Xiaohongshu', operation: 'read', tooLargeCode: 'WEB_INVALID_RESPONSE' });
  } catch (error) {
    if (error instanceof ProviderRequestError && error.code === 'WEB_INVALID_RESPONSE') throw upstreamChanged('小红书响应体超过 10 MB');
    throw error;
  }
  if (!res.ok) throw upstreamChanged(`小红书返回 HTTP ${res.status}`);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw upstreamChanged(`小红书返回的不是 JSON（HTTP ${res.status}）`);
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw upstreamChanged(`小红书返回的不是对象（HTTP ${res.status}）`);
  return body as XhsBody;
}

const AUTH_CODES = new Set([-100, -101, -104]);
const CAPTCHA_CODES = new Set([300012, 300013, 300015, 461, 471]);
const BLOCKED_CODES = new Set([300011]);

export function checkBusiness(body: XhsBody): unknown {
  const code = body.code;
  if (body.success !== false && (code === undefined || code === 0 || code === 1000)) return body.data;
  const message = String(body.msg ?? body.message ?? '');
  if ((code !== undefined && AUTH_CODES.has(code)) || /登录|未登录|login/iu.test(message)) {
    throw new XhsError(message || `小红书登录态缺失或失效（${String(code)}）`, 'XHS_COOKIE_INVALID');
  }
  if (code !== undefined && CAPTCHA_CODES.has(code)) throw new XhsError(`小红书风控：${message || String(code)}`, 'XHS_CAPTCHA');
  if (code !== undefined && BLOCKED_CODES.has(code)) throw new XhsError(`小红书风控：${message || String(code)}`, 'XHS_RISK_CONTROL');
  throw upstreamChanged(message || `小红书返回错误 ${String(code)}`);
}
