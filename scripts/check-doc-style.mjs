#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fencedLines } from './helpers/fences.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HELP_FLAG = '--help';
const ZH_SENTENCE_MAX = 100;
const EN_SENTENCE_MAX = 32;
const HAN = /[\p{Script=Han}]/u;
const PNPM_BUILTINS = new Set([
  'add',
  'audit',
  'bin',
  'cat-file',
  'cat-index',
  'create',
  'dedupe',
  'deploy',
  'dlx',
  'doctor',
  'env',
  'exec',
  'fetch',
  'get-scope',
  'global',
  'help',
  'i',
  'import',
  'init',
  'install',
  'install-test',
  'it',
  'link',
  'list',
  'login',
  'logout',
  'ls',
  'outdated',
  'pack',
  'patch',
  'patch-commit',
  'prune',
  'publish',
  'rebuild',
  'remove',
  'rm',
  'root',
  'run',
  'setup',
  'start',
  'store',
  'test',
  'unlink',
  'up',
  'update',
  'version',
  'why',
  'licenses',
]);
const CONTRAST_RULES = [/不是[^。！？；\n]{0,80}?而是/u, /与其说[^。！？；\n]{0,80}?不如说/u, /并非[^。！？；\n]{0,80}?而是/u];
const PROGRESSIVE_RULE = /不仅[^。！？；\n]{0,80}?(?:而且|更)/u;
const RHETORICAL_WORDS = ['原因很简单', '答案很简单', '关键是什么'];
const HYPE_WORDS = ['强大', '灵活', '无缝', '全面', '极致', '优雅', '轻松', '一站式'];
const JARGON_WORDS = ['赋能', '抓手', '沉淀', '颗粒度', '底层逻辑', '范式'];
const PATH_RULE = /(?<![\w./-])((?:scripts|e2e|docs|\.github|config)\/[\w.-]+(?:\/[\w.-]+)*\/?)/gu;
const PNPM_RULE = /\bpnpm\s+(?:run\s+)?([a-z][a-z0-9:._-]*)/gu;
const GEN_START = /<!--\s*gen:([\w-]+) start\s*-->/u;
const GEN_END = /<!--\s*gen:([\w-]+) end\s*-->/u;

function helpText() {
  return [
    'check-doc-style.mjs：查受版本控制的 Markdown 正文的写作规则与命令真实性。',
    '',
    '用法：node scripts/check-doc-style.mjs',
    '可选参数：--help 只打印本说明后退出。',
    '',
    '范围：全部被跟踪的 *.md 正文。先去掉生成区（gen 起止标记之间）、围栏代码块、行内代码、链接目标、自动链接、裸网址、HTML 标签与注释，再逐行查；表格行按单元格分别查。',
    '',
    '中文规则：',
    '- 直角引号「」',
    '- 对比句式：不是……而是、与其说……不如说、并非……而是',
    '- 递进句式：不仅……而且、不仅……更',
    '- 设问自答口头禅：原因很简单、答案很简单、关键是什么',
    '- 宣传腔词：强大、灵活、无缝、全面、极致、优雅、轻松、一站式',
    '- 黑话词：赋能、抓手、沉淀、颗粒度、底层逻辑、范式',
    '- 破折号 ——',
    '- 感叹号（全角 ！；汉字句尾的半角 ! 也算）',
    `- 单个中文句子超过 ${ZH_SENTENCE_MAX} 字（去掉空白后计数，以 。！？ 收尾才算完整句子）`,
    '',
    '英文规则：',
    `- 正文里的半角分号（无汉字片段中、代码与网址之外）`,
    '- 破折号 —（单个；连续两个归中文的 ——）',
    `- 超过 ${EN_SENTENCE_MAX} 个词的句子（以 .!? 收尾才算完整句子，词数按空白切分）`,
    '',
    '不收「对齐」「链路」「闭环」：这三个词在本仓库指同步指针、请求路径、回路收尾等正常技术含义，误报面大，先不查。',
    '',
    '命令真实性：',
    '- 文档里的 pnpm <脚本名> 必须在 package.json 的 scripts 里；pnpm 内置命令（install、exec、dlx、licenses 等）不算脚本名。',
    '- scripts/、e2e/、docs/、.github/、config/ 开头的路径必须真实存在（相对仓库根）；带 …、<占位>、* 的写法按示例跳过。',
    '- 相对链接与锚点由 scripts/check-doc-guards.mjs 查，本脚本不重复。',
    '',
    '命中格式：文件:行号 [规则名] 原句片段。每条规则在本脚本的自测用例里各有一条最小违规与一条合法写法。',
    '本脚本先登记在观察名单里：真实文档命中时以用例失败的形式报出，由聚合器按观察名单放行；文档净空时直接通过。',
  ].join('\n');
}

function stripGenerated(text) {
  let open = null;
  return text
    .split(/\r?\n/u)
    .map((line) => {
      if (open === null) {
        const start = GEN_START.exec(line);
        if (start !== null) {
          open = start[1];
          return '';
        }
        return line;
      }
      const end = GEN_END.exec(line);
      if (end !== null && end[1] === open) open = null;
      return '';
    })
    .join('\n');
}

function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/gu, (match) => match.replace(/[^\n]/gu, ' '));
}

function cleanLine(line) {
  let text = line;
  text = text.replace(/(`{3,}|~{3,})/gu, ' ');
  text = text.replace(/`[^`\n]*`/gu, ' ');
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1');
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1');
  text = text.replace(/<(?:https?:\/\/[^>\s]+)>/gu, ' ');
  text = text.replace(/<[^>\n]+>/gu, ' ');
  text = text.replace(/https?:\/\/\S+/gu, ' ');
  text = text.replace(/^\s*\[([^\]]+)\]:\s*\S+/u, '[$1]:');
  return text;
}

function sentencesOf(unit) {
  const sentences = [];
  let start = 0;
  for (let index = 0; index < unit.length; index += 1) {
    const char = unit[index];
    if (!'。！？'.includes(char) && char !== '.' && char !== '!' && char !== '?') continue;
    if ('.!?'.includes(char)) {
      const next = unit[index + 1];
      if (next !== undefined && !/\s/u.test(next)) continue;
    }
    sentences.push(unit.slice(start, index + 1));
    start = index + 1;
  }
  return sentences;
}

function unitsOf(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return [line];
  return trimmed
    .split('|')
    .map((cell) => cell.trim())
    .filter((cell) => cell !== '' && !/^:?-{3,}:?$/u.test(cell));
}

function snippetOf(text) {
  const trimmed = text.trim().replace(/\s+/gu, ' ');
  return trimmed.length > 80 ? `${trimmed.slice(0, 80)}…` : trimmed;
}

function styleHitsOf(unit, file, lineNumber, hits) {
  const push = (rule) => hits.push({ file, line: lineNumber, rule, snippet: snippetOf(unit) });
  if (unit.includes('「') || unit.includes('」')) push('corner-quote');
  if (CONTRAST_RULES.some((rule) => rule.test(unit))) push('contrast');
  if (PROGRESSIVE_RULE.test(unit)) push('progressive');
  if (RHETORICAL_WORDS.some((word) => unit.includes(word))) push('rhetorical');
  if (HYPE_WORDS.some((word) => unit.includes(word))) push('hype');
  if (JARGON_WORDS.some((word) => unit.includes(word))) push('jargon');
  if (unit.includes('——')) push('emdash-zh');
  if (unit.includes('！') || /[\p{Script=Han}][^。！？.!?\n]*!/u.test(unit)) push('exclamation');
  if (unit.replace(/——/gu, '  ').includes('—')) push('emdash-en');
  if (!HAN.test(unit) && /[A-Za-z]{2,}/u.test(unit) && unit.includes(';')) push('semicolon-en');
  for (const sentence of sentencesOf(unit)) {
    const compact = sentence.replace(/\s/gu, '');
    if (HAN.test(sentence) && /[。！？]$/u.test(compact) && [...compact].length > ZH_SENTENCE_MAX) {
      hits.push({ file, line: lineNumber, rule: 'zh-sentence-long', snippet: snippetOf(sentence) });
    }
    if (/[.!?]$/u.test(sentence.trim())) {
      const words = sentence
        .trim()
        .split(/\s+/u)
        .filter((word) => word !== '');
      if (words.length > EN_SENTENCE_MAX) {
        hits.push({ file, line: lineNumber, rule: 'en-sentence-long', snippet: snippetOf(sentence) });
      }
    }
  }
}

function commandHitsOf(rawLine, file, lineNumber, scriptNames, pathExists, hits) {
  for (const match of rawLine.matchAll(PNPM_RULE)) {
    const name = match[1].replace(/[:._-]+$/u, '');
    if (PNPM_BUILTINS.has(name)) continue;
    if (!scriptNames.has(name)) {
      hits.push({ file, line: lineNumber, rule: `pnpm-script:${name}`, snippet: snippetOf(rawLine) });
    }
  }
  for (const match of rawLine.matchAll(PATH_RULE)) {
    let candidate = match[1];
    const after = rawLine[match.index + match[0].length];
    if (after === '*' || after === '…') continue;
    while (candidate.endsWith('.') && !candidate.endsWith('..')) candidate = candidate.slice(0, -1);
    if (/\.\.\./u.test(candidate) || candidate.includes('..')) continue;
    if (!pathExists(candidate)) {
      hits.push({ file, line: lineNumber, rule: `path:${candidate}`, snippet: snippetOf(rawLine) });
    }
  }
}

export function scanText(text, options) {
  const { file, scriptNames, pathExists } = options;
  const prepared = stripHtmlComments(stripGenerated(text));
  const fenced = fencedLines(prepared);
  const hits = [];
  prepared.split(/\r?\n/u).forEach((rawLine, index) => {
    const lineNumber = index + 1;
    if (!fenced.has(lineNumber)) {
      for (const unit of unitsOf(cleanLine(rawLine))) styleHitsOf(unit, file, lineNumber, hits);
    }
    commandHitsOf(rawLine, file, lineNumber, scriptNames, pathExists, hits);
  });
  return hits;
}

function trackedMarkdown() {
  const stdout = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return stdout
    .split('\0')
    .filter((name) => name.endsWith('.md'))
    .sort();
}

function realHits() {
  const scriptNames = new Set(Object.keys(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts ?? {}));
  const pathExists = (candidate) => existsSync(join(ROOT, candidate));
  const hits = [];
  for (const file of trackedMarkdown()) {
    hits.push(...scanText(readFileSync(join(ROOT, file), 'utf8'), { file, scriptNames, pathExists }));
  }
  return hits;
}

function hasRule(hits, rule) {
  return hits.some((hit) => hit.rule === rule);
}

const TEST_SCRIPTS = new Set(['check', 'build', 'docs:check']);
const existsExceptMissing = (candidate) => candidate !== 'scripts/definitely-missing-doc-style.mjs';

function scanSynthetic(text) {
  return scanText(text, { file: 'synthetic.md', scriptNames: TEST_SCRIPTS, pathExists: existsExceptMissing });
}

function c210CornerQuotesAreCaught() {
  const bad = scanSynthetic('他说「已经拦住」了。');
  assert.ok(hasRule(bad, 'corner-quote'), '直角引号必须命中');
  assert.equal(bad[0].line, 1, '命中应带行号');
  assert.deepEqual(scanSynthetic('他说“已经拦住”了。'), [], '全角弯引号应通过');
}

function c211ContrastPatternsAreCaught() {
  for (const text of ['这不是缓存问题，而是时钟问题。', '与其说拦得快，不如说判得准。', '并非没有门禁，而是门禁在观察期。']) {
    assert.ok(hasRule(scanSynthetic(text), 'contrast'), `对比句式应命中：${text}`);
  }
  assert.deepEqual(scanSynthetic('这不是缓存问题，时钟本身就慢。'), [], '只有不是没有而是应通过');
}

function c212ProgressiveAndRhetoricalAreCaught() {
  assert.ok(hasRule(scanSynthetic('它不仅拦误报，而且不拦合法写法。'), 'progressive'), '不仅而且应命中');
  assert.ok(hasRule(scanSynthetic('它不仅快，更稳。'), 'progressive'), '不仅更应命中');
  for (const text of ['原因很简单，门口没人。', '答案很简单，清单为空。', '关键是什么，关键在清单。']) {
    assert.ok(hasRule(scanSynthetic(text), 'rhetorical'), `设问口头禅应命中：${text}`);
  }
  assert.deepEqual(scanSynthetic('它拦误报，也不拦合法写法。原因在清单先行。'), [], '无递进与口头禅应通过');
}

function c213HypeAndJargonAreCaught() {
  for (const word of HYPE_WORDS) {
    assert.ok(hasRule(scanSynthetic(`这是一个很${word}的工具。`), 'hype'), `宣传腔词应命中：${word}`);
  }
  for (const word of JARGON_WORDS) {
    assert.ok(hasRule(scanSynthetic(`先把${word}做完。`), 'jargon'), `黑话词应命中：${word}`);
  }
  assert.deepEqual(scanSynthetic('指针要对齐，请求走这条链路，回调形成闭环。'), [], '对齐链路闭环是正常技术含义应通过');
}

function c214EmDashesAreCaught() {
  assert.ok(hasRule(scanSynthetic('他做完了——然后离开。'), 'emdash-zh'), '中文破折号应命中');
  const english = scanSynthetic('The gate passed — then the run ended.');
  assert.ok(hasRule(english, 'emdash-en'), '英文破折号应命中');
  assert.ok(!hasRule(english, 'emdash-zh'), '单个破折号不该算中文破折号');
  assert.deepEqual(scanSynthetic('The gate passed, then the run ended.'), [], '逗号应通过');
}

function c215ExclamationsAreCaught() {
  assert.ok(hasRule(scanSynthetic('门禁全绿了！'), 'exclamation'), '全角感叹号应命中');
  assert.ok(hasRule(scanSynthetic('门禁全绿了!'), 'exclamation'), '汉字句尾半角感叹号应命中');
  assert.deepEqual(scanSynthetic('门禁全绿了。'), [], '句号应通过');
}

function c216LongSentencesAreCaught() {
  const longZh = `${'这条句子把每一处细节都写得很长很长'.repeat(6)}。`;
  assert.ok([...longZh.replace(/\s/gu, '')].length > ZH_SENTENCE_MAX, '中文长句样本本身应超过上限');
  assert.ok(hasRule(scanSynthetic(longZh), 'zh-sentence-long'), '超长中文句应命中');
  assert.deepEqual(scanSynthetic('这条句子很短。'), [], '短中文句应通过');
  const longEn = `${'word '.repeat(EN_SENTENCE_MAX + 1).trim()}.`;
  assert.ok(hasRule(scanSynthetic(longEn), 'en-sentence-long'), '超长英文句应命中');
  const exactEn = `${'word '.repeat(EN_SENTENCE_MAX).trim()}.`;
  assert.deepEqual(scanSynthetic(exactEn), [], '恰好上限的英文句应通过');
}

function c217EnglishSemicolonsAreCaught() {
  assert.ok(hasRule(scanSynthetic('The gate passed; the run ended.'), 'semicolon-en'), '英文分号应命中');
  assert.deepEqual(scanSynthetic('The gate passed, then the run ended.'), [], '英文逗号应通过');
  assert.deepEqual(scanSynthetic('门禁过了；运行结束。'), [], '中文分号不是英文分号规则的对象');
}

function c218CommandsMustBeReal() {
  assert.ok(
    hasRule(scanSynthetic('运行 pnpm definitely-missing-doc-style 自己看。'), 'pnpm-script:definitely-missing-doc-style'),
    '不存在的 pnpm 脚本名应命中',
  );
  assert.deepEqual(scanSynthetic('运行 pnpm check 收尾。'), [], '真实脚本名应通过');
  assert.deepEqual(scanSynthetic('运行 pnpm install --frozen-lockfile。'), [], 'pnpm 内置命令应通过');
  assert.ok(
    hasRule(scanSynthetic('脚本在 scripts/definitely-missing-doc-style.mjs 里。'), 'path:scripts/definitely-missing-doc-style.mjs'),
    '不存在的路径应命中',
  );
  assert.deepEqual(scanSynthetic('脚本在 scripts/check-doc-style.mjs 里。'), [], '真实路径应通过');
}

function c219CleaningAndTrackedDocsAreClean() {
  const fenced = ['```md', '他说「已经拦住」了。', '```', '行内 `「代码里的」` 不算，链接[文字](https://example.com/a;b)不算。'].join('\n');
  assert.deepEqual(scanSynthetic(fenced), [], '代码块、行内代码与链接目标里的违禁样子应跳过');
  const generated = ['<!-- gen:demo start -->', '他说「已经拦住」了。', '<!-- gen:demo end -->', '正文干净。'].join('\n');
  assert.deepEqual(scanSynthetic(generated), [], '生成区应跳过');
  const hits = realHits();
  assert.deepEqual(
    hits.map((hit) => `${hit.file}:${hit.line} [${hit.rule}] ${hit.snippet}`),
    [],
    '受版本控制的 Markdown 现状应零命中',
  );
}

function C231GeneratedCodeMapIsClean() {
  const scriptNames = new Set(Object.keys(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts ?? {}));
  const hits = scanText(readFileSync(join(ROOT, 'CODE-MAP.md'), 'utf8'), {
    file: 'CODE-MAP.md',
    scriptNames,
    pathExists: (candidate) => existsSync(join(ROOT, candidate)),
  });
  assert.deepEqual(
    hits.map((hit) => `${hit.file}:${hit.line} [${hit.rule}] ${hit.snippet}`),
    [],
    '由脚本生成的 CODE-MAP.md 应零命中',
  );
}

const CHECKS = [
  ['C210', c210CornerQuotesAreCaught],
  ['C211', c211ContrastPatternsAreCaught],
  ['C212', c212ProgressiveAndRhetoricalAreCaught],
  ['C213', c213HypeAndJargonAreCaught],
  ['C214', c214EmDashesAreCaught],
  ['C215', c215ExclamationsAreCaught],
  ['C216', c216LongSentencesAreCaught],
  ['C217', c217EnglishSemicolonsAreCaught],
  ['C218', c218CommandsMustBeReal],
  ['C219', c219CleaningAndTrackedDocsAreClean],
  ['C231', C231GeneratedCodeMapIsClean],
];

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (process.argv.includes(HELP_FLAG)) {
  console.log(helpText());
} else if (isMain) {
  let passed = 0;
  let failed = 0;
  for (const [id, run] of CHECKS) {
    try {
      run();
      passed += 1;
      console.log(`${id} ok`);
    } catch (error) {
      failed += 1;
      console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
      if (id === 'C219' && error.actual !== undefined) {
        for (const line of error.actual) console.log(`  | ${line}`);
      }
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped 0`);
  if (failed > 0) process.exitCode = 1;
}
