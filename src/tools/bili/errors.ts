import { ProviderRequestError, readResponseText } from '../../http.ts';

export interface BiliBody {
  code?: number;
  message?: string;
  msg?: string;
  data?: { result?: unknown; wbi_img?: { img_url?: string; sub_url?: string } };
}
export class BiliSearchError extends Error {
  code: string;
  constructor(message: string, code = 'BILI_ERROR') {
    super(message);
    this.name = 'BiliSearchError';
    this.code = code;
  }
}
export const upstreamChanged = (detail?: string): BiliSearchError =>
  new BiliSearchError(`B 站上游已变，等待移植更新${detail ? `：${detail}` : ''}`, 'BILI_UPSTREAM_CHANGED');
export function checkBusiness(body: BiliBody): void {
  const code = body?.code;
  if (code === 0 || code === undefined) return;
  const message = String(body.message ?? body.msg ?? '');
  if ([-101, -111, 86095].includes(code)) throw new BiliSearchError(message || `B 站登录态缺失或失效（${code}）`, 'BILI_COOKIE_INVALID');
  if ([-352, -799, -509, -412].includes(code)) throw new BiliSearchError(`B 站风控拦截：${message || code}`, 'BILI_RISK_CONTROL');
  if ([340022, 10031, -625].includes(code)) throw new BiliSearchError(`需要人机验证：${message || code}`, 'BILI_CAPTCHA');
  throw upstreamChanged(message || `B 站返回错误 ${code}`);
}
async function readBoundedText(res: Response): Promise<string> {
  try {
    return await readResponseText(res, { provider: 'Bilibili', operation: 'read', tooLargeCode: 'WEB_INVALID_RESPONSE' });
  } catch (error) {
    if (error instanceof ProviderRequestError && error.code === 'WEB_INVALID_RESPONSE') throw upstreamChanged('B 站响应体超过 10 MB');
    throw error;
  }
}
export async function readJson(res: Response): Promise<BiliBody> {
  const text = await readBoundedText(res);
  if (!res.ok) {
    if (res.status === 412 || res.status === 429)
      throw new BiliSearchError(`B 站拒绝了请求（HTTP ${res.status}）：请稍后再试`, 'BILI_RISK_CONTROL');
    throw new BiliSearchError(`B 站返回 HTTP ${res.status}`, 'BILI_UPSTREAM_CHANGED');
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw upstreamChanged(`B 站返回的不是 JSON（HTTP ${res.status}）`);
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw upstreamChanged(`B 站返回的不是对象（HTTP ${res.status}）`);
  return body as BiliBody;
}
