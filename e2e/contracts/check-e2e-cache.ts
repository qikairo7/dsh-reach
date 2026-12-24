#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runChecks } from '../../scripts/gates-lib.ts';

interface CachePayload {
  recordedFor?: { testId?: unknown };
  summary?: unknown;
  endAnchors?: unknown;
}

const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { version?: unknown };
assert(typeof manifest.version === 'string' && manifest.version.trim() !== '', 'package.json version must be a non-empty string');
const version = manifest.version;
const settingsTest = 'tests/settings.e2e.ts::';
const versionPattern = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

function versionProblems(payload: CachePayload): string[] {
  if (typeof payload.recordedFor?.testId !== 'string' || !payload.recordedFor.testId.startsWith(settingsTest)) return [];
  const problems: string[] = [];
  const anchors = Array.isArray(payload.endAnchors) ? payload.endAnchors : [];
  const versions = anchors.flatMap((anchor) => {
    if (typeof anchor !== 'object' || anchor === null || !('text' in anchor)) return [];
    const text = anchor.text;
    return typeof text === 'string' && versionPattern.test(text) ? [text] : [];
  });
  if (versions.length !== 1 || versions[0] !== `v${version}`) {
    problems.push(`settings replay must anchor exactly v${version}; found ${versions.join(', ') || 'no version anchor'}`);
  }
  if (typeof payload.summary === 'string') {
    const summaryVersions = payload.summary.match(/v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/gu) ?? [];
    if (summaryVersions.some((recorded) => recorded !== `v${version}`)) {
      problems.push(`settings replay summary contains ${summaryVersions.join(', ')}; expected v${version}`);
    }
  }
  return problems;
}

function settingsPayloads(): CachePayload[] {
  return readdirSync('.e2e/cache')
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(join('.e2e/cache', name), 'utf8')) as { payload?: CachePayload })
    .flatMap((entry) => (entry.payload === undefined ? [] : [entry.payload]))
    .filter((payload) => typeof payload.recordedFor?.testId === 'string' && payload.recordedFor.testId.startsWith(settingsTest));
}

await runChecks([
  [
    'e2e-cache-settings-version',
    () => {
      const payloads = settingsPayloads();
      assert(payloads.length > 0, 'settings replay cache is missing');
      const problems = payloads.flatMap(versionProblems);
      assert.deepEqual(problems, []);
      return `${String(payloads.length)} settings replay cache entries anchor v${version}`;
    },
  ],
  [
    'e2e-cache-version-negative-case',
    () => {
      const payload = settingsPayloads()[0];
      assert(payload !== undefined, 'settings replay cache is missing');
      const mutated = structuredClone(payload);
      assert(Array.isArray(mutated.endAnchors), 'settings replay must declare endAnchors');
      const anchor = mutated.endAnchors.find(
        (entry) => typeof entry === 'object' && entry !== null && 'text' in entry && versionPattern.test(String(entry.text)),
      );
      assert(anchor !== undefined, 'settings replay must contain a version anchor');
      anchor.text = 'v0.0.0-stale';
      assert(versionProblems(mutated).length > 0, 'a stale version anchor must fail the cache check');
      return 'stale settings replay versions are rejected';
    },
  ],
]);
