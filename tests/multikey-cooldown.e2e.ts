import { expect, test } from 'e2e';
import { createProviders } from '../src/index.ts';
import { createAccountGuard } from '../src/freeBudget.ts';
import { webError } from '../src/errors.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

interface CapturedCall {
  readonly url: string;
  readonly authorization: string;
}

async function withMockedFetch<T>(
  responseFor: (call: CapturedCall) => { status?: number; body: unknown },
  run: (calls: CapturedCall[]) => Promise<T>,
): Promise<T> {
  const calls: CapturedCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string> | Headers }) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request).url);
    const rawHeaders = init?.headers ?? {};
    const headers: Record<string, string> = {};
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    } else {
      for (const [key, value] of Object.entries(rawHeaders)) headers[key.toLowerCase()] = String(value);
    }
    const call: CapturedCall = { url, authorization: headers.authorization ?? '' };
    calls.push(call);
    const spec = responseFor(call);
    return new Response(JSON.stringify(spec.body), {
      status: spec.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

test.describe('多 Key 限流冷却隔离', { platforms: ['node'], tags: ['multikey-cooldown'] }, () => {
  test('单 Key 遇到 429 只冷却该 Key，其余健康 Key 继续轮换成功', async () => {
    const healthyKey = 'tvly-healthy-key-2';
    const limitedKey = 'tvly-limited-key-1';
    const tavilyBody = {
      answer: '',
      results: [{ url: 'https://example.com/a', title: 'ok', content: 'healthy result' }],
    };
    const settings = () => ({
      ...DEFAULT_SETTINGS,
      requestTimeoutMs: 5000,
      tavily: {
        ...DEFAULT_SETTINGS.tavily,
        enabled: true,
        baseURL: 'https://api.tavily.com',
        apiKeyEnv: 'TAVILY_API_KEY',
      },
    });
    const resolveKey = async (ref: string | undefined) => {
      if (ref === 'TAVILY_API_KEY') return limitedKey;
      if (ref === 'TAVILY_API_KEY_2') return healthyKey;
      return undefined;
    };
    const providers = createProviders({ settings: settings as never, resolveKey: resolveKey as never });
    await withMockedFetch(
      (call) =>
        call.authorization === `Bearer ${limitedKey}`
          ? { status: 429, body: { error: 'rate limit exceeded' } }
          : { status: 200, body: tavilyBody },
      async (calls) => {
        const sequence: string[] = [];
        for (let round = 0; round < 3; round += 1) {
          const before = calls.length;
          const result = await (
            providers.tavily as unknown as { search(req: { query: string }): Promise<{ sources: readonly unknown[] }> }
          ).search({
            query: `round-${round}`,
          });
          expect(result.sources).toHaveLength(1);
          for (const call of calls.slice(before)) {
            sequence.push(call.authorization === `Bearer ${limitedKey}` ? 'key1' : 'key2');
          }
        }
        expect(sequence).toEqual(['key1', 'key2', 'key2', 'key2']);
        expect(calls.filter((call) => call.authorization === `Bearer ${limitedKey}`)).toHaveLength(1);
        expect(calls.filter((call) => call.authorization === `Bearer ${healthyKey}`)).toHaveLength(3);
      },
    );
  });

  test('账号 Guard 对 quota 只冷却当前 Key，但 TinyFish 不确定超时仍暂停整个 provider', async () => {
    let now = 1_000_000;
    const tavilyGuard = createAccountGuard(
      'tavily',
      () => ({ tavily: { enabled: true, baseURL: 'https://api.tavily.com', apiKeyEnv: 'TAVILY_API_KEY' } }) as never,
      () => now,
    );
    const first = await tavilyGuard('key-a', 'search', [{}]);
    expect(first).not.toBeNull();
    first?.release(first.token, Object.assign(webError('quota exceeded', 'WEB_RATE_LIMITED'), { status: 429 }));
    const skipped: string[] = [];
    expect(await tavilyGuard('key-a', 'search', [{}], (reason) => skipped.push(reason))).toBeNull();
    expect(skipped).toEqual(['paused']);
    expect(await tavilyGuard('key-b', 'search', [{}])).not.toBeNull();
    now += 300_000;
    expect(await tavilyGuard('key-a', 'search', [{}])).not.toBeNull();

    const tinyfishGuard = createAccountGuard(
      'tinyfish',
      () =>
        ({
          tinyfish: {
            enabled: true,
            baseURL: 'https://api.search.tinyfish.ai',
            fetchBaseURL: 'https://api.fetch.tinyfish.ai',
            apiKeyEnv: 'TINYFISH_API_KEY',
          },
        }) as never,
      () => now,
    );
    const tinyfishHandle = await tinyfishGuard('tf-key-1', 'search', [{}]);
    expect(tinyfishHandle).not.toBeNull();
    tinyfishHandle?.release(tinyfishHandle.token, Object.assign(new Error('request timed out'), { name: 'TimeoutError' }));
    const tinyfishSkips: string[] = [];
    expect(await tinyfishGuard('tf-key-2', 'search', [{}], (reason) => tinyfishSkips.push(reason))).toBeNull();
    expect(tinyfishSkips).toEqual(['paused']);
  });
});
