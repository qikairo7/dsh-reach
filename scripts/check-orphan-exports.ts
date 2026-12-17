#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks } from './gates-lib.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KNIP_BIN = fileURLToPath(new URL('../node_modules/knip/bin/knip.js', import.meta.url));
const REPORT_TYPES: ReadonlyArray<keyof Pick<KnipIssueRecord, 'files' | 'exports' | 'types'>> = ['files', 'exports', 'types'];
const SOURCE_EXEMPTIONS = new Set(['src/index.ts:name']);

interface KnipIssueRecord {
  file: string;
  files?: unknown[];
  exports?: unknown[];
  types?: unknown[];
}

interface KnipReport {
  issues: KnipIssueRecord[];
  suppressed?: unknown[];
}

function normalizeSourceFile(file: string, root: string): string {
  if (typeof file !== 'string' || file.length === 0) throw new Error('Knip report contains an invalid file path');
  return relative(root, resolve(root, file)).replaceAll('\\', '/');
}

function issueName(issue: unknown): string {
  if (typeof issue === 'string' && issue.length > 0) return issue;
  if (issue !== null && typeof issue === 'object' && 'name' in issue && typeof issue.name === 'string' && issue.name.length > 0)
    return issue.name;
  throw new Error('Knip report contains an invalid issue');
}

function issueLine(issue: unknown): number | undefined {
  if (issue !== null && typeof issue === 'object' && 'line' in issue && typeof issue.line === 'number') return issue.line;
  return undefined;
}

function parseKnipReport(stdout: string): KnipReport {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`Knip report is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (report === null || typeof report !== 'object' || !('issues' in report) || !Array.isArray(report.issues)) {
    throw new Error('Knip report must contain an issues array');
  }
  const suppressed = 'suppressed' in report && Array.isArray(report.suppressed) ? report.suppressed : [];
  if (suppressed.length > 0) throw new Error(`Knip report contains ${suppressed.length} suppressed issue(s)`);
  return report as KnipReport;
}

function runKnip(cwd: string): KnipReport {
  const result = spawnSync(
    process.execPath,
    [
      KNIP_BIN,
      '--config',
      'knip.json',
      '--include',
      REPORT_TYPES.join(','),
      '--reporter',
      'json',
      '--no-progress',
      '--no-config-hints',
      '--no-tag-hints',
    ],
    { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error !== undefined) throw result.error;
  const report = parseKnipReport(result.stdout);
  if (result.status !== 0 && result.status !== 1) {
    const details = result.stderr.trim();
    throw new Error(`Knip exited abnormally with code ${String(result.status)}${details === '' ? '' : ` | ${details}`}`);
  }
  if (result.status === 1 && report.issues.length === 0) {
    throw new Error('Knip exited 1 without reporting an issue');
  }
  return report;
}

function sourceProblems(report: KnipReport, root = ROOT): string[] {
  const problems: string[] = [];
  for (const entry of report.issues) {
    const file = normalizeSourceFile(entry.file, root);
    if (!file.startsWith('src/')) continue;
    for (const type of REPORT_TYPES) {
      for (const issue of entry[type] ?? []) {
        const name = issueName(issue);
        if (type === 'exports' && SOURCE_EXEMPTIONS.has(`${file}:${name}`)) continue;
        if (type === 'files') problems.push(`files ${normalizeSourceFile(name, root)}`);
        else {
          const line = issueLine(issue);
          problems.push(`${type} ${file}${line === undefined ? '' : `:${line}`} ${name}`);
        }
      }
    }
  }
  return [...new Set(problems)].sort();
}

function writeFixtureFile(root: string, file: string, text: string): void {
  const path = resolve(root, file);
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

function fixtureProblems(): string[] {
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-knip-'));
  try {
    writeFixtureFile(root, 'package.json', JSON.stringify({ name: 'orphan-fixture', private: true, type: 'module' }));
    copyFileSync(resolve(ROOT, 'knip.json'), resolve(root, 'knip.json'));
    writeFixtureFile(
      root,
      'src/index.ts',
      [
        "import { DUP } from './same-used.ts';",
        "import { PRESENT } from './same-orphan.ts';",
        "import { USED } from './used.ts';",
        "import { LOCAL_USED } from './same-file.ts';",
        "export const name = 'orphan-fixture';",
        'export const entryUnused = USED + DUP + PRESENT + LOCAL_USED;',
        '',
      ].join('\n'),
    );
    writeFixtureFile(root, 'src/used.ts', 'export const USED = 1;\nexport type ORPHAN_TYPE = string;\n');
    writeFixtureFile(root, 'src/same-used.ts', 'export const DUP = 1;\n');
    writeFixtureFile(root, 'src/same-orphan.ts', 'export const DUP = 2;\nexport const PRESENT = 1;\n');
    writeFixtureFile(root, 'src/same-file.ts', 'export const LOCAL = 1;\nexport const LOCAL_USED = LOCAL + 1;\n');
    writeFixtureFile(root, 'src/isolated.ts', 'export const ISOLATED = 1;\n');
    writeFixtureFile(root, 'src/script-consumed.ts', 'export const SCRIPT_VALUE = 1;\n');
    writeFixtureFile(root, 'src/e2e-consumed.ts', 'export const E2E_VALUE = 1;\n');
    writeFixtureFile(root, 'src/contract-consumed.ts', 'export const CONTRACT_VALUE = 1;\n');
    writeFixtureFile(
      root,
      'scripts/check-consume.ts',
      "import { SCRIPT_VALUE } from '../src/script-consumed.ts';\nconsole.log(SCRIPT_VALUE);\n",
    );
    writeFixtureFile(root, 'e2e/use.ts', "import { E2E_VALUE } from '../src/e2e-consumed.ts';\nconsole.log(E2E_VALUE);\n");
    writeFixtureFile(
      root,
      'e2e/contracts/check-consume.ts',
      "import { CONTRACT_VALUE } from '../../src/contract-consumed.ts';\nconsole.log(CONTRACT_VALUE);\n",
    );
    return sourceProblems(runKnip(root), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const CASES: Array<readonly [id: string, run: () => string]> = [
  [
    'C138',
    () => {
      const problems = sourceProblems(runKnip(ROOT));
      if (problems.length > 0) throw new Error(`${problems.length} source orphan export(s): ${problems.join(' | ')}`);
      return 'no source file, value export, or type export is orphaned after the exact src/index.ts name exemption';
    },
  ],
  [
    'C179',
    () => {
      const problems = fixtureProblems();
      const expected = [
        'exports src/index.ts:6 entryUnused',
        'exports src/same-orphan.ts:1 DUP',
        'files src/isolated.ts',
        'types src/used.ts:2 ORPHAN_TYPE',
      ];
      if (JSON.stringify(problems) !== JSON.stringify(expected)) {
        throw new Error(
          `Knip fixture must preserve each isolated finding and consumer exemption, got ${problems.join(' | ') || 'nothing'}`,
        );
      }
      return 'real Knip run proves script/e2e consumption, same-name isolation, isolated files, entry exports, types, and the exact host-name exemption';
    },
  ],
];

await runChecks(CASES, { note: 'colon' });
