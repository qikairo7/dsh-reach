#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { checkFenceLanguage } from './helpers/fences.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const run = promisify(execFile);
const EXTERNAL = /^(?:https?|mailto):/iu;
const NPM_FORCED = [/^package\.json$/u, /^readme(?:\.[^/]*)?$/iu, /^licen[cs]e(?:\.[^/]*)?$/iu, /^changelog(?:\.[^/]*)?$/iu];
const MUST_SHIP = ['LICENSE', 'README.md', 'docs/THIRD_PARTY_NOTICES.md', 'dist/index.js'];
const SHIPPED_DOCS = new Set(['docs/THIRD_PARTY_NOTICES.md']);
const SHIPPED_RECORDS = new Set(['.i18n/README.i18n.yaml']);
const TRANSLATED_SUFFIXES = ['.zh.md', '.en.md'];
const RECORD_DIR = '.i18n/';
const README_SUMMARIES = [
  { file: 'README.md', limit: 160 },
  { file: 'docs/README.en.md', limit: 100 },
];
const ROOT_INSTRUCTIONS_MAX_LINES = 80;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const FENCE = /^\s*(`{3,}|~{3,})/u;
const PUBLIC_DOCS = [/^README.*\.md$/u, /^CONTRIBUTING.*\.md$/u, /^AGENTS\.md$/u, /^docs\/.*\.md$/u, /^THIRD_PARTY_NOTICES\.md$/u];
const STATUS_WORD = /TODO|FIXME|WIP|待实现|未实现|计划中|敬请期待|即将支持/u;
const SPEC_TONE = /应该|将会/u;
const BOLD = /(?<!`)\*\*([^*\n]+)\*\*(?!`)/gu;
const BOLD_MIN_BUDGET = 3;
const BOLD_LINES_PER = 40;
const UNIT_TEST_DIR = /(?:^|\/)(?:tests?|__tests__|spec)\//u;
const UNIT_TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const E2E_DIR = /(?:^|\/)e2e\//u;
const GENERATED_REGION = /<!--\s*gen:([\w-]+) start\s*-->([\s\S]*?)<!--\s*gen:\1 end\s*-->/gu;
const PLACEHOLDER_ARTIFACTS = ['[object Object]', 'undefined', 'NaN', '[object'];
const OWNER_LINK = /github\.com\/([^/\s"'<>)]+)\/dsh-reach/gu;
const OWNER_PLACEHOLDERS = new Set(['YOUR_USERNAME']);
const DOC_ALLOWLIST = new Set([
  '.github/PULL_REQUEST_TEMPLATE.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'README.md',
  'docs/CONTRIBUTING.en.md',
  'docs/LESSONS.md',
  'docs/README.en.md',
  'docs/REVIEW.md',
  'docs/SAFETY.en.md',
  'docs/SAFETY.md',
  'docs/SECURITY.en.md',
  'docs/SECURITY.md',
  'docs/THIRD_PARTY_NOTICES.md',
  'docs/TRADEMARKS.en.md',
  'docs/TRADEMARKS.md',
  'docs/configuration.md',
  'docs/configuration.en.md',
]);
const checks = [];

function report(problems, message) {
  if (problems.length > 0) throw new Error(`${message} (${problems.slice(0, 8).join(' | ')})`);
}

function invariant(id, body) {
  checks.push({ id, body });
}

class Skip extends Error {}

function readText(file) {
  try {
    return readFileSync(join(ROOT, file), 'utf8');
  } catch {
    return null;
  }
}

function clientSource() {
  return readdirSync(join(ROOT, 'src/client'))
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => readFileSync(join(ROOT, 'src/client', name), 'utf8'))
    .join('\n');
}

async function tracked() {
  const { stdout } = await run('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
  return stdout.split('\0').filter(Boolean).sort();
}

async function packList() {
  const { stdout } = await run('pnpm', ['pack', '--dry-run'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024, shell: true, windowsHide: true });
  const files = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/\s/u.test(line))
    .filter((line) => !line.startsWith('$') && !line.startsWith('ℹ') && !line.endsWith('.tgz'))
    .filter((line) => /^[A-Za-z0-9_.][\w./@-]*$/u.test(line));
  return files.filter((file) => !/^(?:Tarball|Details|filename|name|version)$/u.test(file));
}

function globToRegExp(glob) {
  let out = '^';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*' && glob[index + 1] === '*') {
      out += glob[index + 2] === '/' ? '(?:.*/)?' : '.*';
      index += glob[index + 2] === '/' ? 2 : 1;
    } else if (char === '*') out += '[^/]*';
    else if (char === '?') out += '[^/]';
    else if ('.+()[]{}^$|\\'.includes(char)) out += `\\${char}`;
    else out += char;
  }
  return new RegExp(`${out}$`, 'u');
}

function englishSide(chinese) {
  return `docs/${posix.basename(chinese).replace(/\.md$/u, '.en.md')}`;
}

function chineseSide(translated, trackedSet) {
  const name = posix.basename(translated).replace(/\.(?:zh|en)\.md$/u, '.md');
  if (trackedSet.has(name)) return name;
  const nested = `docs/${name}`;
  return trackedSet.has(nested) ? nested : null;
}

function countLines(text) {
  const lines = text.split(/\r?\n/u);
  return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

function countWords(text) {
  const cjk = (text.match(CJK) ?? []).length;
  const rest = text
    .replace(CJK, ' ')
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean);
  return cjk + rest.length;
}

function fenceState(line, fence) {
  const marker = FENCE.exec(line);
  if (marker === null) return fence;
  if (fence === null) return { char: marker[1][0], length: marker[1].length };
  return marker[1][0] === fence.char && marker[1].length >= fence.length ? null : fence;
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
  let fence = null;
  source.split(/\r?\n/u).forEach((line, index) => {
    const next = fenceState(line, fence);
    if (fence === null && next !== null) {
      fence = next;
      return;
    }
    if (fence !== null && next === null) {
      fence = null;
      return;
    }
    if (fence !== null) return;
    for (const target of targetsIn(line)) links.push({ target, line: index + 1 });
  });
  return links;
}

function headingsOf(source) {
  const headings = [];
  let fence = null;
  for (const line of source.split(/\r?\n/u)) {
    const next = fenceState(line, fence);
    if (fence === null && next !== null) {
      fence = next;
      continue;
    }
    if (fence !== null && next === null) {
      fence = null;
      continue;
    }
    if (fence !== null) continue;
    const atx = /^\s{0,3}#{1,6}\s+(.+?)\s*$/u.exec(line);
    if (atx !== null) headings.push(atx[1].replace(/\s+#+$/u, ''));
  }
  return headings;
}

function stripTags(text) {
  let current = text;
  for (;;) {
    const stripped = current.replace(/<[^>]*>/gu, '');
    if (stripped === current) break;
    current = stripped;
  }
  return current;
}

function githubSlug(text) {
  return stripTags(text)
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

function stripHtmlComments(source) {
  return source.replace(/<!--[\s\S]*?-->/gu, (comment) => comment.replace(/[^\n]/gu, ''));
}

function checkLinks({ files, trackedFiles }) {
  const cache = new Map();
  const trackedSet = new Set(trackedFiles);
  const textOf = (file) => {
    if (!cache.has(file)) cache.set(file, readText(file));
    return cache.get(file);
  };
  const problems = [];
  for (const file of files) {
    const source = textOf(file);
    if (typeof source !== 'string') continue;
    for (const link of collectLinks(stripHtmlComments(source))) {
      if (EXTERNAL.test(link.target) || link.target.startsWith('#')) continue;
      const hashAt = link.target.indexOf('#');
      const beforeHash = hashAt < 0 ? link.target : link.target.slice(0, hashAt);
      const anchor = hashAt < 0 ? '' : link.target.slice(hashAt + 1);
      const pathPart = decodeSafely(beforeHash.split('?')[0]);
      if (pathPart === '') continue;
      const targetFile = posix.normalize(posix.join(posix.dirname(file), pathPart.replace(/^\/+/u, '')));
      if (!trackedSet.has(targetFile)) {
        problems.push(`${file}:${link.line} link target is not tracked: ${link.target}`);
        continue;
      }
      const targetText = textOf(targetFile);
      if (typeof targetText !== 'string') {
        problems.push(`${file}:${link.line} link target is missing: ${link.target}`);
        continue;
      }
      if (anchor === '') continue;
      const slugs = new Set(headingsOf(targetText).map(githubSlug));
      if (!slugs.has(githubSlug(decodeSafely(anchor)))) problems.push(`${file}:${link.line} anchor is missing: ${link.target}`);
    }
  }
  return problems;
}

function isLanguageSwitch(line, otherFile) {
  const pattern = new RegExp(`\\[[^\\]]*\\]\\(${otherFile.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\)`, 'u');
  if (!pattern.test(line)) return false;
  return (
    line
      .replace(new RegExp(pattern.source, 'gu'), '')
      .replace(/English|中文/gu, '')
      .replace(/[\p{P}\p{S}\s]/gu, '') === ''
  );
}

function readableProse(text) {
  return stripTags(text)
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/https?:\/\/\S+/giu, '');
}

function readmeSummary(source, otherFile) {
  const summary = [];
  let fence = null;
  for (const line of source.split(/\r?\n/u)) {
    const next = fenceState(line, fence);
    if (fence === null && next !== null) {
      fence = next;
      continue;
    }
    if (fence !== null && next === null) {
      fence = null;
      continue;
    }
    if (fence !== null) continue;
    if (/^##(?!#)/u.test(line)) break;
    summary.push(line);
  }
  return readableProse(
    summary
      .filter((line) => !/^#{1,6}\s/u.test(line))
      .filter((line) => !isLanguageSwitch(line, otherFile))
      .join('\n')
      .trim(),
  );
}

invariant('C56', async () => {
  const files = await packList();
  assert.ok(files.length > 20, `pack list looks truncated at ${files.length} entries`);
  const manifest = JSON.parse(readText('package.json'));
  const patterns = manifest.files ?? [];
  assert.ok(patterns.length > 0, 'package.json must declare a files whitelist');
  const matchers = patterns.map(globToRegExp);
  const outside = files.filter((file) => !matchers.some((match) => match.test(file)) && !NPM_FORCED.some((match) => match.test(file)));
  report(outside, 'every packed file must be covered by the files whitelist or an npm force-include');
  const missing = MUST_SHIP.filter((file) => !files.includes(file));
  report(missing, 'the package must carry every licence and legal file it redistributes under');
  const stray = files.filter((file) => file.startsWith('docs/') && !SHIPPED_DOCS.has(file));
  report(stray, 'no docs/ file may ride along in the package');
  const tests = files.filter((file) => /^dist\/.*\.test\.js$/u.test(file));
  report(tests, 'no test file may ride along in dist/; unit tests are not accepted, put behavior tests in e2e/');
});

invariant('C61', () => {
  const manifest = JSON.parse(readText('package.json'));
  assert.ok(
    (manifest.files ?? []).includes('.i18n/README.i18n.yaml'),
    '.i18n/README.i18n.yaml must be named in files, not left to the npm README rule alone',
  );
  assert.ok(readText('.i18n/README.i18n.yaml') !== null, '.i18n/README.i18n.yaml must exist');
});

invariant('C58', async () => {
  const files = (await tracked()).filter((file) => file.endsWith('.md'));
  assert.ok(files.length > 10, `only ${files.length} markdown files to scan; the scan drifted`);
  report(checkLinks({ files, trackedFiles: await tracked() }), 'every relative link must point at a tracked file with a real anchor');
});

invariant('C59', () => {
  const problems = [];
  for (const { file, limit } of README_SUMMARIES) {
    const other = file === 'README.md' ? 'docs/README.en.md' : 'README.md';
    const source = readText(file);
    if (typeof source !== 'string') {
      problems.push(`${file}: README summary is missing`);
      continue;
    }
    const measured = countWords(readmeSummary(source, other));
    if (measured > limit) problems.push(`${file}: README summary too long: ${measured} / ${limit}`);
  }
  report(problems, 'the README summaries must stay inside their limits');
});

invariant('C73', () => {
  const text = readText('AGENTS.md');
  assert.notEqual(text, null, '根 AGENTS.md 必须存在');
  const measured = countLines(text);
  assert.ok(measured <= ROOT_INSTRUCTIONS_MAX_LINES, `根 AGENTS.md 现有 ${measured} 行，超过 ${ROOT_INSTRUCTIONS_MAX_LINES} 行上限`);
});

invariant('C62', async () => {
  const files = await tracked();
  const trackedSet = new Set(files);
  const problems = [];
  const pairs = [];
  const complain = (message) => {
    if (!problems.includes(message)) problems.push(message);
  };
  for (const file of files) {
    const suffix = TRANSLATED_SUFFIXES.find((candidate) => file.endsWith(candidate));
    if (suffix === undefined) continue;
    const source = chineseSide(file, trackedSet);
    if (source === null) {
      complain(`${file} has no Chinese side named ${posix.basename(file).replace(/\.(?:zh|en)\.md$/u, '.md')}`);
      continue;
    }
    const record = `${RECORD_DIR}${source.slice(0, -'.md'.length)}.i18n.yaml`;
    for (const side of [source, record]) {
      if (!trackedSet.has(side)) complain(`${file} must sit next to ${side}`);
      else if (readText(side) === null) complain(`${side} is tracked but missing on disk`);
    }
    pairs.push({ source, translated: file, record });
  }
  for (const file of files) {
    if (!file.startsWith(RECORD_DIR) || !file.endsWith('.i18n.yaml')) continue;
    const source = `${file.slice(RECORD_DIR.length, -'.i18n.yaml'.length)}.md`;
    if (!trackedSet.has(source)) complain(`${file} must sit next to ${source}`);
    else if (readText(source) === null) complain(`${source} is tracked but missing on disk`);
    const translated = englishSide(source);
    if (!trackedSet.has(translated)) complain(`${file} must sit next to ${translated}`);
    else if (readText(translated) === null) complain(`${translated} is tracked but missing on disk`);
  }
  const packed = await packList();
  for (const { record } of pairs) {
    if (SHIPPED_RECORDS.has(record)) continue;
    if (packed.includes(record)) complain(`${record} stays in the repository; a pairing record does not ship`);
  }
  report(problems, 'every tracked bilingual pair must carry its Chinese side, its English side under docs/, and a record under .i18n/');
});

invariant('C63', async () => {
  const docs = (await tracked()).filter((file) => file.endsWith('.md'));
  const result = checkFenceLanguage({ files: docs, readText });
  assert.ok(result.docs > 10, `only ${result.docs} docs scanned; the list drifted`);
  report(
    result.problems.map((problem) => problem.message),
    'an sh fence must not carry PowerShell',
  );
});

invariant('C74', async () => {
  const files = (await tracked()).filter((file) => PUBLIC_DOCS.some((match) => match.test(file)));
  assert.ok(files.length > 10, `only ${files.length} public docs to scan; the scan drifted`);
  const problems = [];
  for (const file of files) {
    const text = readText(file);
    if (text === null) continue;
    for (const [index, line] of text.split(/\r?\n/u).entries()) {
      const status = STATUS_WORD.exec(line);
      if (status !== null) problems.push(`${file}:${index + 1}: 实现状态词 ${status[0]}`);
      const tone = SPEC_TONE.exec(line);
      if (tone !== null) problems.push(`${file}:${index + 1}: spec 口吻 ${tone[0]}`);
    }
  }
  report(problems, 'public docs must state what the code does now, never what it is going to do or should do');
});

invariant('C75', async () => {
  const files = (await tracked()).filter((file) => file.endsWith('.md'));
  assert.ok(files.length > 10, `only ${files.length} markdown files to scan; the scan drifted`);
  report(
    files.filter((file) => !DOC_ALLOWLIST.has(file)),
    '这些 .md 不在白名单里：仓库只写生成的表、指针式的查法、给用户看的说明；架构、术语、笔记、交接、事后回顾不写。公开文档加进 scripts/check-doc-guards.mjs 的 DOC_ALLOWLIST',
  );
  report(
    [...DOC_ALLOWLIST].filter((file) => !files.includes(file)),
    '白名单里的这些文件已经不在仓库里了，删掉对应的白名单项',
  );
});

invariant('C76', async () => {
  const files = await tracked();
  assert.ok(files.length > 100, `only ${files.length} tracked files to scan; the scan drifted`);
  report(
    files.filter((file) => !E2E_DIR.test(file) && (UNIT_TEST_DIR.test(file) || UNIT_TEST_FILE.test(file))),
    '不写单元测试：*.test.*、*.spec.*、tests/、__tests__/、spec/ 都不收；行为测试放 e2e/；确定性的静态门禁不算单元测试，pnpm check 照常跑',
  );
});

invariant('C77', async () => {
  const files = (await tracked()).filter((file) => PUBLIC_DOCS.some((match) => match.test(file)));
  assert.ok(files.length > 10, `only ${files.length} public docs to scan; the scan drifted`);
  const problems = [];
  for (const file of files) {
    const text = readText(file);
    if (text === null) continue;
    const bold = new Set([...text.matchAll(BOLD)].map((match) => match[1].trim())).size;
    const budget = Math.max(BOLD_MIN_BUDGET, countLines(text) / BOLD_LINES_PER);
    if (bold > budget) problems.push(`${file}: ${bold} 处加粗，上限 ${budget.toFixed(1)}`);
  }
  report(problems, '加粗是强调，不是 UI 标签：同一处文字只算一次，整份文档的处数不超过 max(3, 行数 / 40)');
});

invariant('C78', async () => {
  const files = (await tracked()).filter((file) => file.endsWith('.md'));
  assert.ok(files.length > 10, `only ${files.length} markdown files to scan; the scan drifted`);
  const problems = [];
  let regions = 0;
  for (const file of files) {
    const text = readText(file);
    if (text === null) continue;
    for (const match of text.matchAll(GENERATED_REGION)) {
      regions += 1;
      const found = PLACEHOLDER_ARTIFACTS.filter((artifact) => match[2].includes(artifact));
      if (found.length > 0) problems.push(`${file}: generated region "${match[1]}" carries ${found.join(', ')}`);
    }
  }
  assert.ok(regions > 4, `only ${regions} generated region(s) found; the scan drifted`);
  report(problems, '生成区只能是代码产出的真实内容：出现 [object Object]、undefined、NaN 说明生成器把一个值直接拼进了字符串');
});

invariant('C79', async () => {
  const manifest = JSON.parse(readText('package.json'));
  const scoped = /^@([^/]+)\//u.exec(manifest.name);
  assert.ok(scoped !== null, 'package.json name must carry a scope: the document owner is derived from it');
  const owner = scoped[1];
  const files = (await tracked()).filter((file) => file.endsWith('.md'));
  const problems = [];
  let links = 0;
  for (const file of files) {
    const text = readText(file);
    if (text === null) continue;
    for (const match of text.matchAll(OWNER_LINK)) {
      links += 1;
      if (match[1] === owner) continue;
      if (OWNER_PLACEHOLDERS.has(match[1])) continue;
      problems.push(`${file}: repository links point at "${match[1]}" but package.json says "${owner}"`);
    }
  }
  assert.ok(links > 10, `only ${links} repository links found; the scan drifted`);
  report(problems, '文档里的仓库 owner 必须与 package.json 的 scope 一致，只有 YOUR_USERNAME 这类 fork 占位符例外：改仓库名时这里一次报全');
});

invariant('C80', async () => {
  const files = await tracked();
  const assets = files.filter((file) => file.startsWith('assets/'));
  assert.ok(assets.length > 0, 'assets/ must carry at least one file');
  const corpus = files
    .filter((file) => file.endsWith('.md') || file === 'package.json')
    .map((file) => readText(file) ?? '')
    .join('\n');
  report(
    assets.filter((file) => !corpus.includes(posix.basename(file))),
    'assets/ 下的每个文件都必须被某个跟踪文档或 package.json 引用：没有引用的图片是死文件，占仓库体积也误导维护者',
  );
});

invariant('LOCALE', () => {
  const leafPaths = (value, prefix = '') => {
    if (value === null || typeof value !== 'object') return [prefix];
    return Object.entries(value).flatMap(([key, child]) => leafPaths(child, prefix === '' ? key : `${prefix}.${key}`));
  };
  const zh = leafPaths(JSON.parse(readText('locale/zh.json'))).sort();
  const en = leafPaths(JSON.parse(readText('locale/en.json'))).sort();
  assert.ok(zh.length > 0, 'locale/ must carry at least one key');
  report(
    en.filter((key) => !zh.includes(key)).map((key) => `en only: ${key}`),
    'both locale files must carry the same leaf keys',
  );
  report(
    zh.filter((key) => !en.includes(key)).map((key) => `zh only: ${key}`),
    'both locale files must carry the same leaf keys',
  );
  const source = clientSource();
  const enKeys = objectLiteralKeys(dictionaryBody(source, 'en'));
  const zhKeys = objectLiteralKeys(dictionaryBody(source, 'zh'));
  assert.ok(enKeys.length > 100, `only ${enKeys.length} keys parsed from the en dictionary; the scan drifted`);
  assert.equal(new Set(enKeys).size, enKeys.length, 'the en dictionary declares a key twice');
  assert.equal(new Set(zhKeys).size, zhKeys.length, 'the zh dictionary declares a key twice');
  report(
    enKeys.filter((key) => !zhKeys.includes(key)).map((key) => `en only: ${key}`),
    'the two settings dictionaries must carry the same keys',
  );
  report(
    zhKeys.filter((key) => !enKeys.includes(key)).map((key) => `zh only: ${key}`),
    'the two settings dictionaries must carry the same keys',
  );
  const asked = [...new Set([...source.matchAll(/\bt\(\s*'([^']+)'/gu)].map((match) => match[1]))];
  assert.ok(asked.length > 40, `only ${asked.length} literal t() keys found; the extraction drifted`);
  report(
    asked.filter((key) => !enKeys.includes(key)),
    'a key the page asks for must exist in en',
  );
  report(
    asked.filter((key) => !zhKeys.includes(key)),
    'a key the page asks for must exist in zh',
  );
});

function dictionaryBody(source, name) {
  const prefix = `const ${name} = {`;
  const start = source.indexOf(prefix);
  assert.ok(start >= 0, `src/client/locale.ts must declare ${prefix}`);
  let depth = 0;
  let quote = '';
  for (let index = start + prefix.length - 1; index < source.length; index += 1) {
    const char = source[index];
    if (quote !== '') {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === quote) quote = '';
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start + prefix.length, index);
    }
  }
  throw new Error(`src/client/locale.ts ${prefix} never closes`);
}

function objectLiteralKeys(body) {
  const keys = [];
  let depth = 0;
  let quote = '';
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (quote !== '') {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === quote) quote = '';
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{' || char === '[' || char === '(') {
      depth += 1;
      continue;
    }
    if (char === '}' || char === ']' || char === ')') {
      depth -= 1;
      continue;
    }
    if (depth !== 0) continue;
    const match = /^([A-Za-z_$][\w$]*)\s*:/u.exec(body.slice(index));
    if (match !== null && (index === 0 || /[\s,]$/u.test(body[index - 1]))) {
      keys.push(match[1]);
      index += match[0].length - 1;
    }
  }
  return keys;
}

let passed = 0;
let failed = 0;
let skipped = 0;
for (const check of checks) {
  try {
    await check.body();
    passed += 1;
    console.log(`${check.id} ok`);
  } catch (error) {
    if (error instanceof Skip) {
      skipped += 1;
      console.log(`${check.id} skipped: ${error.message}`);
      continue;
    }
    failed += 1;
    console.log(`${check.id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
