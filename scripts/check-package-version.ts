#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver, { type SemVer } from 'semver';
import { runChecks, type CheckEntry } from './gates-lib.ts';
import { analyzeRange, plannedPackageVersion } from './release-notes.ts';
import { latestTag } from './publish-release.ts';

export { plannedPackageVersion, type VersionRange } from './release-notes.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const USAGE = 'usage: node scripts/check-package-version.js [expectedVersion]';

export interface PackageVersionResult {
  packageVersion: string;
  plannedVersion: string;
  latestStableTag: string;
  commitCount: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseVersion(version: string, label: string): SemVer {
  const parsed = semver.parse(version);
  if (parsed === null) throw new Error(`${label} 不是合法版本：${version}`);
  return parsed;
}

export function packageVersionFromManifest(manifest: unknown): string {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest) || !('version' in manifest)) {
    throw new Error('package.json 缺少 version');
  }
  const version = manifest.version;
  if (typeof version !== 'string' || version.trim() === '') throw new Error('package.json version 必须是非空字符串');
  return version;
}

export function assertPackageVersionSource(
  packageVersion: string,
  plannedVersion: string,
  workflowVersion?: string,
  latestStableVersion?: string,
): void {
  const planned = parseVersion(plannedVersion, '计划版本');
  if (workflowVersion !== undefined) {
    const workflow = parseVersion(workflowVersion, '发布工作流版本');
    if (workflow.version !== planned.version || workflowVersion !== plannedVersion) {
      throw new Error(`发布工作流版本 ${workflowVersion} 与计划版本 ${plannedVersion} 不一致`);
    }
    return;
  }
  const actual = parseVersion(packageVersion, 'package.json version');
  if (packageVersion === plannedVersion) return;
  if (latestStableVersion === undefined) throw new Error(`package.json version ${packageVersion} 与计划版本 ${plannedVersion} 不一致`);
  const stable = parseVersion(latestStableVersion, '最新稳定版本');
  if (packageVersion === stable.version) return;
  const relation = semver.lt(actual, stable) ? '低于' : semver.gt(actual, stable) ? '高于' : '不同于';
  throw new Error(`package.json version ${packageVersion} ${relation}开发态版本源要求 ${stable.version}（计划版本 ${plannedVersion}）`);
}

function currentHead(root: string): string {
  return execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
}

function readPackageVersion(root: string): string {
  const manifest: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return packageVersionFromManifest(manifest);
}

export function verifyRepositoryPackageVersion(root: string, workflowVersion?: string): PackageVersionResult {
  const packageVersion = readPackageVersion(root);
  const head = currentHead(root);
  const latestStableTag = latestTag(root, head);
  const analysis = analyzeRange(latestStableTag, head, root);
  const plannedVersion = plannedPackageVersion(latestStableTag, analysis);
  const stableVersion = latestStableTag === '-' ? undefined : parseVersion(latestStableTag.slice(1), '最新稳定标签版本').version;
  assertPackageVersionSource(packageVersion, plannedVersion, workflowVersion, stableVersion);
  return { packageVersion, plannedVersion, latestStableTag, commitCount: analysis.commitCount };
}

function rejects(run: () => void): boolean {
  try {
    run();
    return false;
  } catch {
    return true;
  }
}

const emptyBuckets = new Map<string, string[]>();
const featureBuckets = new Map<string, string[]>([['新增功能', ['feat']]]);

function writeFixtureManifest(root: string, version: string): void {
  writeFileSync(join(root, 'package.json'), `${JSON.stringify({ name: '@fixture/dsh-reach', version }, null, 2)}\n`, 'utf8');
}

function repositoryVersionCases(): void {
  const root = mkdtempSync(join(tmpdir(), 'package-version-gate-'));
  try {
    const git = (args: string[]): string =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
          GIT_ATTR_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
        },
      }).trim();
    writeFileSync(
      join(root, 'gitconfig'),
      '[user]\n\tname = version-gate\n\temail = version-gate@example.invalid\n[commit]\n\tgpgsign = false\n',
    );
    git(['init', '--quiet', '-b', 'main']);
    writeFixtureManifest(root, '0.6.0');
    git(['add', 'package.json']);
    git(['commit', '--quiet', '-m', 'chore: 初始化版本']);
    git(['tag', 'v0.6.0']);
    writeFileSync(join(root, 'notes.txt'), '普通文档变更\n', 'utf8');
    git(['add', 'notes.txt']);
    git(['commit', '--quiet', '-m', 'docs: 更新说明']);
    const docs = verifyRepositoryPackageVersion(root);
    if (docs.packageVersion !== '0.6.0' || docs.latestStableTag !== 'v0.6.0' || docs.plannedVersion !== '0.6.1') {
      throw new Error(`tag 后普通提交的开发态版本检查异常：${JSON.stringify(docs)}`);
    }
    if (!rejects(() => verifyRepositoryPackageVersion(root, '0.6.0'))) {
      throw new Error('传入 expectedVersion=0.6.0 不等于计划版本 0.6.1 应被拒绝');
    }
    const workflowOk = verifyRepositoryPackageVersion(root, '0.6.1');
    if (workflowOk.plannedVersion !== '0.6.1') throw new Error('传入正确 expectedVersion 应通过');
    writeFixtureManifest(root, '0.6.1');
    verifyRepositoryPackageVersion(root);
    writeFixtureManifest(root, '0.6.2');
    if (!rejects(() => verifyRepositoryPackageVersion(root))) throw new Error('高于计划版本的 package.json 应被拒绝');
    writeFixtureManifest(root, 'not-semver');
    if (!rejects(() => verifyRepositoryPackageVersion(root))) throw new Error('非法 package.json 版本应被拒绝');
    writeFixtureManifest(root, '0.6.0');
    writeFileSync(join(root, 'feature.txt'), '新功能\n', 'utf8');
    git(['add', 'feature.txt']);
    git(['commit', '--quiet', '-m', 'feat: 新功能']);
    const feat = verifyRepositoryPackageVersion(root);
    if (feat.plannedVersion !== '0.7.0' || feat.packageVersion !== '0.6.0') {
      throw new Error(`feat 提交后计划版本或开发态版本异常：${JSON.stringify(feat)}`);
    }
    verifyRepositoryPackageVersion(root, '0.7.0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const CASES: CheckEntry[] = [
  [
    'PACKAGE_VERSION_SOURCE',
    () => {
      const result = verifyRepositoryPackageVersion(ROOT);
      return `${result.packageVersion} 与 ${result.latestStableTag} 之后的计划版本一致`;
    },
  ],
  [
    'PACKAGE_VERSION_PLAN',
    () => {
      const checks: Array<[string, string, string]> = [
        [
          plannedPackageVersion('v0.5.2', { commitCount: 0, buckets: emptyBuckets, breaking: false }),
          '0.5.2',
          '无新提交时应等于最新稳定标签版本',
        ],
        [
          plannedPackageVersion('v0.5.2', { commitCount: 1, buckets: emptyBuckets, breaking: false }),
          '0.5.3',
          '有提交时应按 nextVersion 计算修订版本',
        ],
        [plannedPackageVersion('v0.5.2', { commitCount: 1, buckets: featureBuckets, breaking: false }), '0.6.0', '新功能应计算次版本'],
        [plannedPackageVersion('v0.5.2', { commitCount: 1, buckets: emptyBuckets, breaking: true }), '0.6.0', '0.x 破坏性变更应计算次版本'],
      ];
      for (const [actual, expected, message] of checks) {
        if (actual !== expected) throw new Error(`${message}: expected ${expected}, got ${actual}`);
      }
      return '有提交时按 nextVersion 计算，无提交时回落到最新稳定标签版本';
    },
  ],
  [
    'PACKAGE_VERSION_REGRESSION',
    () => {
      const stable = plannedPackageVersion('v0.5.2', { commitCount: 0, buckets: emptyBuckets, breaking: false });
      assertPackageVersionSource('0.5.2', stable);
      if (!rejects(() => assertPackageVersionSource('0.5.3', stable, undefined, '0.5.2'))) {
        throw new Error('无新提交时 package version 偏离最新稳定标签应被拒绝');
      }
      assertPackageVersionSource('0.5.2', '0.5.3', undefined, '0.5.2');
      assertPackageVersionSource('0.5.3', '0.5.3', undefined, '0.5.2');
      if (!rejects(() => assertPackageVersionSource('0.5.4', '0.5.3', undefined, '0.5.2'))) {
        throw new Error('package version 高于计划版本应被拒绝');
      }
      if (!rejects(() => assertPackageVersionSource('0.5.1', '0.5.4', undefined, '0.5.2'))) {
        throw new Error('package version 偏离最新稳定版本与计划版本应被拒绝');
      }
      if (!rejects(() => assertPackageVersionSource('0.5.3', '0.5.3', '0.6.0'))) {
        throw new Error('发布工作流 VERSION 与计划版本不一致应被拒绝');
      }
      if (!rejects(() => assertPackageVersionSource('0.5.3', '0.5.3', 'not-semver'))) {
        throw new Error('发布工作流 VERSION 非法版本应被拒绝');
      }
      assertPackageVersionSource('0.5.3', '0.5.3');
      assertPackageVersionSource('0.5.3', '0.5.3', '0.5.3');
      repositoryVersionCases();
      return '开发态允许最新稳定版本或计划版本，发布态严格校验 workflow VERSION 与计划版本一致';
    },
  ],
];

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 1) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (args.length === 1) {
    try {
      const result = verifyRepositoryPackageVersion(ROOT, args[0]);
      console.log(`package version source ok: ${result.packageVersion} (${result.latestStableTag}, ${result.commitCount} commit(s))`);
    } catch (error) {
      console.error(`::error::${errorMessage(error)}`);
      process.exitCode = 1;
    }
    return;
  }
  await runChecks(CASES, { note: 'colon' });
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
