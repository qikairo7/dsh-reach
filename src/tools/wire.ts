import type { BrowserAlias, BrowserProfile, EmulationOS, Transport } from 'wreq-js';
import { webError } from '../errors.ts';
import { BiliSearchError } from './bili/errors.ts';
import { XSearchError } from './x/errors.ts';
import { XhsError } from './xhs/errors.ts';

export interface WireRequest {
  url: string;
  method?: string;
  headers: Array<[string, string]>;
  body?: string | null;
}

export interface WireOptions {
  browser?: BrowserProfile | BrowserAlias;
  os?: EmulationOS;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type WireSender = (prepared: WireRequest, options: WireOptions) => Promise<Response>;

interface WireError extends Error {
  readonly code: string;
}

interface WireErrorConstructor {
  new (message: string, code: string, options?: { cause?: unknown }): WireError;
}

export interface WireConfig {
  abortMessage: string;
  errorPrefix: string;
  networkCode: string;
  errorClass: WireErrorConstructor;
  os: EmulationOS;
}

export interface Wire {
  assertLive(signal: AbortSignal | undefined): void;
  send(prepared: WireRequest, options: WireOptions): Promise<Response>;
}

export function withCookie(headers: Array<[string, string]>, cookie: string): Array<[string, string]> {
  const next = [...headers];
  if (cookie === '') return next;
  const at = next.findIndex(([name]) => name.toLowerCase() === 'priority');
  next.splice(at < 0 ? next.length : at, 0, ['cookie', cookie]);
  return next;
}

export type WreqModule = typeof import('wreq-js');

export function createWireSender(
  config: WireConfig,
  sender?: WireSender,
  loadWreq: () => Promise<WreqModule> = () => import('wreq-js'),
): Wire {
  const transports = new Map<string, Promise<Transport>>();

  function transportFor(browser: BrowserProfile | BrowserAlias | undefined, os: EmulationOS): Promise<Transport> {
    const slot = `${String(browser)}|${os}`;
    const cached = transports.get(slot);
    if (cached !== undefined) return cached;
    const created = loadWreq().then((wreq) => wreq.createTransport({ browser: browser as BrowserProfile, os }));
    const pending = created.catch((error: unknown) => {
      if (transports.get(slot) === pending) transports.delete(slot);
      throw error;
    });
    transports.set(slot, pending);
    return pending;
  }

  async function defaultSender(prepared: WireRequest, options: WireOptions): Promise<Response> {
    const wreq = await loadWreq();
    return wreq.fetch(prepared.url, {
      method: prepared.method ?? 'GET',
      headers: prepared.headers,
      body: prepared.body ?? undefined,
      transport: await transportFor(options.browser, options.os ?? config.os),
      timeout: options.timeoutMs,
      redirect: 'manual',
      disableDefaultHeaders: true,
      signal: options.signal,
    });
  }

  function assertLive(signal: AbortSignal | undefined): void {
    if (signal?.aborted === true) throw webError(config.abortMessage, 'WEB_ABORTED', { cause: signal.reason });
  }

  return {
    assertLive,
    async send(prepared, options) {
      assertLive(options.signal);
      try {
        return await (sender ?? defaultSender)(prepared, options);
      } catch (error) {
        if (options.signal?.aborted === true) {
          throw webError(config.abortMessage, 'WEB_ABORTED', { cause: options.signal.reason ?? error });
        }
        throw error instanceof config.errorClass
          ? error
          : new config.errorClass(`${config.errorPrefix}${error instanceof Error ? error.message : String(error)}`, config.networkCode, {
              cause: error,
            });
      }
    },
  };
}

export const WIRE_CONFIGS = {
  x: {
    abortMessage: 'X 请求已取消',
    errorPrefix: 'X 网络错误：',
    networkCode: 'X_NETWORK',
    errorClass: XSearchError,
    os: 'windows',
  },
  bilibili: {
    abortMessage: 'B 站请求已取消',
    errorPrefix: 'B 站网络错误：',
    networkCode: 'BILI_NETWORK',
    errorClass: BiliSearchError,
    os: 'windows',
  },
  xhs: {
    abortMessage: '小红书请求已取消',
    errorPrefix: '小红书网络错误：',
    networkCode: 'XHS_NETWORK',
    errorClass: XhsError,
    os: 'windows',
  },
} satisfies Record<string, WireConfig>;

export const toolWires = {
  x: createWireSender(WIRE_CONFIGS.x),
  bilibili: createWireSender(WIRE_CONFIGS.bilibili),
  xhs: createWireSender(WIRE_CONFIGS.xhs),
};
