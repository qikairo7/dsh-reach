import { computeLineStarts } from 'typescript/unstable/ast/scanner';
import { readdir, readFile } from 'node:fs/promises';
import { join, posix, relative, resolve } from 'node:path';

const VERIFY_SKILL = '.agents/skills/dsh-reach-verify/SKILL.md';
const VERIFY_REFERENCES = new Set(['oracles.md', 'formal-verification.md', 'evidence.md']);

export const PUBLIC_AGENT_SKILLS = Object.freeze([
  '.agents/skills/dsh-reach-development/SKILL.md',
  '.agents/skills/dsh-reach-acceptance/SKILL.md',
  '.agents/skills/dsh-reach-docs/SKILL.md',
  '.agents/skills/dsh-reach-prose/SKILL.md',
  '.agents/skills/dsh-reach-simplify/SKILL.md',
  '.agents/skills/dsh-reach-agent-experience/SKILL.md',
  '.agents/skills/dsh-reach-explore/SKILL.md',
  '.agents/skills/dsh-reach-dependencies/SKILL.md',
  '.agents/skills/dsh-reach-architect/SKILL.md',
  '.agents/skills/dsh-reach-impact/SKILL.md',
  '.agents/skills/dsh-reach-ael/SKILL.md',
  VERIFY_SKILL,
]);

function normalizeAgentPath(raw) {
  let path = String(raw)
    .replaceAll('\\', '/')
    .replace(/\/{2,}/gu, '/');
  while (path.startsWith('./')) path = path.slice(2);
  return path;
}

export function isPublicAgentFile(raw) {
  const path = normalizeAgentPath(raw);
  for (const skill of PUBLIC_AGENT_SKILLS) {
    if (path === skill) return true;
    const prefix = `${posix.dirname(skill)}/references/`;
    if (!path.startsWith(prefix)) continue;
    const name = path.slice(prefix.length);
    return skill === VERIFY_SKILL ? VERIFY_REFERENCES.has(name) : /^[a-z0-9-]+\.md$/u.test(name);
  }
  return false;
}

export function lineStarts(text) {
  return computeLineStarts(text);
}

export function yamlCommentLines(text) {
  const hits = [];
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (/^\s*#(?!!)/u.test(line)) hits.push(index + 1);
  }
  return hits;
}

export function lineOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

export async function gateFilesUnder(root, dir, suffix) {
  const found = [];
  const entries = await readdir(join(root, dir), { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(suffix)) continue;
    found.push(relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  }
  return found.sort();
}

export async function gateLoadSources(root, files) {
  return Promise.all(files.map(async (file) => ({ file, text: await readFile(join(root, file), 'utf8') })));
}

export function rootOf(defaultRoot, argv) {
  const index = argv.indexOf('--root');
  if (index < 0) return defaultRoot;
  const value = argv[index + 1];
  if (value === undefined || value === '') {
    console.error('--root requires a directory argument');
    process.exit(2);
  }
  return resolve(value);
}

export const JSON_BODY = JSON.stringify({
  code: 0,
  message: 'ok',
  results: [],
  items: [],
  success: true,
  data: { results: [], web: [], news: [] },
  Code: 0,
  Message: 'success',
  Data: { Items: [] },
});

export class Skipped extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Skipped';
  }
}

export function ok(condition, message) {
  if (condition !== true) throw new Error(message);
}

export function same(actual, expected, message) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) throw new Error(`${message}: expected ${right}, got ${left}`);
}

export function equal(actual, expected, message) {
  if (Object.is(actual, expected) !== true) throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
}

export const OFFLINE_FETCH_STUB = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

export function createInvariantRegistry() {
  const checks = [];
  return {
    checks,
    invariant(id, body) {
      checks.push({ id, body });
    },
    asEntries() {
      return checks.map(({ id, body }) => [id, body]);
    },
  };
}

export async function withRecordingFetch(fn, { responder } = {}) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      redirect: init?.redirect,
    });
    if (responder !== undefined) return responder(url, init, calls.length - 1);
    return new Response(JSON_BODY, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const value = await fn(calls);
    return { calls, value };
  } finally {
    globalThis.fetch = original;
  }
}

function firstLine(error) {
  return String(error?.message ?? error).split('\n')[0];
}

function propertyDetails(error) {
  const message = String(error?.message ?? error);
  const details = message
    .split('\n')
    .filter((line) => line.startsWith('Property failed') || line.startsWith('Counterexample:'))
    .join(' | ');
  return details.length > 0 ? details : message;
}

export async function runChecks(entries, options = {}) {
  const { note = 'none', failure = 'first', skip = false, failStream = 'log' } = options;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const [id, run] of entries) {
    try {
      const detail = await run();
      passed += 1;
      if (note === 'paren') console.log(`${id} ok${detail === undefined ? '' : ` (${detail})`}`);
      else if (note === 'colon') console.log(`${id} ok: ${detail}`);
      else console.log(`${id} ok`);
    } catch (error) {
      if (skip && error instanceof Skipped) {
        skipped += 1;
        console.log(`${id} SKIP: ${error.message}`);
        continue;
      }
      failed += 1;
      const message =
        failure === 'full' ? String(error?.message ?? error) : failure === 'property' ? propertyDetails(error) : firstLine(error);
      const line = `${id} FAIL: ${message}`;
      if (failStream === 'error') console.error(line);
      else console.log(line);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
  if (failed > 0) process.exitCode = 1;
}

export function isRetiredAdapterPath(raw) {
  const path = posix.normalize(String(raw).replaceAll('\\', '/'));
  return /^(?:(?:src|dist)\/)?(?:providers\/(?:x|xhs)\.[^/]+$|tools\/(?:x|xhs)(?:\/|$))/iu.test(path);
}

export async function assertNoRetiredAdapterPaths(root) {
  const removed = (await readdir(resolve(root, 'src'), { recursive: true }))
    .map((file) => `src/${String(file).replaceAll('\\', '/')}`)
    .filter(isRetiredAdapterPath);
  if (removed.length > 0) throw new Error(`已移除的专用适配器仍在工作树：${removed.join(', ')}`);
}
