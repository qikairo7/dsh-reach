#!/usr/bin/env node

import { access, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const javascriptRoots = ['scripts', 'internal/publish', 'e2e'];

export const checkConcurrencyLimit = 8;

function launchNodeCheck(file) {
  return new Promise((settle) => {
    const child = spawn(process.execPath, ['--check', file], { stdio: 'inherit' });
    child.on('close', (status) => settle({ status }));
    child.on('error', () => settle({ status: null }));
  });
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
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) files.push(full);
  }
  return files;
}

export async function checkFiles(files, launch = launchNodeCheck, limit = checkConcurrencyLimit) {
  const failures = [];
  let next = 0;
  const runLane = async () => {
    while (next < files.length) {
      const file = files[next];
      next += 1;
      const { status } = await launch(file);
      if (status !== 0) failures.push({ file: relative(process.cwd(), file), output: `exit code ${String(status)}` });
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, files.length) }, runLane));
  return failures.sort((one, other) => (one.file < other.file ? -1 : one.file > other.file ? 1 : 0));
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const files = [];
  for (const root of javascriptRoots) files.push(...(await collect(root)));
  const nonJavaScript = files.filter((file) => !/\.(?:js|mjs)$/u.test(file));
  if (nonJavaScript.length > 0) {
    throw new Error(
      `node --check parses .ts as JavaScript and exits 0 on real syntax errors, so only .js/.mjs are checked here: ${nonJavaScript.join(', ')}`,
    );
  }
  const failures = await checkFiles(files.sort());
  if (failures.length > 0) {
    console.error(`syntax check failed: ${failures.length} file(s)`);
    for (const failure of failures) console.error(`- ${failure.file}: ${failure.output}`);
    process.exitCode = 1;
  } else {
    console.log(`syntax ok: ${files.length} files`);
  }
}
