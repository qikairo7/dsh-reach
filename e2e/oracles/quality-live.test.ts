import { spawnSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { resolveSettings, SETTINGS_SPEC } from '../../src/settings.ts';
import { measure } from '../quality/measure.ts';

const initial = globalThis.fetch;
const channels = () => [http.request, http.get, https.request, https.get];
const address = 'https://api.keenable.ai/v1/search';
afterEach(() => {
  globalThis.fetch = initial;
});

test('a paid follow-up survives a free response without double counting the final result', async () => {
  let count = 0;
  const originalChannels = channels();
  const stub = async () => Response.json({ usage: { credits: count++ * 2, paid: count === 2 }, results: [] });
  globalThis.fetch = stub;
  const result = await measure(async () => {
    const responses = await Promise.all([fetch(address), fetch(address)]);
    for (const response of responses) await response.json();
    return { sources: [], usage: { credits: 2, paid: true } };
  });
  expect(result.observation).toMatchObject({
    requests: 2,
    services: ['keenable', 'keenable'],
    usage: [
      { credits: 0, paid: false },
      { credits: 2, paid: true },
    ],
  });
  expect(globalThis.fetch).toBe(stub);
  expect(channels()).toEqual(originalChannels);
});

test('accounting ignores unsafe amounts and keeps fractional observations', async () => {
  for (const credits of [1e308, Number.MAX_SAFE_INTEGER + 1, 0.25]) {
    globalThis.fetch = async () => Response.json({ usage: { credits, paid: true } });
    const { observation } = await measure(async () => {
      await fetch(address);
      return {};
    });
    expect(observation.requests).toBe(1);
    expect(observation.usage).toEqual(credits === 0.25 ? [{ credits: 0.25, paid: true }] : undefined);
  }
});

test('ignore third party data and invalid or missing usage', async () => {
  globalThis.fetch = async () => Response.json({ usage: { credits: -1, paid: true } });
  const { observation } = await measure(async () => {
    await fetch(address);
    return {};
  });
  expect(observation).not.toHaveProperty('usage');
  globalThis.fetch = async () => Response.json({ usage: { credits: 8, paid: true } });
  const other = await measure(() => fetch('https://example.org/v1/search'));
  expect(other.observation).not.toHaveProperty('usage');
});

test('page usage survives a failure without logging returned content', async () => {
  const originalChannels = channels();
  const stub = async () => Response.json({ results: [{ usage: { credits: 0, paid: true }, content: 'synthetic-private-body' }] });
  globalThis.fetch = stub;
  const { observation } = await measure(async () => {
    await fetch('https://api.keenable.ai/v1/fetch');
    throw new Error('synthetic-private-message');
  });
  expect(observation).toMatchObject({ requests: 1, usage: [{ credits: 0, paid: true }] });
  expect(JSON.stringify(observation)).not.toContain('synthetic-private');
  expect(globalThis.fetch).toBe(stub);
  expect(channels()).toEqual(originalChannels);
});

test('a single report on the plugin result is used only when no wire reports exist', async () => {
  globalThis.fetch = async () => Response.json({});
  const { observation } = await measure(async () => {
    await fetch(address);
    return { usage: { credits: 3, paid: true } };
  });
  expect(observation.usage).toEqual([{ credits: 3, paid: true }]);
});

test('usage and service attribution require the same official origin', async () => {
  globalThis.fetch = async () => Response.json({ usage: { credits: 4 } });
  const { observation } = await measure(async () => {
    for (const origin of [
      'http://api.keenable.ai',
      'https://api.keenable.ai:8443',
      'https://api.keenable.ai.example',
      'https://API.KEENABLE.AI:443',
    ]) {
      await fetch(origin + '/v1/search');
    }
    return {};
  });
  expect(observation.services).toEqual(['http', 'http', 'http', 'keenable']);
  expect(observation.usage).toEqual([{ credits: 4 }]);
});

test('a deadline does not reclassify a distinct provider failure', async () => {
  const abort = new AbortController();
  abort.abort(new DOMException('deadline', 'TimeoutError'));
  const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(abort.signal);
  try {
    const failure = async (error: Error) => {
      const result = await measure(async () => {
        throw error;
      });
      return result.observation.failure;
    };
    expect(await failure(Object.assign(new Error('shape'), { code: 'WEB_INVALID_RESPONSE' }))).toBe('invalid-response');
    expect(await failure(Object.assign(new Error('quota'), { status: 429 }))).toBe('quota');
    expect(await failure(new DOMException('aborted', 'AbortError'))).toBe('deadline');
    expect(await failure(new DOMException('deadline', 'TimeoutError'))).toBe('deadline');
    expect(await failure(Object.assign(new Error('stop'), { code: 'WEB_ABORTED' }))).toBe('deadline');
  } finally {
    clock.mockRestore();
  }
});

test('a paused service has zero requests and no cost observation', async () => {
  const { observation } = await measure(async () => ({ usage: { credits: 5, paid: false } }));
  expect(observation).toMatchObject({ requests: 0, services: [] });
  expect(observation).not.toHaveProperty('usage');
  expect(globalThis.fetch).toBe(initial);
});

test('public runs use no credential references and valid runtime mode pairs', async () => {
  const { routePlan } = await import('../quality/plan.ts');
  for (const [route, fetchMode] of [
    ['fast', 'fast'],
    ['auto', 'fast'],
    ['quality', 'clean'],
  ]) {
    const plan = routePlan(route, 5, true);
    const settings = resolveSettings(plan.config);
    expect(settings).toMatchObject({ searchMode: route, fetchMode, fastMaxFallbacks: 5, searchCacheTtlMs: 1, fetchCacheTtlMs: 1 });
    expect(plan.effectiveFastFallbacks).toBe(1);
    for (const field of SETTINGS_SPEC)
      if (field.kind === 'string' && field.role === 'credential-ref') expect(plan.config[field.key]).toBe('');
  }
  expect(routePlan('fast', 0, false).effectiveFastFallbacks).toBe(0);
  expect(routePlan('fast', 1, false).effectiveFastFallbacks).toBe(1);
  expect(routePlan('anysearch', 5, false).provider).toBe('anysearch');
});

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const syntheticValue = 'synthetic-env-proof-value';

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

function output(result: ReturnType<typeof runLive>) {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

test('identifies invalid list positions without echoing command line data', () => {
  const fixture = createFixture('quality-live-positions-');
  try {
    for (const [flag, valid] of [
      ['--routes', 'http'],
      ['--cases', 'tech-ts-satisfies'],
    ] as const) {
      const result = runLive(['--live', '--public', '--out=' + fixture.out, flag + '=' + valid + ',' + valid + ',' + syntheticValue]);
      expect(result.status).toBe(1);
      expect(output(result)).toContain(flag + ' item 3');
      expect(output(result)).not.toContain(syntheticValue);
      expect(existsSync(fixture.out)).toBe(false);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('rejects --public with --env-file without creating output or printing settings', () => {
  const fixture = createFixture('quality-live-conflict-');
  try {
    writeFileSync(fixture.envPath, `SYNTHETIC_ENV_PROOF_KEY=${syntheticValue}\n`);
    const result = runLive([
      '--live',
      '--public',
      `--env-file=${fixture.envPath}`,
      `--out=${fixture.out}`,
      '--routes=http',
      '--cases=tech-ts-satisfies',
    ]);
    expect(result.status).toBe(1);
    expect(output(result)).toContain('Use --public without --env-file.');
    expect(existsSync(fixture.out)).toBe(false);
    expect(output(result)).not.toContain(syntheticValue);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('rejects an explicitly empty settings file without creating output', () => {
  const fixture = createFixture('quality-live-empty-');
  try {
    writeFileSync(fixture.envPath, '');
    const result = runLive([
      '--live',
      `--env-file=${fixture.envPath}`,
      `--out=${fixture.out}`,
      '--routes=http',
      '--cases=tech-ts-satisfies',
    ]);
    expect(result.status).toBe(1);
    expect(output(result)).toContain('The specified environment file has no readable settings.');
    expect(existsSync(fixture.out)).toBe(false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('runs an explicit synthetic settings file offline and records unsupported', () => {
  const fixture = createFixture('quality-live-supported-');
  try {
    writeFileSync(fixture.envPath, `SYNTHETIC_ENV_PROOF_KEY=${syntheticValue}\n`);
    const result = runLive([
      '--live',
      `--env-file=${fixture.envPath}`,
      `--out=${fixture.out}`,
      '--routes=http',
      '--cases=tech-ts-satisfies',
    ]);
    expect(result.status).toBe(0);
    expect(output(result)).toContain('http search tech-ts-satisfies unsupported - -');
    expect(output(result)).toContain('Quality observations: 1');
    expect(output(result)).not.toContain(syntheticValue);
    expect(existsSync(fixture.out)).toBe(true);
    const runText = readFileSync(join(fixture.out, 'run.json'), 'utf8');
    const observationsText = readFileSync(join(fixture.out, 'observations.jsonl'), 'utf8');
    const reportText = readFileSync(join(fixture.out, 'report.md'), 'utf8');
    const run: unknown = JSON.parse(runText);
    if (run === null || typeof run !== 'object' || Array.isArray(run)) throw new Error('run.json must contain an object');
    expect(run).toMatchObject({
      routes: ['http'],
      cases: ['tech-ts-satisfies'],
      searchLanguages: { 'tech-ts-satisfies': 'en' },
      public: false,
      follow: false,
      fastMaxFallbacks: 5,
      plans: [{ route: 'http', provider: 'http', searchMode: 'fast', fetchMode: 'fast', effectiveFastFallbacks: 1 }],
      cacheTtlMs: 1,
    });
    const observationLines = observationsText.trim().split('\n');
    expect(observationLines).toHaveLength(1);
    const observation: unknown = JSON.parse(observationLines[0] ?? '');
    if (observation === null || typeof observation !== 'object' || Array.isArray(observation))
      throw new Error('observation must be an object');
    expect(observation).toEqual({
      route: 'http',
      id: 'tech-ts-satisfies',
      category: 'technical',
      task: 'search',
      state: 'unsupported',
    });
    expect(reportText).toContain('| http | 搜索 | 1 |');
    expect(reportText).toContain('快速回退设置为 5，实际最多回退 1 次。');
    for (const artifact of [runText, observationsText, reportText]) expect(artifact).not.toContain(syntheticValue);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
