#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks } from './gates-lib.ts';

const script = fileURLToPath(import.meta.url);
const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)));
const pins = '.ael/ael.pins';
const proof = 'proofs/CloudIsolation.lean';
const oracle = 'e2e/contracts/check-cloud-fetch-private-isolation.ts';
const legacyOracle = 'e2e/oracles/anysearch-private-matrix.test.ts';
const critical = new Set([
  pins,
  '.ael/kcl.mod',
  '.ael/cloud-fetch.k',
  '.ael/system.k',
  proof,
  'lean-toolchain',
  oracle,
  'package.json',
  '.github/workflows/check.yml',
  'scripts/helpers/run-gates.ts',
  'scripts/gates-lib.ts',
  'e2e/replay.ts',
]);

type Audit = { summary: string; code: number };

function typescriptPath(path: string): string {
  return path.endsWith('.mjs') ? `${path.slice(0, -4)}.ts` : path;
}

function isOracleTest(path: string): boolean {
  return typescriptPath(path) === legacyOracle;
}

function isCritical(path: string): boolean {
  const normalized = typescriptPath(path);
  return critical.has(normalized) || /^(?:scripts|e2e\/contracts)\/check-[^/]+\.ts$/u.test(normalized) || isOracleTest(normalized);
}

function category(path: string): string | null {
  if (path === pins) return 'pin';
  if (path.startsWith('.ael/')) return 'AEL';
  if (path === 'lean-toolchain' || path.startsWith('proofs/')) return 'Lean';
  if (path === oracle) return '安全 Oracle';
  if (path.startsWith('e2e/oracles/')) return '形式验证';
  if (/^(?:scripts\/|\.github\/workflows\/|\.githooks\/|package\.json$|pnpm-lock\.yaml$)/u.test(path)) return '门禁';
  if (/^(?:e2e|tests?)\//u.test(path) || /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path)) return '测试';
  return null;
}

function display(path: string): string {
  return path.replace(/[^\p{L}\p{N}./_ -]/gu, (char) => {
    const code = char.codePointAt(0);
    return code === undefined ? char : `%${code.toString(16).padStart(2, '0')}`;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function sameGlobsAfterMigration(before: unknown, after: unknown, componentId: string): boolean {
  if (!isStringArray(before) || !isStringArray(after)) return false;
  const normalize = (patterns: string[]): string[] => [...new Set(patterns.map((pattern) => pattern.replace(/\.mjs$/u, '.ts')))].sort();
  const left = normalize(before);
  const right = normalize(after);
  if (left.length === right.length && left.every((pattern, index) => pattern === right[index])) return true;
  if (componentId !== 'behavior_verification' || right.includes('e2e/quality/**') !== true || left.includes('e2e/quality/**')) {
    return false;
  }
  const withoutQuality = right.filter((pattern) => pattern !== 'e2e/quality/**');
  return left.length === withoutQuality.length && left.every((pattern, index) => pattern === withoutQuality[index]);
}

function ownershipMigrationOnly(output: string, deleted: Set<string>): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return false;
  }
  if (!isRecord(parsed)) return false;
  const rawBreaking = parsed.breaking_changes;
  const rawChanges = parsed.changes;
  if (!Array.isArray(rawBreaking) || rawBreaking.length === 0 || !Array.isArray(rawChanges)) return false;
  const breaking: unknown[] = rawBreaking;
  const changes: unknown[] = rawChanges;
  return breaking.every((entry) => {
    if (!isRecord(entry)) return false;
    if (entry.kind === 'drift') {
      if (entry.rule !== 'bind/unowned-file' || !isRecord(entry.loc)) return false;
      return (
        typeof entry.loc.file === 'string' &&
        entry.loc.file.startsWith('scripts/pr-artifacts/') &&
        entry.loc.file.endsWith('.mjs') &&
        deleted.has(entry.loc.file)
      );
    }
    if (entry.kind !== 'field_changed' || entry.field !== 'impl.owns') return false;
    const key = entry.key;
    if (!isRecord(key) || key.kind !== 'component' || typeof key.id !== 'string') return false;
    const change = changes.find((candidate) => {
      if (!isRecord(candidate) || candidate.change !== 'amended') return false;
      const candidateKey = candidate.key;
      return isRecord(candidateKey) && candidateKey.kind === 'component' && candidateKey.id === key.id;
    });
    if (!isRecord(change)) return false;
    const rawFields = change.fields;
    if (!Array.isArray(rawFields)) return false;
    const fields: unknown[] = rawFields;
    const owns = fields.filter((field) => isRecord(field) && field.field === 'impl.owns');
    if (owns.length !== 1) return false;
    const field = owns[0];
    return isRecord(field) && sameGlobsAfterMigration(field.before, field.after, key.id);
  });
}

function retiredOwnershipFiles(before: unknown, after: unknown, files: string[]): string[] | null {
  if (!isStringArray(before) || !isStringArray(after)) return null;
  const remaining = new Set(after);
  const removed = before.filter((pattern) => !remaining.has(pattern));
  if (removed.length === 0 || after.some((pattern) => !before.includes(pattern))) return null;
  const retired = files.filter((file) => removed.some((pattern) => matchesGlob(file, pattern)));
  return retired.length > 0 ? retired : null;
}

function ownershipRetirementOnly(output: string, files: string[], deleted: Set<string>): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return false;
  }
  if (!isRecord(parsed)) return false;
  const rawBreaking = parsed.breaking_changes;
  const rawChanges = parsed.changes;
  if (!Array.isArray(rawBreaking) || rawBreaking.length === 0 || !Array.isArray(rawChanges)) return false;
  const changes: unknown[] = rawChanges;
  const owners = changes.filter((candidate) => {
    if (!isRecord(candidate) || candidate.change !== 'amended' || !Array.isArray(candidate.fields)) return false;
    const key = candidate.key;
    return isRecord(key) && key.kind === 'component' && candidate.fields.some(isRecordFieldOwnership);
  });
  if (owners.length !== 1 || !isRecord(owners[0])) return false;
  const owner = owners[0];
  const key = owner.key;
  if (!isRecord(key) || typeof key.id !== 'string' || !Array.isArray(owner.fields)) return false;
  const fields = owner.fields.filter((field) => isRecord(field) && field.field === 'impl.owns');
  if (fields.length !== 1 || !isRecord(fields[0])) return false;
  const retired = retiredOwnershipFiles(fields[0].before, fields[0].after, files);
  if (retired === null || retired.some((file) => !deleted.has(file))) return false;
  return rawBreaking.every((entry) => {
    if (!isRecord(entry)) return false;
    if (entry.kind === 'field_changed' && entry.field === 'impl.owns') {
      return isRecord(entry.key) && entry.key.kind === key.kind && entry.key.id === key.id;
    }
    if (entry.kind !== 'drift' || entry.rule !== 'bind/unowned-file' || !isRecord(entry.loc)) return false;
    return typeof entry.loc.file === 'string' && retired.includes(entry.loc.file);
  });
}

function isRecordFieldOwnership(field: unknown): boolean {
  return isRecord(field) && field.field === 'impl.owns';
}

function audit(cwd: string, from: string, to: string, event: string | undefined = env.GITHUB_EVENT_NAME): Audit {
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe', maxBuffer: 16 * 1024 * 1024 });
  function commit(ref: string): string {
    if (!/^(?:[a-f\d]{7,64}|HEAD(?:~\d+|\^+)?)$/iu.test(ref)) throw new Error('invalid revision');
    return git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
  }
  const target = commit(from);
  const head = commit(to);
  const base = event === 'pull_request' ? git('merge-base', target, head).trim() : target;
  const changes = git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-status', '-z', base, head, '--').split('\0');
  const additions = new Set<string>();
  for (let index = 0; index + 1 < changes.length; index += 2) {
    if (changes[index] === 'A') additions.add(changes[index + 1]);
  }
  const rows: string[] = [];
  const failures: string[] = [];
  for (let index = 0; index + 1 < changes.length; index += 2) {
    const status = changes[index];
    const path = changes[index + 1];
    const group = category(path);
    if (!group) continue;
    const name = `\`${display(path)}\``;
    rows.push(`- ${group} · ${status} ${name}`);
    if (isCritical(path)) {
      if (status === 'T') {
        failures.push(`${name} 已删除或更改文件类型`);
      } else if (status === 'D') {
        const replacement = path.endsWith('.mjs') ? typescriptPath(path) : null;
        const filled = (candidate: string | null): boolean =>
          candidate !== null && additions.has(candidate) && git('cat-file', 'blob', `${head}:${candidate}`).trim().length > 0;
        const migrated = filled(replacement) || (isOracleTest(path) && filled(oracle));
        if (!migrated) failures.push(`${name} 已删除或更改文件类型`);
      } else if (!git('cat-file', 'blob', `${head}:${path}`).trim()) {
        failures.push(`${name} 内容为空`);
      }
    }
    if (path === 'package.json' && status === 'M') {
      const scripts = (sha: string): Record<string, string> => {
        const manifest = JSON.parse(git('cat-file', 'blob', `${sha}:package.json`)) as { scripts?: Record<string, string> };
        return manifest.scripts ?? {};
      };
      const before = scripts(base);
      const after = scripts(head);
      for (const key of ['check:invariants']) {
        if (!before.check?.includes(`pnpm ${key}`)) continue;
        if (!after.check?.includes(`pnpm ${key}`) || /^(?:true|:|exit 0|echo\b.*)?$/u.test(after[key]?.trim() ?? '')) {
          failures.push(`\`pnpm ${key}\` 已移除或停用`);
        }
      }
    }
  }
  const hasSpec = (sha: string): boolean => git('ls-tree', sha, '--', '.ael/kcl.mod') !== '';
  const deleted = new Set(git('diff', '--name-only', '--no-renames', base, head, '--diff-filter=D').split('\n').filter(Boolean));
  if (base !== head && hasSpec(head)) {
    if (!hasSpec(base)) rows.unshift('- 首次引入 AEL 基线，请人工核对契约与 pin。');
    else {
      const diff = spawnSync('ael', ['--no-daemon', 'diff', '--base', base, '--fail-on-breaking', '--json', head], {
        cwd,
        env,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      });
      if (diff.status === 1) {
        if (!ownershipMigrationOnly(diff.stdout, deleted)) {
          const files = git('ls-tree', '-r', '--name-only', base).split('\n').filter(Boolean);
          if (!ownershipRetirementOnly(diff.stdout, files, deleted)) {
            failures.push('AEL 检出破坏性变更或未处理的漂移。');
          }
        }
      } else if (diff.status !== 0) failures.push('无法完成 AEL 差异检查。');
    }
  }
  const verdict = failures.length ? 'BLOCKED' : rows.length ? 'REVIEW REQUIRED' : 'CLEAN';
  const lines = [`## Contract audit · ${verdict}`, '', `\`${base}\` → \`${head}\``, ''];
  if (failures.length) lines.push('### 阻断原因', ...failures.map((reason) => `- ${reason}`), '');
  if (rows.length) lines.push('### 敏感变更', '请人工审查语义差异。', '', ...rows);
  return { summary: `${lines.join('\n')}\n`, code: failures.length ? 1 : 0 };
}

function regression(): void {
  const root = mkdtempSync(join(tmpdir(), 'dsh-contracts-'));
  try {
    const cwd = join(root, 'repo');
    const hooks = join(root, 'empty');
    const summary = join(root, 'summary');
    mkdirSync(cwd);
    mkdirSync(hooks);
    const isolated: NodeJS.ProcessEnv = {
      ...env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
      GIT_TEMPLATE_DIR: hooks,
    };
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', `core.hooksPath=${hooks}`, ...args], { cwd, env: isolated, encoding: 'utf8' }).trim();
    git('init', '-q', '--template=', '.');
    git('config', 'user.name', 'Contract Test');
    git('config', 'user.email', 'contract@example.invalid');
    git('config', 'core.symlinks', 'false');
    function snapshot(files: Record<string, string | null>): string {
      for (const [path, text] of Object.entries(files)) {
        const file = join(cwd, path);
        mkdirSync(dirname(file), { recursive: true });
        if (text === null) rmSync(file);
        else writeFileSync(file, text);
      }
      git('add', '-A');
      git('commit', '-qm', 'fixture');
      return git('rev-parse', 'HEAD');
    }
    const base = snapshot({ 'src/example.ts': 'export {}' });
    const manifest = { check: 'pnpm check:invariants' };
    const specs = ['.ael/cloud-fetch.k', '.ael/system.k'];
    const first = snapshot({
      '.ael/kcl.mod': '[package]',
      ...Object.fromEntries(specs.map((path) => [path, 'import ael'])),
      [pins]: '{}',
      [proof]: 'theorem example : True := by trivial',
      'lean-toolchain': 'leanprover/lean4:stable',
      [oracle]: 'test()',
      'e2e/case&name.mjs': 'example',
      'scripts/check-contracts.ts': 'check()',
      'package.json': JSON.stringify({ scripts: manifest }),
    });
    const intro = audit(cwd, base, first);
    assert.equal(intro.code, 0);
    for (const label of ['REVIEW REQUIRED', '首次引入', 'AEL', 'pin', '安全 Oracle', 'Lean', '测试', '门禁', 'case%26name']) {
      assert.ok(intro.summary.includes(label), label);
    }
    assert.equal(audit(cwd, first, first).summary.includes('CLEAN'), true);
    assert.throws(() => audit(cwd, '--output=owned', first), /invalid revision/u);
    const removed = [pins, '.ael/kcl.mod', 'lean-toolchain', oracle, 'scripts/check-contracts.ts', ...specs];
    const head = snapshot({
      ...Object.fromEntries(removed.map((path) => [path, null])),
      [proof]: '  ',
      'package.json': JSON.stringify({ scripts: { check: 'pnpm build' } }),
    });
    const runtime = script.endsWith('.js') ? [] : ['--import', import.meta.resolve('tsx')];
    const child = spawnSync(process.execPath, [...runtime, script, 'audit', first, head], {
      cwd,
      env: { ...env, GIT_DIR: hooks, GIT_INDEX_FILE: hooks, GIT_WORK_TREE: hooks, GITHUB_EVENT_NAME: 'push', GITHUB_STEP_SUMMARY: summary },
      encoding: 'utf8',
    });
    assert.equal(child.status, 1, child.stderr);
    const report = readFileSync(summary, 'utf8');
    assert.equal(report, child.stdout);
    const reasons = report.split('### 敏感变更')[0];
    for (const label of ['BLOCKED', ...removed, proof, 'check:invariants']) assert.ok(reasons.includes(label), label);
    const empty = snapshot(Object.fromEntries(specs.map((path) => [path, '  \n'])));
    const emptied = audit(cwd, first, empty, 'push').summary.split('### 敏感变更')[0];
    for (const path of specs) assert.ok(emptied.includes(path), path);
    git('switch', '-qc', 'topic', base);
    const topic = snapshot({ 'e2e/new.mjs': 'example' });
    const pr = audit(cwd, first, topic, 'pull_request');
    assert.equal(pr.code, 0);
    assert.ok(pr.summary.includes(base) && pr.summary.includes('e2e/new.mjs') && !pr.summary.includes(proof));
    assert.equal(audit(cwd, first, topic, 'push').code, 1);
    git('switch', '-qc', 'legacy', base);
    const legacyOracle = 'e2e/oracles/anysearch-private-matrix.test.mjs';
    const legacyCheck = 'scripts/check-contracts.mjs';
    const legacy = snapshot({
      [proof]: 'theorem example : True := by trivial',
      'lean-toolchain': 'leanprover/lean4:stable',
      [legacyOracle]: 'test()',
      [legacyCheck]: 'check()',
      'scripts/gates-lib.mjs': 'lib()',
      'e2e/replay.mjs': 'replay()',
      'package.json': JSON.stringify({ scripts: manifest }),
    });
    const migrated = snapshot({
      [legacyOracle]: null,
      [oracle]: 'test()',
      [legacyCheck]: null,
      'scripts/check-contracts.ts': 'check()',
      'scripts/gates-lib.mjs': null,
      'scripts/gates-lib.ts': 'lib()',
      'e2e/replay.mjs': null,
      'e2e/replay.ts': 'replay()',
    });
    const migration = audit(cwd, legacy, migrated);
    assert.equal(migration.code, 0);
    for (const path of [legacyOracle, oracle, legacyCheck, 'scripts/check-contracts.ts']) {
      assert.ok(migration.summary.includes(path), path);
    }
    git('switch', '-qc', 'missing-replacement', legacy);
    const missing = snapshot({
      [legacyCheck]: null,
      [legacyOracle]: null,
      'scripts/gates-lib.mjs': null,
      'e2e/replay.mjs': null,
    });
    const deleted = audit(cwd, legacy, missing);
    assert.equal(deleted.code, 1);
    for (const path of [legacyCheck, legacyOracle, 'scripts/gates-lib.mjs', 'e2e/replay.mjs']) {
      assert.ok(deleted.summary.includes(`\`${path}\` 已删除或更改文件类型`), path);
    }
    git('switch', '-qc', 'empty-migration', legacy);
    const emptyMigration = snapshot({
      [legacyCheck]: null,
      'scripts/check-contracts.ts': '  ',
    });
    const emptyReplacement = audit(cwd, legacy, emptyMigration);
    assert.equal(emptyReplacement.code, 1);
    for (const path of [legacyCheck, 'scripts/check-contracts.ts']) {
      assert.ok(emptyReplacement.summary.includes(path), path);
    }
    git('switch', '-qc', 'type-change', migrated);
    rmSync(join(cwd, 'scripts/check-contracts.ts'));
    const blob = execFileSync('git', ['-c', `core.hooksPath=${hooks}`, 'hash-object', '-w', '--stdin'], {
      cwd,
      env: isolated,
      input: 'target',
      encoding: 'utf8',
    }).trim();
    git('update-index', '--add', '--cacheinfo', `120000,${blob},scripts/check-contracts.ts`);
    writeFileSync(join(cwd, 'scripts/check-contracts.ts'), 'target');
    git('commit', '-qm', 'fixture');
    const changedType = audit(cwd, migrated, git('rev-parse', 'HEAD'));
    assert.equal(changedType.code, 1);
    assert.ok(changedType.summary.includes('`scripts/check-contracts.ts` 已删除或更改文件类型'));
    assert.equal(git('status', '--porcelain'), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args.length === 0) {
  await runChecks([
    ['C586', () => assert.doesNotMatch(display('`\n::error::[x](url)<img>'), /[`\n:[<(]/u)],
    ['C587', regression],
  ]);
} else if (args.length === 3 && args[0] === 'audit') {
  try {
    const { summary, code } = audit(process.cwd(), args[1], args[2]);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    process.stdout.write(summary);
    process.exitCode = code;
  } catch {
    console.error('无法完成契约审计，请检查 Git 修订、文件内容和摘要路径。');
    process.exitCode = 2;
  }
} else {
  console.error('usage: node scripts/check-contracts.js [audit <base> <head>]');
  process.exitCode = 2;
}
