import type { BrowserProfile, Transport } from 'wreq-js';
import { webError } from '../../errors.ts';
import { XhsError } from './errors.ts';
import { signFull } from './sign.ts';
import type { XhsState } from './state.ts';
import { XHS_USER_AGENT } from './state.ts';

export const XHS_BROWSER = 'chrome_146';
const NOTE_WEB = 'https://www.xiaohongshu.com';
const XHR_ACCEPT = 'application/json, text/plain, */*';
const BUSINESS_LANG = 'zh-CN,zh;q=0.9,en;q=0.8,zh-TW;q=0.7,ja;q=0.6';
const ACCEPT_ENCODING = 'gzip, deflate, br, zstd';
const CONTENT_TYPE = 'application/json;charset=UTF-8';
const BUSINESS_POST_ORDER = [
  'referer',
  'x-xray-traceid',
  'x-t',
  'x-b3-traceid',
  'x-s-common',
  'user-agent',
  'accept',
  'content-type',
  'x-s',
  'accept-encoding',
  'accept-language',
  'cookie',
  'origin',
  'priority',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
];
const MNS_LENGTH: Record<string, number> = { '0101': 205, '0201': 208, '0301': 200 };

export interface SignedRequest {
  url: string;
  method: 'POST';
  headers: Array<[string, string]>;
  body: string;
}

interface SenderOptions {
  browser?: BrowserProfile;
  timeoutMs?: number;
  signal?: AbortSignal;
}

type Sender = (prepared: SignedRequest, options: SenderOptions) => Promise<Response>;

let sender: Sender | null = null;
const transports = new Map<string, Promise<Transport>>();
let xraySequence = Math.floor(Math.random() * 0x7fffff);

export function setSenderForTests(fn: Sender): () => void {
  const previous = sender;
  sender = fn;
  return () => {
    sender = previous;
  };
}

function wreqTransport(browser: BrowserProfile): Promise<Transport> {
  const slot = String(browser);
  let pending = transports.get(slot);
  if (pending === undefined) {
    pending = import('wreq-js').then((wreq) => wreq.createTransport({ browser, os: 'windows' }));
    transports.set(slot, pending);
  }
  return pending;
}

async function defaultSender(request: SignedRequest, options: SenderOptions): Promise<Response> {
  const wreq = await import('wreq-js');
  return wreq.fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    transport: await wreqTransport(options.browser as BrowserProfile),
    timeout: options.timeoutMs,
    redirect: 'manual',
    disableDefaultHeaders: true,
    signal: options.signal,
  });
}

function xrayTraceId(now: number): string {
  xraySequence = (xraySequence + 1) & 0x7fffff;
  const head = ((BigInt(now) << 23n) | BigInt(xraySequence)) & 0xffffffffffffffffn;
  const tail = (BigInt(Math.floor(Math.random() * 2 ** 32)) << 32n) | BigInt(Math.floor(Math.random() * 2 ** 32));
  return head.toString(16).padStart(16, '0') + tail.toString(16).padStart(16, '0');
}

const b3TraceId = (): string => Array.from({ length: 16 }, () => 'abcdef0123456789'[Math.floor(Math.random() * 16)]).join('');

export function cookieMap(cookie: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of cookie.split(';')) {
    const at = part.indexOf('=');
    if (at <= 0) continue;
    const name = part.slice(0, at).trim();
    if (name.length === 0 || out[name] !== undefined) continue;
    out[name] = part.slice(at + 1).trim();
  }
  return out;
}

export function hasSession(cookies: Record<string, string>): boolean {
  return Boolean(cookies.a1) && Boolean(cookies.web_session);
}

function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

export function signedPost(state: XhsState, apiOrigin: string, api: string, data: unknown): SignedRequest {
  const context = state.nextSignContext();
  const body = JSON.stringify(data);
  const now = Number(context.now);
  const input: Record<string, unknown> = {
    api,
    data: body,
    cookie: state.documentCookie,
    a1: state.a1,
    b1: state.currentB1(now),
    dslPair: state.dslPair(now),
    tier: context.tier,
  };
  for (const key of ['now', 'version', 'loadts', 'seq', 'envConst', 'envFpTail', 'webBuild', 'signVersion', 'appId', 'platform']) {
    if (key in context) input[key] = context[key];
  }
  const signed = signFull(input);
  const tier = String(context.tier ?? '');
  const x3 = String(signed.x3 ?? '');
  if (!x3.startsWith(`mns${tier}_`) || x3.length !== MNS_LENGTH[tier]) {
    throw new XhsError(`小红书 X-s 签名失败（mns${tier}，长度 ${x3.length}）`, 'XHS_SIGN_FAILED');
  }
  const xsCommon = String(signed.xs_common ?? '');
  if (xsCommon.length === 0) throw new XhsError('小红书 X-S-Common 生成失败', 'XHS_SIGN_FAILED');
  const headers: Record<string, string> = {
    referer: `${NOTE_WEB}/`,
    'x-xray-traceid': xrayTraceId(now),
    'x-t': String(signed.xt),
    'x-b3-traceid': b3TraceId(),
    'x-s-common': xsCommon,
    'user-agent': XHS_USER_AGENT,
    accept: XHR_ACCEPT,
    'content-type': CONTENT_TYPE,
    'x-s': String(signed.xs),
    'accept-encoding': ACCEPT_ENCODING,
    'accept-language': BUSINESS_LANG,
    cookie: cookieHeader(state.cookies),
    origin: NOTE_WEB,
    priority: 'u=1, i',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-site',
  };
  return { url: `${apiOrigin}${api}`, method: 'POST', headers: BUSINESS_POST_ORDER.map((name) => [name, headers[name] as string]), body };
}

export function createHttp(browser: BrowserProfile, timeoutMs: number) {
  return {
    async send(request: SignedRequest, signal?: AbortSignal): Promise<Response> {
      const aborted = (): boolean => signal?.aborted === true;
      if (aborted()) throw webError('小红书请求已取消', 'WEB_ABORTED', { cause: signal?.reason });
      try {
        return await (sender ?? defaultSender)(request, { browser, timeoutMs, signal });
      } catch (error) {
        if (aborted()) throw webError('小红书请求已取消', 'WEB_ABORTED', { cause: signal?.reason ?? error });
        throw error instanceof XhsError
          ? error
          : new XhsError(`小红书网络错误：${error instanceof Error ? error.message : String(error)}`, 'XHS_NETWORK');
      }
    },
  };
}

export type XhsHttp = ReturnType<typeof createHttp>;
