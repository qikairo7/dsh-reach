import type { BrowserProfile, Transport } from 'wreq-js';
import { webError } from '../../errors.ts';
import { BiliSearchError } from './errors.ts';
const COOKIE_HEADER_GOES_BEFORE = 'priority';
type Sender = (
  prepared: { url: string; headers: Array<[string, string]> },
  options: { browser?: BrowserProfile; timeoutMs?: number; signal?: AbortSignal },
) => Promise<Response>;
let sender: Sender | null = null;
const transports: Record<string, Promise<Transport>> = {};
export function setSenderForTests(fn: Sender): () => void {
  const previous = sender;
  sender = fn;
  return () => {
    sender = previous;
  };
}
async function defaultSender(prepared: { url: string; headers: Array<[string, string]> }, options: Parameters<Sender>[1]) {
  const wreq = await import('wreq-js');
  const slot = String(options.browser);
  transports[slot] ??= wreq.createTransport({ browser: options.browser, os: 'windows' });
  return wreq.fetch(prepared.url, {
    method: 'GET',
    headers: prepared.headers,
    transport: await transports[slot],
    timeout: options.timeoutMs,
    redirect: 'manual',
    disableDefaultHeaders: true,
    signal: options.signal,
  });
}
const aborted = (signal?: AbortSignal): boolean => signal?.aborted === true;
export function hasSession(cookie: string): boolean {
  return /(?:^|;\s*)SESSDATA=/u.test(cookie);
}
export function createHttp(browser: BrowserProfile, timeoutMs: number, cookie: string) {
  return {
    async request(url: string, headers: Array<[string, string]>, signal?: AbortSignal): Promise<Response> {
      if (aborted(signal)) throw webError('B 站请求已取消', 'WEB_ABORTED', { cause: signal?.reason });
      const fresh = [...headers];
      if (cookie !== '') {
        const at = fresh.findIndex(([name]) => name.toLowerCase() === COOKIE_HEADER_GOES_BEFORE);
        fresh.splice(at < 0 ? fresh.length : at, 0, ['cookie', cookie]);
      }
      try {
        return await (sender ?? defaultSender)({ url, headers: fresh }, { browser, timeoutMs, signal });
      } catch (error) {
        if (aborted(signal)) throw webError('B 站请求已取消', 'WEB_ABORTED', { cause: signal?.reason ?? error });
        throw error instanceof BiliSearchError
          ? error
          : new BiliSearchError(`B 站网络错误：${error instanceof Error ? error.message : String(error)}`, 'BILI_NETWORK');
      }
    },
  };
}
export type BiliHttp = ReturnType<typeof createHttp>;
