import type { BrowserAlias, BrowserProfile, EmulationOS, Transport } from 'wreq-js';
import { webError } from '../errors.ts';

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
