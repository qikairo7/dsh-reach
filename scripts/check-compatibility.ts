#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { DSH_COMPATIBILITY, DSH_COMPATIBILITY_VERSIONS } from '../config/compatibility.ts';

type PackageManifest = {
  engines?: { dsh?: unknown };
  peerDependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
};

const README_FILES = ['README.md', 'README.en.md'] as const;
const CONTRIBUTING_REFERENCES = ['config/compatibility.ts', 'docs/compatibility.md', 'scripts/check-compatibility.ts'] as const;

function readText(root: string, file: string): string | undefined {
  const path = join(root, file);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

export function compatibilityProblems(root = process.cwd()): string[] {
  const problems: string[] = [];
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as PackageManifest;
  const dshRange = manifest.engines?.dsh;
  if (typeof dshRange !== 'string' || dshRange.trim() === '') {
    problems.push('package.json 缺少 engines.dsh');
  } else {
    for (const version of DSH_COMPATIBILITY_VERSIONS) {
      if (!semver.satisfies(version, dshRange)) problems.push(`engines.dsh 未覆盖 ${version}`);
    }
    for (const file of README_FILES) {
      const markdown = readText(root, file);
      if (markdown === undefined) problems.push(`缺少 ${file}`);
      else if (!markdown.split('\n').includes('- DeepSeek Harness `' + dshRange + '`')) {
        problems.push(`${file} DSH 要求与 engines.dsh 不一致`);
      }
    }
  }

  for (const peer of DSH_COMPATIBILITY.peers) {
    const range = manifest.peerDependencies?.[peer];
    if (typeof range !== 'string' || range.trim() === '') {
      problems.push(`package.json 缺少 ${peer} 的 peerDependencies`);
      continue;
    }
    for (const version of DSH_COMPATIBILITY_VERSIONS) {
      if (!semver.satisfies(version, range)) problems.push(`${peer} 未覆盖 ${version}`);
    }
    const baseline = manifest.devDependencies?.[peer];
    if (baseline !== DSH_COMPATIBILITY.baseline) {
      problems.push(`${peer} 开发基线应为 ${DSH_COMPATIBILITY.baseline}，实际为 ${typeof baseline === 'string' ? baseline : '未声明'}`);
    }
  }

  const cordis = manifest.peerDependencies?.['@deepseek-ai/cordis'];
  for (const version of DSH_COMPATIBILITY.cordis) {
    if (typeof cordis !== 'string' || !semver.satisfies(version, cordis)) problems.push('Cordis 版本不兼容 ' + version);
  }

  const compatibility = readText(root, 'docs/compatibility.md');
  if (compatibility === undefined) {
    problems.push('缺少 docs/compatibility.md');
  } else {
    for (const version of DSH_COMPATIBILITY_VERSIONS) {
      if (!compatibility.includes(version)) problems.push(`docs/compatibility.md 缺少 ${version}`);
    }
    for (const packageName of [DSH_COMPATIBILITY.host, ...DSH_COMPATIBILITY.peers]) {
      if (!compatibility.includes(packageName)) problems.push(`docs/compatibility.md 缺少 ${packageName}`);
    }
  }

  const contributing = readText(root, 'CONTRIBUTING.md');
  if (contributing === undefined) {
    problems.push('缺少 CONTRIBUTING.md');
  } else {
    for (const reference of CONTRIBUTING_REFERENCES) {
      if (!contributing.includes(reference)) problems.push(`CONTRIBUTING.md 缺少 ${reference}`);
    }
  }

  return [...new Set(problems)].sort();
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const mode = process.argv[2];
  if (mode === '--matrix') {
    console.log(JSON.stringify(DSH_COMPATIBILITY.targets));
  } else if (mode === undefined || mode === '--check') {
    const problems = compatibilityProblems(process.cwd());
    if (problems.length > 0) {
      console.error('check-compatibility failed:\n' + problems.join('\n'));
      process.exitCode = 1;
    } else {
      console.log('check-compatibility: passed');
    }
  } else {
    console.error('用法：node scripts/check-compatibility.ts [--check|--matrix]');
    process.exitCode = 1;
  }
}
