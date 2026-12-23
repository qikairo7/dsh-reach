#!/usr/bin/env node

import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingHttpHeaders, RequestOptions as NodeRequestOptions } from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ProviderRequestError, requestJSON, requestText } from '../../src/http.ts';
import { OFFLINE_FETCH_STUB, runChecks } from '../../scripts/gates-lib.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

interface HostCall {
  url: string;
  method: string;
  headers: Headers;
  body: string | undefined;
  redirect: RequestInit['redirect'];
  signal: AbortSignal | undefined;
}

interface PinnedCall {
  options: NodeRequestOptions;
  body: string | undefined;
}

type StubMessage = Readable & {
  statusCode: number;
  headers: IncomingHttpHeaders;
};

interface StubHandle {
  on(event: string, handler: (error: Error) => void): StubHandle;
  end(body?: string): void;
  destroy(reason?: unknown): void;
}

function inputURL(input: Parameters<typeof globalThis.fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

async function withHostFetch(
  responder: (call: HostCall) => Response | Promise<Response>,
  run: (calls: HostCall[]) => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  const calls: HostCall[] = [];
  globalThis.fetch = async (input, init) => {
    const call: HostCall = {
      url: inputURL(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : undefined,
      redirect: init?.redirect,
      signal: init?.signal ?? undefined,
    };
    calls.push(call);
    return responder(call);
  };
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

function incoming(statusCode: number, body: string, headers: IncomingHttpHeaders = {}): StubMessage {
  return Object.assign(Readable.from(body.length === 0 ? [] : [Buffer.from(body)]), { statusCode, headers });
}

async function withPinnedRequest(
  scheme: 'http' | 'https',
  responder: (call: PinnedCall) => StubMessage | undefined,
  run: (calls: PinnedCall[]) => Promise<void>,
): Promise<void> {
  const target = scheme === 'https' ? https : http;
  const original = target.request;
  const calls: PinnedCall[] = [];
  const installed = Reflect.set(target, 'request', (options: NodeRequestOptions, callback: (message: StubMessage) => void): StubHandle => {
    const call: PinnedCall = { options, body: undefined };
    calls.push(call);
    let onError: ((error: Error) => void) | undefined;
    const handle: StubHandle = {
      on(event, handler) {
        if (event === 'error') onError = handler;
        return handle;
      },
      end(body) {
        call.body = body;
        try {
          const message = responder(call);
          if (message !== undefined) setImmediate(() => callback(message));
        } catch (error) {
          onError?.(error instanceof Error ? error : new Error(String(error)));
        }
      },
      destroy(reason) {
        onError?.(reason instanceof Error ? reason : new Error(String(reason)));
      },
    };
    return handle;
  });
  if (!installed) throw new Error(`failed to install ${scheme} request stub`);
  let failed = false;
  let failure: unknown;
  try {
    await run(calls);
  } catch (error) {
    failed = true;
    failure = error;
  }
  if (!Reflect.set(target, 'request', original)) throw new Error(`failed to restore ${scheme} request`);
  if (failed) throw failure;
}

async function withEnv(name: string, value: string, run: () => Promise<void>): Promise<void> {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

const PUBLIC_LOOKUP = async (): Promise<Array<{ address: string; family: number }>> => [{ address: '93.184.216.34', family: 4 }];

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
}

async function bounded<T>(promise: Promise<T>, limitMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_accept, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} exceeded ${limitMs} ms`)), limitMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isProviderError(error: unknown, code: string, status?: number): boolean {
  return error instanceof ProviderRequestError && error.code === code && (status === undefined || error.status === status);
}

function isCodedError(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

export async function c601DefaultAndAutoKeepLegacyRouting() {
  await withHostFetch(
    () => jsonResponse({ legacy: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'https',
        () => incoming(200, '{"pinned":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          const legacy = await requestJSON('https://legacy.example/default');
          assert.deepEqual(legacy.data, { legacy: true });
          assert.equal(hostCalls.length, 1);
          assert.equal(pinnedCalls.length, 0);

          const automatic = await requestJSON('https://legacy.example/auto', { networkMode: 'auto' });
          assert.deepEqual(automatic.data, { legacy: true });
          assert.equal(hostCalls.length, 2);
          assert.equal(pinnedCalls.length, 0);

          const guarded = await requestJSON('https://legacy.example/guarded', {
            networkMode: 'auto',
            assertPublic: true,
            lookup: PUBLIC_LOOKUP,
          });
          assert.deepEqual(guarded.data, { pinned: true });
          assert.equal(hostCalls.length, 2);
          assert.equal(pinnedCalls.length, 1);
        },
      );
    },
  );
}

export async function c602DirectPinsPostAndNeverFallsBackToHost() {
  await withHostFetch(
    () => {
      throw new Error('direct must not call host fetch');
    },
    async (hostCalls) => {
      await withPinnedRequest(
        'http',
        () => incoming(200, '{"ok":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          let lookups = 0;
          const { data, response } = await requestJSON('http://api.example/v1/run', {
            networkMode: 'direct',
            method: 'POST',
            headers: { authorization: 'Bearer synthetic', 'x-test': 'yes' },
            body: { hello: 'world' },
            timeoutMs: 1_000,
            lookup: async (hostname) => {
              assert.equal(hostname, 'api.example');
              lookups += 1;
              return PUBLIC_LOOKUP();
            },
          });
          assert.deepEqual(data, { ok: true });
          assert.equal(response.status, 200);
          assert.equal(lookups, 1);
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 1);
          const call = pinnedCalls[0];
          assert.ok(call !== undefined);
          assert.equal(call.options.hostname, 'api.example');
          assert.equal(call.options.port, 80);
          assert.equal(call.options.path, '/v1/run');
          assert.equal(call.options.method, 'POST');
          assert.equal(call.body, '{"hello":"world"}');
          assert.deepEqual(call.options.headers, {
            accept: 'application/json',
            authorization: 'Bearer synthetic',
            'x-test': 'yes',
          });
          assert.ok(call.options.agent instanceof http.Agent);
          const lookup = call.options.lookup;
          assert.ok(lookup !== undefined);
          const pinned = await new Promise((accept, reject) =>
            lookup('api.example', { all: true }, (error, value) => (error ? reject(error) : accept(value))),
          );
          assert.deepEqual(pinned, [{ address: '93.184.216.34', family: 4 }]);
        },
      );
    },
  );
}

export async function c603DirectBlocksPrivateTargetsDespiteLegacyEscape() {
  await withEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', '1', async () => {
    await withHostFetch(
      () => jsonResponse({ unexpected: true }),
      async (hostCalls) => {
        await withPinnedRequest(
          'http',
          () => incoming(200, '{"unexpected":true}', { 'content-type': 'application/json' }),
          async (pinnedCalls) => {
            await assert.rejects(
              () =>
                requestJSON('https://private.example/x', {
                  networkMode: 'direct',
                  lookup: async () => [{ address: '10.0.0.9', family: 4 }],
                }),
              (error) => isCodedError(error, 'WEB_PRIVATE_URL'),
            );
            await assert.rejects(
              () =>
                requestJSON('https://mixed.example/x', {
                  networkMode: 'direct',
                  lookup: async () => [
                    { address: '93.184.216.34', family: 4 },
                    { address: '127.0.0.1', family: 4 },
                  ],
                }),
              (error) => isCodedError(error, 'WEB_PRIVATE_URL'),
            );
            await assert.rejects(
              () => requestJSON('http://127.0.0.1/x', { networkMode: 'direct' }),
              (error) => isCodedError(error, 'WEB_PRIVATE_URL'),
            );
            await assert.rejects(
              () => requestJSON('ftp://public.example/x', { networkMode: 'direct' }),
              (error) => isCodedError(error, 'WEB_INVALID_URL'),
            );
            assert.equal(hostCalls.length, 0);
            assert.equal(pinnedCalls.length, 0);
          },
        );
      },
    );
  });
}

export async function c604HostValidatesThenUsesHostFetchWithoutFallback() {
  await withHostFetch(
    () => jsonResponse({ host: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'https',
        () => incoming(200, '{"unexpected":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          let lookups = 0;
          const result = await requestJSON('https://host.example/path', {
            networkMode: 'host',
            assertPublic: true,
            method: 'POST',
            headers: { 'x-host': 'yes' },
            body: { via: 'host' },
            redirect: 'manual',
            lookup: async () => {
              lookups += 1;
              return PUBLIC_LOOKUP();
            },
          });
          assert.deepEqual(result.data, { host: true });
          assert.equal(lookups, 1);
          assert.equal(hostCalls.length, 1);
          assert.equal(pinnedCalls.length, 0);
          const call = hostCalls[0];
          assert.ok(call !== undefined);
          assert.equal(call.url, 'https://host.example/path');
          assert.equal(call.method, 'POST');
          assert.equal(call.body, '{"via":"host"}');
          assert.equal(call.redirect, 'manual');
          assert.equal(call.headers.get('x-host'), 'yes');
          assert.equal(call.headers.get('accept'), 'application/json');

          await assert.rejects(
            () =>
              requestJSON('https://blocked.example/', {
                networkMode: 'host',
                assertPublic: true,
                lookup: async () => [{ address: '127.0.0.1', family: 4 }],
              }),
            (error) => isCodedError(error, 'WEB_PRIVATE_URL'),
          );
          assert.equal(hostCalls.length, 1);
          assert.equal(pinnedCalls.length, 0);

          await requestJSON('http://127.0.0.1/unguarded', { networkMode: 'host' });
          assert.equal(hostCalls.length, 2);

          await withEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', '1', async () => {
            await requestJSON('https://allowed.example/', {
              networkMode: 'host',
              assertPublic: true,
              lookup: async () => {
                throw new Error('legacy escape must not resolve');
              },
            });
          });
          assert.equal(hostCalls.length, 3);

          await withHostFetch(
            () => {
              throw new Error('synthetic host failure');
            },
            async (failingHostCalls) => {
              await assert.rejects(
                () => requestJSON('https://fail.example/', { networkMode: 'host' }),
                (error) => error instanceof ProviderRequestError && /synthetic host failure/u.test(error.message),
              );
              assert.equal(failingHostCalls.length, 1);
              assert.equal(pinnedCalls.length, 0);
            },
          );
        },
      );
    },
  );
}

export async function c605InvalidNetworkModeFailsBeforeExchange() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'https',
        () => incoming(200, '{"unexpected":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          for (const mode of ['proxy-secret-token', '', 'AUTO', 'direct ']) {
            await assert.rejects(
              () => requestJSON('https://mode.example/', { networkMode: mode }),
              (error) =>
                error instanceof ProviderRequestError &&
                error.code === 'WEB_PROVIDER_ERROR' &&
                error.name === 'InvalidNetworkModeError' &&
                error.message === 'invalid networkMode' &&
                (mode.length === 0 || !error.message.includes(mode)),
              `networkMode=${JSON.stringify(mode)}`,
            );
          }
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 0);
        },
      );
    },
  );
}

export async function c606DirectPreservesTlsIdentityAndVerification() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'https',
        () => incoming(200, '{"tls":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          const result = await requestJSON('https://tls.example:8443/v1', {
            networkMode: 'direct',
            lookup: PUBLIC_LOOKUP,
          });
          assert.deepEqual(result.data, { tls: true });
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 1);
          const call = pinnedCalls[0];
          assert.ok(call !== undefined);
          assert.equal(call.options.hostname, 'tls.example');
          assert.equal(call.options.port, 8443);
          assert.ok(call.options.agent instanceof https.Agent);
          assert.equal('rejectUnauthorized' in call.options, false);
          assert.equal('servername' in call.options, false);
          const lookup = call.options.lookup;
          assert.ok(lookup !== undefined);
          const pinned = await new Promise((accept, reject) =>
            lookup('tls.example', { all: true }, (error, value) => (error ? reject(error) : accept(value))),
          );
          assert.deepEqual(pinned, [{ address: '93.184.216.34', family: 4 }]);
        },
      );
    },
  );
}

export async function c607DirectPreservesTimeoutCancellationAndBodyLimit() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'http',
        () => undefined,
        async (timeoutCalls) => {
          await assert.rejects(
            () =>
              requestJSON('http://slow.example/timeout', {
                networkMode: 'direct',
                lookup: PUBLIC_LOOKUP,
                timeoutMs: 20,
              }),
            (error) =>
              error instanceof ProviderRequestError && error.code === 'WEB_PROVIDER_ERROR' && /timed out after 20 ms/u.test(error.message),
          );
          assert.equal(timeoutCalls.length, 1);
        },
      );

      await withPinnedRequest(
        'http',
        () => undefined,
        async (abortCalls) => {
          const controller = new AbortController();
          setTimeout(() => controller.abort(), 20);
          await assert.rejects(
            () =>
              requestJSON('http://slow.example/abort', {
                networkMode: 'direct',
                lookup: PUBLIC_LOOKUP,
                signal: controller.signal,
                timeoutMs: 5_000,
              }),
            (error) => isProviderError(error, 'WEB_ABORTED'),
          );
          assert.equal(abortCalls.length, 1);
        },
      );

      await withPinnedRequest(
        'http',
        () => incoming(200, 'x'.repeat(64), { 'content-type': 'application/json' }),
        async (sizeCalls) => {
          await assert.rejects(
            () =>
              requestText('http://large.example/', {
                networkMode: 'direct',
                lookup: PUBLIC_LOOKUP,
                maxBytes: 16,
                tooLargeCode: 'WEB_FETCH_TOO_LARGE',
              }),
            (error) =>
              error instanceof ProviderRequestError && error.code === 'WEB_FETCH_TOO_LARGE' && /exceeded 16 bytes/u.test(error.message),
          );
          assert.equal(sizeCalls.length, 1);
        },
      );

      assert.equal(hostCalls.length, 0);
    },
  );
}

export async function c608DirectDoesNotFollowRedirectsOrReplayFailures() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'http',
        () => incoming(302, '', { location: 'https://other.example/next' }),
        async (redirectCalls) => {
          await assert.rejects(
            () =>
              requestJSON('http://redirect.example/start', {
                networkMode: 'direct',
                redirect: 'follow',
                lookup: PUBLIC_LOOKUP,
              }),
            (error) => isProviderError(error, 'WEB_PROVIDER_ERROR', 302),
          );
          assert.equal(redirectCalls.length, 1);
        },
      );

      await withPinnedRequest(
        'http',
        () => {
          throw Object.assign(new Error('synthetic connection refused'), { code: 'ECONNREFUSED' });
        },
        async (failureCalls) => {
          await assert.rejects(
            () =>
              requestJSON('http://failure.example/', {
                networkMode: 'direct',
                lookup: PUBLIC_LOOKUP,
              }),
            (error) =>
              error instanceof ProviderRequestError &&
              error.code === 'WEB_PROVIDER_ERROR' &&
              /synthetic connection refused/u.test(error.message),
          );
          assert.equal(failureCalls.length, 1);
        },
      );

      assert.equal(hostCalls.length, 0);
    },
  );
}

export async function c609DirectPinsFakeIpWithoutHostFallback() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'http',
        () => incoming(200, '{"fake":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          const result = await requestJSON('http://fake.example/', {
            networkMode: 'direct',
            lookup: async () => [{ address: '198.18.0.7', family: 4 }],
          });
          assert.deepEqual(result.data, { fake: true });
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 1);
          const call = pinnedCalls[0];
          assert.ok(call !== undefined);
          const lookup = call.options.lookup;
          assert.ok(lookup !== undefined);
          const pinned = await new Promise((accept, reject) =>
            lookup('fake.example', { all: true }, (error, value) => (error ? reject(error) : accept(value))),
          );
          assert.deepEqual(pinned, [{ address: '198.18.0.7', family: 4 }]);
        },
      );
    },
  );
}

export async function c610DirectDnsTimeoutHonorsRequestBudget() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'http',
        () => incoming(200, '{"unexpected":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          await assert.rejects(
            () =>
              bounded(
                requestJSON('http://dns-timeout.example/', {
                  networkMode: 'direct',
                  timeoutMs: 25,
                  lookup: () => new Promise<never>(() => {}),
                }),
                250,
                'direct DNS timeout',
              ),
            (error) =>
              error instanceof ProviderRequestError && error.code === 'WEB_PROVIDER_ERROR' && /timed out after 25 ms/u.test(error.message),
          );
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 0);
        },
      );
    },
  );
}

export async function c611DirectDnsResolutionHonorsExternalAbort() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'http',
        () => incoming(200, '{"unexpected":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 20);
          try {
            await assert.rejects(
              () =>
                bounded(
                  requestJSON('http://dns-abort.example/', {
                    networkMode: 'direct',
                    signal: controller.signal,
                    timeoutMs: 5_000,
                    lookup: () => new Promise<never>(() => {}),
                  }),
                  250,
                  'direct DNS abort',
                ),
              (error) => isProviderError(error, 'WEB_ABORTED'),
            );
          } finally {
            clearTimeout(timer);
          }
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 0);
        },
      );
    },
  );
}

export async function c612PreAbortedDirectSkipsDnsAndExchange() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'http',
        () => incoming(200, '{"unexpected":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          let lookups = 0;
          await assert.rejects(
            () =>
              bounded(
                requestJSON('http://dns-pre-abort.example/', {
                  networkMode: 'direct',
                  signal: AbortSignal.abort(),
                  timeoutMs: 5_000,
                  lookup: async () => {
                    lookups += 1;
                    return PUBLIC_LOOKUP();
                  },
                }),
                250,
                'pre-aborted direct DNS',
              ),
            (error) => isProviderError(error, 'WEB_ABORTED'),
          );
          assert.equal(lookups, 0);
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 0);
        },
      );
    },
  );
}

export async function c613LateDirectDnsResolutionDoesNotSendRequest() {
  type TestLookup = readonly { readonly address: string; readonly family: number }[];
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'http',
        () => incoming(200, '{"unexpected":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          let resolveLookup: ((addresses: TestLookup) => void) | undefined;
          const lookup = () =>
            new Promise<TestLookup>((resolve) => {
              resolveLookup = resolve;
            });
          await assert.rejects(
            () =>
              bounded(
                requestJSON('http://dns-late.example/', {
                  networkMode: 'direct',
                  timeoutMs: 20,
                  lookup,
                }),
                250,
                'late direct DNS',
              ),
            (error) =>
              error instanceof ProviderRequestError && error.code === 'WEB_PROVIDER_ERROR' && /timed out after 20 ms/u.test(error.message),
          );
          assert.ok(resolveLookup !== undefined, 'direct 请求必须先发起 lookup');
          resolveLookup([{ address: '93.184.216.34', family: 4 }]);
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 0);
        },
      );
    },
  );
}

export async function c614DirectDnsFailurePreservesWebErrorType() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'http',
        () => incoming(200, '{"unexpected":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          await assert.rejects(
            () =>
              requestJSON('http://dns-error.example/', {
                networkMode: 'direct',
                lookup: async () => {
                  throw new Error('synthetic DNS failure');
                },
              }),
            (error) =>
              error instanceof Error &&
              error.name === 'WebError' &&
              isCodedError(error, 'WEB_PRIVATE_URL') &&
              !(error instanceof ProviderRequestError),
          );
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 0);
        },
      );
    },
  );
}

export async function c615AutoHostFailureDoesNotRetryThroughPinnedDirect() {
  await withHostFetch(
    () => {
      throw new Error('synthetic auto host failure');
    },
    async (hostCalls) => {
      await withPinnedRequest(
        'https',
        () => incoming(200, '{"unexpected":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          await assert.rejects(
            () => requestJSON('https://auto-host-failure.example/', { networkMode: 'auto' }),
            (error) =>
              error instanceof ProviderRequestError &&
              error.code === 'WEB_PROVIDER_ERROR' &&
              /synthetic auto host failure/u.test(error.message),
          );
          assert.equal(hostCalls.length, 1);
          assert.equal(pinnedCalls.length, 0);
        },
      );
    },
  );
}

export async function c616AutoPublicPinsValidatedAddressWithoutHostFallback() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'https',
        () => incoming(200, '{"pinned":true}', { 'content-type': 'application/json' }),
        async (pinnedCalls) => {
          let lookups = 0;
          const result = await requestJSON('https://auto-public.example/mcp', {
            networkMode: 'auto',
            assertPublic: true,
            method: 'POST',
            body: { query: 'auto' },
            lookup: async (hostname) => {
              assert.equal(hostname, 'auto-public.example');
              lookups += 1;
              return PUBLIC_LOOKUP();
            },
          });
          assert.deepEqual(result.data, { pinned: true });
          assert.equal(lookups, 1);
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 1);
          const call = pinnedCalls[0];
          assert.ok(call !== undefined);
          assert.equal(call.options.hostname, 'auto-public.example');
          assert.ok(call.options.agent instanceof https.Agent);
          assert.equal(call.body, '{"query":"auto"}');
          const lookup = call.options.lookup;
          assert.ok(lookup !== undefined);
          const pinned = await new Promise((accept, reject) =>
            lookup('auto-public.example', { all: true }, (error, value) => (error ? reject(error) : accept(value))),
          );
          assert.deepEqual(pinned, [{ address: '93.184.216.34', family: 4 }]);
        },
      );
    },
  );
}

export async function c617AutoPinnedFailureDoesNotRetryThroughHost() {
  await withHostFetch(
    () => jsonResponse({ unexpected: true }),
    async (hostCalls) => {
      await withPinnedRequest(
        'https',
        () => {
          throw Object.assign(new Error('synthetic auto pinned failure'), { code: 'ECONNREFUSED' });
        },
        async (pinnedCalls) => {
          let lookups = 0;
          await assert.rejects(
            () =>
              requestJSON('https://auto-pinned-failure.example/', {
                networkMode: 'auto',
                assertPublic: true,
                lookup: async () => {
                  lookups += 1;
                  return PUBLIC_LOOKUP();
                },
              }),
            (error) =>
              error instanceof ProviderRequestError &&
              error.code === 'WEB_PROVIDER_ERROR' &&
              /synthetic auto pinned failure/u.test(error.message),
          );
          assert.equal(lookups, 1);
          assert.equal(hostCalls.length, 0);
          assert.equal(pinnedCalls.length, 1);
        },
      );
    },
  );
}

const CHECKS = {
  C601: c601DefaultAndAutoKeepLegacyRouting,
  C602: c602DirectPinsPostAndNeverFallsBackToHost,
  C603: c603DirectBlocksPrivateTargetsDespiteLegacyEscape,
  C604: c604HostValidatesThenUsesHostFetchWithoutFallback,
  C605: c605InvalidNetworkModeFailsBeforeExchange,
  C606: c606DirectPreservesTlsIdentityAndVerification,
  C607: c607DirectPreservesTimeoutCancellationAndBodyLimit,
  C608: c608DirectDoesNotFollowRedirectsOrReplayFailures,
  C609: c609DirectPinsFakeIpWithoutHostFallback,
  C610: c610DirectDnsTimeoutHonorsRequestBudget,
  C611: c611DirectDnsResolutionHonorsExternalAbort,
  C612: c612PreAbortedDirectSkipsDnsAndExchange,
  C613: c613LateDirectDnsResolutionDoesNotSendRequest,
  C614: c614DirectDnsFailurePreservesWebErrorType,
  C615: c615AutoHostFailureDoesNotRetryThroughPinnedDirect,
  C616: c616AutoPublicPinsValidatedAddressWithoutHostFallback,
  C617: c617AutoPinnedFailureDoesNotRetryThroughHost,
};

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runChecks(Object.entries(CHECKS), { failure: 'full', failStream: 'error' });
}
