import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAllDocuments } from 'yaml';
import { E2E_RUNTIME_PACKAGES, offlineChannelProblems, type VersionMap } from './dependency-channel-policy.ts';

function recordOf(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function lockProblems(root: string, versions: VersionMap, problems: string[]): void {
  let documents: ReturnType<typeof parseAllDocuments>;
  try {
    documents = parseAllDocuments(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'));
  } catch (error) {
    problems.push(`无法读取 pnpm-lock.yaml：${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const errors = documents.flatMap((document) => document.errors);
  if (errors.length > 0) {
    problems.push(`pnpm-lock.yaml 解析失败：${errors[0]?.message ?? '未知错误'}`);
    return;
  }
  let lock: unknown;
  for (const document of documents) {
    const value = document.toJS() as unknown;
    if (recordOf(value) && recordOf(value.importers) && recordOf(value.importers['.'])) lock = value;
  }
  if (!recordOf(lock)) {
    problems.push('pnpm-lock.yaml 缺少根 importer 文档');
    return;
  }
  const importers = recordOf(lock.importers) ? lock.importers : undefined;
  const importer = importers !== undefined && recordOf(importers['.']) ? importers['.'] : undefined;
  const devDependencies = importer !== undefined && recordOf(importer.devDependencies) ? importer.devDependencies : undefined;
  const packages = recordOf(lock.packages) ? lock.packages : undefined;
  for (const name of E2E_RUNTIME_PACKAGES) {
    const version = versions[name];
    if (version === undefined) continue;
    const entry = devDependencies?.[name];
    if (!recordOf(entry)) {
      problems.push(`pnpm-lock.yaml 缺少 ${name} 的 importer 记录`);
      continue;
    }
    if (entry.specifier !== version) {
      problems.push(`pnpm-lock.yaml 中 ${name} 的 specifier 与 package.json 不一致：${String(entry.specifier)} != ${version}`);
    }
    if (typeof entry.version !== 'string') {
      problems.push(`pnpm-lock.yaml 中 ${name} 缺少已解析版本`);
      continue;
    }
    const resolved = entry.version.split('(', 1)[0] ?? '';
    if (resolved !== version) {
      problems.push(`pnpm-lock.yaml 中 ${name} 的锁定版本与 package.json 不一致：${resolved} != ${version}`);
    }
    const packageKey = `${name}@${version}`;
    if (packages === undefined || !(packageKey in packages)) {
      problems.push(`pnpm-lock.yaml 缺少 ${packageKey} 的 packages 记录`);
    }
  }
}

export function dependencyChannelProblems(root = process.cwd()): string[] {
  const problems: string[] = [];
  const versions: VersionMap = {};
  try {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as unknown;
    if (!recordOf(manifest)) {
      problems.push('package.json 顶层结构无效');
      return problems;
    }
    const devDependencies = recordOf(manifest.devDependencies) ? manifest.devDependencies : {};
    if (!recordOf(manifest.devDependencies)) problems.push('package.json 缺少 devDependencies 对象');
    for (const name of E2E_RUNTIME_PACKAGES) {
      const value = devDependencies[name];
      if (typeof value === 'string') versions[name] = value;
    }
  } catch (error) {
    problems.push(`无法读取 package.json：${error instanceof Error ? error.message : String(error)}`);
    return [...new Set(problems)].sort();
  }
  problems.push(...offlineChannelProblems(versions));
  lockProblems(root, versions, problems);
  return [...new Set(problems)].sort();
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problems = dependencyChannelProblems(process.cwd());
  if (problems.length > 0) {
    console.error(`check-dependency-channels failed:\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('check-dependency-channels: passed');
  }
}
