import { existsSync, globSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Marked } from 'marked';
import { getHeadingList, gfmHeadingId } from 'marked-gfm-heading-id';
import { topology } from './topology.ts';
import { classificationArgs } from './green-zone.ts';

const repo = 'https://github.com/qikairo7/dsh-reach/';
const wiki = repo + 'wiki/';
const source = repo + 'blob/main/';
const errors = new Set<string>();
const tutorial: string[] = [];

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
          if (entry === 'scripts/green-zone.ts' && line.includes('--explain')) {
            const args = line.trim().split(/\s+/u).slice(2);
            try {
              classificationArgs(args.map((arg) => (arg === '<base-sha>' ? 'a'.repeat(40) : arg === '<head-sha>' ? 'b'.repeat(40) : arg)));
            } catch {
              errors.add(file + ' missing base/head SHA in ' + entry);
            }
          }
        }
      },
    }).parse(readFileSync(file, 'utf8'));
  }
}

function parse(file: string, path: string, checkLayout: boolean) {
  const links = new Set<string>();
  new Marked(gfmHeadingId(), {
    walkTokens(token) {
      if (file === 'Usage.md' && token.type === 'code') tutorial.push(token.text);
      if (token.type === 'link') links.add(token.href);
      if (!checkLayout) return;
      if (
        token.type === 'hr' ||
        token.type === 'table' ||
        (token.type === 'heading' && token.depth < 3) ||
        (token.type === 'html' && /<(?:h[12]|hr|table)\b/iu.test(token.raw))
      )
        errors.add(file + ' contains a divider or bordered heading');
    },
  }).parse(readFileSync(path, 'utf8'));
  return { links, headings: getHeadingList() };
}

const template = process.argv[2] === '--pr' ? process.argv[3] : '.github/PULL_REQUEST_TEMPLATE.md';
const { headings } = parse(template, template, true);
for (const title of ['问题与预期', '方案与影响', '风险与回退', '审查要求', '验证结果']) {
  if (!headings.some((h) => h.level === 3 && h.raw === title)) errors.add(template + ' missing ' + title);
}

const dir = process.argv[2] === '--pr' ? undefined : process.argv[2];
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
if (!dir && process.argv[2] !== '--pr') {
  checkCommands(['CONTRIBUTING.md', 'docs/engineering.md', 'docs/native-web.md', 'docs/compatibility.md', 'tests/agent-eval/README.md']);
  const guide = readFileSync('docs/clash.md', 'utf8');
  const rules = [...guide.matchAll(/^DOMAIN,([^,\s]+),[^,\r\n]+$/gmu)].map((match) => '- `' + match[1] + '`');
  if (rules.sort().join('\n') !== hostList()) errors.add('docs/clash.md host list changed. Run node scripts/check-wiki.ts --hosts');
}
if (dir === '--hosts') console.log(hostList());
else if (dir) {
  const pages = new Map<string, ReturnType<typeof parse>>();
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    if (f.isFile() && f.name.endsWith('.md')) pages.set(f.name.slice(0, -3), parse(f.name, join(dir, f.name), true));
  }
  const packageName = JSON.parse(readFileSync('package.json', 'utf8')).name;
  const operations = ['add', 'why', 'update', 'remove'];
  const profile = tutorial[0]?.split(' ')[3] ?? '';
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u.test(profile) ||
    tutorial.length !== operations.length ||
    operations.some(
      (op, i) => tutorial[i] !== ['dsh', 'plugin', '--profile', profile, op, packageName + (op === 'update' ? '@latest' : '')].join(' '),
    )
  ) {
    errors.add('Usage.md must show scoped installation, inspection, upgrade and removal of the project package');
  }
  if (!pages.has('Home')) errors.add('Missing Home.md');
  const inventory = pages.has('Safety')
    ? readFileSync(join(dir, 'Safety.md'), 'utf8').replaceAll('\r\n', '\n').split('### 预设出网主机\n')[1]?.split('\n### ')[0].trim()
    : undefined;
  if (inventory !== hostList()) errors.add('Safety.md host list changed. Run node scripts/check-wiki.ts --hosts');
  for (const lang of ['', '.en']) {
    const ref = source + 'docs/configuration' + lang + '.md';
    if (!pages.get('Configuration')?.links.has(ref)) errors.add('Configuration.md missing ' + ref);
  }
  function check(file: string, href: string) {
    const [target, anchor] = decodeURIComponent(href).split('#');
    if (target.startsWith(source) || target.startsWith(repo + 'tree/main/')) {
      const path = target.slice(source.length);
      if (!path || /^(?:[a-z]:|[/\\])|\.\.|\\/iu.test(path) || !existsSync(path)) errors.add(file + ' broken source link ' + href);
      else if (anchor && path.endsWith('.md') && !parse(path, path, false).headings.some((h) => h.id === anchor))
        errors.add(file + ' broken source anchor ' + href);
      return;
    }
    if (/^[a-z]+:/iu.test(target) && !target.startsWith(wiki)) return;
    const page = pages.get(target.replace(wiki, '') || file.slice(0, -3));
    if (!page || (anchor && !page.headings.some((h) => h.id === anchor))) errors.add(file + ' broken wiki link ' + href);
  }
  for (const [name, page] of pages) for (const href of page.links) check(name + '.md', href);
  for (const file of ['README.md', 'README.en.md', 'CONTRIBUTING.md', '.github/SECURITY.md', ...globSync('AGENTS*.md')]) {
    for (const href of parse(file, file, false).links) if (href.startsWith(wiki)) check(file, href);
  }
  console.log('Wiki pages checked: ' + pages.size);
}
if (errors.size) {
  for (const error of errors) console.error(JSON.stringify(error));
  process.exitCode = 1;
}
