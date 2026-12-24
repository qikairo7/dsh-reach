#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import semver from 'semver';

import { runChecks } from '../../scripts/gates-lib.ts';
import { parseCompatArgs, resolveCompatDsh } from '../../scripts/verify-compat.ts';

const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
  engines?: { dsh?: unknown };
  peerDependencies?: Record<string, unknown>;
};
const workflow = readFileSync('.github/workflows/compat-matrix.yml', 'utf8');

function declaredVersions(range: unknown): string[] {
  assert.equal(typeof range, 'string', 'engines.dsh 必须是字符串');
  const text = String(range);
  const parts = text.split('||').map((part) => part.trim());
  assert.ok(parts.length > 0 && parts.every((part) => semver.valid(part) !== null), `engines.dsh 只枚举精确版本：${text}`);
  assert.equal(new Set(parts).size, parts.length, `engines.dsh 存在重复版本：${text}`);
  return parts;
}

export function matrixVersionsOf(source: string): string[] {
  const match = /^\s*dsh:\s*\[([^\]]*)\]\s*$/mu.exec(source);
  if (match === null) throw new Error('compat-matrix.yml 缺少 matrix.dsh 精确列表');
  const entries = [...match[1].matchAll(/'([^']+)'/gu)].map((entry) => entry[1]);
  assert.ok(entries.length > 0, 'matrix.dsh 不能为空');
  assert.equal(entries.join(','), match[1].replaceAll(' ', '').replaceAll("'", ''), 'matrix.dsh 只含单引号版本字面量');
  return entries;
}

function assertMatrixMatchesEngines(matrix: readonly string[], dshRange: string): void {
  const declared = declaredVersions(dshRange);
  for (const version of matrix) {
    assert.ok(semver.satisfies(version, dshRange), `${version} 必须满足 engines.dsh ${dshRange}`);
  }
  assert.deepEqual([...matrix].sort(), [...declared].sort(), 'matrix.dsh 必须与 engines.dsh 枚举版本无多无少');
}

await runChecks([
  [
    'COMPAT_MATRIX_MATCHES_ENGINES',
    () => {
      const matrix = matrixVersionsOf(workflow);
      assertMatrixMatchesEngines(matrix, String(manifest.engines?.dsh));
      const toolWeb = String(manifest.peerDependencies?.['@deepseek-ai/dsh-tool-web']);
      for (const version of matrix) assert.ok(semver.satisfies(version, toolWeb), `${version} 必须满足 dsh-tool-web peer`);
      for (const version of ['0.2.2-rc.5', '0.3.0-rc.4', '0.3.0-rc.5']) {
        assert.ok(matrix.includes(version), `矩阵必须保留候选代表版本 ${version}`);
      }
      return `matrix=${matrix.join(', ')} engines.dsh=${String(manifest.engines?.dsh)}`;
    },
  ],
  [
    'COMPAT_MATRIX_MUTATIONS_REJECTED',
    () => {
      const dsh = String(manifest.engines?.dsh);
      const matrix = matrixVersionsOf(workflow);
      const extra = `        dsh: ['${matrix.join("', '")}', '9.9.9']`;
      assert.throws(() => assertMatrixMatchesEngines(matrixVersionsOf(workflow.replace(/^\s*dsh:.*$/mu, extra)), dsh));
      const missing = `        dsh: ['${matrix.slice(0, -1).join("', '")}']`;
      assert.throws(() => assertMatrixMatchesEngines(matrixVersionsOf(workflow.replace(/^\s*dsh:.*$/mu, missing)), dsh));
      assert.throws(() => assertMatrixMatchesEngines(matrix, '>=0.2.2-rc.5 <0.4.0-0'));
      return 'extra version, missing version and range declaration are rejected';
    },
  ],
  [
    'COMPAT_WORKFLOW_SECURITY_AND_TEARDOWN',
    () => {
      assert.match(workflow, /^name: 06\. Compat Matrix$/mu);
      assert.match(workflow, /^  pull_request:$/mu);
      assert.match(workflow, /^  workflow_dispatch:$/mu);
      assert.match(workflow, /^permissions:\n  contents: read$/mu);
      assert.match(workflow, /^    timeout-minutes: 20$/mu);
      assert.match(workflow, /^      fail-fast: false$/mu);
      const uses = [...workflow.matchAll(/uses:\s*(\S+)/gu)].map((match) => match[1]);
      assert.ok(uses.length >= 4);
      for (const use of uses) assert.match(use, /^[\w./-]+@[0-9a-f]{40}$/u);
      for (const pin of [
        'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        'pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115',
        'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
        'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
      ]) {
        assert.ok(uses.includes(pin), `缺少固定 pin：${pin}`);
      }
      assert.ok(workflow.includes('persist-credentials: false'));
      assert.ok(workflow.includes('pnpm install --frozen-lockfile'));
      assert.ok(workflow.includes('pnpm build:tools'));
      assert.ok(workflow.includes('@deepseek-ai/dsh@$COMPAT_VERSION'));
      assert.ok(workflow.includes('node scripts/verify-compat.js --dsh-bin "$DSH_ENTRY"'));
      assert.ok(workflow.includes("CI: 'true'"));
      assert.match(workflow, /- name: Teardown isolated DSH host\n\s+if: always\(\)[\s\S]*?--teardown \.e2e\/compat\/session\.json/u);
      assert.ok(workflow.includes('retention-days: 7'));
      assert.ok(!workflow.includes('secrets.'));
      assert.ok(!workflow.includes('npm install -g'));
      const jobEnvBlocks = [...workflow.matchAll(/^ {4}env:\n(?: {6}[^\n]*\n)+/gmu)].map((match) => match[0]);
      assert.ok(jobEnvBlocks.length >= 1, 'workflow must declare job-level env to guard its context usage');
      for (const block of jobEnvBlocks) assert.ok(!block.includes('runner.'), `job-level env must not reference runner context: ${block}`);
      assert.match(workflow, /- name: Install target DSH\n\s+shell: bash\n\s+env:\n\s+COMPAT_DSH_HOME: \$\{\{ runner\.temp \}\}/u);
      assert.throws(() => {
        const broken = workflow.replace(
          '    env:\n      COMPAT_VERSION:',
          '    env:\n      BAD: ${{ runner.temp }}\n      COMPAT_VERSION:',
        );
        for (const match of broken.matchAll(/^ {4}env:\n(?: {6}[^\n]*\n)+/gmu)) assert.ok(!match[0].includes('runner.'));
      });
      return 'read-only PR workflow pins actions, keeps runner context out of job env, runs smoke with CI=true and always tears down';
    },
  ],
  [
    'COMPAT_ARGS_PARSE_POSITIVE',
    () => {
      const parsed = parseCompatArgs([
        '--dsh-bin',
        '/tmp/dsh/bin.js',
        '--version',
        '0.3.0-rc.5',
        '--claim',
        'compat-0305',
        '--timeout=60000',
        '--session',
        '.e2e/compat/s.json',
      ]);
      assert.equal(parsed.mode, 'smoke');
      assert.equal(parsed.dshBin, '/tmp/dsh/bin.js');
      assert.equal(parsed.version, '0.3.0-rc.5');
      assert.equal(parsed.claim, 'compat-0305');
      assert.equal(parsed.timeoutMs, 60_000);
      assert.ok(parsed.sessionPath.endsWith('s.json'));
      const teardown = parseCompatArgs(['--teardown', '.e2e/compat/s.json']);
      assert.equal(teardown.mode, 'teardown');
      assert.ok(teardown.sessionPath.endsWith('s.json'));
      assert.equal(parseCompatArgs(['--help']).mode, 'help');
      return 'smoke flags, equals form and teardown mode parse';
    },
  ],
  [
    'COMPAT_ARGS_PARSE_NEGATIVE',
    () => {
      for (const argv of [
        ['--dsh-bin'],
        ['--dsh-bin', '--version'],
        ['--timeout', '0'],
        ['--timeout', 'abc'],
        ['--claim', '../escape'],
        ['--unknown', 'x'],
        ['--teardown', 's.json', '--version', '0.3.0-rc.4'],
      ]) {
        assert.throws(() => parseCompatArgs(argv), argv.join(' '));
      }
      return 'missing value, bad timeout, unsafe claim, unknown flag and mixed teardown flags are rejected';
    },
  ],
  [
    'COMPAT_DSH_ENTRY_VALIDATION',
    async () => {
      await assert.rejects(() => resolveCompatDsh(undefined), /找不到 DSH 入口/u);
      await assert.rejects(() => resolveCompatDsh('tmp/nonexistent-dsh-home'), /无法从 .* 定位/u);
      return 'missing and non-DSh paths are rejected before spawning';
    },
  ],
]);
