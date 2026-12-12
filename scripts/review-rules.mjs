#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const USAGE = [
  'usage: node scripts/review-rules.mjs            print the mount table held in this script',
  '       node scripts/review-rules.mjs <path>...',
  '       node scripts/review-rules.mjs --diff <base>...<head>',
  '       node scripts/review-rules.mjs --stdin',
  '',
  'options:',
  '  --diff <range>   read the paths from git diff --name-only <range>',
  '  --stdin          read the paths from stdin, one per line',
  '  --rules-changed  list the paths that decide how diffs get judged; exit 2 when any is touched',
  '  --strict         exit 1 when a path matches no mount row',
  '',
  'the mount table lives in this script; documents only point here',
].join('\n');

const MOUNT_ROWS = [
  {
    name: 'providers',
    patterns: ['src/providers/**'],
    rules: ['A04', 'A07', 'A08', 'A11', 'B01', 'B05', 'B07', 'B08', 'B12', 'C02', 'D07'],
  },
  {
    name: 'tools',
    patterns: ['src/tools/**'],
    rules: ['A07', 'A11', 'B01', 'B03', 'B07', 'C02', 'C04', 'D07'],
  },
  {
    name: 'transport',
    patterns: ['src/http.ts', 'src/pinnedFetch.ts', 'src/host.ts', 'src/deadline.ts'],
    rules: ['B03', 'B05', 'B06', 'B07', 'B08', 'C02'],
  },
  {
    name: 'client',
    patterns: ['src/client/**'],
    rules: ['A05', 'A09', 'B04', 'B09', 'C04', 'D02'],
  },
  {
    name: 'settings',
    patterns: ['src/settings.ts', 'src/catalog.ts', 'src/roles.ts'],
    rules: ['A08', 'B10', 'B12', 'D13'],
  },
  {
    name: 'credentials',
    patterns: ['src/keyring.ts', 'src/credentials.ts'],
    rules: ['B05', 'B13', 'D13'],
  },
  {
    name: 'pipeline',
    patterns: ['src/quality.ts', 'src/providerRunner.ts', 'src/providers/router.ts', 'src/health.ts', 'src/realtime.ts'],
    rules: ['A01', 'A02', 'A04', 'A10', 'A11', 'B01', 'B04', 'B05', 'B13'],
  },
  {
    name: 'gate-scripts',
    patterns: ['scripts/check-*.mjs', 'scripts/helpers/**'],
    rules: ['D04', 'D12'],
  },
  { name: 'e2e', patterns: ['e2e/**'], rules: ['B11', 'D13', 'D35'] },
  { name: 'workflows', patterns: ['.github/workflows/**'], rules: ['C06'] },
  {
    name: 'docs',
    patterns: [
      'docs/**',
      'README.md',
      'README.en.md',
      'AGENTS.md',
      'CONTRIBUTING.md',
      'CONTRIBUTING.en.md',
      'CONFIGURATION.md',
      'CONFIGURATION.en.md',
      '.github/*.md',
    ],
    rules: [],
  },
  { name: 'host-config', patterns: ['config/cordis.patch.yml'], rules: [] },
  { name: 'src', patterns: ['src/**'], rules: ['A06', 'A09', 'A10', 'D11'] },
  { name: 'config', patterns: ['config/**'], rules: ['D11'] },
  { name: 'scripts', patterns: ['scripts/**'], rules: ['A06', 'D12', 'D35'] },
  { name: 'evidence', patterns: ['src/**', 'e2e/**', 'scripts/**', 'docs/**', 'config/**', '.github/**'], rules: ['D36', 'D37'] },
];

const RULE_CHANGE_PATHS = [
  'scripts/',
  'e2e/lib/',
  '.github/',
  'AGENTS.md',
  'CONTRIBUTING.md',
  'CONTRIBUTING.en.md',
  'docs/rules/CONTRIBUTING.md',
  'docs/rules/CONTRIBUTING.en.md',
  'docs/rules/COMMIT.md',
  'docs/rules/COMMIT.en.md',
  'docs/requirements/SAFETY.md',
  'docs/requirements/SAFETY.en.md',
  'docs/rules/REVIEW.md',
  'config/',
];

const GLOB_SPECIALS = '.+()[]{}^$|\\';

function globToRegExp(pattern) {
  let out = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*' && pattern[index + 1] === '*') {
      out += pattern[index + 2] === '/' ? '(?:.*/)?' : '.*';
      index += pattern[index + 2] === '/' ? 2 : 1;
    } else if (char === '*') out += '[^/]*';
    else if (char === '?') out += '[^/]';
    else if (GLOB_SPECIALS.includes(char)) out += `\\${char}`;
    else out += char;
  }
  return new RegExp(`${out}$`, 'u');
}

const MOUNTS = MOUNT_ROWS.map((row) => ({ ...row, matchers: row.patterns.map(globToRegExp) }));

const HIGH_RISK_PATTERNS = [
  'src/http.ts',
  'src/pinnedFetch.ts',
  'src/deadline.ts',
  'src/host.ts',
  'src/keyring.ts',
  'src/credentials.ts',
  'src/client/**',
  'src/quality.ts',
  'src/providerRunner.ts',
  'src/routes.ts',
  'src/health.ts',
  'src/realtime.ts',
  'src/cache.ts',
  'src/cacheKey.ts',
  'src/quota.ts',
  'src/quotaStore.ts',
  'src/routing.ts',
  'src/providers/**',
  'src/tools/**',
  'src/settings.ts',
  'src/catalog.ts',
  'src/roles.ts',
  'scripts/check-*.mjs',
  'scripts/review-rules.mjs',
  'scripts/helpers/**',
  'scripts/routing-tables/**',
  'scripts/fetch-safety/**',
  'scripts/provider-contract/**',
  'scripts/publish-release.mjs',
  'scripts/release-notes.mjs',
  '.github/workflows/**',
  'docs/rules/**',
  'config/**',
];

const HIGH_RISK_MATCHERS = HIGH_RISK_PATTERNS.map(globToRegExp);

function mountsOf(file) {
  return MOUNTS.filter((mount) => mount.matchers.some((matcher) => matcher.test(file)));
}

function ruleCodesOf(mounts) {
  return [...new Set(mounts.flatMap((mount) => mount.rules))].sort();
}

export function isRuleChangePath(file) {
  return RULE_CHANGE_PATHS.some((entry) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry));
}

export function isHighRiskPath(file) {
  return HIGH_RISK_MATCHERS.some((matcher) => matcher.test(file));
}

function normalizePath(entry) {
  const bare = entry.trim().replace(/^"|"$/gu, '');
  if (bare === '') return null;
  const posix = bare.replaceAll('\\', '/');
  const local = posix.startsWith('/') || /^[A-Za-z]:\//u.test(posix) ? relative(ROOT, posix).replaceAll('\\', '/') : posix;
  const trimmed = local.replace(/^\.\//u, '');
  return trimmed === '' || trimmed.startsWith('..') ? null : trimmed;
}

function gitPaths(range) {
  return execFileSync('git', ['diff', '--name-only', range], { cwd: ROOT, encoding: 'utf8' }).split(/\r?\n/u);
}

async function stdinPaths() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').split(/\r?\n/u);
}

async function listFiles(options) {
  let raw;
  if (options.diff !== null) {
    try {
      raw = gitPaths(options.diff);
    } catch (error) {
      console.error(`review-rules: git diff --name-only ${options.diff} failed: ${error.message}`);
      process.exitCode = 1;
      return null;
    }
  } else if (options.stdin) {
    raw = await stdinPaths();
  } else {
    raw = options.paths;
  }
  const files = new Set();
  for (const entry of raw) {
    const file = normalizePath(entry);
    if (file !== null) files.add(file);
  }
  return [...files].sort();
}

function formatRules(codes) {
  return codes.length === 0 ? 'none (read the how-to-read section)' : codes.join(' ');
}

function reportMounts(files, strict) {
  const unmatched = [];
  for (const file of files) {
    const mounts = mountsOf(file);
    if (mounts.length === 0) {
      unmatched.push(file);
      continue;
    }
    console.log(file);
    console.log(`  groups: ${mounts.map((mount) => mount.name).join(', ')}`);
    console.log(`  rules: ${formatRules(ruleCodesOf(mounts))}`);
  }
  if (unmatched.length > 0) {
    console.log(`unmatched: ${unmatched.length} path(s) with no row in the mount table held in this script`);
    for (const file of unmatched) console.log(`  ${file}`);
  }
  console.log(`review-rules: ${files.length} path(s), ${files.length - unmatched.length} mounted, ${unmatched.length} unmatched`);
  if (strict && unmatched.length > 0) process.exitCode = 1;
}

function reportRuleChanges(files) {
  const hits = files.filter(isRuleChangePath);
  for (const file of hits) console.log(file);
  console.error(`review-rules: ${hits.length} of ${files.length} path(s) decide how diffs get judged`);
  if (hits.length > 0) process.exitCode = 2;
}

function parseArgs(argv) {
  const options = { paths: [], diff: null, stdin: false, rulesChanged: false, strict: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--diff') {
      const range = argv[index + 1];
      if (range === undefined || range.startsWith('--')) return { error: '--diff needs a <base>...<head> range' };
      options.diff = range;
      index += 1;
    } else if (argument === '--stdin') options.stdin = true;
    else if (argument === '--rules-changed') options.rulesChanged = true;
    else if (argument === '--strict') options.strict = true;
    else if (argument.startsWith('--')) return { error: `unexpected option: ${argument}` };
    else options.paths.push(argument);
  }
  const sources = Number(options.diff !== null) + Number(options.stdin) + Number(options.paths.length > 0);
  if (sources !== 1) return { error: 'give exactly one path list: paths, --diff <range>, or --stdin' };
  if (options.rulesChanged && options.strict) return { error: '--rules-changed and --strict answer different questions' };
  return options;
}

function printMountTable() {
  for (const row of MOUNT_ROWS) console.log(`${row.patterns.join(', ')} -> ${formatRules(row.rules)}`);
}

async function main(argv) {
  if (argv.length === 0) {
    printMountTable();
    return;
  }
  const options = parseArgs(argv);
  if ('error' in options) {
    console.error(`${options.error}\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  const files = await listFiles(options);
  if (files === null) return;
  if (options.rulesChanged) reportRuleChanges(files);
  else reportMounts(files, options.strict);
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main(process.argv.slice(2));
