import { buildNpmRunnerArgs, npmEnvForAuth, NPM_REGISTRY, tokenValues } from './npm.ts';
import { exitStatus, isPlainObject, redactSecrets } from './process.ts';
import { FULL_SHA } from './git.ts';
import type { CommandRunner, GitHubReleaseState } from './types.ts';

export interface GitHubReleaseApi extends GitHubReleaseState {
  assetNames: string[];
}

function apiHeaders(token: string, accept = 'application/vnd.github+json'): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dsh-reach-publish-release',
  };
  if (token !== '') headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function fetchGitHubTagCommitSha(
  repository: string,
  tag: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  const api = 'https://api.github.com';
  const headers = apiHeaders(token);
  const getJson = async (url: string): Promise<unknown | null> => {
    const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (response.status === 404) return null;
    if (response.status !== 200) throw new Error(`GitHub API 查询失败（HTTP ${response.status}）`);
    return response.json();
  };
  const refRaw = await getJson(`${api}/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`);
  if (refRaw === null) return null;
  if (!isPlainObject(refRaw) || !isPlainObject(refRaw.object)) throw new Error('GitHub tag ref 响应格式异常');
  const objectSha = refRaw.object.sha;
  const objectType = refRaw.object.type;
  if (typeof objectSha !== 'string' || !FULL_SHA.test(objectSha)) throw new Error('GitHub tag object SHA 格式异常');
  if (objectType === 'commit') return objectSha;
  if (objectType !== 'tag') throw new Error(`GitHub tag 指向不支持的对象类型 ${String(objectType)}`);
  const tagRaw = await getJson(`${api}/repos/${repository}/git/tags/${objectSha}`);
  if (!isPlainObject(tagRaw) || !isPlainObject(tagRaw.object) || typeof tagRaw.object.sha !== 'string') {
    throw new Error('GitHub 附注 tag 响应格式异常');
  }
  return tagRaw.object.sha;
}

export async function fetchGitHubReleaseState(
  repository: string,
  tag: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<GitHubReleaseApi> {
  const url = `https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`;
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: apiHeaders(token),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return { exists: false, assetNames: [] };
  if (response.status !== 200) throw new Error(`查询 GitHub Release ${tag} 失败（HTTP ${response.status}），按失败关闭处理`);
  const raw: unknown = await response.json();
  if (!isPlainObject(raw)) throw new Error('GitHub Release 响应格式异常');
  const draft = raw.draft === true;
  const prerelease = raw.prerelease === true;
  const publishedAt = raw.published_at;
  const assetNames = Array.isArray(raw.assets)
    ? raw.assets
        .map((asset) => (isPlainObject(asset) && asset.state === 'uploaded' && typeof asset.name === 'string' ? asset.name : null))
        .filter((name): name is string => name !== null)
    : [];
  return { exists: publishedAt !== null && publishedAt !== undefined && publishedAt !== '', draft, prerelease, assetNames };
}

export async function fetchNpmTargetVersion(packageName: string, version: string, fetchImpl: typeof fetch): Promise<boolean> {
  const response = await fetchImpl(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/${encodeURIComponent(version)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return false;
  if (response.status !== 200) {
    throw new Error(`无法确认 npm ${packageName}@${version} 状态（HTTP ${response.status}），按失败关闭处理`);
  }
  const raw: unknown = await response.json();
  if (!isPlainObject(raw) || raw.version !== version) throw new Error(`npm 查询 ${packageName}@${version} 返回异常版本信息`);
  return true;
}

export async function remoteTagCommitSha(runner: CommandRunner, tag: string, cwd: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const result = await runner('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`], {
    cwd,
    env,
    timeoutMs: 30_000,
  });
  if (result.error || result.status !== 0) throw new Error(`无法读取远端 tag ${tag}（退出码 ${exitStatus(result)}）`);
  let direct: string | null = null;
  let peeled: string | null = null;
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    const match = /^(\S+)\trefs\/tags\/(.+?)(\^\{\})?$/u.exec(line.trim());
    if (match === null || match[2] !== tag) continue;
    const sha = match[1] ?? '';
    if (!FULL_SHA.test(sha)) throw new Error(`远端 tag ${tag} 返回异常 SHA`);
    if (match[3] !== undefined) peeled = sha;
    else direct = sha;
  }
  return peeled ?? direct;
}

export async function queryGithubReleaseCli(
  runner: CommandRunner,
  tag: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<GitHubReleaseApi> {
  const result = await runner('gh', ['release', 'view', tag, '--json', 'tagName,isDraft,isPrerelease,assets'], {
    cwd,
    env,
    timeoutMs: 30_000,
  });
  if (result.status === 0) {
    const raw: unknown = JSON.parse(result.stdout);
    const record = isPlainObject(raw) ? raw : {};
    const assets = Array.isArray(record.assets)
      ? record.assets
          .map((asset) => (isPlainObject(asset) && typeof asset.name === 'string' ? asset.name : null))
          .filter((name): name is string => name !== null)
      : [];
    return {
      exists: true,
      draft: record.isDraft === true,
      prerelease: record.isPrerelease === true,
      assetNames: assets,
    };
  }
  const stderr = result.stderr.toLowerCase();
  if (result.status === 1 && (stderr.includes('release not found') || stderr.includes('not found'))) {
    return { exists: false, assetNames: [] };
  }
  throw new Error(`无法确认 GitHub Release ${tag} 状态（退出码 ${exitStatus(result)}），按失败关闭处理`);
}

export async function queryNpmVersionCli(
  runner: CommandRunner,
  packageName: string,
  version: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const invocation = buildNpmRunnerArgs(['view', `${packageName}@${version}`, 'version', '--json', `--registry=${NPM_REGISTRY}`]);
  const result = await runner(invocation.command, invocation.args, {
    cwd,
    env: npmEnvForAuth(env),
    timeoutMs: 30_000,
  });
  if (result.status === 0) {
    const value: unknown = JSON.parse(result.stdout);
    if (value === version) return true;
    if (Array.isArray(value) && value.length === 0) return false;
    throw new Error(`npm 查询 ${packageName}@${version} 返回异常结果`);
  }
  const stderr = result.stderr;
  if (/E404|\b404\b/u.test(stderr)) return false;
  throw new Error(
    `无法确认 npm ${packageName}@${version} 状态（退出码 ${exitStatus(result)}）：${redactSecrets(stderr, tokenValues(env)).slice(0, 200)}`,
  );
}
