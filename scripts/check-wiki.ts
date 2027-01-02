import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { Marked } from 'marked';
import { getHeadingList, gfmHeadingId, type HeadingData } from 'marked-gfm-heading-id';
import { topology } from './topology.ts';

const repo = 'https://github.com/qikairo7/dsh-reach/';
const legacyWiki = repo + 'wiki';
const errors = new Set<string>();
const tutorial: string[] = [];
type ParsedPage = { links: string[]; headings: HeadingData[] };
const parsedPages = new Map<string, ParsedPage>();

function checkCommands(files: string[]) {
  const scripts: Record<string, unknown> = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
  const builtins = new Set(['install', 'exec', 'add', 'remove', 'update', 'why']);
  for (const file of files) {
    new Marked({
      walkTokens(token) {
        if ((token.type !== 'code' && token.type !== 'codespan') || typeof token.text !== 'string') return;
        for (const line of token.text.split(/\r?\n/u)) {
          const script = /^\s*pnpm\s+(?:--silent\s+)?(run\s+)?([a-z0-9:_-]+)(?:\s|$)/iu.exec(line);
          if (script && (script[1] || !builtins.has(script[2])) && !Object.hasOwn(scripts, script[2]))
            errors.add(file + ' unknown script ' + script[2]);
          const entry = /^\s*node\s+((?:scripts|tests)\/[a-z0-9_./-]+\.ts)(?:\s|$)/iu.exec(line)?.[1];
          if (entry && (entry.includes('..') || !existsSync(entry))) errors.add(file + ' missing CLI ' + entry);
        }
      },
    }).parse(readFileSync(file, 'utf8'));
  }
}

function parse(file: string, checkLayout: boolean): ParsedPage {
  const cached = parsedPages.get(file);
  if (!checkLayout && cached) return cached;
  const links = new Set<string>();
  new Marked(gfmHeadingId(), {
    walkTokens(token) {
      if (file === 'docs/usage.md' && token.type === 'code') tutorial.push(token.text);
      if (token.type === 'link' || token.type === 'image') links.add(token.href);
      if (!checkLayout) return;
      if (
        token.type === 'hr' ||
        token.type === 'table' ||
        (token.type === 'heading' && token.depth < 3) ||
        (token.type === 'html' && /<(?:h[12]|hr|table)\b/iu.test(token.raw))
      )
        errors.add(file + ' contains a divider or bordered heading');
    },
  }).parse(readFileSync(file, 'utf8'));
  const parsed = { links: [...links], headings: getHeadingList() };
  if (!checkLayout) parsedPages.set(file, parsed);
  return parsed;
}

function checkPrTemplate(template: string, headingsOnly: boolean) {
  const { headings } = parse(template, true);
  for (const title of ['问题与预期', '方案与影响', '风险与回退', '审查要求', '验证结果']) {
    if (!headings.some((heading) => heading.level === 3 && heading.raw === title)) errors.add(template + ' missing ' + title);
  }
  if (headingsOnly) return;
  const source = readFileSync(template, 'utf8');
  const requirements = [
    ['普通 Refs #', '普通 Refs # 关联'],
    ['每个独立意图对应一个可独立审查的提交并注明 SHA', '独立意图提交与 SHA'],
    ['问题：', '问题分组'],
    ['方案：', '方案分组'],
    ['验证证据：', '验证证据分组'],
    ['未覆盖范围：', '未覆盖范围分组'],
    ['决策｜备选｜单向门或双向门', '决策格式'],
    ['安全、权限、凭据、出网、费用与持久数据影响：', '安全影响'],
    ['回滚条件与恢复步骤：', '回滚步骤'],
    ['版本与兼容证据', '版本证据'],
    ['风险分类结果和触发路径', '风险分类'],
    ['反向核查阈值、默认值、静默降级、权限边界和验证削弱', '审查者反向核查'],
    ['PR 自述只作待核声明，不得作为批准', 'PR 自述不得作为批准'],
    ['常规审查', '常规审查'],
    ['增强审查', '增强审查'],
    ['敏感变更', '敏感变更'],
    ['ael pin', 'ael pin 复验'],
  ];
  for (const [required, label] of requirements) if (!source.includes(required)) errors.add(template + ' missing ' + label);
  const decisions = source.split(/\r?\n/u).filter((line) => /^\s*[-*]\s+[^｜\r\n]+｜[^｜\r\n]+｜(?:单向门|双向门)/u.test(line));
  if (decisions.length === 0) errors.add(template + ' missing decision row');
  else if (decisions.length > 5) errors.add(template + ' 关键决策超过 5 条');
}

function hostList() {
  const { providers, fixedEndpoints } = topology().egress;
  const hosts = new Set<string>();
  for (const url of [...providers.flatMap((p) => [p.baseURL, p.fetchBaseURL]), ...fixedEndpoints.map((e) => e.origin)]) {
    if (typeof url === 'string') hosts.add(new URL(url).hostname);
  }
  return [...hosts]
    .sort()
    .map((host) => '- `' + host + '`')
    .join('\n');
}

function section(markdown: string, heading: string): string | undefined {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n');
  const index = lines.findIndex((line) => line.trim() === heading);
  if (index < 0) return undefined;
  const depth = heading.match(/^#+/u)?.[0].length ?? 0;
  let end = lines.length;
  for (let lineIndex = index + 1; lineIndex < lines.length; lineIndex++) {
    const marker = /^(#+)\s/u.exec(lines[lineIndex] ?? '');
    if (marker && (marker[1]?.length ?? 0) <= depth) {
      end = lineIndex;
      break;
    }
  }
  return lines
    .slice(index + 1, end)
    .join('\n')
    .trim();
}

function normalize(path: string) {
  return path.replaceAll('\\', '/');
}

function uniqueFiles(paths: string[]) {
  return [...new Set(paths.map(normalize))].filter((path) => existsSync(path)).sort();
}

function localMarkdownFiles() {
  return uniqueFiles([
    ...globSync('*.md'),
    ...globSync('docs/*.md'),
    ...globSync('docs/**/*.md'),
    ...globSync('.github/*.md'),
    ...globSync('.github/**/*.md'),
    ...globSync('scripts/**/AGENTS.md'),
    ...globSync('src/**/AGENTS.md'),
    ...globSync('tests/**/AGENTS.md'),
  ]);
}

function decode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function checkLocalLink(file: string, href: string, currentHeadings: HeadingData[]) {
  if (href.startsWith(legacyWiki)) {
    errors.add(file + ' still links migrated Wiki ' + href);
    return;
  }
  if (href === '' || /^[a-z][a-z0-9+.-]*:/iu.test(href) || href.startsWith('//')) return;
  const root = resolve('.');
  const hashIndex = href.indexOf('#');
  const beforeHash = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const rawAnchor = hashIndex >= 0 ? href.slice(hashIndex + 1) : undefined;
  const targetPart = decode((beforeHash.split('?')[0] ?? '').trim());
  const anchor = rawAnchor === undefined || rawAnchor === '' ? undefined : decode(rawAnchor);
  const targetFile =
    targetPart === '' ? resolve(file) : targetPart.startsWith('/') ? resolve(root, '.' + targetPart) : resolve(dirname(file), targetPart);
  const repoRelative = relative(root, targetFile);
  if (repoRelative.startsWith('..') || isAbsolute(repoRelative)) {
    errors.add(file + ' local link escapes repository ' + href);
    return;
  }
  if (!existsSync(targetFile)) {
    errors.add(file + ' broken local link ' + href);
    return;
  }
  if (!anchor || !targetFile.toLowerCase().endsWith('.md')) return;
  const targetPath = normalize(repoRelative);
  const headings = targetPath === normalize(file) ? currentHeadings : parse(targetPath, false).headings;
  if (!headings.some((heading) => heading.id === anchor)) errors.add(file + ' broken local anchor ' + href);
}

function checkLocalDocumentation() {
  const docs = localMarkdownFiles();
  checkCommands(uniqueFiles(['README.md', 'README.en.md', 'CONTRIBUTING.md', 'tests/agent-eval/README.md', ...globSync('docs/**/*.md')]));
  const guide = readFileSync('docs/clash.md', 'utf8');
  const rules = [...guide.matchAll(/^DOMAIN,([^,\s]+),[^,\r\n]+$/gmu)].map((match) => '- `' + match[1] + '`');
  if (rules.sort().join('\n') !== hostList()) errors.add('docs/clash.md host list changed. Run node scripts/check-wiki.ts --hosts');
  const safety = readFileSync('docs/safety.md', 'utf8');
  if (section(safety, '## 预设出网主机') !== hostList())
    errors.add('docs/safety.md host list changed. Run node scripts/check-wiki.ts --hosts');
  const packageName = JSON.parse(readFileSync('package.json', 'utf8')).name;
  const operations = ['add', 'why', 'update', 'remove'];
  parse('docs/usage.md', false);
  const profile = tutorial[0]?.split(' ')[3] ?? '';
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u.test(profile) ||
    tutorial.length !== operations.length ||
    operations.some(
      (op, i) => tutorial[i] !== ['dsh', 'plugin', '--profile', profile, op, packageName + (op === 'update' ? '@latest' : '')].join(' '),
    )
  ) {
    errors.add('docs/usage.md must show scoped installation, inspection, upgrade and removal of the project package');
  }
  for (const file of docs) {
    const page = parse(file, false);
    for (const href of page.links) checkLocalLink(file, href, page.headings);
  }
  for (const file of uniqueFiles(globSync('.github/ISSUE_TEMPLATE/*.yml'))) {
    if (readFileSync(file, 'utf8').includes(legacyWiki)) errors.add(file + ' still links migrated Wiki');
  }
  console.log('Documentation checked: ' + docs.length + ' files');
}

function report() {
  if (errors.size) {
    for (const error of errors) console.error(JSON.stringify(error));
    process.exitCode = 1;
  }
}

const mode = process.argv[2];
if (mode === '--hosts') console.log(hostList());
else if (mode === '--pr' || mode === '--pr-template') {
  const template = process.argv[3];
  if (!template) errors.add(mode + ' requires a template path');
  else checkPrTemplate(template, mode === '--pr');
  report();
} else if (mode === undefined) {
  checkPrTemplate('.github/PULL_REQUEST_TEMPLATE.md', false);
  checkLocalDocumentation();
  report();
} else {
  errors.add('Unknown option ' + mode);
  report();
}
