import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FULL_SHA } from './git.ts';
import { errorMessage, isPlainObject } from './process.ts';
import { readTarballManifest } from './tarball.ts';

const RELEASE_NOTES_CLI = fileURLToPath(new URL('../release-notes.ts', import.meta.url));
const PREFLIGHT_ARTIFACTS = ['engineering-changelog.json', 'engineering-changelog.md', 'release-notes.md'];

export interface ExpectedArtifacts {
  cwd: string;
  version: string;
  prev: string;
  sha: string;
  hashes: string[];
}

export function verifyTarball(tarballPath: string, expectedName: string, version: string): void {
  const manifest = readTarballManifest(tarballPath);
  if (manifest.name !== expectedName) throw new Error(`tarball 包名 ${String(manifest.name)} 与 package.json 的 ${expectedName} 不一致`);
  if (manifest.version !== version) {
    throw new Error(`tarball 版本 ${String(manifest.version ?? '(缺失)')} 与目标版本 ${version} 不一致`);
  }
}

function verifyEngineeringChangelog(outputDir: string, expected: ExpectedArtifacts): void {
  const file = join(resolve(expected.cwd, outputDir), 'engineering-changelog.json');
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取或解析 engineering-changelog.json：${errorMessage(error)}`);
  }
  if (!isPlainObject(payload)) throw new Error('engineering-changelog.json 顶层必须是对象');
  if (payload.version !== expected.version) {
    throw new Error(`engineering-changelog.json version ${String(payload.version)} 与目标版本 ${expected.version} 不一致`);
  }
  if (payload.prev !== expected.prev) {
    throw new Error(`engineering-changelog.json prev ${String(payload.prev)} 与 ${expected.prev} 不一致`);
  }
  if (typeof payload.sha !== 'string' || !FULL_SHA.test(payload.sha) || payload.sha !== expected.sha) {
    throw new Error('engineering-changelog.json sha 与实际提交不一致');
  }
  if (!Array.isArray(payload.commits)) throw new Error('engineering-changelog.json commits 必须是数组');
  if (payload.commits.length !== expected.hashes.length) throw new Error('engineering-changelog.json commits 数量与实际范围不一致');
  for (const [index, entry] of payload.commits.entries()) {
    if (!isPlainObject(entry) || entry.hash !== expected.hashes[index]) {
      throw new Error(`engineering-changelog.json commits[${index}].hash 与实际范围不一致`);
    }
    if (typeof entry.breaking !== 'boolean') throw new Error(`engineering-changelog.json commits[${index}].breaking 必须是布尔值`);
  }
}

function verifyArtifactFiles(outputDir: string, expected: ExpectedArtifacts): void {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-preflight-'));
  try {
    const result = spawnSync(process.execPath, [RELEASE_NOTES_CLI, 'generate', expected.prev, expected.sha, expected.version, tempDir], {
      cwd: expected.cwd,
      stdio: 'ignore',
      windowsHide: true,
    });
    if (result.error || result.status !== 0) throw new Error(`无法重新生成预发布产物（退出码 ${result.status ?? 'unknown'}）`);
    const actualDir = resolve(expected.cwd, outputDir);
    for (const name of PREFLIGHT_ARTIFACTS) {
      let actual: Buffer;
      try {
        actual = readFileSync(join(actualDir, name));
      } catch (error) {
        throw new Error(`无法读取预发布产物 ${name}：${errorMessage(error)}`);
      }
      if (!actual.equals(readFileSync(join(tempDir, name)))) throw new Error(`预发布产物 ${name} 与重新生成结果不一致`);
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export function verifyPreflightArtifacts(outputDir: string, expected: ExpectedArtifacts): void {
  verifyEngineeringChangelog(outputDir, expected);
  verifyArtifactFiles(outputDir, expected);
}
