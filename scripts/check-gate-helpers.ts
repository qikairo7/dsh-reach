#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gateSourceFilesUnder, rootOf } from './gates-lib.ts';
import { discoverGates, runGate } from './helpers/run-gates.ts';
import { functionDefinitions, moduleSyntax, walk } from './module-syntax.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RUNTIME_EXTENSION = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const SHARED = 'scripts/gates-lib.ts';
const GATE_ROOT = 'scripts';
const CONTRACT_ROOT = 'e2e/contracts';
const SKIPPED_TREES: readonly string[] = [];
const PUBLIC_HELPERS = [
  'ok',
  'equal',
  'same',
  'Skipped',
  'createInvariantRegistry',
  'printTally',
  'offlineFetchStub',
  'withRecordingFetch',
];

function runtimeArgs(entry: string): string[] {
  return extname(entry) === '.ts' ? ['--import', import.meta.resolve('tsx')] : [];
}

export function sharedExportsOf(text: string, filename: string): string[] {
  return moduleSyntax(text, filename).exportNames.filter((name) => name !== 'default' && name !== '*');
}

export function localDefinitions(text: string, reserved: ReadonlySet<string>, filename: string): string[] {
  return functionDefinitions(text, filename)
    .filter((entry) => reserved.has(entry.name))
    .map((entry) => `${entry.line} ${entry.name}`);
}

export async function gateSources(root: string): Promise<string[]> {
  const found = await gateSourceFilesUnder(root, GATE_ROOT);
  const contracts = await gateSourceFilesUnder(root, CONTRACT_ROOT);
  return [...found, ...contracts].filter((file) => file !== SHARED && !SKIPPED_TREES.some((tree) => file.startsWith(tree))).sort();
}

export async function duplicateProblems(root: string) {
  const sharedText = await readFile(join(root, SHARED), 'utf8');
  const shared = sharedExportsOf(sharedText, SHARED);
  const reserved = new Set([...shared, ...PUBLIC_HELPERS]);
  const duplicate = new Map<string, string[]>();
  const files = await gateSources(root);
  for (const file of files) {
    const text = await readFile(join(root, file), 'utf8');
    for (const entry of localDefinitions(text, reserved, file)) duplicate.set(file, [...(duplicate.get(file) ?? []), entry]);
  }
  const shadowed = [...duplicate.entries()].filter(([, names]) => names.some((entry) => shared.some((name) => entry.endsWith(` ${name}`))));
  return {
    shared,
    reserved: [...reserved].sort(),
    duplicate: [...duplicate.entries()].map(([file, names]) => `${file}:${names.join(',')}`),
    shadowed: shadowed.map(([file]) => file),
    files: files.length,
  };
}

async function publicSkillSourceProblems(root: string, files: readonly string[]): Promise<string[]> {
  const problems: string[] = [];
  for (const file of files) {
    const text = await readFile(join(root, file), 'utf8');
    const { program } = moduleSyntax(text, file);
    let imported = false;
    let local = false;
    walk(program, (node) => {
      if (node.type === 'ImportDeclaration' && node.source?.value === './gates-lib.ts') {
        for (const specifier of node.specifiers ?? []) {
          if (specifier.type !== 'ImportSpecifier') continue;
          const importedName = specifier.imported;
          const name =
            importedName.type === 'Identifier'
              ? importedName.name
              : importedName.type === 'Literal' && typeof importedName.value === 'string'
                ? importedName.value
                : undefined;
          if (name === 'PUBLIC_AGENT_SKILLS') imported = true;
        }
      }
      if (node.type === 'VariableDeclaration') {
        for (const declaration of node.declarations ?? []) {
          if (declaration.id?.type === 'Identifier' && declaration.id.name === 'PUBLIC_AGENT_SKILLS') local = true;
        }
      }
    });
    if (!imported) problems.push(`${file} must import PUBLIC_AGENT_SKILLS from ./gates-lib.ts`);
    if (local) problems.push(`${file} must not declare PUBLIC_AGENT_SKILLS locally`);
  }
  return problems;
}

const root = rootOf(ROOT, process.argv.slice(2));

type GateHelperCase = readonly [id: string, run: () => string | Promise<string>];

const VERSION_GATE = 'scripts/check-package-version.ts';
const VERSION_SCRIPT = 'scripts/check-package-version';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const CASES: GateHelperCase[] = [
  [
    'C173',
    async () => {
      const { shared, files, duplicate } = await duplicateProblems(root);
      if (shared.length === 0) throw new Error(`${SHARED} exports nothing, so there is no shared layer to defer to`);
      if (root === ROOT) {
        const scanned = await gateSources(root);
        if (!scanned.some((file) => file.startsWith(`${CONTRACT_ROOT}/`)))
          throw new Error(`no gate file under ${CONTRACT_ROOT}/ was scanned; an empty or missing contract root must not pass`);
        const sourceProblems = await publicSkillSourceProblems(root, ['scripts/check-boundary.ts', 'scripts/check-doc-guards.ts']);
        if (sourceProblems.length > 0) throw new Error(sourceProblems.join(' | '));
      }
      if (duplicate.length > 0) throw new Error(`${duplicate.length} gate file(s) redefine a public helper: ${duplicate.join(' | ')}`);
      return `${files} gate file(s) defer to the ${shared.length} export(s) of ${SHARED}`;
    },
  ],
  [
    'C174',
    async () => {
      const fixture = await mkdtemp(join(tmpdir(), 'gate-helpers-'));
      try {
        await mkdir(join(fixture, GATE_ROOT, 'deep', 'nested'), { recursive: true });
        await mkdir(join(fixture, CONTRACT_ROOT), { recursive: true });
        await writeFile(
          join(fixture, SHARED),
          "export function ok(c, m) { if (!c) throw new Error(m); }\nexport const PUBLIC_AGENT_SKILLS = Object.freeze(['.agents/skills/a/SKILL.md']);\n",
        );
        const sample = join(fixture, GATE_ROOT, 'deep/nested/check-sample.ts');
        await writeFile(sample, 'function ok(c, m) { if (!c) throw new Error(m); }\nexport { ok };\n');
        const flagged = await duplicateProblems(fixture);
        if (flagged.duplicate.length !== 1 || !flagged.duplicate[0].startsWith('scripts/deep/nested/check-sample.ts:'))
          throw new Error(`a nested local ok copy must be reported, got ${flagged.duplicate.join(' | ')}`);
        await writeFile(sample, "import { ok } from '../../gates-lib.ts';\nexport const run = ok;\n");
        const clean = await duplicateProblems(fixture);
        if (clean.duplicate.length > 0) throw new Error(`importing ok from the shared layer must pass, got ${clean.duplicate.join(' | ')}`);
        const sharedSkillGate = "import { PUBLIC_AGENT_SKILLS } from './gates-lib.ts';\nexport const skills = PUBLIC_AGENT_SKILLS;\n";
        await writeFile(join(fixture, GATE_ROOT, 'check-boundary.ts'), sharedSkillGate);
        await writeFile(join(fixture, GATE_ROOT, 'check-doc-guards.ts'), sharedSkillGate);
        const sharedSkills = await publicSkillSourceProblems(fixture, ['scripts/check-boundary.ts', 'scripts/check-doc-guards.ts']);
        if (sharedSkills.length > 0)
          throw new Error(`two gates importing PUBLIC_AGENT_SKILLS from the shared helper must pass, got ${sharedSkills.join(' | ')}`);
        await writeFile(
          join(fixture, GATE_ROOT, 'check-doc-guards.ts'),
          "export const PUBLIC_AGENT_SKILLS = Object.freeze(['.agents/skills/a/SKILL.md']);\n",
        );
        const localSkills = await publicSkillSourceProblems(fixture, ['scripts/check-boundary.ts', 'scripts/check-doc-guards.ts']);
        if (
          !localSkills.some((problem) => problem.includes('check-doc-guards.ts must import PUBLIC_AGENT_SKILLS')) ||
          !localSkills.some((problem) => problem.includes('check-doc-guards.ts must not declare PUBLIC_AGENT_SKILLS locally'))
        )
          throw new Error(`a gate locally redefining PUBLIC_AGENT_SKILLS must be reported, got ${localSkills.join(' | ')}`);
        const source = [
          'const local = 1;',
          "import type { Input } from './input.ts';",
          "export { local as publicName } from './source.ts';",
          "export * as namespace from './namespace.ts';",
          'export namespace Box { export const inner = 1; }',
          'export const { first: renamed, nested: [second] } = value;',
          'export { renamed as "public-name" };',
          'const lazy = import(`./lazy.ts`);',
          "type Lazy = typeof import('./types.ts').Lazy;",
          "const req = require('./req.cjs');",
          '',
        ].join('\n');
        const syntax = moduleSyntax(source, 'fixture.ts');
        assert.deepEqual(syntax.exportNames, ['publicName', 'namespace', 'Box', 'renamed', 'second', 'public-name']);
        assert.deepEqual(
          syntax.edges.map(({ specifier, typeOnly }) => [specifier, typeOnly]),
          [
            ['./input.ts', true],
            ['./source.ts', false],
            ['./namespace.ts', false],
            ['./lazy.ts', false],
            ['./types.ts', true],
            ['./req.cjs', false],
          ],
        );
        assert.deepEqual(functionDefinitions('function ok() {}\nconst helper = () => 1;\nconst value = 1;\n', 'fixture.ts'), [
          { name: 'ok', line: 1 },
          { name: 'helper', line: 2 },
        ]);
        assert.throws(
          () => moduleSyntax('export const = ;', 'broken.ts'),
          /module syntax parse failed for broken\.ts/u,
          'syntax errors must fail the gate',
        );
        return 'nested local ok copy flagged; shared import passes; alias, namespace, destructuring, template import, CommonJS and type-only facts stay distinct';
      } finally {
        await rm(fixture, { recursive: true, force: true });
      }
    },
  ],
  [
    'C175',
    () => {
      const sharedPath = join(root, `scripts/gates-lib${RUNTIME_EXTENSION}`);
      const sharedURL = pathToFileURL(sharedPath).href;
      const source = `import { equal, ok, runChecks, same } from ${JSON.stringify(sharedURL)};
await runChecks([
  ['ok', () => ok(false, 'ok probe sentinel')],
  ['same', () => same('left', 'right', 'same probe sentinel')],
  ['equal', () => equal(1, 2, 'equal probe sentinel')],
]);
`;
      const result = spawnSync(process.execPath, [...runtimeArgs(sharedPath), '--input-type=module', '--eval', source], {
        cwd: root,
        encoding: 'utf8',
        timeout: 10_000,
      });
      const output = `${result.stdout}\n${result.stderr}`;
      assert.equal(result.status, 1, output);
      assert.ok(output.includes('ok probe sentinel'), `ok probe sentinel\n${output}`);
      assert.ok(output.includes('same probe sentinel'), `same probe sentinel\n${output}`);
      assert.ok(output.includes('equal probe sentinel'), `equal probe sentinel\n${output}`);
      assert.match(output, /^passed 0 \/ failed 3 \/ skipped 0$/mu, output);
      return 'ok, same, equal and runChecks failures propagate';
    },
  ],
  [
    'C176',
    async () => {
      const fixture = await mkdtemp(join(tmpdir(), 'gate-discovery-'));
      try {
        await assert.rejects(discoverGates(fixture), /gate root missing: scripts/u, 'missing gate roots must reject at runner discovery');
        await mkdir(join(fixture, GATE_ROOT));
        await writeFile(
          join(fixture, 'package.json'),
          JSON.stringify({ type: 'module', scripts: { build: 'node scripts/check-build.ts --flag', alias: 'node scripts/check-one.ts' } }),
        );
        await mkdir(join(fixture, GATE_ROOT, 'helpers'));
        await writeFile(join(fixture, GATE_ROOT, 'helper.ts'), '');
        await writeFile(join(fixture, GATE_ROOT, 'helpers', 'check-helper.ts'), '');
        await writeFile(join(fixture, GATE_ROOT, 'check-build.ts'), '');
        await assert.rejects(
          discoverGates(fixture),
          /gate root empty: scripts has no check-\*\.ts gates/u,
          'helpers and the explicit sibling exclusion must not satisfy the scripts gate root',
        );
        await writeFile(join(fixture, GATE_ROOT, 'check-one.ts'), '');
        await assert.rejects(discoverGates(fixture), /gate root missing: e2e\/contracts/u);
        await mkdir(join(fixture, CONTRACT_ROOT), { recursive: true });
        await mkdir(join(fixture, CONTRACT_ROOT, 'helpers'));
        await writeFile(join(fixture, CONTRACT_ROOT, 'helpers', 'check-helper.ts'), '');
        await assert.rejects(
          discoverGates(fixture),
          /gate root empty: e2e\/contracts has no check-\*\.ts gates/u,
          'contract helpers must not satisfy the contract gate root',
        );
        await writeFile(join(fixture, CONTRACT_ROOT, 'check-two.ts'), '');
        assert.deepEqual(
          await discoverGates(fixture),
          ['scripts/check-one.ts', 'e2e/contracts/check-two.ts'],
          'two legal gates must pass while helper modules stay excluded and a package shortcut alias still executes',
        );
        await writeFile(join(fixture, GATE_ROOT, 'check-added.ts'), '');
        await writeFile(join(fixture, CONTRACT_ROOT, 'check-contract-added.ts'), '');
        assert.deepEqual(
          await discoverGates(fixture),
          ['scripts/check-added.ts', 'scripts/check-one.ts', 'e2e/contracts/check-contract-added.ts', 'e2e/contracts/check-two.ts'],
          'newly added gates must appear on the next real discovery',
        );
        await rm(join(fixture, GATE_ROOT, 'check-added.ts'));
        await rm(join(fixture, CONTRACT_ROOT, 'check-contract-added.ts'));
        assert.deepEqual(
          await discoverGates(fixture),
          ['scripts/check-one.ts', 'e2e/contracts/check-two.ts'],
          'removed gates must disappear on the next real discovery',
        );
        await writeFile(join(fixture, CONTRACT_ROOT, 'check-one.ts'), '');
        await assert.rejects(
          discoverGates(fixture),
          /duplicate gate name check-one\.ts/u,
          'duplicate gate names must reject at runner discovery',
        );
        return 'real discovery tracks additions and removals, allows a small legal set, excludes helpers and standalone scripts, and rejects duplicates, missing roots and roots with no discovered gates';
      } finally {
        await rm(fixture, { recursive: true, force: true });
      }
    },
  ],
  [
    'C177',
    async () => {
      const fixture = await mkdtemp(join(tmpdir(), 'offline-guard-'));
      try {
        const child = join(fixture, 'blocked.mjs');
        await writeFile(
          child,
          `import { request } from 'node:http';
import { lookup } from 'node:dns/promises';
let sentinel = false;
try {
  request('http://127.0.0.1/', { hostname: 'offline.invalid', port: 80, path: '/', lookup() { sentinel = true; throw new Error('sentinel'); } }).end();
} catch {}
try {
  await lookup('127.0.0.1', { family: 99 });
} catch {}
console.log(JSON.stringify({ sentinel }));
`,
        );
        const result = await runGate(child, process.env);
        assert.equal(result.code, 1, `caught offline violation did not fail the gate:\n${result.stderr}`);
        assert.equal(JSON.parse(result.stdout.trim()).sentinel, false, 'offline violation reached the net sentinel');
        assert.match(result.stderr, /channel=http\.request/u);
        assert.match(result.stderr, /channel=dns\.lookup/u);
        return 'static named HTTP/DNS imports blocked before transport and force non-zero';
      } finally {
        await rm(fixture, { recursive: true, force: true });
      }
    },
  ],
  [
    'C178',
    async () => {
      const fixture = await mkdtemp(join(ROOT, '.gate-outcome-probe-'));
      try {
        await mkdir(join(fixture, GATE_ROOT, 'helpers'), { recursive: true });
        await mkdir(join(fixture, 'e2e', 'lib'), { recursive: true });
        await mkdir(join(fixture, CONTRACT_ROOT), { recursive: true });
        await writeFile(
          join(fixture, 'package.json'),
          JSON.stringify({ type: 'module', scripts: { alias: 'node scripts/check-pass.ts' } }),
        );
        await copyFile(join(ROOT, 'scripts/helpers/run-gates.ts'), join(fixture, 'scripts/helpers/run-gates.ts'));
        await copyFile(join(ROOT, 'e2e/lib/offline-guard.ts'), join(fixture, 'e2e/lib/offline-guard.ts'));
        await copyFile(join(ROOT, 'e2e/lib/network-guard.ts'), join(fixture, 'e2e/lib/network-guard.ts'));
        await writeFile(join(fixture, 'scripts/check-fail.ts'), "console.log('passed 0 / failed 3 / skipped 0');\nprocess.exitCode = 1;\n");
        await writeFile(join(fixture, 'scripts/check-pass.ts'), "console.log('passed 1 / failed 0 / skipped 0');\n");
        await writeFile(join(fixture, 'scripts/check-zero.ts'), "console.log('passed 0 / failed 0 / skipped 0');\n");
        await writeFile(join(fixture, CONTRACT_ROOT, 'check-skip.ts'), "console.log('passed 0 / failed 0 / skipped 1');\n");
        await writeFile(join(fixture, 'scripts/check-crash.ts'), "console.error('synthetic crash without tally');\nprocess.exit(2);\n");
        const { runGates } = await import(pathToFileURL(join(fixture, 'scripts/helpers/run-gates.ts')).href);
        const outcome = await runGates(process.env);
        assert.equal(outcome.count, 5);
        assert.equal(outcome.passed, 1);
        assert.equal(outcome.skipped, 1);
        assert.deepEqual(outcome.failures, [
          'check-crash.ts: exit 2, missing tally',
          'check-fail.ts: exit 1, 3 failed',
          'check-zero.ts: exit 0, zero executed',
        ]);
        return 'real runner rejects crash without tally, exit with failure count and zero execution while preserving all-skip';
      } finally {
        await rm(fixture, { recursive: true, force: true });
      }
    },
  ],
  [
    'C574',
    async () => {
      const fixture = await mkdtemp(join(tmpdir(), 'no-comments-ast-'));
      try {
        const scripts = join(fixture, 'scripts');
        await mkdir(scripts, { recursive: true });
        const first = join(scripts, 'broken-first.mjs');
        const middle = join(scripts, 'clean-middle.ts');
        const last = join(scripts, 'broken-last.ts');
        await writeFile(first, 'export const broken = ;\n');
        await writeFile(middle, 'const ok = 1;\n// middle comment\nexport { ok };\n');
        await writeFile(last, 'export const broken: = 1;\n');
        const cli = join(ROOT, `scripts/check-no-comments${RUNTIME_EXTENSION}`);
        const run = (args: string[]) =>
          spawnSync(process.execPath, [...runtimeArgs(cli), cli, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 10_000 });
        const normalized = fixture.replaceAll('\\', '/');
        const expectedComment = `${normalized}/scripts/clean-middle.ts:2`;
        const mixed = run(['--list', fixture]);
        const mixedOutput = `${mixed.stdout}\n${mixed.stderr}`;
        assert.equal(mixed.status, 1, mixedOutput);
        assert.deepEqual(mixed.stdout.trim().split(/\r?\n/u), [expectedComment], mixedOutput);
        for (const name of ['broken-first.mjs', 'broken-last.ts']) {
          const diagnostic = mixed.stderr.split(/\r?\n/u).find((line) => line.includes(`${normalized}/scripts/${name}:1:`));
          assert.ok(diagnostic, mixedOutput);
          assert.match(diagnostic, /:\d+:\d+: /u, diagnostic);
          assert.ok(diagnostic.includes('Unexpected token'), diagnostic);
        }
        assert.match(mixed.stderr, /syntax check failed: 2 file\(s\)/u, mixedOutput);
        const cleanList = run(['--list', middle]);
        assert.equal(cleanList.status, 0, `${cleanList.stdout}\n${cleanList.stderr}`);
        assert.equal(cleanList.stderr, '');
        assert.equal(cleanList.stdout.trim(), expectedComment);
        const { scanText } = await import(pathToFileURL(cli).href);
        assert.deepEqual(scanText('const ok = 1;\n// normal gate hit\n', 'normal.mjs'), [2]);
        return 'two bad files do not stop the middle TS comment; --list is non-zero with syntax errors, zero when clean, and normal scanning still finds comments';
      } finally {
        await rm(fixture, { recursive: true, force: true });
      }
    },
  ],
  [
    'C590',
    async () => {
      if (process.env.GATE_HELPERS_REGRESSION_CHILD === '1') return 'child copy already verified by the outer regression';
      const fixture = await mkdtemp(join(ROOT, '.gate-helper-probe-'));
      let alternate;
      try {
        const copied = [
          'scripts/check-gate-helpers.ts',
          'scripts/check-no-comments.ts',
          'scripts/gates-lib.ts',
          'scripts/module-syntax.ts',
          'scripts/helpers/run-gates.ts',
          'e2e/lib/offline-guard.ts',
          'e2e/lib/network-guard.ts',
        ];
        for (const file of copied) {
          await mkdir(dirname(join(fixture, file)), { recursive: true });
          await copyFile(join(ROOT, file), join(fixture, file));
        }
        await writeFile(
          join(fixture, 'package.json'),
          JSON.stringify({
            type: 'module',
            scripts: {
              check: 'node scripts/check-no-comments.ts',
              docs: 'node scripts/check-doc-guards.ts',
              extra: 'node scripts/check-one.ts',
            },
          }),
        );
        const sharedSkillGate = "import { PUBLIC_AGENT_SKILLS } from './gates-lib.ts';\nexport const skills = PUBLIC_AGENT_SKILLS;\n";
        await writeFile(join(fixture, GATE_ROOT, 'check-boundary.ts'), sharedSkillGate);
        await writeFile(join(fixture, GATE_ROOT, 'check-doc-guards.ts'), sharedSkillGate);
        await writeFile(join(fixture, GATE_ROOT, 'check-build.ts'), "console.log('passed 1 / failed 0 / skipped 0');\n");
        await writeFile(join(fixture, GATE_ROOT, 'check-one.ts'), "console.log('passed 1 / failed 0 / skipped 0');\n");
        await mkdir(join(fixture, CONTRACT_ROOT), { recursive: true });
        await writeFile(join(fixture, CONTRACT_ROOT, 'check-two.ts'), "console.log('passed 1 / failed 0 / skipped 0');\n");
        const child = join(fixture, 'scripts/check-gate-helpers.ts');
        const run = (cwd: string, args: string[] = []) =>
          spawnSync(process.execPath, [...runtimeArgs(child), child, ...args], {
            cwd,
            env: { ...process.env, GATE_HELPERS_REGRESSION_CHILD: '1' },
            encoding: 'utf8',
            timeout: 30_000,
          });
        const small = run(fixture);
        const smallOutput = `${small.stdout}\n${small.stderr}`;
        assert.equal(small.status, 0, smallOutput);
        assert.match(small.stdout, /^C173 ok: 9 gate file\(s\) defer to /mu, smallOutput);
        alternate = await mkdtemp(join(ROOT, '.gate-helper-root-'));
        await mkdir(join(alternate, GATE_ROOT), { recursive: true });
        await mkdir(join(alternate, CONTRACT_ROOT), { recursive: true });
        await copyFile(join(ROOT, SHARED), join(alternate, SHARED));
        await writeFile(join(alternate, GATE_ROOT, 'check-only.ts'), "console.log('passed 1 / failed 0 / skipped 0');\n");
        await writeFile(join(alternate, CONTRACT_ROOT, 'check-contract.ts'), "console.log('passed 1 / failed 0 / skipped 0');\n");
        const rooted = run(ROOT, ['--root', alternate]);
        const rootedOutput = `${rooted.stdout}\n${rooted.stderr}`;
        assert.equal(rooted.status, 0, rootedOutput);
        assert.match(rooted.stdout, /^C173 ok: 2 gate file\(s\) defer to /mu, rootedOutput);
        return 'copied gate suite accepts a small repository and preserves independent --root discovery';
      } finally {
        await rm(fixture, { recursive: true, force: true });
        if (alternate !== undefined) await rm(alternate, { recursive: true, force: true });
      }
    },
  ],
  [
    'version-check-single-execution',
    async () => {
      const manifestText = await readFile(join(root, 'package.json'), 'utf8').catch(() => null);
      if (manifestText === null) return '当前根目录没有 package.json，跳过版本检查回归';
      const manifest: unknown = JSON.parse(manifestText);
      const scripts = isRecord(manifest) && isRecord(manifest.scripts) ? manifest.scripts : {};
      const check = typeof scripts.check === 'string' ? scripts.check : '';
      const versionCommand = typeof scripts['check:version'] === 'string' ? scripts['check:version'] : '';
      if (!check.includes('check:invariants') && versionCommand === '') {
        return '最小夹具清单不含真实 check 管线，跳过版本检查回归';
      }
      const gates = await discoverGates(root);
      assert.ok(gates.includes(VERSION_GATE), `discoverGates 必须包含 ${VERSION_GATE}`);
      assert.ok(versionCommand.includes(VERSION_SCRIPT), `独立 check:version 必须仍然执行 ${VERSION_SCRIPT}`);
      const invariantsCalls = check.match(/\bpnpm check:invariants\b/gu)?.length ?? 0;
      assert.equal(invariantsCalls, 1, `check 必须恰好调用一次 pnpm check:invariants，实际 ${invariantsCalls} 次`);
      assert.ok(!/\bpnpm check:version\b/u.test(check), 'check 不得再显式调用 pnpm check:version');
      return 'discoverGates 含版本门禁，独立 check:version 有效，check 只调用一次 check:invariants 且不再显式调用 check:version';
    },
  ],
];

let passed = 0;
let failed = 0;
for (const [id, run] of CASES) {
  try {
    const detail = await run();
    passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    failed += 1;
    const detail =
      error !== null && (typeof error === 'object' || typeof error === 'function') && 'message' in error && error.message !== undefined
        ? error.message
        : error;
    console.error(`${id} FAIL: ${String(detail)}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
