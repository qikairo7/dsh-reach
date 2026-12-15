#!/usr/bin/env node

import { access, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import { lineOf, yamlCommentLines } from './gates-lib.mjs';
import { parseModule } from './module-syntax.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['scripts', 'src', 'internal/gates', 'internal/publish', '.github', 'e2e'];
const YAML_FILE = /\.ya?ml$/u;
const SCANNED_FILE = /\.(?:js|mjs|ts|ya?ml)$/u;
const SYNTAX_ROOTS = ['scripts', 'internal/publish', 'e2e'];
const JS_FILE = /\.(?:js|mjs)$/u;
const LIST_FLAG = '--list';
const YAML_EXEMPT = /^\.i18n\//u;
const DEFAULT_PARSE_FILE = 'source.ts';

export function scanText(text, file = DEFAULT_PARSE_FILE) {
  const { parsed, starts } = parseModule(text, file);
  const hits = new Set();
  let shebangEnd = 0;
  if (text.startsWith('#!')) {
    const lineEnd = text.indexOf('\n');
    shebangEnd = lineEnd < 0 ? text.length : lineEnd;
  }
  for (const comment of parsed.comments) {
    if (comment.start < shebangEnd) continue;
    const first = lineOf(starts, comment.start);
    const last = lineOf(starts, Math.max(comment.start, comment.end - 1));
    for (let line = first; line <= last; line += 1) hits.add(line);
  }
  return [...hits].sort((left, right) => left - right);
}

export function scanYamlText(text, file = '') {
  if (YAML_EXEMPT.test(file)) return [];
  return yamlCommentLines(text);
}

const exists = (dir) =>
  access(dir).then(
    () => true,
    () => false,
  );

async function collect(dir) {
  if (!(await exists(dir))) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await collect(full)));
    else if (SCANNED_FILE.test(entry.name)) files.push(full);
  }
  return files;
}

function label(full) {
  const local = relative(ROOT, full).replaceAll('\\', '/');
  return local.startsWith('..') ? full.replaceAll('\\', '/') : local;
}

function listTargets(argv) {
  return argv.includes(LIST_FLAG) ? argv.filter((argument) => !argument.startsWith('--')) : [];
}

async function collectTargets(targets) {
  const files = [];
  for (const target of targets) {
    const full = resolve(process.cwd(), target);
    const info = await stat(full);
    if (info.isDirectory()) files.push(...(await collect(full)));
    else files.push(full);
  }
  return files;
}

function syntaxTargets(scanned) {
  return scanned.filter(({ path }) => JS_FILE.test(path) && SYNTAX_ROOTS.some((root) => path.startsWith(`${root}/`)));
}

function launchNodeCheck(file) {
  return new Promise((settle) => {
    const child = spawn(process.execPath, ['--check', file.full], { stdio: 'inherit' });
    child.on('close', (status) => settle(status));
    child.on('error', () => settle(null));
  });
}

async function runSyntaxChecks(files) {
  const failures = [];
  let next = 0;
  async function lane() {
    while (next < files.length) {
      const file = files[next];
      next += 1;
      if ((await launchNodeCheck(file)) !== 0) failures.push(file.path);
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, files.length) }, () => lane()));
  return failures.sort();
}

function reportSyntax(failures, syntaxCheckCount, quietSuccess) {
  if (failures.length > 0) {
    console.error(`syntax check failed: ${failures.length} file(s)`);
    return 1;
  }
  if (!quietSuccess) console.log(`syntax ok: ${syntaxCheckCount} files`);
  return 0;
}

function syntaxDiagnostic({ path, message }) {
  return message.includes(path) ? message : `${path}: ${message}`;
}

async function main() {
  const listMode = process.argv.includes(LIST_FLAG);
  const targets = listTargets(process.argv.slice(2));
  const files = [];
  if (targets.length > 0) {
    try {
      files.push(...(await collectTargets(targets)));
    } catch (error) {
      console.error(`no-comments: ${error.message}`);
      process.exitCode = 2;
      return;
    }
  } else {
    for (const root of ROOTS) {
      try {
        files.push(...(await collect(resolve(ROOT, root))));
      } catch {
        continue;
      }
    }
  }
  const scanned = [...new Set(files)]
    .map((file) => ({ path: label(file), full: file }))
    .sort((left, right) => left.path.localeCompare(right.path));
  const lines = [];
  let totalLines = 0;
  let filesWithHits = 0;
  const syntaxErrors = new Map();
  for (const file of scanned) {
    const text = await readFile(file.full, 'utf8');
    let found;
    if (YAML_FILE.test(file.full)) {
      found = scanYamlText(text, file.path);
    } else {
      try {
        found = scanText(text, file.path);
      } catch (error) {
        syntaxErrors.set(file.path, String(error?.message ?? error));
        continue;
      }
    }
    if (found.length === 0) continue;
    filesWithHits += 1;
    totalLines += found.length;
    for (const line of found) {
      lines.push(
        listMode
          ? `${file.path}:${line}`
          : `::error file=${file.path},line=${line}::comment not allowed: express intent through names, functions, and types`,
      );
    }
  }
  for (const line of lines) console.log(line);
  for (const [path, message] of syntaxErrors) console.error(`syntax error: ${syntaxDiagnostic({ path, message })}`);
  if (!listMode) {
    console.log(`no-comments: scanned ${scanned.length} file(s), found ${totalLines} comment line(s) in ${filesWithHits} file(s)`);
  }
  const syntaxFiles = syntaxTargets(scanned);
  const nodeFailures = await runSyntaxChecks(syntaxFiles.filter(({ path }) => !syntaxErrors.has(path)));
  for (const path of nodeFailures) if (!syntaxErrors.has(path)) syntaxErrors.set(path, path);
  const syntaxStatus = reportSyntax([...syntaxErrors.keys()], syntaxFiles.length, listMode);
  if (syntaxStatus > 0 || (!listMode && totalLines > 0)) process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
