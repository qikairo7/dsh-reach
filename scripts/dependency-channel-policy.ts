export const E2E_RUNTIME_PACKAGES = ['e2e', '@e2e-dev/core', '@e2e-dev/html-reporter', '@e2e-dev/web'] as const;
export type E2eRuntimePackage = (typeof E2E_RUNTIME_PACKAGES)[number];
export const E2E_RELEASE_TAGS = ['latest', 'beta', 'nightly'] as const;
export type E2eReleaseTag = (typeof E2E_RELEASE_TAGS)[number];
export type ReleaseChannel = 'stable' | 'beta' | 'nightly';
export const NPM_REGISTRY = 'https://registry.npmjs.org';
export const TARGET_E2E_TEST = 'tests/dev-runtime-process-cleanup.e2e.ts';
export type VersionMap = Partial<Record<E2eRuntimePackage, string>>;

export interface ParsedE2eVersion {
  readonly channel: ReleaseChannel;
  readonly train?: string;
}

export interface GroupEvaluation {
  readonly channel: ReleaseChannel | undefined;
  readonly train: string | undefined;
  readonly problems: string[];
}

export function classifyE2eVersion(version: string): ParsedE2eVersion | undefined {
  if (/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version)) return { channel: 'stable' };
  const beta = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-beta\.(\d+)$/u.exec(version);
  if (beta?.[1] !== undefined) return { channel: 'beta', train: `beta.${beta[1]}` };
  const nightly = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-nightly-(\d{14})$/u.exec(version);
  if (nightly?.[1] !== undefined) return { channel: 'nightly', train: `nightly-${nightly[1]}` };
  return undefined;
}

export function evaluateE2eGroup(versions: VersionMap): GroupEvaluation {
  const problems: string[] = [];
  const parsed: Array<{ name: E2eRuntimePackage; version: string; info: ParsedE2eVersion }> = [];
  for (const name of E2E_RUNTIME_PACKAGES) {
    const version = versions[name];
    if (typeof version !== 'string' || version.trim() === '') {
      problems.push(`${name} 缺少精确版本`);
      continue;
    }
    const info = classifyE2eVersion(version);
    if (info === undefined) {
      problems.push(`${name} 使用不支持的版本格式：${version}`);
      continue;
    }
    parsed.push({ name, version, info });
  }
  if (parsed.length !== E2E_RUNTIME_PACKAGES.length) return { channel: undefined, train: undefined, problems };
  const channels = [...new Set(parsed.map((entry) => entry.info.channel))];
  if (channels.length !== 1) {
    problems.push(`四个 E2E 包通道混用：${parsed.map((entry) => `${entry.name}=${entry.info.channel}`).join('，')}`);
    return { channel: undefined, train: undefined, problems };
  }
  const channel = channels[0] as ReleaseChannel;
  const trains = [...new Set(parsed.map((entry) => entry.info.train).filter((value): value is string => value !== undefined))];
  if ((channel === 'beta' || channel === 'nightly') && trains.length !== 1) {
    problems.push(`四个 E2E 包的 ${channel} 组版本不一致：${parsed.map((entry) => `${entry.name}=${entry.version}`).join('，')}`);
    return { channel, train: undefined, problems };
  }
  return { channel, train: trains[0], problems };
}

export function offlineChannelProblems(versions: VersionMap): string[] {
  const group = evaluateE2eGroup(versions);
  const problems = [...group.problems];
  if (group.channel === 'nightly') problems.push('main 禁止升级到 nightly E2E 通道；nightly 只能在隔离副本中验证');
  return [...new Set(problems)];
}
