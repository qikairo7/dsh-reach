import type { BrowserProfile } from 'wreq-js';
import { toolWires, withCookie } from '../wire.ts';
import type { Wire } from '../wire.ts';

export function hasSession(cookie: string): boolean {
  return /(?:^|;\s*)SESSDATA=/u.test(cookie);
}

export function createHttp(browser: BrowserProfile, timeoutMs: number, cookie: string, wire: Wire = toolWires.bilibili) {
  return {
    async request(url: string, headers: Array<[string, string]>, signal?: AbortSignal): Promise<Response> {
      wire.assertLive(signal);
      return wire.send({ url, headers: withCookie(headers, cookie) }, { browser, timeoutMs, signal });
    },
  };
}

export type BiliHttp = ReturnType<typeof createHttp>;
