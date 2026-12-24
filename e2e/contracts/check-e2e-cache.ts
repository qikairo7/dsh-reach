#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runChecks } from '../../scripts/gates-lib.ts';

interface CachePayload {
  recordedFor?: { testId?: unknown };
  summary?: unknown;
  endAnchors?: unknown;
  goneAnchors?: unknown;
}

const settingsTest = 'tests/settings.e2e.ts::';
const versionPattern = /v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/u;

function containsVersion(value: unknown): boolean {
  if (typeof value === 'string') return versionPattern.test(value);
  if (Array.isArray(value)) return value.some(containsVersion);
  if (value === null || typeof value !== 'object') return false;
  return Object.values(value).some(containsVersion);
}

function versionProblems(payload: CachePayload): string[] {
  if (typeof payload.recordedFor?.testId !== 'string' || !payload.recordedFor.testId.startsWith(settingsTest)) return [];
  const problems: string[] = [];
  const anchors = Array.isArray(payload.endAnchors) ? payload.endAnchors : [];
  if (anchors.length === 0) problems.push('settings replay must declare non-empty endAnchors');
  for (const [index, anchor] of anchors.entries()) {
    if (containsVersion(anchor)) {
      problems.push(`settings replay endAnchors[${index}] contains a version literal`);
    }
  }
  if (typeof payload.summary !== 'string' || payload.summary.trim() === '')
    problems.push('settings replay must declare a non-empty summary');
  else if (versionPattern.test(payload.summary)) problems.push('settings replay summary contains a version literal');
  if (!Array.isArray(payload.goneAnchors) || payload.goneAnchors.length === 0)
    problems.push('settings replay must declare non-empty goneAnchors');
  else if (containsVersion(payload.goneAnchors)) problems.push('settings replay goneAnchors contains a version literal');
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
      return `${String(payloads.length)} settings replay cache entries contain no version literals`;
    },
  ],
  [
    'e2e-cache-version-negative-case',
    () => {
      const payload = settingsPayloads()[0];
      assert(payload !== undefined, 'settings replay cache is missing');
      const mutated = structuredClone(payload);
      assert(Array.isArray(mutated.endAnchors), 'settings replay must declare endAnchors');
      mutated.endAnchors.push({ text: 'v0.0.0-stale' });
      assert(versionProblems(mutated).length > 0, 'a version anchor must fail the cache check');
      mutated.endAnchors.pop();
      if (typeof mutated.summary !== 'string') throw new Error('settings replay must contain a summary');
      mutated.summary = `${mutated.summary} v9.9.9`;
      assert(versionProblems(mutated).length > 0, 'a version literal in summary must fail the cache check');
      mutated.summary = payload.summary;
      mutated.goneAnchors = [{ text: '版本 9.9.9' }];
      assert(versionProblems(mutated).length > 0, 'a version literal in goneAnchors must fail the cache check');
      return 'version literals in settings replay anchors, summary and goneAnchors are rejected';
    },
  ],
]);
