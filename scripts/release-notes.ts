#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommitParser, type CommitNote } from 'conventional-commits-parser';
import semver, { type SemVer } from 'semver';
import { SECRET_PARAM_SOURCE } from '../e2e/lib/redaction-rules.ts';

const COMPARE_BASE = 'https://github.com/qikairo7/dsh-reach/compare';
const COMPILED = import.meta.url.endsWith('.js');
const SCRIPT_EXT = COMPILED ? '.js' : '.ts';
const NODE_COMMAND = COMPILED ? 'node' : 'node --import tsx';
export const BUCKET_ORDER = ['新增功能', '体验优化', '问题修复', '其他变更'];
export const TYPE_TO_BUCKET = new Map([
  ['功能', '新增功能'],
  ['优化', '体验优化'],
  ['重构', '体验优化'],
  ['修复', '问题修复'],
  ['文档', '其他变更'],
  ['测试', '其他变更'],
  ['构建', '其他变更'],
  ['杂务', '其他变更'],
  ['发布', '其他变更'],
  ['维护', '其他变更'],
  ['验证', '其他变更'],
]);
const ENTRY = /^- (.+)$/u;
const ALLOWED_TYPES = new Set(['feat', 'fix', 'perf', 'refactor', 'test', 'docs', 'build', 'ci', 'chore', 'style', 'revert']);
const HEADER_PATTERN = /^([A-Za-z][A-Za-z0-9-]*|[\p{Script=Han}]+)(?:\(([^()\r\n]+)\))?(!)?[:：]\s+(.+)$/u;
const STRICT_HEADER_PATTERN = /^([a-z]+)(?:\(([^()\r\n]+)\))?(!)?: (\S(?:.*\S)?)$/u;
const MERGE_HEADER = /^Merge(?:d)?\b/iu;
const commitParser = new CommitParser({
  headerPattern: HEADER_PATTERN,
  headerCorrespondence: ['type', 'scope', 'bang', 'subject'],
  noteKeywords: ['BREAKING CHANGE', 'BREAKING-CHANGE'],
});
const TYPE_ALIASES = new Map([
  ['feat', '功能'],
  ['feature', '功能'],
  ['fix', '修复'],
  ['perf', '优化'],
  ['refactor', '重构'],
  ['docs', '文档'],
  ['chore', '维护'],
  ['ci', '维护'],
  ['build', '维护'],
  ['test', '验证'],
  ['style', '维护'],
  ['revert', '维护'],
]);

interface ParsedMessage {
  header: string;
  type: string | null;
  scope: string | null;
  subject: string;
  body: string;
  footer: string;
  notes: CommitNote[];
  breaking: boolean;
  merge: boolean;
  raw: string;
}
interface CommitRecord {
  hash: string;
  parents: string[];
  raw: string;
}
interface AnalyzedCommit extends ParsedMessage {
  hash: string;
  parents: string[];
  canonicalType: string | null;
  bucket: string;
}
export interface VersionRange {
  commitCount: number;
  buckets: ReadonlyMap<string, readonly string[]>;
  breaking: boolean;
}
interface Analysis extends VersionRange {
  buckets: Map<string, string[]>;
  commits: AnalyzedCommit[];
}
interface ChangelogCommit {
  hash: string;
  type: string | null;
  scope: string | null;
  summary: string;
  breaking: boolean;
}
interface ChangelogPayload {
  version: string;
  prev: string;
  sha: string;
  commits: ChangelogCommit[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function canonicalOf(word: string | null): string | null {
  if (word === null) return null;
  if (TYPE_TO_BUCKET.has(word)) return word;
  return TYPE_ALIASES.get(word) ?? null;
}

function parseMessage(message: unknown): ParsedMessage {
  const normalized = String(message).replace(/\r\n?/gu, '\n');
  const parsed = commitParser.parse(normalized);
  const header = parsed.header ?? '';
  const type = parsed.type ?? null;
  const scope = parsed.scope ?? null;
  const known = canonicalOf(type) !== null;
  const subject = known ? (parsed.subject ?? '').trim() || header.trim() : header.trim();
  const notes = parsed.notes ?? [];
  const breaking = Boolean(parsed.bang) || notes.length > 0;
  return {
    header,
    type,
    scope,
    subject,
    body: parsed.body ?? '',
    footer: parsed.footer ?? '',
    notes,
    breaking,
    merge: parsed.merge !== null || MERGE_HEADER.test(header),
    raw: normalized,
  };
}

export function parseStableTag(tag: unknown): SemVer | null {
  if (typeof tag !== 'string' || !tag.startsWith('v') || tag !== tag.trim()) return null;
  const parsed = semver.parse(tag);
  if (parsed === null || parsed.prerelease.length > 0 || parsed.build.length > 0) return null;
  return `v${parsed.version}` === tag ? parsed : null;
}

export function bucketOf(type: unknown): string | undefined {
  const canonical = canonicalOf(String(type ?? ''));
  return canonical === null ? undefined : TYPE_TO_BUCKET.get(canonical);
}

export function validateCommit(message: unknown, { titleOnly = false }: { titleOnly?: boolean } = {}): ParsedMessage {
  if (typeof message !== 'string') throw new TypeError('提交信息必须是字符串');
  const normalized = message.replace(/\r\n?/gu, '\n');
  const lines = normalized.split('\n');
  const header = lines[0] ?? '';
  if (MERGE_HEADER.test(header)) throw new Error(`不接受 Merge 提交：${header}`);
  const match = STRICT_HEADER_PATTERN.exec(header);
  if (match === null) throw new Error(`提交标题格式不合法：${header}`);
  const [, type, scope, , summary] = match;
  if (!ALLOWED_TYPES.has(type)) throw new Error(`不支持的提交类型：${type}`);
  if (scope !== undefined && (scope.length === 0 || scope.trim() !== scope)) throw new Error(`scope 不合法：${scope}`);
  if (!/\p{Script=Han}/u.test(summary)) throw new Error('提交摘要必须包含中文');
  if (titleOnly && lines.length > 1) throw new Error('PR 标题只能包含一行');
  if (!titleOnly && (lines.length < 3 || lines[1] !== '' || lines.slice(2).join('\n').trim() === '')) {
    throw new Error('提交必须在标题后空一行并提供非空正文');
  }
  const parsed = parseMessage(normalized);
  if (parsed.type !== type || (parsed.scope ?? null) !== (scope ?? null) || parsed.subject !== summary) {
    throw new Error(`提交标题解析结果不一致：${header}`);
  }
  return parsed;
}

function fail(message: string): never {
  process.stderr.write(
    `${message}\n用法：${NODE_COMMAND} scripts/release-notes${SCRIPT_EXT} <上一个tag|-> <提交sha> [当前版本]\n      ${NODE_COMMAND} scripts/release-notes${SCRIPT_EXT} generate <上一个tag|-> <提交sha> <当前版本> <输出目录>\n`,
  );
  process.exit(2);
}

function stripVersion(tag: string): string {
  return tag.replace(/^v/, '');
}

const MARKDOWN_ENTITIES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
  ['[', '&#91;'],
  [']', '&#93;'],
  ['`', '&#96;'],
  ['*', '&#42;'],
  ['_', '&#95;'],
  ['#', '&#35;'],
  ['|', '&#124;'],
  ['!', '&#33;'],
  ['~', '&#126;'],
  ['\\', '&#92;'],
]);

function markdownText(value: unknown): string {
  const normalized = String(value ?? '').replace(/\r\n?|\n/gu, ' ');
  let escaped = '';
  for (const char of normalized) {
    const code = char.codePointAt(0) ?? 0;
    escaped += code < 0x20 || code === 0x7f ? ' ' : (MARKDOWN_ENTITIES.get(char) ?? char);
  }
  return escaped;
}

function compareUrl(prevTag: string, currentVersion: string): string {
  return `${COMPARE_BASE}/${encodeURIComponent(`v${stripVersion(prevTag)}`)}...${encodeURIComponent(`v${stripVersion(currentVersion)}`)}`;
}

const REDACTED = '[redacted]';
const SECRET_KEY_SOURCE = `(?:${SECRET_PARAM_SOURCE}|api key|private[-_ ]?key|令牌|密钥|密码)`;
const SECRET_VALUE = String.raw`"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,;，；]+`;
const SECRET_ASSIGNMENT = new RegExp(
  String.raw`(?<![a-z0-9])((?:${SECRET_KEY_SOURCE}["']?\s*[:=：]\s*(?:(?:basic|bearer)\s+)?|bearer\s+))(?:${SECRET_VALUE})`,
  'giu',
);
const SECRET_TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{8,}\b/giu,
  /\bgithub_pat_[A-Za-z0-9_]{8,}\b/giu,
  /\bglpat-[A-Za-z0-9_-]{8,}\b/giu,
  /\bnpm_[A-Za-z0-9]{8,}\b/giu,
  /\bhf_[A-Za-z0-9]{8,}\b/giu,
  /\bsk-[A-Za-z0-9_-]{8,}\b/giu,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]{8,}\b/giu,
  /\bwhsec_[A-Za-z0-9]{8,}\b/giu,
  /\b(?:akia|asia)[0-9a-z]{12,}\b/giu,
  /\baiza[0-9a-z_-]{10,}\b/giu,
  /\bxox[a-z]-[a-z0-9-]{8,}\b/giu,
  /\beyj[a-z0-9_-]*\.[a-z0-9_-]+\.[a-z0-9_-]+\b/giu,
];

function redactSecrets(value: string): string {
  let text = value.replace(SECRET_ASSIGNMENT, `$1${REDACTED}`);
  for (const pattern of SECRET_TOKEN_PATTERNS) text = text.replace(pattern, REDACTED);
  return text;
}

export function entryLines(body: unknown): Array<{ text: string; type: string | null }> {
  const entries: Array<{ text: string; type: string | null }> = [];
  for (const line of String(body).split(/\r?\n/u)) {
    const match = ENTRY.exec(line.trim());
    if (match === null) continue;
    const parsed = parseMessage(match[1].trim());
    if (parsed.subject === '') continue;
    entries.push({ text: parsed.subject, type: canonicalOf(parsed.type) });
  }
  return entries;
}

function commitsOf(range: string[], cwd?: string): CommitRecord[] {
  const log = execFileSync('git', ['log', '--first-parent', '--format=%H%x00%P%x00%B%x1e', ...range], {
    cwd,
    encoding: 'utf8',
  });
  return log
    .split('\x1e')
    .map((record) => record.replace(/^\r?\n/u, ''))
    .filter((record) => record.trim() !== '')
    .map((record) => {
      const first = record.indexOf('\0');
      const second = record.indexOf('\0', first + 1);
      if (first < 0 || second < 0) throw new Error('git log 输出格式异常');
      const hash = record.slice(0, first).trim();
      const parents = record
        .slice(first + 1, second)
        .split(/\s+/u)
        .filter(Boolean);
      const raw = record.slice(second + 1).trimEnd();
      return { hash, parents, raw };
    })
    .filter((commit) => commit.raw !== '');
}

export function analyzeRange(prevTag: string, endCommit: string, cwd?: string): Analysis {
  const range = prevTag === '-' ? [endCommit] : [`${prevTag}..${endCommit}`];
  let commits: CommitRecord[];
  try {
    commits = commitsOf(range, cwd);
  } catch (error) {
    throw new Error(`git log 执行失败：${errorMessage(error)}`);
  }
  const buckets = new Map<string, string[]>(BUCKET_ORDER.map((name): [string, string[]] => [name, []]));
  let breaking = false;
  const structured = commits.map(({ hash, parents, raw }) => {
    const parsed = parseMessage(raw);
    const canonicalType = canonicalOf(parsed.type);
    const bucketName = bucketOf(canonicalType) ?? '其他变更';
    const bucket = buckets.get(bucketName);
    if (bucket === undefined) throw new Error(`未知变更分组：${bucketName}`);
    bucket.push(parsed.subject);
    if (parsed.breaking) breaking = true;
    return {
      hash,
      parents,
      ...parsed,
      merge: parsed.merge || parents.length > 1,
      canonicalType,
      bucket: bucketName,
    };
  });
  return { buckets, commitCount: commits.length, breaking, commits: structured };
}

export function hasFeature(buckets: ReadonlyMap<string, readonly string[]>): boolean {
  return (buckets.get('新增功能')?.length ?? 0) > 0;
}

export function hasUserVisible(buckets: ReadonlyMap<string, readonly string[]>, breaking = false): boolean {
  return Boolean(breaking) || ['新增功能', '体验优化', '问题修复'].some((name) => (buckets.get(name)?.length ?? 0) > 0);
}

export function nextVersion(prevTag: string, buckets: ReadonlyMap<string, readonly string[]>, breaking = false): string {
  if (prevTag === '-') return breaking || hasFeature(buckets) ? '0.1.0' : '0.0.1';
  const prev = parseStableTag(prevTag);
  if (prev === null) throw new Error(`无法解析上一个版本号：${prevTag}`);
  const next = breaking
    ? semver.inc(prev.version, prev.major > 0 ? 'major' : 'minor')
    : semver.inc(prev.version, hasFeature(buckets) ? 'minor' : 'patch');
  if (next === null) throw new Error(`无法提升版本号：${prev.version}`);
  return next;
}

export function plannedPackageVersion(latestStableTag: string, range: VersionRange): string {
  if (range.commitCount === 0) {
    const stable = parseStableTag(latestStableTag);
    if (stable === null) throw new Error(`当前没有新提交，且最新稳定标签不合法：${latestStableTag}`);
    return stable.version;
  }
  return nextVersion(latestStableTag, range.buckets, range.breaking);
}

function renderAnalysis(analysis: Analysis, prevTag: string, currentVersion: string | undefined): string {
  const blocks: string[] = [];
  for (const name of BUCKET_ORDER) {
    const items = analysis.commits.filter((commit) => commit.bucket === name);
    if (items.length === 0) continue;
    blocks.push(
      [
        `## ${name}`,
        ...items.map((item) => `- ${item.breaking ? '⚠ BREAKING CHANGE: ' : ''}${markdownText(redactSecrets(item.subject))}`),
      ].join('\n'),
    );
  }
  const parts: string[] = [];
  if (prevTag === '-') {
    parts.push(
      '这是 `@qikairo7/dsh-reach` 的首个发布版本，可通过 npm 安装。运行 `npm install -g @qikairo7/dsh-reach` 全局安装，再运行 `dsh plugin --profile web add @qikairo7/dsh-reach` 将插件添加到 `web` profile。',
    );
  } else {
    parts.push(`本次更新包含 ${analysis.commitCount} 项变更。`);
  }
  if (analysis.breaking) parts.push('> 本次更新包含破坏性变更，相关条目已标记为 ⚠ BREAKING CHANGE。');
  parts.push(...blocks);
  if (prevTag !== '-') {
    if (currentVersion === undefined) throw new Error('非首版需要给出当前版本');
    parts.push(`完整变更：${compareUrl(prevTag, currentVersion)}`);
  }
  return `${parts.join('\n\n')}\n`;
}

function render(prevTag: string, endCommit: string, currentVersion: string | undefined): string {
  let analysis: Analysis;
  try {
    analysis = analyzeRange(prevTag, endCommit);
  } catch (error) {
    fail(errorMessage(error));
  }
  if (analysis.commitCount === 0) fail('范围内没有任何提交');
  return renderAnalysis(analysis, prevTag, currentVersion);
}

function resolveCommit(sha: string, cwd: string): string {
  try {
    const resolved = execFileSync('git', ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    if (!/^[0-9a-f]{40,64}$/iu.test(resolved)) throw new Error('提交哈希格式异常');
    return resolved;
  } catch {
    throw new Error(`无法解析提交：${sha}`);
  }
}

function engineeringMarkdown(payload: ChangelogPayload): string {
  const breakingCount = payload.commits.filter((commit) => commit.breaking).length;
  const lines = [
    '# 工程变更日志',
    '',
    `- 版本：${markdownText(payload.version)}`,
    `- 上一版本：${markdownText(payload.prev)}`,
    `- 提交：${markdownText(payload.sha)}`,
    `- 提交数：${payload.commits.length}`,
    `- 破坏性变更：${breakingCount}`,
    '',
    ...(breakingCount > 0 ? ['> ⚠ 请在升级前检查标有 BREAKING CHANGE 的提交。', ''] : []),
    '## 提交记录',
    '',
  ];
  if (payload.commits.length === 0) {
    lines.push('范围内没有提交。');
    return `${lines.join('\n')}\n`;
  }
  lines.push('| 哈希 | 类型 | 范围 | 破坏性 | 摘要 |', '| --- | --- | --- | --- | --- |');
  for (const commit of payload.commits) {
    const type = commit.type === null || commit.type === '' ? '-' : markdownText(commit.type);
    const scope = commit.scope === null || commit.scope === '' ? '-' : markdownText(commit.scope);
    const breaking = commit.breaking ? '⚠ BREAKING CHANGE' : '-';
    lines.push(`| \`${commit.hash}\` | ${type} | ${scope} | ${breaking} | ${markdownText(commit.summary)} |`);
  }
  return `${lines.join('\n')}\n`;
}

function generateArtifacts(prevTag: string, endCommit: string, currentVersion: string, outputDir: string): void {
  let analysis: Analysis;
  let sha: string;
  try {
    sha = resolveCommit(endCommit, process.cwd());
    analysis = analyzeRange(prevTag, sha, process.cwd());
    const computedVersion = plannedPackageVersion(prevTag, analysis);
    if (currentVersion === '-') currentVersion = computedVersion;
  } catch (error) {
    fail(errorMessage(error));
  }
  const payload = {
    version: currentVersion,
    prev: prevTag,
    sha,
    commits: analysis.commits.map((commit) => ({
      hash: commit.hash,
      type: commit.type === null ? null : redactSecrets(commit.type),
      scope: commit.scope === null ? null : redactSecrets(commit.scope),
      summary: redactSecrets(commit.subject),
      breaking: Boolean(commit.breaking),
    })),
  };
  const files: Array<readonly [string, string]> = [
    ['engineering-changelog.json', `${JSON.stringify(payload, null, 2)}\n`],
    ['engineering-changelog.md', engineeringMarkdown(payload)],
    ['release-notes.md', renderAnalysis(analysis, prevTag, currentVersion)],
  ];
  try {
    mkdirSync(outputDir, { recursive: true });
    for (const [name, content] of files) writeFileSync(join(outputDir, name), content, 'utf8');
  } catch (error) {
    fail(`写入输出目录失败：${errorMessage(error)}`);
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args[0] === 'generate') {
    if (args.length !== 5) fail('generate 参数个数应为 4');
    const [, prevTag, endCommit, currentVersion, outputDir] = args;
    if (!prevTag || !endCommit || !currentVersion || !outputDir) fail('generate 参数不能为空');
    generateArtifacts(prevTag, endCommit, currentVersion, outputDir);
  } else {
    if (args.length < 2 || args.length > 3) fail('参数个数应为 2 或 3');
    const [prevTag, endCommit, currentVersion] = args;
    if (!prevTag || !endCommit) fail('上一个 tag 与提交都不能为空');
    if (prevTag !== '-' && !currentVersion) fail('非首版需要给出当前版本');
    process.stdout.write(render(prevTag, endCommit, currentVersion));
  }
}
