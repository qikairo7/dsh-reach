#!/usr/bin/env node

import { readFile, readdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const ROOT = 'src';

function label(file) {
  const local = relative(process.cwd(), file).split('\\').join('/');
  return local.startsWith('..') ? file.split('\\').join('/') : local;
}

export async function collect(roots = [ROOT]) {
  const found = [];
  const walk = async (current) => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === 'node_modules') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts')) found.push(resolve(full));
    }
  };
  for (const root of roots) {
    const info = await stat(root);
    if (info.isDirectory()) await walk(root);
    else if (root.endsWith('.ts')) found.push(resolve(root));
  }
  return [...new Set(found)].sort();
}

function signatureOf(method, file) {
  const params = method.parameters.map((param) => param.getText(file).replace(/\s+/gu, ' ').trim()).join(', ');
  const returnType = method.type === undefined ? null : method.type.getText(file).replace(/\s+/gu, ' ').trim();
  return { params, returnType };
}

export function parseClasses(source, fileName) {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const classes = [];
  const visit = (node) => {
    if (ts.isClassDeclaration(node) && node.name !== undefined) {
      const methods = new Map();
      for (const member of node.members) {
        if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)) {
          methods.set(member.name.text, signatureOf(member, file));
        }
      }
      classes.push({ name: node.name.text, methods });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return classes;
}

function differences(file, method, left, right) {
  const found = [];
  const a = left.signature;
  const b = right.signature;
  if (a.params !== b.params) {
    found.push(`${file}: ${method}() takes (${a.params}) in ${left.className} but (${b.params}) in ${right.className}; make them match`);
  }
  if (a.returnType === b.returnType) return found;
  if (a.returnType === null) {
    found.push(
      `${file}: ${method}() in ${left.className} has no return type but ${right.className} writes ${b.returnType}; make them match, do not split a token count`,
    );
  } else if (b.returnType === null) {
    found.push(
      `${file}: ${method}() in ${right.className} has no return type but ${left.className} writes ${a.returnType}; make them match, do not split a token count`,
    );
  } else {
    found.push(
      `${file}: ${method}() in ${left.className} returns ${a.returnType} but ${right.className} returns ${b.returnType}; make them match`,
    );
  }
  return found;
}

export function compareFileSignatures(file, classes) {
  const byName = new Map();
  for (const cls of classes) {
    for (const [method, signature] of cls.methods) {
      if (!byName.has(method)) byName.set(method, []);
      byName.get(method).push({ className: cls.name, signature });
    }
  }
  const problems = [];
  for (const [method, entries] of byName) {
    if (entries.length < 2) continue;
    for (let index = 1; index < entries.length; index += 1) {
      problems.push(...differences(file, method, entries[0], entries[index]));
    }
  }
  return problems;
}

export async function checkMethodSignatures(roots = [ROOT]) {
  const files = await collect(roots);
  if (files.length === 0) throw new Error(`扫描不到任何 .ts：${roots.join(', ')} 里没有源码，签名一致性不能算通过`);
  const problems = [];
  let methods = 0;
  let groups = 0;
  for (const file of files) {
    const classes = parseClasses(await readFile(file, 'utf8'), file);
    const counts = new Map();
    for (const cls of classes) {
      methods += cls.methods.size;
      for (const method of cls.methods.keys()) counts.set(method, (counts.get(method) ?? 0) + 1);
    }
    for (const count of counts.values()) if (count >= 2) groups += 1;
    problems.push(...compareFileSignatures(label(file), classes));
  }
  if (methods === 0) throw new Error('一个方法都没解析到：扫描到的 .ts 里没有类方法，签名一致性不能算通过');
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return `${groups} same-name group(s) over ${files.length} file(s), ${methods} method(s)`;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const roots = process.argv.slice(2);
  const CHECKS = [['S1', () => checkMethodSignatures(roots.length > 0 ? roots : [ROOT])]];
  let passed = 0;
  let failed = 0;
  for (const [id, run] of CHECKS) {
    try {
      const detail = await run();
      passed += 1;
      console.log(`${id} ok: ${detail}`);
    } catch (error) {
      failed += 1;
      console.error(`${id} FAIL: ${error.message}`);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped 0`);
  if (failed > 0) process.exitCode = 1;
}
