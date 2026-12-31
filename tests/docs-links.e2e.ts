import { existsSync, globSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { Marked } from 'marked';
import { getHeadingList, gfmHeadingId } from 'marked-gfm-heading-id';

const root = resolve(import.meta.dirname, '..');
const DOC_FILES = [
  'README.md',
  'README.en.md',
  'CONTRIBUTING.md',
  '.github/SECURITY.md',
  '.github/THIRD_PARTY_NOTICES.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
  'tests/agent-eval/README.md',
  ...globSync('AGENTS*.md', { cwd: root }),
  ...globSync('docs/**/*.md', { cwd: root }),
];

function extractLinkTargets(markdown: string): string[] {
  const targets: string[] = [];
  const withoutFences = markdown.replace(/```[\s\S]*?```/gu, '');
  for (const match of withoutFences.matchAll(/\]\(\s*([^)\s]+)[^)]*\)/gu)) {
    const inner = (match[1] ?? '').trim();
    const target = inner.startsWith('<') ? inner.slice(1, inner.indexOf('>') > 0 ? inner.indexOf('>') : undefined) : inner.split(/\s+/u)[0];
    if (target) targets.push(target);
  }
  for (const match of withoutFences.matchAll(/\b(?:src|srcset)\s*=\s*["']([^"']+)["']/giu)) {
    for (const candidate of (match[1] ?? '').split(',')) {
      const target = candidate.trim().split(/\s+/u)[0];
      if (target) targets.push(target);
    }
  }
  return targets;
}

function isExternalTarget(target: string): boolean {
  return target.startsWith('//') || /^[a-z][a-z0-9+.-]*:/iu.test(target);
}

function resolveLocalTarget(docFile: string, rawTarget: string): { repoPath: string; absPath: string; inRepo: boolean } {
  if (rawTarget.startsWith('#')) return { repoPath: docFile, absPath: resolve(root, docFile), inRepo: true };
  const clean = rawTarget.split('#')[0]?.split('?')[0] ?? '';
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    decoded = clean;
  }
  const absPath = decoded.startsWith('/') ? resolve(root, `.${decoded}`) : resolve(dirname(resolve(root, docFile)), decoded);
  const repoPath = relative(root, absPath).replaceAll('\\', '/');
  const inRepo = repoPath !== '' && repoPath !== '..' && !repoPath.startsWith('../') && !/^[A-Za-z]:/u.test(repoPath);
  return { repoPath, absPath, inRepo };
}

function localTargets(docFile: string, markdown: string): Array<{ raw: string; repoPath: string; absPath: string; inRepo: boolean }> {
  return extractLinkTargets(markdown)
    .filter((target) => !isExternalTarget(target) && (target.startsWith('#') || (target.split('#')[0]?.split('?')[0] ?? '') !== ''))
    .map((raw) => ({ raw, ...resolveLocalTarget(docFile, raw) }));
}

function headingSlugs(markdown: string): Set<string> {
  const slugs = new Set<string>();
  new Marked(gfmHeadingId(), {
    walkTokens(token) {
      if (token.type !== 'html') return;
      const anchor = /^<a name="([^"]+)">$/iu.exec(token.raw);
      if (anchor) slugs.add(anchor[1]);
    },
  }).parse(markdown);
  for (const heading of getHeadingList()) slugs.add(heading.id);
  return slugs;
}

function anchorProblem(
  docFile: string,
  item: { raw: string; repoPath: string; absPath: string },
  cache: Map<string, Set<string>>,
): string | undefined {
  const fragment = item.raw.split('#')[1];
  if (!item.repoPath.endsWith('.md') || fragment === undefined || fragment === '') return undefined;
  let slugs = cache.get(item.absPath);
  if (slugs === undefined) {
    slugs = headingSlugs(readFileSync(item.absPath, 'utf8'));
    cache.set(item.absPath, slugs);
  }
  const decoded = decodeURIComponent(fragment);
  return slugs.has(decoded) ? undefined : `${docFile} -> ${item.raw}：目标文档不存在锚点 #${decoded}`;
}

test.describe('产品文档与相对链接', { platforms: ['node'], tags: ['docs'] }, () => {
  test('Crawl4AI 的上游许可和完整署名同时保留在分发文档中', { tags: ['smoke'] }, () => {
    const credit =
      'This product includes software developed by UncleCode (https://x.com/unclecode) as part of the Crawl4AI project (https://github.com/unclecode/crawl4ai).';
    for (const file of ['README.md', 'README.en.md', '.github/THIRD_PARTY_NOTICES.md']) {
      expect(readFileSync(resolve(root, file), 'utf8')).toContain(credit);
    }
    const notices = readFileSync(resolve(root, '.github/THIRD_PARTY_NOTICES.md'), 'utf8');
    for (const text of ['content_filter_strategy_lxml.py', 'END OF TERMS AND CONDITIONS', 'Attribution Requirement'])
      expect(notices).toContain(text);
  });

  test('根目录 robots.txt 已移除且 README 不再引用它', { tags: ['smoke'] }, () => {
    expect(existsSync(resolve(root, 'robots.txt')), '根目录不应再保留 robots.txt').toBe(false);
    for (const file of ['README.md', 'README.en.md']) {
      const markdown = readFileSync(resolve(root, file), 'utf8');
      expect(markdown, `${file} 不应再链接或引用已删除的 robots.txt`).not.toMatch(/(?:\.{1,2}\/|\/)robots\.txt\b/u);
    }
  });

  test('发布包的运行时与宿主依赖声明和清单一致', { tags: ['smoke'] }, () => {
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    const notices = readFileSync(resolve(root, '.github/THIRD_PARTY_NOTICES.md'), 'utf8');
    for (const [heading, dependencies] of [
      ['Runtime npm dependencies', manifest.dependencies],
      ['Peer dependencies', manifest.peerDependencies],
    ] as const) {
      const section = notices.split(/^## /mu).find((part) => part.startsWith(heading + '\n') || part.startsWith(heading + '\r\n'));
      const packages = Array.from((section ?? '').matchAll(/^(?:\||-)\s*\[?`([^`]+)`/gmu), (match) => match[1]);
      expect(packages.sort(), heading).toEqual(Object.keys(dependencies).sort());
    }
  });

  test('文档引用的本地相对链接、锚点与图片在仓库内真实有效', { tags: ['smoke'] }, () => {
    const problems: string[] = [];
    let checked = 0;
    for (const docFile of DOC_FILES) {
      const markdown = readFileSync(resolve(root, docFile), 'utf8');
      const targets = localTargets(docFile, markdown);
      const slugsCache = new Map<string, Set<string>>();
      for (const item of targets) {
        checked += 1;
        if (!item.inRepo) {
          problems.push(`${docFile} -> ${item.raw}（解析为 ${item.repoPath || '仓库根外'}）：目标越出仓库根目录`);
        } else if (!existsSync(item.absPath)) {
          problems.push(`${docFile} -> ${item.raw}（缺失路径：${item.repoPath}）：目标文件不存在`);
        } else {
          const problem = anchorProblem(docFile, item, slugsCache);
          if (problem !== undefined) problems.push(problem);
        }
      }
    }
    expect(checked, '文档中应至少有一个本地相对链接').toBeGreaterThan(0);
    expect(problems, problems.length > 0 ? problems.join('\n') : `已检查 ${checked} 个本地链接目标`).toEqual([]);
    const zh = readFileSync(resolve(root, 'README.md'), 'utf8');
    const en = readFileSync(resolve(root, 'README.en.md'), 'utf8');
    const zhLinks = localTargets('README.md', zh);
    const enLinks = localTargets('README.en.md', en);
    expect(
      zhLinks.some((item) => item.repoPath === 'README.en.md'),
      'README.md 缺少指向 README.en.md 的链接',
    ).toBe(true);
    expect(
      enLinks.some((item) => item.repoPath === 'README.md'),
      'README.en.md 缺少指向 README.md 的链接',
    ).toBe(true);

    for (const [docFile, markdown] of [
      ['README.md', zh],
      ['README.en.md', en],
    ] as const) {
      const imageTargets = extractLinkTargets(markdown).filter(
        (target) => !isExternalTarget(target) && (target.startsWith('./assets/') || target.startsWith('assets/')),
      );
      expect(imageTargets.length, `${docFile} 应引用 assets 下的图片`).toBeGreaterThan(0);
      for (const target of imageTargets) {
        const resolved = resolveLocalTarget(docFile, target);
        expect(resolved.inRepo && existsSync(resolved.absPath), `${docFile} 引用的图片不存在：${target}（${resolved.repoPath}）`).toBe(
          true,
        );
        const size = existsSync(resolved.absPath) ? statSync(resolved.absPath).size : 0;
        expect(size, `${docFile} 引用的图片为 0 字节：${resolved.repoPath}`).toBeGreaterThan(0);
      }
    }
  });

  test('双语 README 和贡献指南能直接打开对应的配置参考', { tags: ['smoke'] }, () => {
    for (const [file, reference] of [
      ['README.md', 'docs/configuration.md'],
      ['README.en.md', 'docs/configuration.en.md'],
      ['CONTRIBUTING.md', 'docs/configuration.md'],
      ['docs/configuration.md', 'docs/configuration.en.md'],
      ['docs/configuration.en.md', 'docs/configuration.md'],
    ]) {
      const targets = localTargets(file, readFileSync(resolve(root, file), 'utf8'));
      expect(
        targets.map((item) => item.repoPath),
        file,
      ).toContain(reference);
    }
  });
});
