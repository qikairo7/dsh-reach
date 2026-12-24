#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodeHTMLStrict } from 'entities';
import GithubSlugger from 'github-slugger';
import { marked } from 'marked';

import { en as clientEn, zh as clientZh } from '../src/client/locale.ts';
import { renderFacts } from './gen-doc-tables.ts';
import { fencedLines } from './helpers/fences.ts';
import { runChecks, OFFLINE_FETCH_STUB, createInvariantRegistry, PUBLIC_AGENT_SKILLS, isPublicAgentFile } from './gates-lib.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXTERNAL = /^(?:https?|mailto):/iu;
const NPM_FORCED = [/^package\.json$/u, /^readme(?:\.[^/]*)?$/iu, /^licen[cs]e(?:\.[^/]*)?$/iu, /^changelog(?:\.[^/]*)?$/iu];
const MUST_SHIP = ['LICENSE', 'README.md', 'README.en.md', '.github/THIRD_PARTY_NOTICES.md', 'dist/index.js'];
const EXPLICIT_DOC_WHITELIST = ['README.md', 'README.en.md', '.github/THIRD_PARTY_NOTICES.md'];
const SHIPPED_DOCS = new Set(EXPLICIT_DOC_WHITELIST);
const ROOT_MARKDOWN = new Set(['AGENTS.md', 'CONTRIBUTING.md', 'README.md', 'README.en.md']);
const README_LANGUAGES = [
  { file: 'README.md', other: 'README.en.md' },
  { file: 'README.en.md', other: 'README.md' },
] as const;
const REQUIRED_DOCS = [
  'README.md',
  'README.en.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
  'LICENSE',
  'docs/GUIDE.md',
  'docs/CONFIGURATION.md',
  'docs/CODE-MAP.md',
  'docs/requirements/SAFETY.md',
  ...PUBLIC_AGENT_SKILLS,
  '.github/CODE_OF_CONDUCT.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
];
const RETIRED_SCREENSHOT = 'assets/settings-quality.png';
const GENERATED_REGION = /<!--\s*gen:([\w-]+) start\s*-->([\s\S]*?)<!--\s*gen:\1 end\s*-->/gu;
const PLACEHOLDER_ARTIFACTS = ['[object Object]', 'undefined', 'NaN', '[object'];
const TARGET_REPOSITORY = 'dsh-reach';
const OLD_REPOSITORY = `${TARGET_REPOSITORY}-next`;
const OWNER_LINK = /github\.com\/([^/\s"'<>)]+)\/(dsh-reach(?:-next)?)(?:\.git)?(?=$|[/?#\s)"'<>])/gu;
const OWNER_PLACEHOLDERS = new Set(['YOUR_USERNAME']);
const UNIT_TEST_DIR = /(?:^|\/)(?:tests?|__tests__|spec)\//u;
const UNIT_TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const PACKED_AGENTS = /^\.agents(?:\/|$)/u;
const E2E_DIR = /(?:^|\/)e2e\//u;
const PLAN_ARCHIVE_SEGMENT =
  /^(?:plans?|archives?|计划|归档)(?:[-_.]\d{4}(?:[-_.]\d{1,2}(?:[-_.]\d{1,2})?)?|[-_.]\d{6,8}|[-_.]\d{4}q[1-4]|\d{4}(?:\d{2}(?:\d{2})?)?)?$/iu;
const PLAN_ARCHIVE_EXEMPT = new Set([
  'adr',
  'adrs',
  'decisions',
  'fixtures',
  'fixture',
  '__fixtures__',
  'test-fixtures',
  'testdata',
  'assets',
  'dist',
]);
const { invariant, asEntries } = createInvariantRegistry();

function report(problems: readonly string[], message: string): void {
  if (problems.length > 0) throw new Error(`${message} (${problems.slice(0, 8).join(' | ')})`);
}

function frontMatter(source: string): { fields: Map<string, string>; problems: string[] } | null {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(source);
  if (match === null) return null;
  const fields = new Map<string, string>();
  const seen = new Set<string>();
  const problems: string[] = [];
  const lines = match[1].split(/\r?\n/u);
  for (const line of lines) {
    if (line.trim() === '' || /^\s*#/u.test(line)) continue;
    if (/^\s/u.test(line)) {
      problems.push(`multiline values are not supported: ${line.trim()}`);
      continue;
    }
    const entry = /^([A-Za-z0-9_-]+):[ \t]*(.*?)\s*$/u.exec(line);
    if (entry === null) continue;
    const [, key, raw] = entry;
    if (key !== 'name' && key !== 'description') continue;
    if (seen.has(key)) {
      problems.push(`${key} is duplicated`);
      continue;
    }
    seen.add(key);
    let value: string;
    if (raw.startsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'string') {
          problems.push(`${key} must be a single-line JSON string`);
          continue;
        }
        value = parsed;
      } catch {
        problems.push(`${key} must be a single-line JSON string`);
        continue;
      }
    } else {
      if (/^['>|[{]/u.test(raw)) {
        problems.push(`${key} must be a plain scalar or JSON string`);
        continue;
      }
      value = raw.replace(/(?:^|\s+)#.*$/u, '').trim();
    }
    value = value.trim();
    if (value === '' || /^(?:null|~)$/iu.test(value) || value.startsWith('#')) {
      problems.push(`${key} must not be empty, null, or a comment`);
      continue;
    }
    fields.set(key, value);
  }
  return { fields, problems };
}

function skillProblems(entries: ReadonlyArray<{ file: string; text: string | null }>): string[] {
  const problems: string[] = [];
  const names = new Map<string, string>();
  for (const { file, text } of entries) {
    if (typeof text !== 'string') {
      problems.push(`${file}: required skill entry is missing`);
      continue;
    }
    const parsed = frontMatter(text);
    if (parsed === null) {
      problems.push(`${file}: missing YAML frontmatter`);
      continue;
    }
    problems.push(...parsed.problems.map((problem) => `${file}: ${problem}`));
    const directory = posix.basename(posix.dirname(file));
    const name = parsed.fields.get('name') ?? '';
    const description = parsed.fields.get('description') ?? '';
    if (name === '') problems.push(`${file}: name is required`);
    else if (name !== directory) problems.push(`${file}: name ${name} must match directory ${directory}`);
    if (description === '') problems.push(`${file}: description is required`);
    if (name !== '') {
      if (names.has(name)) problems.push(`${file}: duplicate skill name ${name} (also in ${names.get(name)})`);
      else names.set(name, file);
    }
  }
  return problems;
}

function readText(file: string): string | null {
  try {
    return readFileSync(join(ROOT, file), 'utf8');
  } catch {
    return null;
  }
}

function readRequiredText(file: string): string {
  const text = readText(file);
  if (text === null) throw new Error(`missing required file: ${file}`);
  return text;
}

function filesUnder(dir: string): string[] {
  const path = join(ROOT, dir);
  if (!existsSync(path)) return [];
  return readdirSync(path, { recursive: true, encoding: 'utf8' })
    .map((entry) => entry.replaceAll('\\', '/'))
    .map((entry) => `${dir}/${entry}`)
    .filter((entry) => existsSync(join(ROOT, entry)));
}

function existingFiles() {
  const rootFiles = readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  return [
    ...rootFiles,
    ...['src', 'scripts', 'e2e', 'config', 'docs', '.github', 'assets', 'locale'].flatMap(filesUnder),
    ...filesUnder('proofs/zero'),
    ...['proofs/CloudIsolation.lean', '.ael/cloud-fetch.k', '.opencodereview/rule.json'].filter((file) =>
      statSync(join(ROOT, file), { throwIfNoEntry: false })?.isFile(),
    ),
    ...filesUnder('.agents').filter((file) => isPublicAgentFile(file)),
  ].sort();
}

function packList(): string[] {
  const command = process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'pnpm';
  const args =
    process.platform === 'win32'
      ? ['/d', '/s', '/c', 'pnpm pack --dry-run --json --config.ignore-scripts=true']
      : ['pack', '--dry-run', '--json', '--config.ignore-scripts=true'];
  const stdout = execFileSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const marker = '\n{\n  "name"';
  const markerAt = stdout.lastIndexOf(marker);
  const start = markerAt < 0 ? stdout.indexOf('{\n  "name"') : markerAt + 1;
  if (start < 0) throw new Error('pnpm pack returned no JSON');
  const payload: unknown = JSON.parse(stdout.slice(start));
  if (payload === null || typeof payload !== 'object' || !('files' in payload) || !Array.isArray(payload.files)) {
    throw new Error('pnpm pack returned no file list');
  }
  const files: unknown[] = payload.files;
  return files
    .map((entry) => {
      if (entry === null || typeof entry !== 'object' || !('path' in entry) || typeof entry.path !== 'string') {
        throw new Error('pnpm pack returned a file without a path');
      }
      return entry.path;
    })
    .sort();
}

function targetsIn(line: string): string[] {
  const targets: string[] = [];
  const text = line.replace(/(`+)[^`]*?\1/gu, '');
  for (let index = 0; index < text.length - 1; index += 1) {
    if (text[index] !== ']' || text[index + 1] !== '(') continue;
    if (index > 0 && text[index - 1] === '\\') continue;
    let cursor = index + 2;
    while (cursor < text.length && /\s/u.test(text[cursor])) cursor += 1;
    let target = '';
    if (text[cursor] === '<') {
      const close = text.indexOf('>', cursor + 1);
      if (close < 0) continue;
      target = text.slice(cursor + 1, close);
    } else {
      let depth = 0;
      let end = cursor;
      for (; end < text.length; end += 1) {
        const char = text[end];
        if (char === '\\') {
          end += 1;
          continue;
        }
        if (char === '(') depth += 1;
        else if (char === ')') {
          if (depth === 0) break;
          depth -= 1;
        } else if (depth === 0 && /\s/u.test(char)) break;
      }
      target = text.slice(cursor, end);
    }
    if (target.trim() !== '') targets.push(target.trim());
  }
  return targets;
}

function collectLinks(source: string): Array<{ target: string; line: number }> {
  const links: Array<{ target: string; line: number }> = [];
  const fenced = fencedLines(source);
  source.split(/\r?\n/u).forEach((line, index) => {
    if (fenced.has(index + 1)) return;
    for (const target of targetsIn(line)) links.push({ target, line: index + 1 });
  });
  const masked = source
    .split(/\r?\n/u)
    .map((line, index) => (fenced.has(index + 1) ? ' '.repeat(line.length) : line))
    .join('\n')
    .replace(/(`+)[^`]*?\1/gu, (match) => match.replace(/[^\n]/gu, ' '));
  for (const tag of masked.matchAll(/<(?:img|source)\b[^>]*>/giu)) {
    const line = masked.slice(0, tag.index).split('\n').length;
    for (const attr of tag[0].matchAll(/\b(srcset|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/giu)) {
      const value = attr[2] ?? attr[3] ?? '';
      if (attr[1].toLowerCase() === 'src') {
        const target = value.trim();
        if (target !== '' && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(target)) links.push({ target, line });
        continue;
      }
      const candidates = value.split(',');
      for (let index = 0; index < candidates.length; index += 1) {
        const target = candidates[index].trim().split(/\s+/u)[0] ?? '';
        if (target === '') continue;
        if (/^data:/iu.test(target)) {
          index += 1;
          continue;
        }
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(target)) continue;
        links.push({ target, line });
      }
    }
  }
  return links;
}

function inlineText(tokens: readonly unknown[] | undefined): string {
  let text = '';
  for (const token of tokens ?? []) {
    if (token === null || typeof token !== 'object') continue;
    const type: unknown = Reflect.get(token, 'type');
    if (type === 'html' || type === 'br') continue;
    const nested: unknown = Reflect.get(token, 'tokens');
    if (Array.isArray(nested) && nested.length > 0) {
      text += inlineText(nested);
    } else {
      const raw: unknown = Reflect.get(token, 'text');
      if (typeof raw === 'string') text += type === 'text' ? decodeHTMLStrict(raw) : raw;
    }
  }
  return text;
}

function headingsOf(source: string): string[] {
  const headings: string[] = [];
  const visit = (tokens: readonly unknown[] | undefined): void => {
    for (const token of tokens ?? []) {
      if (token === null || typeof token !== 'object') continue;
      const type: unknown = Reflect.get(token, 'type');
      const nested: unknown = Reflect.get(token, 'tokens');
      if (type === 'heading') {
        headings.push(inlineText(Array.isArray(nested) ? nested : undefined));
        continue;
      }
      if (Array.isArray(nested)) visit(nested);
      const items: unknown = Reflect.get(token, 'items');
      if (Array.isArray(items)) {
        for (const item of items) {
          if (item === null || typeof item !== 'object') continue;
          const itemTokens: unknown = Reflect.get(item, 'tokens');
          if (Array.isArray(itemTokens)) visit(itemTokens);
        }
      }
    }
  };
  visit(marked.lexer(source));
  return headings;
}

function headingSlugs(source: string): Set<string> {
  const slugger = new GithubSlugger();
  return new Set(headingsOf(source).map((heading) => slugger.slug(heading)));
}

function decodeSafely(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function checkLinks(files: readonly string[], existing: readonly string[], read: (file: string) => string | null = readText): string[] {
  const cache = new Map<string, string | null>();
  const existingSet = new Set(existing);
  const textOf = (file: string): string | null => {
    if (!cache.has(file)) cache.set(file, read(file));
    return cache.get(file) ?? null;
  };
  const problems: string[] = [];
  for (const file of files) {
    const source = textOf(file);
    if (typeof source !== 'string') continue;
    const visible = source.replace(/<!--[\s\S]*?-->/gu, (comment) => comment.replace(/[^\n]/gu, ''));
    for (const link of collectLinks(visible)) {
      if (EXTERNAL.test(link.target) || link.target.startsWith('#')) continue;
      const hashAt = link.target.indexOf('#');
      const beforeHash = hashAt < 0 ? link.target : link.target.slice(0, hashAt);
      const anchor = hashAt < 0 ? '' : link.target.slice(hashAt + 1);
      const pathPart = decodeSafely(beforeHash.split('?')[0]);
      if (pathPart === '') continue;
      const targetFile = posix.normalize(posix.join(posix.dirname(file), pathPart.replace(/^\/+/u, '')));
      if (!existingSet.has(targetFile)) {
        problems.push(`${file}:${link.line} link target is missing: ${link.target}`);
        continue;
      }
      if (anchor === '') continue;
      const targetText = textOf(targetFile);
      if (typeof targetText !== 'string') {
        problems.push(`${file}:${link.line} link target is missing: ${link.target}`);
        continue;
      }
      if (!headingSlugs(targetText).has(decodeSafely(anchor))) problems.push(`${file}:${link.line} anchor is missing: ${link.target}`);
    }
  }
  return problems;
}

function visibleMarkdown(source: string): string {
  return source.replace(/<!--[\s\S]*?-->/gu, (comment) => comment.replace(/[^\n]/gu, ''));
}

function backtickTokens(source: string): Array<{ token: string; line: number }> {
  const fenced = fencedLines(source);
  const out: Array<{ token: string; line: number }> = [];
  source.split(/\r?\n/u).forEach((line, index) => {
    if (fenced.has(index + 1)) return;
    for (const match of line.matchAll(/`([^`\s]+)`/gu)) out.push({ token: match[1], line: index + 1 });
  });
  return out;
}

function scriptRefProblems(source: string, exists: (file: string) => boolean): string[] {
  const problems: string[] = [];
  for (const { token, line } of backtickTokens(source)) {
    if (!/^scripts\/[A-Za-z0-9_./-]+\.(?:mjs|ts|js)$/u.test(token)) continue;
    if (exists(token)) continue;
    if (token.endsWith('.js') && exists(token.slice(0, -3) + '.ts')) continue;
    problems.push(`line ${line} references missing script ${token}`);
  }
  return problems;
}

function skillNameProblems(source: string, allowedNames: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  for (const { token, line } of backtickTokens(source)) {
    if (!/^dsh-reach-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(token)) continue;
    if (!allowedNames.has(token)) problems.push(`line ${line} mentions unknown skill name ${token}`);
  }
  return problems;
}

function relativeLinkFiles(source: string, file: string): Set<string> {
  const files = new Set<string>();
  for (const link of collectLinks(visibleMarkdown(source))) {
    if (EXTERNAL.test(link.target) || link.target.startsWith('#')) continue;
    const beforeHash = link.target.split('#')[0].split('?')[0];
    const pathPart = decodeSafely(beforeHash);
    if (pathPart === '') continue;
    files.add(posix.normalize(posix.join(posix.dirname(file), pathPart.replace(/^\/+/u, ''))));
  }
  return files;
}

function readmePairProblems(sources: ReadonlyMap<string, string | null>): string[] {
  const problems: string[] = [];
  for (const { file, other } of README_LANGUAGES) {
    const source = sources.get(file);
    if (source === null || source === undefined) {
      problems.push(`${file}: required README is missing`);
      continue;
    }
    if (!relativeLinkFiles(source, file).has(other)) problems.push(`${file}: required language link is missing: ${other}`);
  }
  return problems;
}

function disallowedPackedMarkdown(files: readonly string[]): string[] {
  return files.filter((file) => file.endsWith('.md') && !SHIPPED_DOCS.has(file));
}

function disallowedLocaleSuffixes(files: readonly string[]): string[] {
  return files.filter((file) => (file.endsWith('.en.md') || file.endsWith('.zh.md')) && file !== 'README.en.md');
}

function missingExplicitDocWhitelist(patterns: readonly string[]): string[] {
  return EXPLICIT_DOC_WHITELIST.filter((file) => !patterns.includes(file));
}

function leafPaths(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object') return [prefix];
  return Object.entries(value).flatMap(([key, child]) => leafPaths(child, prefix === '' ? key : `${prefix}.${key}`));
}

const existingPaths = existingFiles();
const packedPaths = packList();
const markdown = existingPaths.filter((file) => file.endsWith('.md'));

invariant('PACKAGE', () => {
  assert.ok(packedPaths.length > 0, 'pack list is empty');
  const manifest: unknown = JSON.parse(readRequiredText('package.json'));
  const files = manifest !== null && typeof manifest === 'object' && 'files' in manifest ? manifest.files : undefined;
  assert.ok(Array.isArray(files), 'package.json must declare a files whitelist');
  const patterns = files.map((pattern: unknown) => {
    assert.ok(typeof pattern === 'string', 'package.json must declare a files whitelist');
    return pattern;
  });
  assert.ok(patterns.length > 0, 'package.json must declare a files whitelist');
  report(
    missingExplicitDocWhitelist(patterns),
    'the files whitelist must name both README languages and the third-party notices explicitly',
  );
  report(
    packedPaths.filter(
      (file) => !patterns.some((pattern) => posix.matchesGlob(file, pattern)) && !NPM_FORCED.some((match) => match.test(file)),
    ),
    'every packed file must be covered by the files whitelist or an npm force-include',
  );
  report(
    MUST_SHIP.filter((file) => !packedPaths.includes(file)),
    'the package must carry every licence, README language, and legal file it redistributes under',
  );
  report(
    disallowedPackedMarkdown(packedPaths),
    'the package may carry only README.md, README.en.md, and the third-party notices as Markdown',
  );
  report(
    packedPaths.filter((file) => PACKED_AGENTS.test(file)),
    'the package must not carry .agents/ files',
  );
  report(
    packedPaths.filter((file) => /^dist\/.*\.test\.js$/u.test(file)),
    'no test file may ride along in dist/',
  );
});

invariant('LINKS', () => {
  assert.ok(markdown.length > 0, 'no Markdown files to scan');
  report(checkLinks(markdown, existingPaths), 'every relative link must point at an existing file with a real anchor');
});

invariant('DOC_SCRIPT_REFS', () => {
  assert.ok(markdown.length > 0, 'no Markdown files to scan');
  const problems: string[] = [];
  for (const file of markdown) {
    const text = readText(file);
    if (text === null) continue;
    for (const problem of scriptRefProblems(text, (candidate) => existsSync(join(ROOT, candidate)))) {
      problems.push(`${file}: ${problem}`);
    }
  }
  report(problems, 'backtick scripts/ references in Markdown must point to existing scripts');
});

invariant('SKILL_NAME_REFS', () => {
  const allowed = new Set(PUBLIC_AGENT_SKILLS.map((file) => posix.basename(posix.dirname(file))));
  const problems: string[] = [];
  for (const file of markdown) {
    const text = readText(file);
    if (text === null) continue;
    for (const problem of skillNameProblems(text, allowed)) problems.push(`${file}: ${problem}`);
  }
  report(problems, 'backtick dsh-reach-* skill mentions in Markdown must match an approved skill');
});

invariant('README_PAIR', () => {
  report(
    readmePairProblems(new Map(README_LANGUAGES.map(({ file }) => [file, readText(file)]))),
    'Chinese and English READMEs must link to each other in both directions',
  );
});

invariant('LAYOUT', () => {
  report(
    markdown.filter((file) => !file.includes('/') && !ROOT_MARKDOWN.has(file)),
    'root Markdown is limited to README.md, README.en.md, AGENTS.md, and CONTRIBUTING.md',
  );
  const allowed = (file: string): boolean =>
    ROOT_MARKDOWN.has(file) ||
    file === 'proofs/zero/README.md' ||
    /^docs\/.+\.md$/u.test(file) ||
    isPublicAgentFile(file) ||
    /^\.github\/.+\.md$/u.test(file);
  report(
    markdown.filter((file) => !allowed(file)),
    'Markdown lives at the root, in proofs/zero/README.md, or under docs/, .agents/skills/ or .github/',
  );
  report(disallowedLocaleSuffixes(markdown), 'README.en.md is the only locale-suffixed Markdown document; .zh.md files are not used');
});

invariant('PRIVATE_AGENTS', () => {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', '.agents'], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
  })
    .split('\0')
    .filter(Boolean)
    .map((file) => file.replaceAll('\\', '/'));
  report(
    tracked.filter((file) => !isPublicAgentFile(file)),
    'only approved public skill files may be tracked under .agents/',
  );
});

invariant('TESTS', () => {
  report(
    existingPaths.filter((file) => !E2E_DIR.test(file) && (UNIT_TEST_DIR.test(file) || UNIT_TEST_FILE.test(file))),
    'behavior tests live in e2e/',
  );
});

invariant('PACK_RECURSION', () => {
  const manifest: unknown = JSON.parse(readRequiredText('package.json'));
  const scripts = manifest !== null && typeof manifest === 'object' && 'scripts' in manifest ? manifest.scripts : undefined;
  const scriptRecord = scripts !== null && typeof scripts === 'object' && !Array.isArray(scripts) ? scripts : undefined;
  const prepack =
    scriptRecord !== undefined && 'prepack' in scriptRecord && typeof scriptRecord.prepack === 'string' ? scriptRecord.prepack : '';
  const build = scriptRecord !== undefined && 'build' in scriptRecord && typeof scriptRecord.build === 'string' ? scriptRecord.build : '';
  const expectedPublish = ['pnpm build', 'pnpm pack --config.ignore-scripts=true --pack-destination "$PACK_DIR"'];
  const publishCommands = readRequiredText('.github/workflows/publish.yml')
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/\s+/gu, ' '))
    .filter((line) => /^pnpm (?:build|pack)(?: |$)/u.test(line));
  assert.deepEqual(publishCommands, expectedPublish, 'publish must build once before scriptless pack into "$PACK_DIR"');
  assert.ok(!Object.hasOwn(scriptRecord ?? {}, 'prepare'), 'publish pack must not skip prepare');
  assert.ok(!Object.hasOwn(scriptRecord ?? {}, 'postpack'), 'publish pack must not skip postpack');
  assert.match(prepack, /^pnpm build$/u, 'prepack must build artifacts without invoking pack');
  assert.doesNotMatch(build, /\bpnpm\s+pack\b/u, 'build must not invoke pnpm pack');
});

invariant('REQUIRED_DOCS', () => {
  report(
    REQUIRED_DOCS.filter((file) => !existsSync(join(ROOT, file))),
    'every required documentation file must exist',
  );
});

invariant('SKILLS', () => {
  report(
    skillProblems(PUBLIC_AGENT_SKILLS.map((file) => ({ file, text: readText(file) }))),
    'required skills must exist with matching unique names and non-empty descriptions',
  );
});

invariant('GENERATED', () => {
  const problems: string[] = [];
  let regions = 0;
  for (const file of markdown) {
    const text = readText(file);
    if (text === null) continue;
    for (const match of text.matchAll(GENERATED_REGION)) {
      regions += 1;
      const found = PLACEHOLDER_ARTIFACTS.filter((artifact) => match[2].includes(artifact));
      if (found.length > 0) problems.push(`${file}: generated region "${match[1]}" carries ${found.join(', ')}`);
    }
  }
  assert.ok(regions > 0, 'no generated region found');
  report(problems, 'generated regions must contain real generated content');
});

invariant('OWNER', () => {
  const manifest: unknown = JSON.parse(readRequiredText('package.json'));
  const packageName = manifest !== null && typeof manifest === 'object' && 'name' in manifest ? manifest.name : undefined;
  const scoped = typeof packageName === 'string' ? /^@([^/]+)\//u.exec(packageName) : null;
  assert.ok(scoped !== null, 'package.json name must carry a scope');
  const owner = scoped[1];
  const problems: string[] = [];
  for (const file of markdown) {
    const text = readText(file);
    if (text === null) continue;
    for (const match of text.matchAll(OWNER_LINK)) {
      if (match[1] !== owner && !OWNER_PLACEHOLDERS.has(match[1]))
        problems.push(`${file}: repository link owner ${match[1]} differs from ${owner}`);
      if (match[2] === OLD_REPOSITORY) problems.push(`${file}: old repository GitHub links must use ${TARGET_REPOSITORY}`);
    }
  }
  const templateFiles = existingPaths.filter(
    (file) => file === '.github/PULL_REQUEST_TEMPLATE.md' || /^\.github\/ISSUE_TEMPLATE\/[^/]+\.ya?ml$/u.test(file),
  );
  for (const file of templateFiles) {
    const text = readText(file);
    if (text === null) continue;
    for (const match of text.matchAll(/https?:\/\/github\.com\/([^/\s"'<>)]+)\/([^/\s"'<>?#)]+)/gu)) {
      const repository = match[2].replace(/\.git$/u, '');
      if (match[1] !== owner) problems.push(`${file}: GitHub owner ${match[1]} differs from package owner ${owner}`);
      if (repository === OLD_REPOSITORY) problems.push(`${file}: contains stale repository URL ${match[0]}`);
      else if (repository !== TARGET_REPOSITORY) problems.push(`${file}: GitHub repository ${repository} must be ${TARGET_REPOSITORY}`);
    }
  }
  const homepage = manifest !== null && typeof manifest === 'object' && 'homepage' in manifest ? manifest.homepage : undefined;
  const bugs = manifest !== null && typeof manifest === 'object' && 'bugs' in manifest ? manifest.bugs : undefined;
  const bugsUrl = bugs !== null && typeof bugs === 'object' && 'url' in bugs ? bugs.url : undefined;
  const repository = manifest !== null && typeof manifest === 'object' && 'repository' in manifest ? manifest.repository : undefined;
  const repositoryUrl = repository !== null && typeof repository === 'object' && 'url' in repository ? repository.url : undefined;
  const links: Array<readonly [string, unknown, string]> = [
    ['homepage', homepage, `https://github.com/${owner}/${TARGET_REPOSITORY}#readme`],
    ['bugs.url', bugsUrl, `https://github.com/${owner}/${TARGET_REPOSITORY}/issues`],
    ['repository.url', repositoryUrl, `git+https://github.com/${owner}/${TARGET_REPOSITORY}.git`],
  ];
  for (const [field, actual, expected] of links) {
    if (actual !== expected) problems.push(`package.json ${field} must be ${expected}`);
  }
  report(problems, `repository links must match the package scope and use ${TARGET_REPOSITORY}`);
});

invariant('ASSETS', () => {
  const assets = existingPaths.filter((file) => file.startsWith('assets/'));
  assert.ok(assets.length > 0, 'assets/ must carry at least one file');
  const corpus = existingPaths
    .filter((file) => file.endsWith('.md') || file === 'package.json')
    .map((file) => readText(file) ?? '')
    .join('\n');
  const retiredProblems: string[] = [];
  if (assets.includes(RETIRED_SCREENSHOT)) retiredProblems.push(`${RETIRED_SCREENSHOT} is retired and must not exist`);
  if (corpus.includes(RETIRED_SCREENSHOT))
    retiredProblems.push(`documents must not reference the retired screenshot ${RETIRED_SCREENSHOT}`);
  report(retiredProblems, 'the retired screenshot must stay removed');
  report(
    assets.filter((file) => !corpus.includes(posix.basename(file))),
    'every asset must be referenced by a document or package.json',
  );
});

invariant('LOCALE', () => {
  const zhJson: unknown = JSON.parse(readRequiredText('locale/zh.json'));
  const enJson: unknown = JSON.parse(readRequiredText('locale/en.json'));
  const zh = leafPaths(zhJson).sort();
  const en = leafPaths(enJson).sort();
  assert.ok(zh.length > 0, 'locale/ must carry at least one key');
  const pairs: Array<readonly [readonly string[], readonly string[], string, string]> = [
    [en, zh, 'en only', 'both locale files must carry the same leaf keys'],
    [zh, en, 'zh only', 'both locale files must carry the same leaf keys'],
    [Object.keys(clientEn), Object.keys(clientZh), 'en only', 'the two settings dictionaries must carry the same keys'],
    [Object.keys(clientZh), Object.keys(clientEn), 'zh only', 'the two settings dictionaries must carry the same keys'],
  ];
  for (const [left, right, label, message] of pairs) {
    report(
      left.filter((key) => !right.includes(key)).map((key) => `${label}: ${key}`),
      message,
    );
  }
});

function isPlanArchivePath(file: string): boolean {
  const dirs = file
    .split('/')
    .slice(0, -1)
    .map((part) => part.toLowerCase());
  for (const part of dirs) {
    if (PLAN_ARCHIVE_EXEMPT.has(part)) return false;
    if (PLAN_ARCHIVE_SEGMENT.test(part)) return true;
  }
  return false;
}

function gitAddedFiles(baseSha: string, headSha: string): string[] {
  for (const sha of [baseSha, headSha]) {
    try {
      execFileSync('git', ['-C', ROOT, 'rev-parse', '--verify', '--quiet', `${sha}^{commit}`], {
        encoding: 'utf8',
        windowsHide: true,
      });
    } catch {
      throw new Error(`plan-archive gate: unavailable commit ${sha}`);
    }
  }
  try {
    return execFileSync('git', ['-C', ROOT, 'diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', `${baseSha}...${headSha}`], {
      encoding: 'utf8',
      windowsHide: true,
    })
      .split('\0')
      .filter(Boolean)
      .map((file) => file.replaceAll('\\', '/'));
  } catch (error) {
    const stderr = error !== null && typeof error === 'object' && 'stderr' in error ? error.stderr : undefined;
    const message = error instanceof Error ? error.message : String(error);
    const detail = String(stderr ?? message)
      .trim()
      .split('\n')[0];
    throw new Error(`plan-archive gate: git diff failed for ${baseSha}...${headSha}: ${detail || 'unknown error'}`);
  }
}

invariant('PLAN_ARCHIVE', () => {
  const baseSha = (process.env.PLAN_ARCHIVE_GATE_BASE_SHA ?? '').trim();
  const headSha = (process.env.PLAN_ARCHIVE_GATE_HEAD_SHA ?? '').trim();
  if (baseSha === '' && headSha === '' && process.env.GITHUB_EVENT_NAME !== 'pull_request') {
    console.log('PLAN_ARCHIVE skipped: no pull_request base/head SHAs supplied');
    return;
  }
  assert.match(baseSha, /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu, 'plan-archive gate: missing or invalid base SHA');
  assert.match(headSha, /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu, 'plan-archive gate: missing or invalid head SHA');
  const added = gitAddedFiles(baseSha, headSha);
  const blocked = added.filter(isPlanArchivePath);
  console.log(`PLAN_ARCHIVE added=${added.length} blocked=${blocked.length}`);
  report(blocked, 'new plan/archive directories must not be version controlled');
});

const CASES = [
  [
    'DOC_GUARD_BEHAVIOR',
    () => {
      const skill = '.agents/skills/dsh-reach-fixture/SKILL.md';
      const directory = posix.basename(posix.dirname(skill));
      const reference = `${posix.dirname(skill)}/references/guide.md`;
      const nested = `${posix.dirname(skill)}/references/deep/guide.md`;
      const validSkill = `---\nname: ${directory}\ndescription: "Use when checking docs."\n---\n`;
      const plainSkill = `---\nname: ${directory}\ndescription: Use when checking docs.\n---\n`;
      assert.deepEqual(skillProblems([{ file: skill, text: validSkill }]), []);
      assert.deepEqual(skillProblems([{ file: skill, text: plainSkill }]), []);
      assert.ok(
        skillProblems([{ file: skill, text: '---\nname: wrong\ndescription: ok\n---\n' }]).some((problem) =>
          problem.includes(`name wrong must match directory ${directory}`),
        ),
      );
      assert.match(
        skillProblems([{ file: skill, text: `---\nname: ${directory}\ndescription: ok\ndescription: again\n---\n` }]).join('\n'),
        /description is duplicated/u,
      );
      assert.match(
        skillProblems([{ file: skill, text: `---\nname: ${directory}\nname: ${directory}\ndescription: ok\n---\n` }]).join('\n'),
        /name is duplicated/u,
      );
      for (const description of ['" "', 'null', '"null"', '~', '# comment', '"# comment"', '>']) {
        assert.match(
          skillProblems([{ file: skill, text: `---\nname: ${directory}\ndescription: ${description}\n---\n` }]).join('\n'),
          /description/u,
        );
      }
      assert.match(
        skillProblems([{ file: skill, text: `---\nname: ${directory}\ndescription: >\n  folded\n---\n` }]).join('\n'),
        /multiline values are not supported/u,
      );
      assert.match(
        skillProblems([
          { file: `.agents/skills/fixture-a/${directory}/SKILL.md`, text: validSkill },
          { file: `.agents/skills/fixture-b/${directory}/SKILL.md`, text: validSkill },
        ]).join('\n'),
        /duplicate skill name/u,
      );
      assert.match(skillProblems([{ file: skill, text: null }]).join('\n'), /required skill entry is missing/u);
      if (PUBLIC_AGENT_SKILLS.includes(skill)) {
        assert.equal(isPublicAgentFile(skill), true);
        assert.equal(isPublicAgentFile(reference), true);
      } else {
        assert.equal(isPublicAgentFile(skill), false);
        assert.equal(isPublicAgentFile(reference), false);
      }
      assert.equal(isPublicAgentFile(nested), false);
      assert.equal(isPublicAgentFile('.agents/workbench/private.md'), false);
      assert.deepEqual(
        ['README.md', skill, '.agents/settings.json'].filter((file) => PACKED_AGENTS.test(file)),
        [skill, '.agents/settings.json'],
      );
      const sources = new Map([
        [skill, '[guide](references/guide.md)\n'],
        [reference, '[missing](missing.md)\n'],
      ]);
      const existing = [...sources.keys()];
      const linkProblems = checkLinks([skill, reference], existing, (file) => sources.get(file) ?? null);
      assert.equal(linkProblems.length, 1);
      assert.ok(linkProblems[0].startsWith(`${reference}:1 `));
      for (const [target, missing] of [
        ['proofs/CloudIsolation.lean', 'proofs/missing.lean'],
        ['.ael/cloud-fetch.k', '.ael/missing.k'],
      ]) {
        const links = `[real](../../../../${target})\n[missing](../../../../${missing})`;
        assert.deepEqual(
          checkLinks([reference], existingPaths, () => links),
          [`${reference}:2 link target is missing: ../../../../${missing}`],
        );
      }
      const anchorSources = new Map([
        [
          'guide.md',
          ['# A < B > C', '# A <span>B</span> &amp; C', '# Numeric &#38; Entity', '# Same', '# Same', '# Same', '# A B', '# 中文'].join(
            '\n',
          ),
        ],
        [
          'links.md',
          [
            '[angle](guide.md#a--b--c)',
            '[html-entity](guide.md#a-b--c)',
            '[numeric-entity](guide.md#numeric--entity)',
            '[duplicate](guide.md#same-1)',
            '[duplicate-last](guide.md#same-2)',
            '[bad-angle](guide.md#a-c)',
            '[bad-entity](guide.md#numeric-38-entity)',
            '[bad-duplicate](guide.md#same-3)',
            '[slug](guide.md#a-b)',
            '[encoded-chinese](guide.md#%E4%B8%AD%E6%96%87)',
            '[bad-decoded-space](guide.md#A%20B)',
            '[bad-case](guide.md#Same)',
          ].join('\n'),
        ],
      ]);
      const anchorFiles = [...anchorSources.keys()];
      assert.deepEqual(
        checkLinks(anchorFiles, anchorFiles, (file) => anchorSources.get(file) ?? null),
        [
          'links.md:6 anchor is missing: guide.md#a-c',
          'links.md:7 anchor is missing: guide.md#numeric-38-entity',
          'links.md:8 anchor is missing: guide.md#same-3',
          'links.md:11 anchor is missing: guide.md#A%20B',
          'links.md:12 anchor is missing: guide.md#Same',
        ],
      );
      return 'single-line scalars and JSON strings parse; duplicate keys, empty/null/comment values, multiline YAML, duplicate skill names, missing entries and .agents/ leaks fail; GitHub heading anchors handle literal angle brackets, inline HTML, entities, duplicates and missing targets';
    },
  ],
  [
    'README_LOCALES_BEHAVIOR',
    () => {
      const source = 'before\n<!-- gen:facts start -->\nstale\n<!-- gen:facts end -->\nafter\n';
      const zh = renderFacts(source, 'zh');
      const en = renderFacts(source, 'en');
      assert.match(zh, /需要 DSH/u);
      assert.doesNotMatch(zh, /Requires DSH/u);
      assert.match(en, /Requires DSH/u);
      assert.doesNotMatch(en, /需要 DSH/u);
      assert.throws(() => renderFacts('no markers', 'zh'), /missing region markers/u);

      const linked = new Map([
        ['README.md', '[English](README.en.md)\n'],
        ['README.en.md', '[简体中文](./README.md#安装)\n'],
      ]);
      assert.deepEqual(readmePairProblems(linked), []);
      assert.deepEqual(
        readmePairProblems(
          new Map([
            ['README.md', '[English](#english)\n'],
            ['README.en.md', '[简体中文](README.md)\n'],
          ]),
        ),
        ['README.md: required language link is missing: README.en.md'],
      );
      assert.deepEqual(
        readmePairProblems(
          new Map([
            ['README.md', '[English](README.en.md)\n'],
            ['README.en.md', '<!-- [简体中文](README.md) -->\n'],
          ]),
        ),
        ['README.en.md: required language link is missing: README.md'],
      );

      assert.deepEqual(missingExplicitDocWhitelist(EXPLICIT_DOC_WHITELIST), []);
      assert.deepEqual(missingExplicitDocWhitelist(['README.md', 'README.*.md', '.github/THIRD_PARTY_NOTICES.md']), ['README.en.md']);
      assert.deepEqual(
        disallowedPackedMarkdown(['README.md', 'README.en.md', '.github/THIRD_PARTY_NOTICES.md', 'README.fr.md', 'docs/GUIDE.md']),
        ['README.fr.md', 'docs/GUIDE.md'],
      );
      assert.deepEqual(disallowedLocaleSuffixes(['README.md', 'README.en.md', 'README.zh.md', 'docs/GUIDE.en.md']), [
        'README.zh.md',
        'docs/GUIDE.en.md',
      ]);
      return 'Chinese and English facts use separate templates; README language links are required in both directions and comments do not count; only explicit README.md, README.en.md and third-party notices survive package and locale-suffix checks';
    },
  ],
  [
    'DOC_REF_BEHAVIOR',
    () => {
      const fakeExists = (file: string) => file === 'scripts/verify.ts' || file === 'scripts/verify-live.ts';
      assert.deepEqual(scriptRefProblems('Run `scripts/verify.ts` or `scripts/verify-live.ts`.', fakeExists), []);
      assert.deepEqual(scriptRefProblems('Run `scripts/verify.js` built output.', fakeExists), []);
      assert.equal(scriptRefProblems('See `scripts/legacy-check.mjs`.', fakeExists).length, 1);
      assert.equal(scriptRefProblems('See `scripts/missing.ts`.', fakeExists).length, 1);
      assert.deepEqual(scriptRefProblems('```\n`scripts/inside-fence.mjs`\n```\n', fakeExists), []);
      const allowed = new Set(['dsh-reach-verify', 'dsh-reach-ui']);
      assert.deepEqual(skillNameProblems('Use `dsh-reach-verify` and `dsh-reach-ui`.', allowed), []);
      assert.equal(skillNameProblems('Use `dsh-reach-missing`.', allowed).length, 1);
      assert.deepEqual(skillNameProblems('Package `dsh-reach` is fine.', allowed), []);
      return 'missing scripts/*.mjs or scripts/*.ts references and unknown dsh-reach-* skill names are rejected; fences, wildcards and real paths pass';
    },
  ],
];

await runChecks([...asEntries(), ...CASES]);
