import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInvariantRegistry, equal, ok, runChecks, same } from '../../scripts/gates-lib.ts';
import { resolveSettings, SETTINGS_SPEC } from '../../src/settings.ts';
import { measure, type Observation } from '../quality/measure.ts';
import { routePlan } from '../quality/plan.ts';

const ADDRESS = 'https://api.keenable.ai/v1/search';
const SYNTHETIC_VALUE = 'synthetic-env-proof-value';
const repositoryRoot = resolve(import.meta.dirname, '..', '..');

function channelSnapshot(): readonly unknown[] {
  return [http.request, http.get, https.request, https.get];
}

async function withFetchStub<T>(stub: typeof fetch, body: () => Promise<T>): Promise<T> {
  const guard = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await body();
  } finally {
    globalThis.fetch = guard;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJsonObject(text: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isObject(parsed)) throw new Error(`${label} must be an object`);
  return parsed;
}

function createFixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, out: join(root, 'output'), envPath: join(root, 'settings.fixture') };
}

function runLive(arguments_: string[]) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--import', './e2e/lib/offline-guard.ts', 'e2e/quality/live.ts', ...arguments_],
    { cwd: repositoryRoot, encoding: 'utf8', env },
  );
  if (result.error !== undefined) throw result.error;
  return result;
}

function output(result: ReturnType<typeof runLive>): string {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

const { invariant, asEntries } = createInvariantRegistry();

invariant('quality:usage-priority-and-paid-follow-up', async () => {
  let count = 0;
  const stub: typeof fetch = async () => {
    const credits = count * 2;
    count += 1;
    return Response.json({ usage: { credits, paid: count === 2 }, results: [] });
  };
  const channels = channelSnapshot();
  const result = await withFetchStub(stub, async () => {
    const measured = await measure(async () => {
      const responses = await Promise.all([fetch(ADDRESS), fetch(ADDRESS)]);
      for (const response of responses) await response.json();
      return { sources: [], usage: { credits: 2, paid: true } };
    });
    equal(globalThis.fetch, stub, 'fetch stub remains after measure');
    same(channelSnapshot(), channels, 'http channels remain untouched');
    return measured;
  });
  equal(result.observation.requests, 2, 'two wire requests recorded');
  same(result.observation.services, ['keenable', 'keenable'], 'both requests attributed to keenable');
  same(
    result.observation.usage,
    [
      { credits: 0, paid: false },
      { credits: 2, paid: true },
    ],
    'per-request usage array survives paid follow-up without replacing first report',
  );
});

invariant('quality:usage-amount-guards', async () => {
  for (const credits of [1e308, Number.MAX_SAFE_INTEGER + 1, 0.25]) {
    const stub: typeof fetch = async () => Response.json({ usage: { credits, paid: true } });
    const result = await withFetchStub(stub, () =>
      measure(async () => {
        await fetch(ADDRESS);
        return {};
      }),
    );
    equal(result.observation.requests, 1, 'request counted');
    if (credits === 0.25) {
      same(result.observation.usage, [{ credits: 0.25, paid: true }], 'fractional credits preserved');
    } else {
      equal(Object.hasOwn(result.observation, 'usage'), false, `unsafe amount ${credits} must be dropped`);
    }
  }
  const negative: typeof fetch = async () => Response.json({ usage: { credits: -1, paid: true } });
  const negativeResult = await withFetchStub(negative, () =>
    measure(async () => {
      await fetch(ADDRESS);
      return {};
    }),
  );
  equal(Object.hasOwn(negativeResult.observation, 'usage'), false, 'negative credits dropped');
  const thirdParty: typeof fetch = async () => Response.json({ usage: { credits: 8, paid: true } });
  const thirdPartyResult = await withFetchStub(thirdParty, () => measure(() => fetch('https://example.org/v1/search')));
  equal(Object.hasOwn(thirdPartyResult.observation, 'usage'), false, 'third-party origin usage ignored');
});

invariant('quality:usage-failure-redaction-and-origin', async () => {
  const channels = channelSnapshot();
  const stub: typeof fetch = async () =>
    Response.json({ results: [{ usage: { credits: 0, paid: true }, content: 'synthetic-private-body' }] });
  const failed = await withFetchStub(stub, async () => {
    const measured = await measure(async () => {
      await fetch('https://api.keenable.ai/v1/fetch');
      throw new Error('synthetic-private-message');
    });
    equal(globalThis.fetch, stub, 'fetch restored after failure');
    same(channelSnapshot(), channels, 'channels restored after failure');
    return measured;
  });
  equal(failed.observation.requests, 1, 'failed request counted');
  same(failed.observation.usage, [{ credits: 0, paid: true }], 'page usage survives failure');
  ok(!JSON.stringify(failed.observation).includes('synthetic-private'), 'observation must not carry message or body');

  const emptyWire: typeof fetch = async () => Response.json({});
  const fallback = await withFetchStub(emptyWire, () =>
    measure(async () => {
      await fetch(ADDRESS);
      return { usage: { credits: 3, paid: true } };
    }),
  );
  same(fallback.observation.usage, [{ credits: 3, paid: true }], 'plugin result usage used only when wire reports none');

  const originStub: typeof fetch = async () => Response.json({ usage: { credits: 4 } });
  const origin = await withFetchStub(originStub, () =>
    measure(async () => {
      for (const base of [
        'http://api.keenable.ai',
        'https://api.keenable.ai:8443',
        'https://api.keenable.ai.example',
        'https://API.KEENABLE.AI:443',
      ]) {
        await fetch(base + '/v1/search');
      }
      return {};
    }),
  );
  same(origin.observation.services, ['http', 'http', 'http', 'keenable'], 'only exact official origin attributes usage');
  same(origin.observation.usage, [{ credits: 4 }], 'usage only from official origin response');

  const paused = await measure(async () => ({ usage: { credits: 5, paid: false } }));
  equal(paused.observation.requests, 0, 'paused service sends zero requests');
  same(paused.observation.services, [], 'paused service has no services');
  equal(Object.hasOwn(paused.observation, 'usage'), false, 'paused service has no cost observation');
});

invariant('quality:failure-classification', async () => {
  const originalTimeout = AbortSignal.timeout;
  const abort = new AbortController();
  abort.abort(new DOMException('deadline', 'TimeoutError'));
  AbortSignal.timeout = () => abort.signal;
  try {
    const failureOf = async (error: Error): Promise<Observation['failure']> => {
      const result = await measure(async () => {
        throw error;
      });
      return result.observation.failure;
    };
    equal(
      await failureOf(Object.assign(new Error('shape'), { code: 'WEB_INVALID_RESPONSE' })),
      'invalid-response',
      'invalid response code',
    );
    equal(await failureOf(Object.assign(new Error('quota'), { status: 429 })), 'quota', '429 maps to quota');
    equal(await failureOf(new DOMException('aborted', 'AbortError')), 'deadline', 'AbortError maps to deadline');
    equal(await failureOf(new DOMException('deadline', 'TimeoutError')), 'deadline', 'TimeoutError maps to deadline');
    equal(await failureOf(Object.assign(new Error('stop'), { code: 'WEB_ABORTED' })), 'deadline', 'WEB_ABORTED maps to deadline');
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});

invariant('quality:public-route-plan', () => {
  const routes: readonly (readonly [string, string])[] = [
    ['fast', 'fast'],
    ['auto', 'fast'],
    ['quality', 'clean'],
  ];
  for (const [route, fetchMode] of routes) {
    const plan = routePlan(route, 5, true);
    const settings = resolveSettings(plan.config);
    equal(settings.searchMode, route, `${route} search mode`);
    equal(settings.fetchMode, fetchMode, `${route} fetch mode`);
    equal(settings.fastMaxFallbacks, 5, 'requested fallback setting preserved');
    equal(settings.searchCacheTtlMs, 1, 'search cache ttl forced to 1ms');
    equal(settings.fetchCacheTtlMs, 1, 'fetch cache ttl forced to 1ms');
    equal(plan.effectiveFastFallbacks, 1, 'five fallbacks collapse to one extra attempt');
    for (const field of SETTINGS_SPEC) {
      if (field.kind === 'string' && field.role === 'credential-ref') {
        equal(plan.config[field.key], '', `public plan clears credential ref ${field.key}`);
      }
    }
  }
  equal(routePlan('fast', 0, false).effectiveFastFallbacks, 0, 'zero fallbacks stays zero');
  equal(routePlan('fast', 1, false).effectiveFastFallbacks, 1, 'one fallback stays one');
  equal(routePlan('anysearch', 5, false).provider, 'anysearch', 'provider route keeps provider id');
});

invariant('quality:live-cli-rejects-bad-selection-without-output', () => {
  const fixture = createFixture('quality-live-positions-');
  try {
    const selections: readonly (readonly [string, string])[] = [
      ['--routes', 'http'],
      ['--cases', 'tech-ts-satisfies'],
    ];
    for (const [flag, valid] of selections) {
      const result = runLive(['--live', '--public', `--out=${fixture.out}`, `${flag}=${valid},${valid},${SYNTHETIC_VALUE}`]);
      equal(result.status, 1, `${flag} duplicate/invalid list rejected`);
      ok(output(result).includes(`${flag} item 3`), `${flag} failure identifies position only`);
      ok(!output(result).includes(SYNTHETIC_VALUE), `${flag} failure must not echo item value`);
      equal(existsSync(fixture.out), false, `${flag} failure creates no output`);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

invariant('quality:live-cli-public-and-env-file-rules', () => {
  const fixture = createFixture('quality-live-conflict-');
  try {
    writeFileSync(fixture.envPath, `SYNTHETIC_ENV_PROOF_KEY=${SYNTHETIC_VALUE}\n`);
    const conflict = runLive([
      '--live',
      '--public',
      `--env-file=${fixture.envPath}`,
      `--out=${fixture.out}`,
      '--routes=http',
      '--cases=tech-ts-satisfies',
    ]);
    equal(conflict.status, 1, '--public with --env-file rejected');
    ok(output(conflict).includes('Use --public without --env-file.'), 'conflict message names both flags');
    equal(existsSync(fixture.out), false, 'conflict creates no output');
    ok(!output(conflict).includes(SYNTHETIC_VALUE), 'conflict does not echo settings');

    const empty = createFixture('quality-live-empty-');
    try {
      writeFileSync(empty.envPath, '');
      const emptyResult = runLive([
        '--live',
        `--env-file=${empty.envPath}`,
        `--out=${empty.out}`,
        '--routes=http',
        '--cases=tech-ts-satisfies',
      ]);
      equal(emptyResult.status, 1, 'empty settings file rejected');
      ok(output(emptyResult).includes('The specified environment file has no readable settings.'), 'empty settings message');
      equal(existsSync(empty.out), false, 'empty settings creates no output');
    } finally {
      rmSync(empty.root, { recursive: true, force: true });
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

invariant('quality:live-cli-offline-run-records-unsupported', () => {
  const fixture = createFixture('quality-live-supported-');
  try {
    writeFileSync(fixture.envPath, `SYNTHETIC_ENV_PROOF_KEY=${SYNTHETIC_VALUE}\n`);
    const result = runLive([
      '--live',
      `--env-file=${fixture.envPath}`,
      `--out=${fixture.out}`,
      '--routes=http',
      '--cases=tech-ts-satisfies',
    ]);
    equal(result.status, 0, `offline run exits 0: ${output(result)}`);
    ok(output(result).includes('http search tech-ts-satisfies unsupported - -'), 'unsupported row printed');
    ok(output(result).includes('Quality observations: 1'), 'observation count printed');
    ok(!output(result).includes(SYNTHETIC_VALUE), 'stdout/stderr must not echo credential value');
    equal(existsSync(fixture.out), true, 'output directory created');
    const runText = readFileSync(join(fixture.out, 'run.json'), 'utf8');
    const observationsText = readFileSync(join(fixture.out, 'observations.jsonl'), 'utf8');
    const reportText = readFileSync(join(fixture.out, 'report.md'), 'utf8');
    const run = readJsonObject(runText, 'run.json');
    same(run.routes, ['http'], 'run records routes');
    same(run.cases, ['tech-ts-satisfies'], 'run records cases');
    same(run.searchLanguages, { 'tech-ts-satisfies': 'en' }, 'run records search language');
    equal(run.public, false, 'run records public false');
    equal(run.follow, false, 'run records follow false');
    equal(run.fastMaxFallbacks, 5, 'run records requested fallbacks');
    same(
      run.plans,
      [{ route: 'http', provider: 'http', searchMode: 'fast', fetchMode: 'fast', effectiveFastFallbacks: 1 }],
      'run records effective plan',
    );
    equal(run.cacheTtlMs, 1, 'run records cache ttl');
    const observationLines = observationsText.trim().split('\n');
    equal(observationLines.length, 1, 'one observation line');
    const observation = readJsonObject(observationLines[0] ?? '', 'observation');
    same(
      observation,
      { route: 'http', id: 'tech-ts-satisfies', category: 'technical', task: 'search', state: 'unsupported' },
      'unsupported observation has no fabricated cost or latency',
    );
    ok(reportText.includes('| http | 搜索 | 1 |'), 'report includes http search row');
    ok(reportText.includes('快速回退设置为 5，实际最多回退 1 次。'), 'report states effective fallback cap');
    for (const artifact of [runText, observationsText, reportText]) {
      ok(!artifact.includes(SYNTHETIC_VALUE), 'artifact must not contain credential value');
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

await runChecks(asEntries());
