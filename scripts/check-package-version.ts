#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver, { type SemVer } from 'semver';
import { runChecks, type CheckEntry } from './gates-lib.ts';
import { analyzeRange, nextVersion, parseStableTag } from './release-notes.ts';
import { latestTag } from './publish-release.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const USAGE = 'usage: node scripts/check-package-version.js [expectedVersion]';

export interface VersionRange {
  commitCount: number;
  buckets: ReadonlyMap<string, readonly string[]>;
  breaking: boolean;
}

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

export function plannedPackageVersion(latestStableTag: string, range: VersionRange): string {
  if (range.commitCount === 0) {
    const stable = parseStableTag(latestStableTag);
    if (stable === null) throw new Error(`当前没有新提交，且最新稳定标签不合法：${latestStableTag}`);
    return stable.version;
  }
  return nextVersion(latestStableTag, range.buckets, range.breaking);
}

export function assertPackageVersionSource(packageVersion: string, plannedVersion: string, workflowVersion?: string): void {
  const planned = parseVersion(plannedVersion, '计划版本');
  if (workflowVersion !== undefined) {
    const workflow = parseVersion(workflowVersion, '发布工作流版本');
    if (workflow.version !== planned.version || workflowVersion !== plannedVersion) {
      throw new Error(`发布工作流版本 ${workflowVersion} 与计划版本 ${plannedVersion} 不一致`);
    }
  }
  const actual = parseVersion(packageVersion, 'package.json version');
  if (packageVersion === plannedVersion) return;
  const relation = semver.lt(actual, planned) ? '低于' : semver.gt(actual, planned) ? '高于' : '不同于';
  throw new Error(`package.json version ${packageVersion} ${relation}版本源要求 ${plannedVersion}`);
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
  assertPackageVersionSource(packageVersion, plannedVersion, workflowVersion);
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
      if (!rejects(() => assertPackageVersionSource('0.5.3', stable))) {
        throw new Error('无新提交时 package version 偏离最新稳定标签应被拒绝');
      }
      if (!rejects(() => assertPackageVersionSource('0.5.2', '0.5.3'))) throw new Error('package version 低于计划版本应被拒绝');
      if (!rejects(() => assertPackageVersionSource('0.5.4', '0.5.3'))) throw new Error('package version 高于计划版本应被拒绝');
      if (!rejects(() => assertPackageVersionSource('0.5.3', '0.5.3', '0.6.0'))) {
        throw new Error('发布工作流 VERSION 与计划版本不一致应被拒绝');
      }
      assertPackageVersionSource('0.5.3', '0.5.3');
      assertPackageVersionSource('0.5.3', '0.5.3', '0.5.3');
      return '拒绝低于、高于或偏离最新稳定标签的版本，允许 package version 等于计划版本并校验 workflow VERSION';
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
