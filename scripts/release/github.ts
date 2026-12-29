import { existsSync } from 'node:fs';
import { basename } from 'node:path';

import { requireStableReleaseTag } from './git.ts';
import { defaultRunner, exitStatus, isPlainObject, redactForCli, runSyncWithRunner } from './process.ts';
import type { CommandRunner } from './types.ts';

interface ReleaseSummary {
  exists: boolean;
  draft: boolean;
  assetNames: string[];
}

function queryReleaseSummary(runner: CommandRunner, tag: string, cwd: string, env?: NodeJS.ProcessEnv): ReleaseSummary {
  const result = runSyncWithRunner(runner, 'gh', ['release', 'view', tag, '--json', 'tagName,isDraft,assets'], {
    cwd,
    ...(env === undefined ? {} : { env }),
  });
  if (result.status !== 0) {
    const stderr = result.stderr.toLowerCase();
    if (result.status === 1 && stderr.includes('not found')) return { exists: false, draft: false, assetNames: [] };
    throw new Error(`查询 GitHub Release ${tag} 失败（退出码 ${exitStatus(result)}），拒绝在状态未知时继续发布`);
  }
  const raw: unknown = JSON.parse(result.stdout);
  if (!isPlainObject(raw)) throw new Error(`GitHub Release ${tag} 查询结果格式异常`);
  const assetNames = Array.isArray(raw.assets)
    ? raw.assets
        .map((asset) => (isPlainObject(asset) && typeof asset.name === 'string' ? asset.name : null))
        .filter((name): name is string => name !== null)
    : [];
  return { exists: true, draft: raw.isDraft === true, assetNames };
}

function runGhStep(runner: CommandRunner, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): void {
  const result = runSyncWithRunner(runner, 'gh', args, { cwd, ...(env === undefined ? {} : { env }) });
  if (result.error || result.status !== 0) {
    throw new Error(`gh ${args.join(' ')} 执行失败（退出码 ${exitStatus(result)}）：${redactForCli(result.stderr).slice(0, 300)}`);
  }
}

export function upsertRelease(
  tag: string,
  notesFile: string,
  assets: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; runner?: CommandRunner } = {},
): boolean {
  requireStableReleaseTag(tag);
  if (assets.length === 0) throw new Error('GitHub Release 至少需要一个资产文件');
  for (const asset of assets) {
    if (!existsSync(asset)) throw new Error(`Release 资产不存在：${asset}`);
  }
  const cwd = options.cwd ?? process.cwd();
  const runner = options.runner ?? defaultRunner;
  const initial = queryReleaseSummary(runner, tag, cwd, options.env);
  if (!initial.exists) {
    runGhStep(runner, ['release', 'create', tag, '--draft', '--verify-tag', '--title', tag, '--notes-file', notesFile], cwd, options.env);
    runGhStep(runner, ['release', 'upload', tag, ...assets, '--clobber'], cwd, options.env);
    runGhStep(runner, ['release', 'edit', tag, '--draft=false', '--prerelease=false'], cwd, options.env);
    console.log(`release ${tag} 草稿资产就绪并已公开`);
    return true;
  }
  if (initial.draft) {
    runGhStep(runner, ['release', 'upload', tag, ...assets, '--clobber'], cwd, options.env);
    runGhStep(
      runner,
      ['release', 'edit', tag, '--title', tag, '--notes-file', notesFile, '--draft=false', '--prerelease=false'],
      cwd,
      options.env,
    );
    console.log(`release ${tag} 草稿已补齐资产并公开`);
    return false;
  }
  const present = new Set(initial.assetNames);
  const missing = assets.filter((asset) => !present.has(basename(asset)));
  if (missing.length > 0) runGhStep(runner, ['release', 'upload', tag, ...missing], cwd, options.env);
  runGhStep(runner, ['release', 'edit', tag, '--title', tag, '--notes-file', notesFile], cwd, options.env);
  console.log(`release ${tag} 已公开版本仅补齐缺失资产（保留已有不可变资产）`);
  return false;
}
