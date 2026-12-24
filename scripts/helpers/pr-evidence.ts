import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lexer, walkTokens } from 'marked';
import { PNG } from 'pngjs';
import { needsVisualDiff } from '../pr-artifacts/native-plan.ts';
import { checksSatisfied, requiresUiSmoke, type CheckRequirementOptions } from '../pr-artifacts/native-gates.ts';

export const repository = 'qikairo7/dsh-reach';
export const revision = /^[0-9a-f]{40}$/u;

function visible(markdown: string) {
  const tokens = lexer(markdown.replaceAll('\r', ''));
  walkTokens(tokens, (token) => {
    if (token.type === 'link' || token.type === 'image' || token.type === 'def') {
      assert(!token.href.includes('<!--') && !token.title?.includes('<!--'), '链接不得隐藏注释');
    }
    assert(token.type !== 'html' && !(token.type === 'text' && token.raw.includes('<!--')), '请使用可见 Markdown，移除原始 HTML 和注释');
  });
  return tokens
    .filter((token) => token.type !== 'code')
    .map((token) => token.raw)
    .join('')
    .trim();
}

function meaningful(value: string) {
  const plain = value.replace(/[\p{P}\p{S}\p{Z}\p{Cf}\s]/gu, '');
  return (
    plain.length >= 3 &&
    !/^(?:待填|填写|待确|待验|TODO|TBD|NA$|替换为|说明用户能观察|未验|(?:已)?(?:通过|完成|验证通过|全部通过|测试通过)$)/iu.test(plain)
  );
}

function section(text: string, title: string) {
  const parts = text.split(/^#{2,3} +(.+?) *$/gmu);
  const indexes = parts.flatMap((part, index) => (index % 2 === 1 && part === title ? [index] : []));
  assert.equal(indexes.length, 1, '缺少或重复章节 ' + title);
  const body = parts[indexes[0] + 1].trim();
  assert(meaningful(body), '未填写 ' + title);
  return body;
}

export function issueNumber(body: string, messages = '') {
  const text = visible(body);
  const first = /^Closes #([1-9]\d*)[ \t]*$/mu.exec(text);
  assert(first && Number.isSafeInteger(Number(first[1])), '须单独写一行 Closes #工单号');
  assert.equal(
    (body + '\n' + messages).match(
      /\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\s*:?\s*(?:(?:[\w.-]+\/[\w.-]+)?#|https:\/\/github\.com\/)/giu,
    )?.length,
    1,
    '每份 PR 只能关闭一张本仓工单',
  );
  return Number(first[1]);
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function verifyIssue(issue: unknown, expected: number) {
  assert(
    record(issue) && issue.number === expected && issue.state === 'open' && !('pull_request' in issue) && typeof issue.body === 'string',
    '工单必须存在、未关闭且不是 PR',
  );
  return issue.body;
}

function criteria(body: string, done: boolean) {
  const lines = body.split('\n').filter((line) => line.trim());
  const ids = lines.map((line) => {
    const row = /^- \[([ xX])\] (A[1-9]\d*)[ \t]+(.+)$/u.exec(line);
    assert(row && (!done || row[1] !== ' '), '按 - [x] A1 实际观察 逐行列出验收证据');
    const detail = row[3].trim();
    assert(meaningful(detail) && (!done || !/^未测/u.test(detail)), '缺少具体验收内容 ' + row[2]);
    if (done) {
      const reference = /`[^`\n]+`|https:\/\/\S+|[\w./-]+\.\w+:\d+|\d+|[零一二三四五六七八九十两]+(?:次|项|组|条|张|个|份|行|秒)/u;
      let observation = detail;
      let linked = false;
      walkTokens(lexer(detail), (token) => {
        if (token.type === 'link' || token.type === 'image') {
          if (token.type === 'link' && (token.href.startsWith('https://') || reference.test(token.text))) linked = true;
          observation = observation.replace(token.raw, '');
        }
      });
      assert(
        (linked || reference.test(observation)) && meaningful(observation.replace(reference, '')),
        '验收项需提供可核对的命令、位置或数量和实际观察 ' + row[2],
      );
    }
    return row[2];
  });
  assert(ids.length > 0 && new Set(ids).size === ids.length, '缺少验收标准或标准编号重复');
  return ids.sort();
}

export function mergeRisk(paths: readonly string[]) {
  if (!paths.length) return 'high';
  let risk = 'low';
  for (const path of paths) {
    if (/(?:^|\/)(?:\.?git(?:hub|hooks)?|hooks?|migrations?|schema|secrets?|credentials?)(?:[./_-]|$)/iu.test(path)) return 'high';
    if (/^(?:README(?:\.en)?\.md|docs\/.+\.md|references\/.+\.md)$/u.test(path)) continue;
    if (/^(?:src\/client\/(?:style|locale)\.ts|assets\/(?:acceptance\/[\w-]+|settings-overview)\.png)$/u.test(path)) risk = 'medium';
    else return 'high';
  }
  return risk;
}

export function verifyChecks(checks: unknown, options: CheckRequirementOptions | readonly string[] = {}, expectedHeadSha?: string) {
  const settings: CheckRequirementOptions = Array.isArray(options)
    ? { requireUiSmoke: requiresUiSmoke(options), headSha: expectedHeadSha }
    : (options as CheckRequirementOptions);
  if (settings.headSha !== undefined) assert(revision.test(settings.headSha), '提交编号无效');
  assert(checksSatisfied(checks, settings), '必过检查缺失、未通过或被跳过');
}

export function verifyReview(review: unknown, identity: Record<string, unknown>) {
  assert(
    record(review) && review.decision === 'pass' && typeof review.reviewer === 'string' && review.reviewer.trim(),
    '需要独立复核通过的记录',
  );
  for (const key of ['repository', 'number', 'baseSha', 'headSha', 'runId', 'attempt']) {
    assert(identity[key] !== undefined && review[key] === identity[key], '独立复核记录不匹配 ' + key);
  }
}

export function verifyCodeReview(review: unknown, identity: Record<string, unknown>, paths: readonly string[]) {
  assert(record(review) && review.schema === 'dsh-reach.code-review/v1', '需要独立子代理代码审查记录');
  for (const key of ['repository', 'number', 'baseSha', 'headSha', 'runId', 'attempt']) {
    assert(identity[key] !== undefined && review[key] === identity[key], '代码审查记录不匹配 ' + key);
  }
  assert(
    record(review.reviewer) &&
      review.reviewer.kind === 'subagent' &&
      review.reviewer.independent === true &&
      typeof review.reviewer.id === 'string' &&
      review.reviewer.id.trim(),
    '代码审查必须由独立子代理完成',
  );
  assert(review.decision === 'pass', '代码审查未通过');
  assert(typeof review.reviewedAt === 'string' && Number.isFinite(Date.parse(review.reviewedAt)), '代码审查缺少有效时间');
  assert(Array.isArray(review.files), '代码审查缺少文件清单');
  const reviewed = new Set<string>();
  for (const entry of review.files) {
    const path = record(entry) ? entry.path : undefined;
    assert(
      record(entry) && typeof path === 'string' && path && entry.status === 'reviewed' && !reviewed.has(path),
      '代码审查文件记录无效或重复 ' + String(path),
    );
    reviewed.add(path);
  }
  assert.deepEqual([...reviewed].sort(), [...paths].sort(), '代码审查未覆盖全部改动文件');
  assert(Array.isArray(review.findings), '代码审查缺少意见清单');
  for (const finding of review.findings) {
    assert(
      record(finding) &&
        typeof finding.path === 'string' &&
        finding.path &&
        typeof finding.message === 'string' &&
        finding.message.trim() &&
        finding.status === 'resolved' &&
        typeof finding.resolution === 'string' &&
        finding.resolution.trim(),
      '代码审查仍有未解决意见',
    );
  }
  assert(Array.isArray(review.unreviewed) && review.unreviewed.length === 0, '代码审查仍有未审范围');
  assert(Array.isArray(review.commands), '代码审查缺少命令记录');
  for (const command of ['pnpm check', 'pnpm e2e']) {
    assert(
      review.commands.some((entry: unknown) => record(entry) && entry.command === command && entry.exitCode === 0),
      '代码审查缺少通过记录 ' + command,
    );
  }
  assert(
    Array.isArray(review.limitations) && review.limitations.every((item: unknown) => typeof item === 'string'),
    '代码审查限制记录无效',
  );
}

function desktopShots(body: string, sha: string, paths: readonly string[], read: (path: string) => Buffer) {
  const images = ['变更前', '变更后'].map((label) => {
    const lines = body.split('\n').filter((line) => line.startsWith('![' + label + ']('));
    assert.equal(lines.length, 1, '需要一张桌面截图 ' + label);
    const prefix = '![' + label + '](https://raw.githubusercontent.com/' + repository + '/' + sha + '/';
    assert(lines[0].startsWith(prefix) && lines[0].endsWith(')'), '截图须绑定本仓当前提交');
    const path = lines[0].slice(prefix.length, -1);
    assert(/^assets\/(?:acceptance\/[\w-]+|settings-overview)\.png$/u.test(path), '截图路径不受支持');
    assert(paths.includes(path), '请在本次改动中提供截图');
    const data = read(path);
    assert(
      data.length > 32 && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && data.toString('ascii', 12, 16) === 'IHDR',
      '需要 PNG 截图',
    );
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    assert(width >= 1024 && height >= 600 && width * height <= 16_777_216, '需要桌面视口');
    assert(data.subarray(-12).toString('hex') === '0000000049454e44ae426082', '图片结尾无效');
    return PNG.sync.read(data);
  });
  assert(images[0].width === images[1].width && images[0].height === images[1].height, '对照图须使用相同桌面视口');
  assert(!images[0].data.equals(images[1].data), '变更前后截图内容相同');
}

export function validateEvidence(body: string, spec: string, sha: string, paths: readonly string[], read: (path: string) => Buffer) {
  const text = visible(body);
  assert(revision.test(sha), '提交编号无效');
  assert.deepEqual(text.match(/^验证提交 .*$/gmu), ['验证提交 `' + sha + '`'], '验证记录与当前提交不符');
  section(text, '变更');
  const expected = criteria(section(visible(spec), '验收标准'), false);
  assert.deepEqual(criteria(section(text, '验收证据'), true), expected, '工单与 PR 标准编号不符');
  const commands = section(text, '验证').split('\n');
  for (const command of ['pnpm check', 'pnpm e2e']) {
    const prefix = '- `' + command + '` 退出 ';
    const hits = commands.filter((line) => line.startsWith(prefix));
    assert(hits.length === 1 && /^0(?:$|[ ，。])/u.test(hits[0].slice(prefix.length)), '缺少通过记录 ' + command);
  }
  section(text, '未测范围');
  section(text, '风险与回退');
  if (needsVisualDiff(paths)) desktopShots(text, sha, paths, read);
}

function gitText(command: 'diff' | 'log', args: string[], cwd = process.cwd()) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-reach-evidence-'));
  const output = join(directory, 'evidence');
  try {
    execFileSync('git', [command, '--output=' + output, ...args, '--'], { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    return readFileSync(output, 'utf8');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function changedPaths(base: string, head: string, cwd = process.cwd()) {
  assert(revision.test(base) && revision.test(head), '无效的 PR 提交范围');
  return gitText('diff', ['--name-only', '-z', '--no-renames', base + '...' + head], cwd)
    .split('\0')
    .filter(Boolean);
}

export function checkPull(pull: unknown, readIssue: (number: number) => unknown) {
  assert(record(pull) && typeof pull.body === 'string' && record(pull.base) && record(pull.head), '缺少 PR 信息');
  const { body, base, head } = pull;
  const sha = head.sha;
  assert(typeof sha === 'string' && typeof base.sha === 'string' && base.ref === 'main', '需要 main 和有效的提交范围');
  const paths = changedPaths(base.sha, sha);
  const messages = gitText('log', ['--format=%B', base.sha + '..' + sha]);
  const number = issueNumber(body, (typeof pull.title === 'string' ? pull.title : '') + '\n' + messages);
  const issue = readIssue(number);
  validateEvidence(body, verifyIssue(issue, number), sha, paths, (path) => {
    const object = sha + ':' + path;
    const message = '截图须为可从仓库读取的 Git 文件，当前提交无法读取 ' + path;
    const info = spawnSync('git', ['cat-file', '-s', object], { encoding: 'utf8' });
    assert(info.status === 0, message);
    const size = Number(info.stdout.trim());
    assert(Number.isSafeInteger(size) && size >= 0, message);
    assert(size > 0, '截图文件为空，请重新保存 PNG 截图 ' + path);
    assert(size <= 100 * 1024 * 1024, '截图超过 100 MiB，请用无损压缩保存 PNG 截图 ' + path);
    const blob = spawnSync('git', ['cat-file', 'blob', object], { maxBuffer: size + 1 });
    assert(blob.status === 0 && blob.stdout.length === size, message);
    return blob.stdout;
  });
  const risk = mergeRisk(paths);
  console.log('工单 #' + number + ' 的验收证据已核对，变更风险 ' + risk);
  return risk;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const event: unknown = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? '', 'utf8'));
  assert(record(event) && record(event.repository) && event.repository.full_name === repository, '仅支持本仓 PR 事件');
  const issueFile = process.argv[2];
  assert(issueFile, '缺少工单读取结果');
  checkPull(event.pull_request, () => JSON.parse(readFileSync(issueFile, 'utf8')));
}
