const PACKAGE_NAME = '@qikairo7/dsh-reach';
const REPOSITORY_URL = 'https://github.com/qikairo7/dsh-reach';
const INSTALL_COMMAND = `dsh plugin --profile web add ${PACKAGE_NAME}`;
const UPDATE_COMMAND = `dsh plugin --profile web update ${PACKAGE_NAME}@latest`;

export interface ChangelogSection {
  kind: 'version' | 'unreleased';
  heading: string;
  version: string | null;
  body: string;
}

export interface UserReleaseNotesInput {
  changelog: string | null;
  breaking?: boolean;
  version?: string;
  prevTag?: string;
  fallbackImpact?: string;
  sanitize?: (value: string) => string;
}

interface HeadingRecord {
  index: number;
  text: string;
}

interface FenceState {
  marker: string;
  length: number;
}

function normalizeVersion(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim().replace(/^v/iu, '');
  return trimmed === '' || trimmed === '-' ? null : trimmed;
}

function displayVersion(value: string | undefined): string | null {
  const normalized = normalizeVersion(value);
  return normalized === null ? null : `v${normalized}`;
}

function previousLabel(prevTag: string | undefined): string {
  if (prevTag === undefined) return '首次发布';
  const trimmed = prevTag.trim();
  if (trimmed === '' || trimmed === '-') return '首次发布';
  return /^\d/u.test(trimmed) ? `v${trimmed}` : trimmed;
}

function headingToken(heading: string): string {
  const token = heading.trim().split(/\s+/u)[0] ?? '';
  return token.replace(/^\[|\]$/gu, '');
}

function versionOfHeading(heading: string): string | null {
  const match = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/iu.exec(headingToken(heading));
  return match?.[1] ?? null;
}

function isUnreleasedHeading(heading: string): boolean {
  const token = headingToken(heading);
  return /^unreleased$/iu.test(token) || token === '未发布';
}

function scanSections(markdown: string): ChangelogSection[] {
  const lines = markdown.replace(/\r\n?/gu, '\n').split('\n');
  const headings: HeadingRecord[] = [];
  let fence: FenceState | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fenceMatch !== null) {
      const raw = fenceMatch[1] ?? '';
      const tail = fenceMatch[2] ?? '';
      if (fence === null) {
        fence = { marker: raw[0] ?? '', length: raw.length };
      } else if (tail.trim() === '' && raw[0] === fence.marker && raw.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (fence !== null) continue;
    const headingMatch = /^##\s+(.+?)\s*#*\s*$/u.exec(line);
    if (headingMatch !== null) headings.push({ index, text: headingMatch[1] ?? '' });
  }
  const sections: ChangelogSection[] = [];
  for (let position = 0; position < headings.length; position += 1) {
    const heading = headings[position];
    if (heading === undefined) continue;
    const next = headings[position + 1]?.index ?? lines.length;
    const version = versionOfHeading(heading.text);
    if (version !== null) {
      sections.push({
        kind: 'version',
        heading: heading.text,
        version,
        body: lines
          .slice(heading.index + 1, next)
          .join('\n')
          .trim(),
      });
      continue;
    }
    if (isUnreleasedHeading(heading.text)) {
      sections.push({
        kind: 'unreleased',
        heading: heading.text,
        version: null,
        body: lines
          .slice(heading.index + 1, next)
          .join('\n')
          .trim(),
      });
    }
  }
  return sections;
}

export function selectChangelogSection(changelog: string | null, version?: string): ChangelogSection | null {
  if (changelog === null) return null;
  const target = normalizeVersion(version);
  const sections = scanSections(changelog);
  const exact = target === null ? null : (sections.find((section) => section.kind === 'version' && section.version === target) ?? null);
  const unreleased = sections.find((section) => section.kind === 'unreleased') ?? null;
  if (exact !== null && exact.body !== '') return exact;
  if (unreleased !== null && unreleased.body !== '') return unreleased;
  return exact ?? unreleased;
}

function sourceLabel(changelog: string | null, section: ChangelogSection | null): string {
  if (changelog === null) return '提交记录（未找到 `CHANGELOG.md`）';
  if (section === null) return '`CHANGELOG.md`（未找到匹配分区）';
  if (section.kind === 'unreleased') return '`CHANGELOG.md` 的 `## Unreleased`';
  return `\`CHANGELOG.md\` 的 \`## ${displayVersion(section.version ?? undefined) ?? section.heading}\``;
}

function impactContent(input: UserReleaseNotesInput, section: ChangelogSection | null): string {
  const sanitize = input.sanitize ?? ((value: string) => value);
  if (section !== null && section.body !== '') return sanitize(section.body);
  if (input.changelog === null) {
    const fallback = input.fallbackImpact?.trim() ?? '';
    const intro = '未找到 `CHANGELOG.md`，当前仓库无法提供版本化用户说明。以下仅为提交记录，用于核对本次变更范围，不等同于用户影响承诺。';
    if (fallback === '') return `${intro}\n\n当前范围内没有可展示的提交记录。`;
    return `${intro}\n\n### 提交记录（仅供核对）\n\n${sanitize(fallback)}`;
  }
  const target = displayVersion(input.version);
  const scope = target === null ? '`Unreleased`' : `\`${target}\` 或 \`Unreleased\``;
  return `\`CHANGELOG.md\` 未提供 ${scope} 的用户可见变化记录。本说明不根据提交日志推断用户影响；完整提交记录见随发布提供的 \`engineering-changelog.md\`。`;
}

function sourceLimitation(input: UserReleaseNotesInput, section: ChangelogSection | null): string {
  if (input.changelog === null) {
    return '当前仓库缺少 `CHANGELOG.md`，回退的提交记录只用于核对变更范围，不能视为用户影响说明。完整提交见随发布提供的 `engineering-changelog.md` 和 `engineering-changelog.json`。';
  }
  if (section === null || section.body === '') {
    return '`CHANGELOG.md` 未提供匹配的用户可见变化记录，本说明不从提交日志推断用户影响。完整提交见随发布提供的 `engineering-changelog.md` 和 `engineering-changelog.json`。';
  }
  return '本说明依据 `CHANGELOG.md` 的 `Unreleased` 或对应版本分区整理。未记录的内部工程变化不在此推断，完整提交见随发布提供的 `engineering-changelog.md` 和 `engineering-changelog.json`。';
}

function recordUrl(input: UserReleaseNotesInput): string | null {
  const current = displayVersion(input.version);
  if (current === null) return null;
  const prev = input.prevTag?.trim();
  if (prev !== undefined && prev !== '' && prev !== '-') {
    const previous = displayVersion(prev) ?? prev;
    return `${REPOSITORY_URL}/compare/${encodeURIComponent(previous)}...${encodeURIComponent(current)}`;
  }
  return `${REPOSITORY_URL}/releases/tag/${encodeURIComponent(current)}`;
}

function installSection(): string {
  return [
    '## 安装',
    '',
    '运行以下命令，将 `web` 替换为实际 profile：',
    '',
    '```bash',
    INSTALL_COMMAND,
    '```',
    '',
    '安装后重启 `dsh web`。安装前可运行 `dsh --version` 核对宿主版本，兼容范围以包内 `package.json` 和项目 README 为准。',
  ].join('\n');
}

function upgradeSection(currentVersion: string | null, previous: string): string {
  const intro =
    previous === '首次发布'
      ? '本次为首个发布版本，无需从旧版本升级。后续升级时运行以下命令，将 `web` 替换为实际 profile：'
      : `从 \`${previous}\` 升级${currentVersion === null ? '' : `到 \`${currentVersion}\``}时，运行以下命令，将 \`web\` 替换为实际 profile：`;
  return [
    '## 升级',
    '',
    intro,
    '',
    '```bash',
    UPDATE_COMMAND,
    '```',
    '',
    '升级后重启 `dsh web`。使用 `@latest` 时，实际安装版本以 npm 当时解析结果为准。',
  ].join('\n');
}

export function renderUserReleaseNotes(input: UserReleaseNotesInput): string {
  const section = selectChangelogSection(input.changelog, input.version);
  const currentVersion = displayVersion(input.version);
  const previous = previousLabel(input.prevTag);
  const record = recordUrl(input);
  const limitations = [
    sourceLimitation(input, section),
    '预发布宿主不一定满足兼容范围，安装或升级前应运行 `dsh --version` 核对实际版本。',
    '使用搜索、抓取或设置页的连接验证时，已启用的付费来源可能产生费用。需要登录、人机验证或付费墙的页面仍可能无法读取。',
  ];
  const blocks = [
    currentVersion === null ? '# DSH-Reach 发布说明' : `# DSH-Reach ${currentVersion} 发布说明`,
    '',
    `- 版本：${currentVersion ?? '未指定'}`,
    `- 上一版本：${previous}`,
    `- 内容来源：${sourceLabel(input.changelog, section)}`,
    '',
    '## 实际用户影响',
    '',
    ...(input.breaking ? ['> 本次更新包含破坏性变更。升级前请核对工程变更日志中的迁移要求。', ''] : []),
    impactContent(input, section),
    '',
    upgradeSection(currentVersion, previous),
    '',
    installSection(),
    '',
    '## 限制',
    '',
    ...limitations.map((item) => `- ${item}`),
  ];
  if (record !== null) {
    blocks.push(
      '',
      '## 完整记录',
      '',
      `- 发布记录：${record}`,
      '- 工程变更制品：随本次发布提供的 `engineering-changelog.md` 和 `engineering-changelog.json`。',
    );
  }
  return `${blocks.join('\n')}\n`;
}
