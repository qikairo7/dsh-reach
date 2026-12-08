import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const HEADING = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/u;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/u;
const TABLE_ROW = /^\s*\|.*\|\s*$/u;
const DELIMITER_CELL = /^:?-+:?$/u;
const SWITCHER = /^(?:English \| \[中文\]\([^\n]+\)|\[English\]\([^\n]+\) \| 中文)$/u;
const SIDECAR_KEY = /^(\/.*?):$/u;
const SIDECAR_HASH = /^ {2}(en|zh): ([0-9a-f]{16})$/u;
const TRANSLATED = ['.zh.md', '.en.md'];

const linksIn = (line) => [...line.matchAll(/(?<!!)\[[^\]]*\]\(([^()\s]+)\)/gu)].map((match) => match[1]);
const normalizeTarget = (target) => target.replace(/\.(?:zh|en)\.md(?=[?#]|$)/u, '.md');
const withoutEnglishHome = (resolved) => (resolved.startsWith(ENGLISH_DIR) ? resolved.slice(ENGLISH_DIR.length) : resolved);
const externalKey = (target) => {
  const normalized = normalizeTarget(target);
  const address = normalized.split(/[?#]/u)[0];
  const path = address.replace(/^[a-z][a-z0-9+.-]*:\/\//u, '');
  const name = path.includes('/') && !address.endsWith('/') ? posix.basename(address) : '';
  if (name === '') return normalized;
  const anchor = normalized.indexOf('#');
  return anchor === -1 ? name : name + normalized.slice(anchor);
};
const resolveLink = (file, target) => {
  if (/^[a-z][a-z0-9+.-]*:/iu.test(target)) return externalKey(target);
  if (target.startsWith('#') || target.startsWith('/')) return normalizeTarget(target);
  return withoutEnglishHome(posix.normalize(posix.join(posix.dirname(file), normalizeTarget(target))));
};
const listEntry = ({ kind, start, items }) => (kind === 'ordered' ? `ordered:start=${start}:items=${items}` : `bullet:items=${items}`);
const pairBase = (file) => file.replace(/\.(?:zh|en)?\.md$/u, '');
const ENGLISH_DIR = 'docs/';
const switcherTarget = (from, to) => posix.relative(posix.dirname(from), to);
const englishOf = (root, chinese) => {
  const same = chinese.replace(/\.md$/u, '.en.md');
  if (existsSync(resolve(root, same))) return same;
  return `${ENGLISH_DIR}${posix.basename(chinese).replace(/\.md$/u, '.en.md')}`;
};
const pathsOf = (root, chinese) => ({
  zh: chinese,
  en: englishOf(root, chinese),
  meta: `.i18n/${chinese.slice(0, -'.md'.length)}.i18n.yaml`,
});
const readText = (root, file) => (existsSync(resolve(root, file)) ? readFileSync(resolve(root, file), 'utf8') : undefined);

function fenceState(line, fence) {
  const opener = FENCE.exec(line);
  if (opener === null) return fence;
  if (fence === null) return { char: opener[1][0], length: opener[1].length };
  return opener[1][0] === fence.char && opener[1].length >= fence.length ? null : fence;
}

export function analyse(markdown, accepted, file = '') {
  const lines = markdown.split(/\r?\n/u);
  const sections = [{ lines: [] }];
  const headings = [];
  const code = [];
  const tables = [];
  const lists = [];
  const entries = [];
  const stack = [];
  let fence = null;
  let fenced = null;
  let switcher;
  const flushLists = () => lists.unshift(...stack.splice(0).reverse().map(listEntry));
  for (const [index, line] of lines.entries()) {
    const next = fenceState(line, fence);
    if (fence === null && next !== null) {
      flushLists();
      fenced = { head: '```' + FENCE.exec(line)[2].trim(), body: [] };
      fence = next;
      continue;
    }
    if (fence !== null) {
      if (next !== null) fenced.body.push(line);
      else {
        code.push(fenced.head + '\n' + fenced.body.join('\n'));
        fenced = null;
        fence = null;
      }
      continue;
    }
    if (line.trim() === '') continue;
    const heading = HEADING.exec(line);
    if (heading !== null) {
      const depth = heading[1].length;
      flushLists();
      sections.push({ lines: [line], heading: { depth, text: heading[2] } });
      headings.push(depth);
      continue;
    }
    sections.at(-1).lines.push(line);
    const item = ITEM.exec(line);
    if (item !== null) {
      const indent = item[1].length;
      const kind = /\d/u.test(item[2]) ? 'ordered' : 'bullet';
      while (stack.length > 0 && stack.at(-1).indent > indent) lists.push(listEntry(stack.pop()));
      if (stack.at(-1)?.indent === indent && stack.at(-1).kind !== kind) lists.push(listEntry(stack.pop()));
      if (stack.at(-1)?.indent === indent) stack.at(-1).items += 1;
      else stack.push({ indent, kind, items: 1, start: kind === 'ordered' ? Number.parseInt(item[2], 10) : 1 });
      continue;
    }
    if (TABLE_ROW.test(line)) {
      flushLists();
      const cells = line.split(/(?<!\\)\|/u).slice(1, -1);
      if (!TABLE_ROW.test(lines[index - 1] ?? '')) tables.push({ rows: 0, columns: cells.length });
      if (!cells.every((cell) => DELIMITER_CELL.test(cell.trim()))) tables.at(-1).rows += 1;
      continue;
    }
    flushLists();
    const targets = linksIn(line);
    const candidate = sections.length === 2 && targets.length === 1 && SWITCHER.test(line.trim()) && accepted.has(targets[0]);
    if (candidate && switcher === undefined) switcher = index;
    for (const target of targets) if (index !== switcher) entries.push({ line: index, target });
  }
  flushLists();
  if (fence !== null) throw new Error('unclosed fenced code block at end of input');
  return {
    sections,
    switcher,
    entries,
    signature: {
      headings,
      code,
      lists,
      tables: tables.map(({ rows, columns }) => `${rows}x${columns}`),
      links: entries.map((entry) => resolveLink(file, entry.target)),
    },
  };
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/gu, '-');
const sectionHash = (lines) => createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);

function computeRecord(paths, en, zh) {
  if (en.sections.length !== zh.sections.length) {
    throw new Error(`${paths.en} has ${en.sections.length - 1} heading(s) but ${paths.zh} has ${zh.sections.length - 1}`);
  }
  const record = new Map();
  const ancestors = [];
  const keys = new Set();
  for (const [index, section] of en.sections.entries()) {
    const other = zh.sections[index];
    let path = '/';
    if (section.heading !== undefined) {
      const { depth, text } = section.heading;
      while ((ancestors.at(-1)?.depth ?? 0) >= depth) ancestors.pop();
      ancestors.push({ depth, slug: slug(text) });
      path = `/${ancestors.map((ancestor) => ancestor.slug).join('/')}`;
    }
    let key = path;
    for (let repeat = 2; keys.has(key); repeat += 1) key = `${path}~${repeat}`;
    keys.add(key);
    if (section.lines.length === 0 && other.lines.length === 0) continue;
    record.set(key, { en: sectionHash(section.lines), zh: sectionHash(other.lines) });
  }
  return record;
}

function parseRecord(content) {
  const record = new Map();
  const lines = content.split(/\r?\n/u).filter((line) => line !== '' && !line.startsWith('#'));
  for (let index = 0; index < lines.length; index += 3) {
    const key = SIDECAR_KEY.exec(lines[index] ?? '')?.[1];
    const en = SIDECAR_HASH.exec(lines[index + 1] ?? '');
    const zh = SIDECAR_HASH.exec(lines[index + 2] ?? '');
    if (key === undefined || record.has(key) || en?.[1] !== 'en' || zh?.[1] !== 'zh') return undefined;
    record.set(key, { en: en[2], zh: zh[2] });
  }
  return record;
}

function renderRecord(paths, record) {
  return [
    `# Bilingual-pair consistency record for ${basename(paths.zh)} ↔ ${basename(paths.en)}: per heading`,
    '# section, a hash of its English and Chinese blocks outside fenced code blocks.',
    '# After editing either side, bring the other along and re-record with:',
    `#   node scripts/verify-translation-pairing.mjs --write ${paths.zh}`,
    ...[...record].flatMap(([key, hashes]) => [`${key}:`, `  en: ${hashes.en}`, `  zh: ${hashes.zh}`]),
    '',
  ].join('\n');
}
const show = (value) => {
  if (value === undefined) return 'nothing';
  const text = JSON.stringify(value);
  return text.length > 72 ? `${text.slice(0, 72)}…` : text;
};
function structureDiff(source, zh) {
  const out = [];
  const fields = [
    ['heading (depth)', source.headings, zh.headings],
    ['code block', source.code, zh.code],
    ['table (row x column count)', source.tables, zh.tables],
    ['list (kind, start, item count)', source.lists, zh.lists],
    ['link target', source.links, zh.links],
  ];
  for (const [field, left, right] of fields) {
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      if (left[index] !== right[index]) {
        out.push(`${field} #${index + 1} diverges between the pair: ${show(left[index])} vs ${show(right[index])}`);
        break;
      }
    }
  }
  return out;
}
function pairedSources(root) {
  let stdout;
  try {
    stdout = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    fail(`git ls-files failed: ${error.message}`);
  }
  return [...new Set(stdout.split('\0'))]
    .filter((file) => file.endsWith('.md') && !TRANSLATED.some((suffix) => file.endsWith(suffix)))
    .filter((file) => existsSync(resolve(root, englishOf(root, file))))
    .sort();
}
function localeViolations(analysis, file, locale, byBase) {
  const out = [];
  for (const { line, target } of analysis.entries) {
    if (/^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith('#') || target.startsWith('/')) continue;
    const bare = target.replace(/[?#].*$/u, '');
    if (!bare.endsWith('.md')) continue;
    const resolvedPath = posix.normalize(posix.join(posix.dirname(file), bare));
    const pair = byBase.get(pairBase(resolvedPath));
    if (pair === undefined) continue;
    const expected = pair[locale];
    if (resolvedPath === expected) continue;
    const expectedUrl = posix.relative(posix.dirname(file), expected) + target.slice(bare.length);
    out.push(`${file}:${line + 1}: link target ${JSON.stringify(target)} uses the wrong locale; expected ${JSON.stringify(expectedUrl)}`);
  }
  return out;
}

function check(root) {
  const pairs = pairedSources(root).map((file) => pathsOf(root, file));
  const byBase = new Map(pairs.map((paths) => [pairBase(paths.zh), paths]));
  const errors = [];
  for (const paths of pairs) {
    const missing = [paths.zh, paths.en, paths.meta].filter((file) => !existsSync(resolve(root, file)));
    if (missing.length > 0) {
      errors.push(
        `${paths.zh}: incomplete pair — missing ${missing.join(', ')} (pairs merge whole: both languages plus the .i18n.yaml record)`,
      );
      continue;
    }
    let en;
    let zh;
    try {
      en = analyse(readText(root, paths.en), new Set([switcherTarget(paths.en, paths.zh)]), paths.en);
      zh = analyse(readText(root, paths.zh), new Set([switcherTarget(paths.zh, paths.en)]), paths.zh);
    } catch (error) {
      errors.push(`${paths.zh} ↔ ${paths.en}: ${error.message}`);
      continue;
    }
    const recorded = parseRecord(readText(root, paths.meta));
    if (recorded === undefined) {
      errors.push(`${paths.meta}: malformed consistency record (expected \`/<section path>:\` plus \`  en:\` and \`  zh:\` 16-hex lines)`);
    } else {
      let current;
      try {
        current = computeRecord(paths, en, zh);
      } catch (error) {
        errors.push(`${paths.zh} ↔ ${paths.en}: ${error.message}`);
      }
      if (current !== undefined) {
        const changes = [];
        for (const [key, hashes] of current) {
          const confirmed = recorded.get(key);
          const sides = ['en', 'zh'].filter((side) => confirmed?.[side] !== hashes[side]);
          if (confirmed === undefined) changes.push(`section ${key} has unconfirmed translated content`);
          else if (sides.length > 0) changes.push(`section ${key} changed since confirmation (${sides.join(', ')})`);
        }
        for (const key of recorded.keys())
          if (!current.has(key)) changes.push(`section ${key} is recorded but no longer has translated content`);
        const drift = changes.map(
          (message) =>
            `${paths.meta}: out of sync — ${message} (bring the other language side along, then re-record: node scripts/verify-translation-pairing.mjs --write ${paths.zh})`,
        );
        errors.push(...drift);
        if (drift.length === 0 && renderRecord(paths, current) !== (readText(root, paths.meta) ?? '').replace(/\r\n/gu, '\n'))
          errors.push(`${paths.meta}: not in canonical form (re-record with --write)`);
      }
    }
    if (zh.switcher === undefined) errors.push(`${paths.zh}: missing language switcher — no link to ${basename(paths.en)}`);
    if (en.switcher === undefined) errors.push(`${paths.en}: missing language switcher — no link back to ${basename(paths.zh)}`);
    errors.push(...structureDiff(en.signature, zh.signature).map((divergence) => `${paths.zh} ↔ ${paths.en}: ${divergence}`));
    errors.push(...localeViolations(en, paths.en, 'en', byBase), ...localeViolations(zh, paths.zh, 'zh', byBase));
  }
  if (errors.length === 0) {
    console.log(`verify-translation-pairing: ${pairs.length} pair(s) checked, all consistent.`);
    return;
  }
  console.error('verify-translation-pairing: bilingual pairing rules violated:');
  for (const message of errors) console.error(`  ${message}`);
  process.exitCode = 1;
}

function pairFor(root, anchor) {
  const name = posix.basename(anchor).replace(/\.md$/u, '');
  for (const chinese of [`${name}.md`, `${ENGLISH_DIR}${name}.md`]) {
    if (!existsSync(resolve(root, chinese))) continue;
    if (!existsSync(resolve(root, englishOf(root, chinese)))) continue;
    return pathsOf(root, chinese);
  }
  fail(`cannot record ${anchor}: no pair at ${name}.md or ${ENGLISH_DIR}${name}.md`);
}

function record(root, anchors) {
  let written = 0;
  for (const anchor of anchors) {
    const paths = pairFor(root, anchor);
    const enText = readText(root, paths.en);
    const zhText = readText(root, paths.zh);
    if (typeof enText !== 'string' || typeof zhText !== 'string') {
      fail(`cannot record ${anchor}: missing ${typeof enText === 'string' ? paths.zh : paths.en}`);
    }
    const en = analyse(enText, new Set([switcherTarget(paths.en, paths.zh)]), paths.en);
    const zh = analyse(zhText, new Set([switcherTarget(paths.zh, paths.en)]), paths.zh);
    let current;
    try {
      current = computeRecord(paths, en, zh);
    } catch (error) {
      fail(`cannot record ${anchor}: ${error.message}`);
    }
    const next = renderRecord(paths, current);
    if (next === readText(root, paths.meta)) continue;
    const record = resolve(root, paths.meta);
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, next);
    written += 1;
  }
  console.log(`verify-translation-pairing: ${written} record(s) written; run the check to validate the pair.`);
}
const fail = (message) => {
  console.error(`verify-translation-pairing: ${message}`);
  process.exit(2);
};
const anchorOf = (argument) => {
  const path = argument.replace(/\\/gu, '/').replace(/\.(?:zh\.md|en\.md|i18n\.yaml)$/u, '');
  return path.endsWith('.md') ? path : `${path}.md`;
};
function main() {
  const anchors = [];
  let mode = 'check';
  let root = REPO_ROOT;
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--root') {
      const value = argv[(index += 1)];
      if (value === undefined || value === '') fail('--root requires a directory argument');
      root = resolve(value);
    } else if (argument === '--write') mode = 'write';
    else if (argument.startsWith('--')) fail(`unknown flag: ${argument}`);
    else anchors.push(anchorOf(argument));
  }
  if (mode === 'check' && anchors.length > 0) fail('the check takes no pair paths; pass --write <pair> to re-record one');
  if (mode === 'write' && anchors.length === 0) fail('--write requires the pair(s) you confirmed (any file of a pair)');
  if (mode === 'write') record(root, anchors);
  else check(root);
}
if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) main();
