#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { en as clientEn, zh as clientZh } from '../src/client/locale.ts';
import { fencedLines } from './helpers/fences.mjs';
import { runChecks, OFFLINE_FETCH_STUB, createInvariantRegistry } from './gates-lib.mjs';

globalThis.fetch = OFFLINE_FETCH_STUB;

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXTERNAL = /^(?:https?|mailto):/iu;
const NPM_FORCED = [/^package\.json$/u, /^readme(?:\.[^/]*)?$/iu, /^licen[cs]e(?:\.[^/]*)?$/iu, /^changelog(?:\.[^/]*)?$/iu];
const MUST_SHIP = ['LICENSE', 'README.md', '.github/THIRD_PARTY_NOTICES.md', 'dist/index.js'];
const SHIPPED_DOCS = new Set(['.github/THIRD_PARTY_NOTICES.md']);
const ROOT_MARKDOWN = new Set(['AGENTS.md', 'CONTRIBUTING.md', 'README.md']);
const PUBLIC_AGENT_SKILLS = ['.agents/skills/dsh-reach-development/SKILL.md', '.agents/skills/dsh-reach-acceptance/SKILL.md'];
const PUBLIC_AGENT_SKILL_SET = new Set(PUBLIC_AGENT_SKILLS);
const REQUIRED_DOCS = [
  'README.md',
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
const TARGET_REPOSITORY = 'dsh-reach-next';
const OLD_REPOSITORY = 'dsh-reach';
const OWNER_LINK = /github\.com\/([^/\s"'<>)]+)\/(dsh-reach-next|dsh-reach)(?:\.git)?(?=$|[/?#\s)"'<>])/gu;
const OWNER_PLACEHOLDERS = new Set(['YOUR_USERNAME']);
const UNIT_TEST_DIR = /(?:^|\/)(?:tests?|__tests__|spec)\//u;
const UNIT_TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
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

function report(problems, message) {
  if (problems.length > 0) throw new Error(`${message} (${problems.slice(0, 8).join(' | ')})`);
}

function readText(file) {
  try {
    return readFileSync(join(ROOT, file), 'utf8');
  } catch {
    return null;
  }
}

function filesUnder(dir) {
  const path = join(ROOT, dir);
  if (!existsSync(path)) return [];
  return readdirSync(path, { recursive: true })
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
    ...PUBLIC_AGENT_SKILLS,
  ].sort();
}

function packList() {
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
  const payload = JSON.parse(stdout.slice(start));
  if (!Array.isArray(payload.files)) throw new Error('pnpm pack returned no file list');
  return payload.files.map((entry) => entry.path).sort();
}

function targetsIn(line) {
  const targets = [];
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

function collectLinks(source) {
  const links = [];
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

function headingsOf(source) {
  const headings = [];
  const fenced = fencedLines(source);
  for (const [index, line] of source.split(/\r?\n/u).entries()) {
    if (fenced.has(index + 1)) continue;
    const atx = /^\s{0,3}#{1,6}\s+(.+?)\s*$/u.exec(line);
    if (atx !== null) headings.push(atx[1].replace(/\s+#+$/u, ''));
  }
  return headings;
}

function slug(text) {
  return text
    .replace(/<[^>]*>/gu, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/gu, '-');
}

function decodeSafely(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function checkLinks(files, existing) {
  const cache = new Map();
  const existingSet = new Set(existing);
  const textOf = (file) => {
    if (!cache.has(file)) cache.set(file, readText(file));
    return cache.get(file);
  };
  const problems = [];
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
      const slugs = new Set(headingsOf(targetText).map(slug));
      if (!slugs.has(slug(decodeSafely(anchor)))) problems.push(`${file}:${link.line} anchor is missing: ${link.target}`);
    }
  }
  return problems;
}

function leafPaths(value, prefix = '') {
  if (value === null || typeof value !== 'object') return [prefix];
  return Object.entries(value).flatMap(([key, child]) => leafPaths(child, prefix === '' ? key : `${prefix}.${key}`));
}

const existingPaths = existingFiles();
const packedPaths = packList();
const markdown = existingPaths.filter((file) => file.endsWith('.md'));

invariant('PACKAGE', () => {
  assert.ok(packedPaths.length > 0, 'pack list is empty');
  const manifest = JSON.parse(readText('package.json'));
  const patterns = manifest.files ?? [];
  assert.ok(patterns.length > 0, 'package.json must declare a files whitelist');
  report(
    packedPaths.filter(
      (file) => !patterns.some((pattern) => posix.matchesGlob(file, pattern)) && !NPM_FORCED.some((match) => match.test(file)),
    ),
    'every packed file must be covered by the files whitelist or an npm force-include',
  );
  report(
    MUST_SHIP.filter((file) => !packedPaths.includes(file)),
    'the package must carry every licence and legal file it redistributes under',
  );
  report(
    packedPaths.filter((file) => file.endsWith('.md') && !SHIPPED_DOCS.has(file) && !NPM_FORCED.some((match) => match.test(file))),
    'no Markdown file other than the third-party notices may ride along in the package',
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

invariant('LAYOUT', () => {
  report(
    markdown.filter((file) => !file.includes('/') && !ROOT_MARKDOWN.has(file)),
    'root Markdown is limited to README.md, AGENTS.md, and CONTRIBUTING.md',
  );
  const allowed = (file) =>
    ROOT_MARKDOWN.has(file) || /^docs\/.+\.md$/u.test(file) || PUBLIC_AGENT_SKILL_SET.has(file) || /^\.github\/.+\.md$/u.test(file);
  report(
    markdown.filter((file) => !allowed(file)),
    'Markdown lives at the root, under docs/, .agents/skills/, or .github/',
  );
  report(
    markdown.filter((file) => file.endsWith('.en.md') || file.endsWith('.zh.md')),
    'English copies and locale-suffixed documents are not used',
  );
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
    tracked.filter((file) => !PUBLIC_AGENT_SKILL_SET.has(file)),
    'only the two public skills may be tracked under .agents/',
  );
});

invariant('TESTS', () => {
  report(
    existingPaths.filter((file) => !E2E_DIR.test(file) && (UNIT_TEST_DIR.test(file) || UNIT_TEST_FILE.test(file))),
    'behavior tests live in e2e/',
  );
});

invariant('PACK_RECURSION', () => {
  const manifest = JSON.parse(readText('package.json'));
  const prepack = manifest.scripts?.prepack ?? '';
  const build = manifest.scripts?.build ?? '';
  const expectedPublish = ['pnpm build', 'pnpm pack --config.ignore-scripts=true --pack-destination pack'];
  const publishCommands = readText('.github/workflows/publish.yml')
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/\s+/gu, ' '))
    .filter((line) => /^pnpm (?:build|pack)(?: |$)/u.test(line));
  assert.deepEqual(publishCommands, expectedPublish, 'publish must build once before scriptless pack');
  assert.ok(!Object.hasOwn(manifest.scripts ?? {}, 'prepare'), 'publish pack must not skip prepare');
  assert.ok(!Object.hasOwn(manifest.scripts ?? {}, 'postpack'), 'publish pack must not skip postpack');
  assert.match(prepack, /^pnpm build$/u, 'prepack must build artifacts without invoking pack');
  assert.doesNotMatch(build, /\bpnpm\s+pack\b/u, 'build must not invoke pnpm pack');
});

invariant('REQUIRED_DOCS', () => {
  report(
    REQUIRED_DOCS.filter((file) => !existsSync(join(ROOT, file))),
    'every required documentation file must exist',
  );
});

invariant('GENERATED', () => {
  const problems = [];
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
  const manifest = JSON.parse(readText('package.json'));
  const scoped = /^@([^/]+)\//u.exec(manifest.name);
  assert.ok(scoped !== null, 'package.json name must carry a scope');
  const owner = scoped[1];
  const problems = [];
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
  for (const [field, actual, expected] of [
    ['homepage', manifest.homepage, `https://github.com/${owner}/${TARGET_REPOSITORY}#readme`],
    ['bugs.url', manifest.bugs?.url, `https://github.com/${owner}/${TARGET_REPOSITORY}/issues`],
    ['repository.url', manifest.repository?.url, `git+https://github.com/${owner}/${TARGET_REPOSITORY}.git`],
  ]) {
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
  const retiredProblems = [];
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
  const zh = leafPaths(JSON.parse(readText('locale/zh.json'))).sort();
  const en = leafPaths(JSON.parse(readText('locale/en.json'))).sort();
  assert.ok(zh.length > 0, 'locale/ must carry at least one key');
  const pairs = [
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

function isPlanArchivePath(file) {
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

function gitAddedFiles(baseSha, headSha) {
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
    const detail = String(error.stderr ?? error.message)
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

await runChecks(asEntries());
