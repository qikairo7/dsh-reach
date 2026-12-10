#!/usr/bin/env node

import { readFileSync, statSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { TRIVIA_KINDS, rootOf, scanTokens } from './gates-lib.mjs';
import { fencedLines } from './helpers/fences.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DOC_GUARDS = 'scripts/check-doc-guards.mjs';
const ALLOWLIST_NAME = 'DOC_ALLOWLIST';
const ENGLISH_SUFFIX = '.en.md';
const RECORD_DIR = '.i18n/';
const RECORD_HEADER = /^# Bilingual-pair consistency record for (\S+) ↔ (\S+?): per heading$/u;
const HAN = /\p{Script=Han}/u;
const PAIR_EXEMPTIONS = new Map([
  ['AGENTS.md', '代理指令，只给代理读，没有面向读者的英文版'],
  ['CODE-MAP.md', '由脚本生成，只给智能体与维护者读'],
  ['PROPOSITIONS.md', '由脚本生成，只给智能体与维护者读，不做英文版'],
  ['.github/PULL_REQUEST_TEMPLATE.md', 'PR 模板顶部已留一行英文投稿说明并指向英文贡献指南，正文栏目按仓库提交语言写中文'],
  ['docs/rules/REVIEW.md', '评审规则只给代理读，机器版在 scripts/review-rules.mjs，不再维护英文版'],
  ['docs/rules/LESSONS.md', '错题本只给代理读，每晚由自动化任务更新，不做英文版'],
  ['docs/rules/AUDIT.md', '只读审计口径只给智能体与仓库维护者读，只写中文'],
  ['docs/decisions/DECISIONS.md', '维护者决策记录，只写中文'],
  ['docs/requirements/REQUIREMENTS.md', '需求只给维护者与智能体读，只写中文'],
  ['docs/requirements/GLOSSARY.md', '术语表只给维护者与智能体读，只写中文，术语名另留 English 一列'],
  ['scripts/review-eval/baseline-20261210.md', '评估集的基线跑分记录，只给智能体与维护者读，不做英文版'],
]);
function tokensOf(text) {
  return scanTokens(text).filter((token) => !TRIVIA_KINDS.has(token.kind));
}

export function allowlistOf(text) {
  const tokens = tokensOf(text);
  const start = tokens.findIndex((token) => token.kind === SyntaxKind.Identifier && text.slice(token.start, token.end) === ALLOWLIST_NAME);
  if (start < 0) throw new Error(`${DOC_GUARDS} declares no ${ALLOWLIST_NAME}`);
  let cursor = start + 1;
  while (cursor < tokens.length && tokens[cursor].kind !== SyntaxKind.OpenBracketToken) cursor += 1;
  if (cursor >= tokens.length) throw new Error(`${ALLOWLIST_NAME} is not built from a list literal`);
  const found = [];
  for (let index = cursor + 1; index < tokens.length && tokens[index].kind !== SyntaxKind.CloseBracketToken; index += 1) {
    if (tokens[index].kind === SyntaxKind.StringLiteral) found.push(text.slice(tokens[index].start + 1, tokens[index].end - 1));
  }
  if (found.length === 0) throw new Error(`${ALLOWLIST_NAME} lists no file`);
  return found;
}

const CHINESE_LINE_SHARE = 0.5;

export function chineseShare(path, text) {
  if (!path.endsWith('.md') || path.endsWith(ENGLISH_SUFFIX)) return 0;
  const fenced = fencedLines(text);
  let prose = 0;
  let han = 0;
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (fenced.has(index + 1)) continue;
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('<!--')) continue;
    prose += 1;
    if (HAN.test(line)) han += 1;
  }
  return prose === 0 ? 0 : han / prose;
}

export function isChineseDoc(path, text) {
  return chineseShare(path, text) >= CHINESE_LINE_SHARE;
}

export function englishOf(chinese, exists) {
  const same = chinese.replace(/\.md$/u, ENGLISH_SUFFIX);
  return exists(same) ? same : `docs/${posix.basename(chinese).replace(/\.md$/u, ENGLISH_SUFFIX)}`;
}

export function recordOf(chinese) {
  return `${RECORD_DIR}${chinese.slice(0, -'.md'.length)}.i18n.yaml`;
}

export function pairProblems({ allowlist, exists, read }) {
  const missingEnglish = [];
  const missingRecord = [];
  const brokenRecord = [];
  const pairs = [];
  for (const chinese of allowlist) {
    if (PAIR_EXEMPTIONS.has(chinese)) continue;
    const text = read(chinese);
    if (text === undefined || !isChineseDoc(chinese, text)) continue;
    const english = englishOf(chinese, exists);
    pairs.push({ chinese, english });
    if (!exists(english)) {
      missingEnglish.push(`${chinese}: no English pair at ${english}`);
      continue;
    }
    const record = recordOf(chinese);
    const body = read(record);
    if (body === undefined) {
      missingRecord.push(`${chinese}: no pairing record at ${record}`);
      continue;
    }
    const header = body.split(/\r?\n/u)[0] ?? '';
    const match = RECORD_HEADER.exec(header);
    if (match === null || match[1] !== basename(chinese) || match[2] !== basename(english)) {
      const named = match === null ? header : `${match[1]} ↔ ${match[2]}`;
      brokenRecord.push(`${record}: names ${named}, but the files are ${basename(chinese)} ↔ ${basename(english)}`);
      continue;
    }
    const englishHashes = (body.match(/^ {2}en: [0-9a-f]{16}$/gmu) ?? []).length;
    const chineseHashes = (body.match(/^ {2}zh: [0-9a-f]{16}$/gmu) ?? []).length;
    if (englishHashes === 0 || englishHashes !== chineseHashes) {
      brokenRecord.push(`${record}: ${englishHashes} en hash line(s) against ${chineseHashes} zh hash line(s); re-record with --write`);
    }
  }
  return { pairs, missingEnglish, missingRecord, brokenRecord };
}

function diskRead(root) {
  return (file) => {
    try {
      return readFileSync(join(root, file), 'utf8');
    } catch {
      return undefined;
    }
  };
}

function diskExists(root) {
  return (file) => {
    try {
      return statSync(join(root, file)).isFile();
    } catch {
      return false;
    }
  };
}

const FIXTURE_ALLOWLIST = ['docs/LONELY.md', 'docs/PAIRED.md', 'docs/PAIRED.en.md', 'docs/NOTES.md'];

const CHINESE_ONLY = new Map([
  ['docs/LONELY.md', '# 只有中文\n\n这一页没有英文对。\n'],
  ['docs/PAIRED.md', '# 成对\n\n这一页有英文对。\n'],
  ['docs/PAIRED.en.md', '# Paired\n\nThis page has its Chinese pair.\n'],
  ['docs/NOTES.md', '# Notes\n\nThis page is written in English only.\n'],
]);

function recordText(chinese, english) {
  return [
    `# Bilingual-pair consistency record for ${basename(chinese)} ↔ ${basename(english)}: per heading`,
    '# section, a hash of its English and Chinese blocks outside fenced code blocks.',
    '# After editing either side, bring the other along and re-record with:',
    `#   node scripts/verify-translation-pairing.mjs --write ${chinese}`,
    '/body:',
    '  en: 0123456789abcdef',
    '  zh: fedcba9876543210',
    '',
  ].join('\n');
}

function laterPairs() {
  return new Map([...CHINESE_ONLY, ['docs/LONELY.en.md', '# Lonely\n\nThe English pair arrived.\n']]);
}

function recordsWithoutLonely() {
  return new Map([[recordOf('docs/PAIRED.md'), recordText('docs/PAIRED.md', 'docs/PAIRED.en.md')]]);
}

function recordsWithBoth() {
  return new Map([...recordsWithoutLonely(), [recordOf('docs/LONELY.md'), recordText('docs/LONELY.md', 'docs/LONELY.en.md')]]);
}

const CASES = [
  [
    'C169',
    async ({ root }) => {
      const allowlist = allowlistOf(diskRead(root)(DOC_GUARDS));
      const { pairs, missingEnglish } = pairProblems({ allowlist, exists: diskExists(root), read: diskRead(root) });
      if (root === ROOT && allowlist.length < 5) throw new Error(`only ${allowlist.length} file(s) in ${ALLOWLIST_NAME}; the scan drifted`);
      if (root === ROOT && pairs.length < 5)
        throw new Error(`only ${pairs.length} Chinese doc(s) found in ${ALLOWLIST_NAME}; the scan drifted`);
      if (pairs.length === 0) throw new Error(`no Chinese doc found in ${ALLOWLIST_NAME}, so the gate would pass on anything`);
      if (missingEnglish.length > 0)
        throw new Error(`${missingEnglish.length} Chinese doc(s) without an English pair: ${missingEnglish.join(' | ')}`);
      return `${pairs.length} Chinese doc(s) in ${ALLOWLIST_NAME}, each with an English pair`;
    },
  ],
  [
    'C170',
    async ({ root }) => {
      const allowlist = allowlistOf(diskRead(root)(DOC_GUARDS));
      const { pairs, missingRecord, brokenRecord } = pairProblems({ allowlist, exists: diskExists(root), read: diskRead(root) });
      if (missingRecord.length > 0) throw new Error(`${missingRecord.length} pair(s) without a record: ${missingRecord.join(' | ')}`);
      if (brokenRecord.length > 0)
        throw new Error(`${brokenRecord.length} record(s) that do not match the pair: ${brokenRecord.join(' | ')}`);
      return `${pairs.length} pair(s), each with a ${RECORD_DIR} record naming both sides`;
    },
  ],
  [
    'C171',
    () => {
      const bare = pairProblems({
        allowlist: FIXTURE_ALLOWLIST,
        exists: (file) => CHINESE_ONLY.has(file),
        read: (file) => CHINESE_ONLY.get(file),
      });
      if (bare.missingEnglish.length !== 1 || !bare.missingEnglish[0].startsWith('docs/LONELY.md: no English pair at docs/LONELY.en.md')) {
        throw new Error(`a Chinese doc with no English side must be reported, got ${bare.missingEnglish.join(' | ')}`);
      }
      if (bare.pairs.some((pair) => pair.chinese === 'docs/NOTES.md')) {
        throw new Error('an English-only doc must not be required to have a Chinese pair');
      }
      const files = laterPairs();
      const later = pairProblems({ allowlist: FIXTURE_ALLOWLIST, exists: (file) => files.has(file), read: (file) => files.get(file) });
      if (later.missingEnglish.length !== 0) {
        throw new Error(`a pair that exists must pass, got ${later.missingEnglish.join(' | ')}`);
      }
      return 'a Chinese doc without an English pair is caught; an existing pair and an English-only doc are left alone';
    },
  ],
  [
    'C172',
    () => {
      const files = laterPairs();
      const exists = (file) => files.has(file) || recordsWithoutLonely().has(file);
      const read = (file) => files.get(file) ?? recordsWithoutLonely().get(file);
      const withoutRecord = pairProblems({ allowlist: FIXTURE_ALLOWLIST, exists, read });
      if (withoutRecord.missingRecord.length !== 1 || !withoutRecord.missingRecord[0].includes(recordOf('docs/LONELY.md'))) {
        throw new Error(`both pairs must be reported when no record exists, got ${withoutRecord.missingRecord.join(' | ')}`);
      }
      const recorded = recordsWithBoth();
      const matched = pairProblems({
        allowlist: FIXTURE_ALLOWLIST,
        exists: (file) => files.has(file) || recorded.has(file),
        read: (file) => files.get(file) ?? recorded.get(file),
      });
      if (matched.missingRecord.length > 0 || matched.brokenRecord.length > 0) {
        throw new Error(`a matching record must pass, got ${[...matched.missingRecord, ...matched.brokenRecord].join(' | ')}`);
      }
      const swapped = new Map([
        [recordOf('docs/PAIRED.md'), recordText('docs/PAIRED.md', 'docs/PAIRED.en.md')],
        [recordOf('docs/LONELY.md'), recordText('docs/PAIRED.md', 'docs/PAIRED.en.md')],
      ]);
      const mismatch = pairProblems({
        allowlist: FIXTURE_ALLOWLIST,
        exists: (file) => files.has(file) || swapped.has(file),
        read: (file) => files.get(file) ?? swapped.get(file),
      });
      if (mismatch.brokenRecord.length !== 1 || !mismatch.brokenRecord[0].includes('names PAIRED.md ↔ PAIRED.en.md')) {
        throw new Error(`a record naming another pair must be reported, got ${mismatch.brokenRecord.join(' | ')}`);
      }
      return 'a missing record and a record naming another pair are both caught; a matching record passes';
    },
  ],
  [
    'C177',
    async () => {
      const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
      const { tmpdir } = await import('node:os');
      const fixture = await mkdtemp(join(tmpdir(), 'translation-pairs-'));
      await mkdir(join(fixture, 'scripts'), { recursive: true });
      await mkdir(join(fixture, 'docs'), { recursive: true });
      await writeFile(join(fixture, DOC_GUARDS), ["const DOC_ALLOWLIST = new Set(['AGENTS.md', 'docs/FAKE.md']);", ''].join('\n'));
      await writeFile(join(fixture, 'docs/FAKE.md'), '# 假文档\n\n这一页只有中文，没有英文对。\n');
      const allowlist = allowlistOf(diskRead(fixture)(DOC_GUARDS));
      const { pairs, missingEnglish } = pairProblems({ allowlist, exists: diskExists(fixture), read: diskRead(fixture) });
      if (missingEnglish.length !== 1 || !missingEnglish[0].startsWith('docs/FAKE.md: no English pair')) {
        throw new Error(
          `an unexempted Chinese doc without an English pair must be reported, got ${missingEnglish.join(' | ') || 'nothing'}`,
        );
      }
      if (pairs.some((pair) => pair.chinese === 'AGENTS.md')) {
        throw new Error('an exempted doc must be skipped, not paired');
      }
      return 'an unexempted Chinese doc without an English pair is still reported while an exempted one is skipped';
    },
  ],
  [
    'C178',
    async ({ root }) => {
      const allowlist = allowlistOf(diskRead(root)(DOC_GUARDS));
      const missing = [...PAIR_EXEMPTIONS.keys()].filter((file) => !allowlist.includes(file));
      if (root === ROOT && missing.length > 0) throw new Error(`exempted file(s) missing from ${ALLOWLIST_NAME}: ${missing.join(', ')}`);
      const blank = [...PAIR_EXEMPTIONS.entries()].filter(([, reason]) => reason.trim() === '');
      if (blank.length > 0) throw new Error(`exemption(s) without a reason: ${blank.map(([file]) => file).join(', ')}`);
      return `${PAIR_EXEMPTIONS.size} exemption(s), each in ${ALLOWLIST_NAME} and carrying a reason`;
    },
  ],
];

const tally = { passed: 0, failed: 0 };
const root = rootOf(ROOT, process.argv.slice(2));
for (const [id, body] of CASES) {
  try {
    const detail = await body({ root });
    tally.passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    tally.failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${tally.passed} / failed ${tally.failed} / skipped 0`);
if (tally.failed > 0) process.exitCode = 1;
