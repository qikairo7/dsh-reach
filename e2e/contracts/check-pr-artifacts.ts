import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { createInvariantRegistry, runChecks } from '../../scripts/gates-lib.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const REPO = 'qikairo7/dsh-reach';
const REPO_ID = 1495172634;
const BOT = 'github-actions[bot]';
const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const NEXT = 'c'.repeat(40);
const RUN_ID = 420;
const ATTEMPT = 2;
const NUMBER = 42;
const UI_RUN_ID = 422;
const AGENT_RUN_ID = 425;
const TSX = import.meta.resolve('tsx');
const { invariant, asEntries } = createInvariantRegistry();
const liveServers = new Set<ChildProcess>();
process.on('exit', () => {
  for (const server of liveServers) server.kill('SIGKILL');
});

type JsonObject = Record<string, unknown>;
type RunResult = { status: number | null; stdout: string; stderr: string };
type ServerHandle = {
  url: string;
  log: string;
  published: string;
  stderr: () => string;
  process: ReturnType<typeof spawn>;
  close: () => void;
};
type WorkflowResult = RunResult & { dir: string; runnerTemp: string; outputPath: string; summaryPath: string };

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseObject(value: string): JsonObject {
  const parsed: unknown = JSON.parse(value);
  assert.ok(isRecord(parsed), 'expected JSON object');
  return parsed;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value), 'utf8');
}

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

function makePng(width: number, height: number, seed: number): Buffer {
  const image = new PNG({ width, height });
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = (seed * 17 + index) & 255;
    image.data[index + 1] = (seed * 31 + index) & 255;
    image.data[index + 2] = (seed * 47 + index) & 255;
    image.data[index + 3] = 255;
  }
  return PNG.sync.write(image);
}

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function gitCommit(cwd: string, message: string): string {
  git(cwd, ['add', '-A']);
  git(cwd, ['-c', 'user.name=Contract', '-c', 'user.email=contract@example.invalid', 'commit', '-m', message]);
  return git(cwd, ['rev-parse', 'HEAD']).trim();
}

function writeFileAt(root: string, relative: string, content: string | Buffer): void {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function makeTempGitRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-pr-git-'));
  git(root, ['init']);
  writeFileAt(root, 'README.md', '# Base\n');
  gitCommit(root, 'base');
  return root;
}

function envFor(fakeBin: string, extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === 'path' || lower === 'node_options') continue;
    env[key] = value;
  }
  const currentPath = process.env.Path ?? process.env.PATH ?? '';
  env.PATH = `${fakeBin}${delimiter}${currentPath}`;
  env.NODE_OPTIONS = `--require ${join(fakeBin, 'gh-shim.cjs').replaceAll('\\', '/')}`;
  env.FAKE_GH_NODE = process.execPath;
  env.GH_HOST = '127.0.0.1:9';
  return { ...env, ...extra };
}

function plainEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...extra };
}

const SERVER_SOURCE = `
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv[2];
const scenario = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
const state = structuredClone(scenario.state ?? {});
const rules = scenario.rules ?? [];
const logPath = path.join(dir, 'requests.jsonl');
const publishedPath = path.join(dir, 'published.json');
const BOT = 'github-actions[bot]';
const repo = scenario.repo ?? 'qikairo7/dsh-reach';
const prefix = '/repos/' + repo + '/';
let filesReads = 0;
let putAttempts = 0;
let putAccepted = 0;
let nextNumber = 15;
const artifacts = new Map();
const versions = new Map();
for (const item of scenario.initialArtifacts ?? []) {
  artifacts.set(item.number, structuredClone(item));
  versions.set(item.number, [{
    version: 1,
    name: item.name,
    body: item.body,
    commit_oid: item.commit_oid,
    actor: { login: BOT, id: 41898282 },
    created_at: item.created_at ?? '2026-12-21T10:06:00Z',
  }]);
  nextNumber = Math.max(nextNumber, Number(item.number) + 1);
}
function savePublished() {
  const list = Array.from(artifacts.values()).sort((a, b) => Number(a.number) - Number(b.number));
  fs.writeFileSync(publishedPath, JSON.stringify(list.map((item) => ({ ...item, versions: versions.get(item.number) }))));
}
savePublished();
function mutate(set) {
  if (!set) return;
  if (set.head !== undefined) state.pull.head.sha = set.head;
  if (set.base !== undefined) state.pull.base.sha = set.base;
  if (set.attempt !== undefined) {
    state.runs.workflow_runs[0].run_attempt = set.attempt;
    state.jobs.jobs[0].run_attempt = set.attempt;
  }
  if (set.run !== undefined) state.runs.workflow_runs[0].id = set.run;
  if (set.title !== undefined) state.pull.title = set.title;
  if (set.body !== undefined) state.pull.body = set.body;
  if (set.target !== undefined) state.pull.base.ref = set.target;
  if (set.changed !== undefined) state.pull.changed_files = set.changed;
}
function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
function record(method, url, body, rawLength) {
  fs.appendFileSync(logPath, JSON.stringify({ method, url, body, rawLength }) + '\\n');
}
function pageOf(rows, url, key) {
  const parsed = new URL(url, 'http://127.0.0.1');
  const page = Number(parsed.searchParams.get('page') ?? '1');
  const per = Number(parsed.searchParams.get('per_page') ?? '100');
  const total = rows.length;
  return { total_count: total, [key]: rows.slice((page - 1) * per, page * per) };
}
function respondRoute(res, method, url, body) {
  for (const rule of rules) {
    if (rule.type === 'route' && rule.method === method && rule.path === url) {
      const responses = rule.responses;
      if (Array.isArray(responses) && rule.sequence === true) {
        rule.index = rule.index ?? 0;
        const item = responses[Math.min(rule.index, responses.length - 1)];
        rule.index += 1;
        if (item && typeof item === 'object' && 'status' in item) return json(res, Number(item.status), item.body, item.headers ?? {});
        return json(res, 200, item);
      }
      if (responses && typeof responses === 'object' && 'status' in responses) return json(res, Number(responses.status), responses.body, responses.headers ?? {});
      return json(res, 200, responses);
    }
    if (rule.type === 'routePrefix' && rule.method === method && url.startsWith(rule.path)) {
      if (rule.status && rule.status !== 200) return json(res, Number(rule.status), rule.body ?? { message: 'error' }, rule.headers ?? {});
      return json(res, 200, rule.body);
    }
  }
  return false;
}
function parseArtifactName(url) {
  const pathname = url.split('?')[0];
  const index = pathname.indexOf('/artifacts/');
  if (index < 0) return '';
  return decodeURIComponent(pathname.slice(index + 11));
}
function isPutFailure(rule, payload, rawBody, name) {
  if (rule.type === 'putSize') {
    if (rule.name !== undefined && rule.name !== name) return false;
    const measure = rule.measure ?? 'body';
    const size = measure === 'request' ? Buffer.byteLength(rawBody) : measure === 'canonical'
      ? Buffer.byteLength(JSON.stringify({ type: payload.type, body: payload.body, commit_oid: payload.commit_oid }))
      : Buffer.byteLength(String(payload.body ?? ''));
    return size > Number(rule.max);
  }
  if (rule.type === 'putThrottle') {
    if (rule.name !== undefined && rule.name !== name) return false;
    if (rule.times !== undefined) {
      rule.used = rule.used ?? 0;
      if (rule.used >= rule.times) return false;
      rule.used += 1;
    }
    return true;
  }
  if (rule.type === 'putFail') {
    if (rule.name !== undefined && rule.name !== name) return false;
    return true;
  }
  return false;
}
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => { chunks.push(chunk); });
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = req.url ?? '/';
    let body;
    if (raw) {
      try { body = JSON.parse(raw); } catch { body = raw; }
    }
    record(req.method, url, body, Buffer.byteLength(raw));
    if (url.startsWith('/__gh/pr/')) {
      const command = decodeURIComponent(url.slice('/__gh/pr/'.length));
      for (const rule of rules) {
        if (rule.type === 'ghPrChecks' && command.startsWith('checks')) return json(res, 200, rule.body);
      }
      if (command.startsWith('checks')) {
        const rows = state.checkRuns && Array.isArray(state.checkRuns.check_runs) ? state.checkRuns.check_runs : [];
        const list = ['check', 'agent-e2e', 'ui-smoke']
          .map((name) => rows.filter((row) => row && row.name === name).sort((a, b) => Number(b.id) - Number(a.id))[0])
          .filter(Boolean)
          .map((row) => ({
            name: row.name,
            state: row.status !== 'completed' ? 'PENDING' : String(row.conclusion || 'PENDING').toUpperCase(),
          }));
        return json(res, 200, list);
      }
      if (command.startsWith('merge')) return json(res, 200, { merged: true });
      return json(res, 404, { message: 'unknown gh command' });
    }
    if (req.method === 'PUT') {
      putAttempts += 1;
      const name = parseArtifactName(url);
      const payload = body && typeof body === 'object' ? body : {};
      for (const rule of rules) {
        if (rule.type === 'mutateBeforePut' && rule.count === putAttempts) mutate(rule.set);
      }
      for (const rule of rules) {
        if (!isPutFailure(rule, payload, raw, name)) continue;
        if (rule.mutate) mutate(rule.mutate);
        const status = Number(rule.status ?? 413);
        const responseBody = rule.body ?? { message: status === 413 ? 'Request Entity Too Large' : 'error' };
        return json(res, status, responseBody, rule.headers ?? {});
      }
      for (const rule of rules) {
        if (rule.type === 'putMissingNumber') {
          if (rule.name !== undefined && rule.name !== name) continue;
          return json(res, 201, {});
        }
      }
      const existing = Array.from(artifacts.values()).find((item) => item.name === name);
      const number = existing ? existing.number : nextNumber++;
      const item = {
        number,
        name,
        type: payload.type,
        body: payload.body,
        commit_oid: payload.commit_oid,
        creator: { login: BOT, id: 41898282 },
        updated_by_actor: { login: BOT, id: 41898282 },
        created_at: '2026-12-21T10:06:00Z',
      };
      artifacts.set(number, item);
      versions.set(number, [{
        version: 1,
        name,
        body: payload.body,
        commit_oid: payload.commit_oid,
        actor: { login: BOT, id: 41898282 },
        created_at: '2026-12-21T10:06:00Z',
      }]);
      savePublished();
      putAccepted += 1;
      for (const rule of rules) {
        if (rule.type === 'mutateAfterPut' && rule.count === putAccepted) mutate(rule.set);
      }
      return json(res, 201, item);
    }
    if (url === '/__health') return json(res, 200, { ok: true });
    if (respondRoute(res, req.method, url, body) !== false) return;
    if (url.startsWith(prefix)) {
      const rest = url.slice(prefix.length);
      const pathname = rest.split('?')[0];
      if (pathname === 'pulls/' + state.pull.number) return json(res, 200, state.pull);
      const peerDetail = /^pulls\\/(\\d+)$/.exec(pathname);
      if (peerDetail && state.peers && state.peers[peerDetail[1]]) return json(res, 200, state.peers[peerDetail[1]]);
      if (pathname === 'issues/' + String(scenario.issue?.number ?? 29)) return json(res, 200, scenario.issue);
      if (pathname === 'pulls/' + state.pull.number + '/files') {
        filesReads += 1;
        for (const rule of rules) {
          if (rule.type === 'mutateAfterFilesRead' && rule.count === filesReads) mutate(rule.set);
          if (rule.type === 'filesPageOverride' && rule.page === Number(new URL(url, 'http://127.0.0.1').searchParams.get('page') ?? '1')) {
            return json(res, 200, rule.rows);
          }
        }
        return json(res, 200, pageOf(state.files ?? [], url, 'files').files);
      }
      const peerFiles = /^pulls\\/(\\d+)\\/files$/.exec(pathname);
      if (peerFiles && state.peerFiles && state.peerFiles[peerFiles[1]]) return json(res, 200, pageOf(state.peerFiles[peerFiles[1]], url, 'files').files);
      const pageRule = rules.find((rule) => rule.type === 'pageOverride' && url === rule.url || (rule.type === 'pageSuffix' && url.startsWith(rule.prefix)));
      if (pageRule) {
        if (pageRule.badTotal !== undefined) return json(res, 200, { ...pageRule.value, total_count: pageRule.badTotal });
        return json(res, 200, pageRule.value);
      }
      if (pathname === 'pulls/' + state.pull.number + '/artifacts') {
        const list = Array.from(artifacts.values()).sort((a, b) => Number(a.number) - Number(b.number));
        if (rest.includes('per_page=100')) return json(res, 200, list);
        return json(res, 200, pageOf(list, url, 'items').items);
      }
      if (pathname.startsWith('pulls/' + state.pull.number + '/artifacts/')) {
        const number = Number(pathname.slice(pathname.lastIndexOf('/') + 1));
        const item = artifacts.get(number);
        if (!item) return json(res, 404, { message: 'missing artifact' });
        return json(res, 200, { artifact: item, versions: versions.get(number), has_next_page: false });
      }
      if (state.jobs && pathname === 'actions/runs/' + state.jobs.jobs[0].run_id + '/attempts/' + state.jobs.jobs[0].run_attempt + '/jobs') {
        return json(res, 200, pageOf(state.jobs.jobs, url, 'jobs'));
      }
      if (state.runs && pathname === 'actions/workflows/check.yml/runs') {
        return json(res, 200, pageOf(state.runs.workflow_runs, url, 'workflow_runs'));
      }
      if (state.uiRuns && pathname === 'actions/workflows/ui-smoke.yml/runs') {
        return json(res, 200, pageOf(state.uiRuns.workflow_runs, url, 'workflow_runs'));
      }
      if (state.checkRuns && pathname === 'commits/' + state.pull.head.sha + '/check-runs') {
        return json(res, 200, pageOf(state.checkRuns.check_runs, url, 'check_runs'));
      }
      if (pathname === 'pulls') {
        const open = state.openPulls ?? [state.pull];
        const response = pageOf(open, url, 'items').items;
        for (const rule of rules) {
          if (rule.type === 'mutateAfterOpenPulls') {
            rule.used = (rule.used ?? 0) + 1;
            if (rule.used === rule.count) mutate(rule.set);
          }
        }
        return json(res, 200, response);
      }
      if (pathname.startsWith('contents/')) {
        const contentPath = decodeURIComponent(pathname.slice('contents/'.length));
        const found = state.contents?.[contentPath];
        if (found === undefined) return json(res, 404, { message: 'missing content' });
        return json(res, 200, found);
      }
      if (pathname.startsWith('git/blobs/')) {
        const found = state.blobs?.[pathname.slice('git/blobs/'.length)];
        if (found === undefined) return json(res, 404, { message: 'missing blob' });
        return json(res, 200, found);
      }
      if (pathname.startsWith('compare/')) {
        const found = state.compare ?? { merge_base_commit: { sha: state.pull.base.sha } };
        return json(res, 200, found);
      }
      if (pathname.startsWith('git/trees/')) {
        const found = state.trees?.[pathname.slice('git/trees/'.length)];
        if (found === undefined) return json(res, 404, { message: 'missing tree' });
        return json(res, 200, found);
      }
    }
    return json(res, 404, { message: 'not found', path: url });
  });
});
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  fs.writeFileSync(path.join(dir, 'port.txt'), String(address.port));
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.stdin.resume();
const parentPid = Number(process.env.SERVER_PARENT_PID);
const parentTimer = setInterval(() => {
  if (parentPid > 0) {
    try { process.kill(parentPid, 0); } catch { process.exit(0); }
  }
}, 2000);
parentTimer.unref();
`;

const GH_SHIM_SOURCE = `
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const isGh = ['gh', 'gh.exe'].includes(path.basename(process.execPath).toLowerCase());
if (isGh) {
  const nodePath = process.env.FAKE_GH_NODE;
  const scriptPath = path.join(path.dirname(process.execPath), 'gh-entry.cjs');
  const args = process.argv.slice(1).map((v) => path.basename(v) === 'api' || path.basename(v) === 'pr' ? path.basename(v) : v);
  const index = args.findIndex((v) => v === 'api' || v === 'pr');
  const forwarded = index >= 0 ? args.slice(index) : process.argv.slice(2);
  const stdin = fs.readFileSync(0, 'utf8');
  const result = spawnSync(nodePath, [scriptPath, ...forwarded], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    input: stdin,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  const write = (fd, data) => {
    const buffer = Buffer.from(data);
    let offset = 0;
    while (offset < buffer.length) offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
  };
  if (result.stdout) write(1, result.stdout);
  if (result.stderr) write(2, result.stderr);
  process.exit(result.status ?? 1);
}
`;

const GH_ENTRY_SOURCE = `
const fs = require('node:fs');
const http = require('node:http');
const command = process.argv[2];
const args = process.argv.slice(3);
const serverUrl = process.env.FAKE_GH_SERVER;
const input = fs.readFileSync(0, 'utf8');
let method = 'GET';
let target = '';
if (command === 'api') {
  const methodIndex = args.indexOf('--method');
  if (methodIndex >= 0) method = args[methodIndex + 1];
  target = args.find((arg) => arg.startsWith('repos/')) ?? '';
} else if (command === 'pr') {
  target = '__gh/pr/' + encodeURIComponent(args.join(' '));
  if (args[0] === 'merge') method = 'POST';
} else {
  process.stderr.write('unexpected gh command: ' + String(command) + '\\n');
  process.exit(2);
}
const url = new URL(serverUrl + '/' + target);
const request = http.request({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, method, agent: false, headers: input ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(input), 'Connection': 'close' } : { 'Connection': 'close' } }, (response) => {
  const chunks = [];
  response.on('data', (chunk) => chunks.push(chunk));
  response.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    const status = response.statusCode ?? 0;
    const headers = [];
    for (let index = 0; index < response.rawHeaders.length; index += 2) headers.push(response.rawHeaders[index] + ': ' + response.rawHeaders[index + 1]);
    const raw = 'HTTP/1.1 ' + status + ' Fake\\r\\n' + headers.join('\\r\\n') + '\\r\\n\\r\\n' + body;
    process.stdout.write(status >= 200 && status < 300 ? body : raw, () => {
      if (status >= 200 && status < 300) {
        process.exitCode = 0;
        return;
      }
      process.stderr.write('gh: HTTP ' + String(status) + '\\n', () => {
        process.exitCode = 1;
      });
    });
  });
});
request.setTimeout(30_000, () => { request.destroy(new Error('fake gh timeout')); });
request.on('error', (error) => { process.stderr.write(String(error.message) + '\\n'); process.exit(1); });
if (input) request.write(input);
request.end();
`;

function prepareFakeBin(root: string): string {
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(join(fakeBin, 'gh-shim.cjs'), GH_SHIM_SOURCE, 'utf8');
  writeFileSync(join(fakeBin, 'gh-entry.cjs'), GH_ENTRY_SOURCE, 'utf8');
  if (process.platform === 'win32') {
    const target = join(fakeBin, 'gh.exe');
    copyFileSync(process.execPath, target);
    chmodSync(target, 0o755);
  } else {
    writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${join(fakeBin, 'gh-entry.cjs')}" "$@"\n`, { mode: 0o755 });
  }
  return fakeBin;
}

function startServer(
  root: string,
  fakeBin: string,
  state: JsonObject,
  rules: readonly JsonObject[] = [],
  extra: JsonObject = {},
): ServerHandle {
  const dir = mkdtempSync(join(root, 'scenario-'));
  const serverScript = join(root, 'server.cjs');
  if (!existsSync(serverScript)) writeFileSync(serverScript, SERVER_SOURCE, 'utf8');
  writeJson(join(dir, 'scenario.json'), { repo: REPO, state, rules, ...extra });
  const child = spawn(process.execPath, [serverScript, dir], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, SERVER_PARENT_PID: String(process.pid) },
    windowsHide: true,
  });
  liveServers.add(child);
  child.once('exit', () => liveServers.delete(child));
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const portFile = join(dir, 'port.txt');
  const deadline = Date.now() + 10_000;
  let port = '';
  while (!/^[1-9]\d*$/u.test(port)) {
    if (existsSync(portFile)) port = readText(portFile).trim();
    if (/^[1-9]\d*$/u.test(port)) break;
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}: ${stderr}`);
    if (Date.now() > deadline) throw new Error(`server start timeout: ${stderr}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
  return {
    url: `http://127.0.0.1:${port}`,
    log: join(dir, 'requests.jsonl'),
    published: join(dir, 'published.json'),
    process: child,
    stderr: () => stderr,
    close: () => {
      child.kill('SIGKILL');
    },
  };
}

function runNode(args: readonly string[], cwd: string, env: Record<string, string>, timeout = 60_000): RunResult {
  const result = spawnSync(process.execPath, [...args], {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function runTs(script: string, args: readonly string[], cwd: string, env: Record<string, string>, timeout = 60_000): RunResult {
  return runNode(['--import', TSX, script, ...args], cwd, env, timeout);
}

function workflowParts(): { renderer: string; rendererBlocks: string[]; inline: string; yaml: string } {
  const yaml = readText(join(ROOT, '.github/workflows/pr-artifacts.yml')).replaceAll('\r\n', '\n');
  const lines = yaml.split('\n');
  const envLine = lines.findIndex((line) => line.trim() === 'PR_ARTIFACTS_RENDERER: |');
  assert.ok(envLine >= 0, 'workflow renderer block missing');
  const envIndent = lines[envLine].length - lines[envLine].trimStart().length;
  const blocks: string[][] = [[]];
  for (const line of lines.slice(envLine + 1)) {
    if (line.trim() === 'PR_ARTIFACTS_RENDERER_2: |') {
      blocks.push([]);
      continue;
    }
    if (line.trim() && line.length - line.trimStart().length <= envIndent) break;
    blocks[blocks.length - 1].push(line.slice(envIndent + 2));
  }
  assert.equal(blocks.length, 2, 'workflow renderer must have two blocks');
  const rendererBlocks = blocks.map((block) => `${block.join('\n')}\n`);
  const renderer = rendererBlocks.join('');
  const start = lines.findIndex((line) => line.trim() === "node <<'NODE'");
  const end = lines.findIndex((line, index) => index > start && line.trim() === 'NODE');
  assert.ok(start >= 0 && end > start, 'workflow inline node heredoc missing');
  const bodyLines = lines.slice(start + 1, end);
  const nonEmpty = bodyLines.filter((line) => line.trim());
  const indent = Math.min(...nonEmpty.map((line) => line.length - line.trimStart().length));
  return { renderer, rendererBlocks, inline: bodyLines.map((line) => line.slice(indent)).join('\n'), yaml };
}

function runWorkflow(
  root: string,
  fakeBin: string,
  handle: ServerHandle,
  event: JsonObject,
  extraEnv: Record<string, string> = {},
): WorkflowResult {
  const parts = workflowParts();
  const dir = mkdtempSync(join(root, 'workflow-'));
  const inlinePath = join(dir, 'inline.cjs');
  writeFileSync(inlinePath, parts.inline, 'utf8');
  const eventPath = join(dir, 'event.json');
  writeJson(eventPath, event);
  const runnerTemp = join(dir, 'runner');
  mkdirSync(runnerTemp, { recursive: true });
  const output = join(dir, 'output.txt');
  const summary = join(dir, 'summary.txt');
  writeFileSync(output, '', 'utf8');
  writeFileSync(summary, '', 'utf8');
  assert.equal(parts.rendererBlocks.length, 2, 'workflow renderer blocks missing');
  const first = parts.rendererBlocks[0];
  const second = parts.rendererBlocks[1];
  const env = envFor(fakeBin, {
    FAKE_GH_SERVER: handle.url,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REPOSITORY: REPO,
    GITHUB_SERVER_URL: 'https://github.com',
    RUNNER_TEMP: runnerTemp,
    GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: summary,
    PR_ARTIFACTS_RENDERER: first,
    PR_ARTIFACTS_RENDERER_2: second,
    ...extraEnv,
  });
  const clockPath = join(root, 'test-clock.mjs');
  if (!existsSync(clockPath)) {
    writeFileSync(
      clockPath,
      [
        'let offset = 0;',
        'const realNow = Date.now.bind(Date);',
        'Date.now = () => realNow() + offset;',
        'Atomics.wait = (array, index, value, timeout) => {',
        '  if (Number.isFinite(timeout) && timeout > 0) offset += Math.max(timeout, 1000);',
        '  return "ok";',
        '};',
        '',
      ].join('\n'),
      'utf8',
    );
  }
  return {
    ...runNode(['--import', pathToFileURL(clockPath).href, inlinePath], ROOT, env),
    dir,
    runnerTemp,
    outputPath: output,
    summaryPath: summary,
  };
}

function repoObject(): JsonObject {
  return { id: REPO_ID, full_name: REPO };
}

function pullLink(): JsonObject {
  const repo = repoObject();
  return { number: NUMBER, head: { sha: SHA, repo }, base: { sha: BASE, repo } };
}

function workflowRun(id: number, path: string, fields: JsonObject = {}): JsonObject {
  const repo = repoObject();
  return {
    id,
    run_attempt: ATTEMPT,
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
    event: 'pull_request',
    path,
    repository: repo,
    head_repository: repo,
    pull_requests: [pullLink()],
    ...fields,
  };
}

function checkRun(name: string, id: number, runId: number): JsonObject {
  const codeql = name === 'CodeQL';
  return {
    name,
    id,
    app: codeql ? { id: 57789, slug: 'github-advanced-security' } : { id: 15368, slug: 'github-actions' },
    details_url: codeql ? `https://github.com/${REPO}/runs/${id}` : `https://github.com/${REPO}/actions/runs/${runId}/job/${id}`,
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
  };
}

function steps(): JsonObject[] {
  const names = [
    'Check commit messages and PR title',
    'Check AEL contracts',
    'Vet AEL specification',
    'Check Lean proof',
    'Run pnpm check',
    'Run pnpm e2e',
    'E2E summary 30/30/30',
    'Audit contracts',
    'Preview the release plan',
    'Generate the release preview',
  ];
  return names.map((name) => ({
    name,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-12-21T10:01:02Z',
    completed_at: '2026-12-21T10:01:06Z',
  }));
}

function baseState(
  files: readonly JsonObject[],
  options: { withScreenshots?: boolean; withUiSmoke?: boolean; body?: string } = {},
): JsonObject {
  const repo = repoObject();
  const changed = files.map((file) => ({
    filename: file.filename,
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: '@@ -1 +1 @@\n-old\n+new',
    ...file,
  }));
  const body =
    options.body ??
    [
      'Closes #29',
      '## 变更',
      '完整显示 & 核对。',
      '## 验收证据',
      '- [x] A1 已读取设置并显示结果（见 README.md:1）',
      '## 验证',
      '- 独立子代理代码审查 已核对全部改动',
      '- `pnpm check` 退出 0',
      '- `pnpm e2e` 退出 0',
      '## 未测范围',
      '未执行发布。',
      '## 风险与回退',
      '回退本单脚本。',
    ].join('\n');
  const pull = {
    number: NUMBER,
    state: 'open',
    draft: false,
    mergeable_state: 'clean',
    title: '改进 PR 产物',
    body,
    changed_files: changed.length,
    head: { sha: SHA, repo },
    base: { sha: BASE, repo, ref: 'main' },
  };
  const run = workflowRun(RUN_ID, '.github/workflows/check.yml');
  const uiRun = workflowRun(UI_RUN_ID, '.github/workflows/ui-smoke.yml', { run_attempt: 1 });
  const job = {
    id: 701,
    name: 'check',
    run_id: RUN_ID,
    run_attempt: ATTEMPT,
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
    steps: steps(),
  };
  const checkRuns = [
    checkRun('check', 701, RUN_ID),
    checkRun('agent-e2e', 706, AGENT_RUN_ID),
    ...(options.withUiSmoke === false ? [] : [checkRun('ui-smoke', 705, UI_RUN_ID)]),
    checkRun('Analyze (actions)', 702, 421),
    checkRun('Analyze (javascript-typescript)', 703, 421),
    checkRun('CodeQL', 704, 421),
  ];
  const contents: JsonObject = {};
  if (options.withScreenshots) {
    const beforePath = 'assets/acceptance/before.png';
    const afterPath = 'assets/acceptance/after.png';
    const before = makePng(1024, 600, 1);
    const after = makePng(1024, 600, 2);
    contents[beforePath] = { type: 'file', encoding: 'base64', path: beforePath, size: before.length, content: before.toString('base64') };
    contents[afterPath] = { type: 'file', encoding: 'base64', path: afterPath, size: after.length, content: after.toString('base64') };
  }
  return {
    pull,
    runs: { workflow_runs: [run] },
    uiRuns: { workflow_runs: options.withUiSmoke === false ? [] : [uiRun] },
    jobs: { jobs: [job] },
    checkRuns: { check_runs: checkRuns },
    files: changed,
    contents,
    openPulls: [pull],
  };
}

function fullState(body?: string): JsonObject {
  return baseState(
    [{ filename: 'src/client/style.ts' }, { filename: 'assets/acceptance/before.png' }, { filename: 'assets/acceptance/after.png' }],
    { withScreenshots: true, body },
  );
}

function fullStateWithPeer(body?: string): JsonObject {
  const state = fullState(body);
  const pull = state.pull;
  assert.ok(isRecord(pull));
  const peer = structuredClone(pull);
  peer.number = 71;
  peer.title = 'peer';
  if (isRecord(peer.head)) peer.head.sha = NEXT;
  peer.changed_files = 1;
  state.openPulls = [pull, peer];
  state.peers = { '71': peer };
  state.peerFiles = {
    '71': [{ filename: 'src/client/style.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new' }],
  };
  return state;
}

function eventFor(head: string, base: string): JsonObject {
  return {
    repository: repoObject(),
    workflow_run: {
      id: RUN_ID,
      run_attempt: ATTEMPT,
      head_sha: head,
      status: 'completed',
      conclusion: 'success',
      event: 'pull_request',
      path: '.github/workflows/check.yml',
      repository: repoObject(),
      head_repository: repoObject(),
      pull_requests: [
        {
          number: NUMBER,
          head: { sha: head, repo: repoObject() },
          base: { sha: base, repo: repoObject() },
        },
      ],
    },
  };
}

function rebaseState(state: JsonObject, head: string, base: string): JsonObject {
  return parseObject(JSON.stringify(state).replaceAll(SHA, head).replaceAll(BASE, base));
}

function publishedOf(handle: ServerHandle): JsonObject[] {
  const parsed: unknown = JSON.parse(readText(handle.published));
  assert.ok(Array.isArray(parsed));
  return parsed.filter(isRecord);
}

function requestsOf(handle: ServerHandle): JsonObject[] {
  if (!existsSync(handle.log)) return [];
  return readText(handle.log)
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => parseObject(line));
}

invariant('preview-cli-real-git-plan-and-screenshots', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-pr-contract-'));
  const repo = makeTempGitRepo();
  try {
    const base = git(repo, ['rev-parse', 'HEAD']).trim();
    writeFileAt(repo, 'docs/GUIDE.md', '# Guide\n');
    const docsHead = gitCommit(repo, 'docs');
    const docsOut = join(root, 'docs-out');
    const docs = runTs(
      join(ROOT, 'scripts/pr-artifacts/preview.ts'),
      ['--base', base, '--head', docsHead, '--repo', REPO, '--out', docsOut],
      repo,
      plainEnv(),
    );
    assert.equal(docs.status, 0, docs.stderr);
    assert.deepEqual(readdirSync(docsOut).sort(), ['review-summary.md']);
    assert.match(readText(join(docsOut, 'review-summary.md')), /本地预览/u);
    const noScreenshot = join(root, 'no-screenshot');
    writeFileAt(repo, 'src/client/view.ts', 'export const view = 1;\n');
    const uiHead = gitCommit(repo, 'ui');
    const blocked = runTs(
      join(ROOT, 'scripts/pr-artifacts/preview.ts'),
      ['--base', docsHead, '--head', uiHead, '--repo', REPO, '--out', noScreenshot],
      repo,
      plainEnv(),
    );
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /无法读取截图/u);
    assert.equal(existsSync(noScreenshot), false);
    const before = makePng(1024, 600, 3);
    const after = makePng(1024, 600, 4);
    writeFileAt(repo, 'assets/acceptance/before.png', before);
    writeFileAt(repo, 'assets/acceptance/after.png', after);
    const bodyPath = join(root, 'body.md');
    const body = [
      '## 变更',
      '完整显示 <script>throw 1</script> & 核对。',
      `![变更前](https://raw.githubusercontent.com/${REPO}/${'HEAD'}/${'assets/acceptance/before.png'})`,
      `![变更后](https://raw.githubusercontent.com/${REPO}/${'HEAD'}/${'assets/acceptance/after.png'})`,
    ].join('\n');
    const fullHead = gitCommit(repo, 'ui-with-screenshots');
    writeFileSync(bodyPath, body.replaceAll('/HEAD/', `/${fullHead}/`), 'utf8');
    const out = join(root, 'full-out');
    const full = runTs(
      join(ROOT, 'scripts/pr-artifacts/preview.ts'),
      ['--base', docsHead, '--head', fullHead, '--repo', REPO, '--out', out, '--body', bodyPath],
      repo,
      plainEnv(),
    );
    assert.equal(full.status, 0, full.stderr);
    assert.deepEqual(readdirSync(out).sort(), ['behavior-diff.html', 'code-tour.html', 'review-summary.md', 'visual-diff.html']);
    const visual = readText(join(out, 'visual-diff.html'));
    assert.ok(visual.includes('data:image/png;base64,'));
    assert.ok(!visual.includes('<script>throw 1</script>'));
    const summary = readText(join(out, 'review-summary.md'));
    assert.match(summary, /本地预览/u);
    assert.ok(summary.includes(fullHead) && summary.includes(docsHead));
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});

invariant('workflow-inline-five-artifacts-review-merge-pr', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-pr-contract-'));
  const fakeBin = prepareFakeBin(root);
  const state = fullState();
  const peer = structuredClone(state.pull);
  assert.ok(isRecord(peer));
  peer.number = 71;
  peer.title = 'peer';
  if (isRecord(peer.head)) peer.head.sha = NEXT;
  peer.changed_files = 1;
  const peerFiles = [{ filename: 'src/client/style.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new' }];
  const handle = startServer(
    root,
    fakeBin,
    state,
    [
      { type: 'route', method: 'GET', path: `/repos/${REPO}/pulls/71`, responses: peer },
      { type: 'route', method: 'GET', path: `/repos/${REPO}/pulls/71/files?per_page=100&page=1`, responses: peerFiles },
    ],
    { issue: { number: 29, state: 'open', body: '## 验收标准\n- [ ] A1 读取已保存设置并显示结果' } },
  );
  const gitRepo = makeTempGitRepo();
  try {
    const base = git(gitRepo, ['rev-parse', 'HEAD']).trim();
    writeFileAt(gitRepo, 'src/client/style.ts', 'export const page = 1;\n');
    writeFileAt(gitRepo, 'assets/acceptance/before.png', makePng(1024, 600, 5));
    writeFileAt(gitRepo, 'assets/acceptance/after.png', makePng(1024, 600, 6));
    const head = gitCommit(gitRepo, 'feature');
    const body = [
      'Closes #29',
      '## 变更',
      '完整显示 & 核对。',
      '## 验收证据',
      '- [x] A1 已读取设置并显示结果（见 README.md:1）',
      '## 验证',
      `验证提交 \`${head}\``,
      '- 独立子代理代码审查 已核对全部改动',
      '- `pnpm check` 退出 0',
      '- `pnpm e2e` 退出 0',
      '## 未测范围',
      '未执行发布。',
      '## 风险与回退',
      '回退本单脚本。',
      `![变更前](https://raw.githubusercontent.com/${REPO}/${head}/assets/acceptance/before.png)`,
      `![变更后](https://raw.githubusercontent.com/${REPO}/${head}/assets/acceptance/after.png)`,
    ].join('\n');
    const withPeer = structuredClone(state);
    assert.ok(isRecord(withPeer) && Array.isArray(withPeer.openPulls));
    withPeer.openPulls = [withPeer.pull, peer];
    const patched = rebaseState(withPeer, head, base);
    const peerRebased = rebaseState(peer, head, base);
    assert.ok(isRecord(patched.pull));
    patched.pull.body = body;
    const fullHandle = startServer(
      root,
      fakeBin,
      patched,
      [
        { type: 'route', method: 'GET', path: `/repos/${REPO}/pulls/71`, responses: peerRebased },
        { type: 'route', method: 'GET', path: `/repos/${REPO}/pulls/71/files?per_page=100&page=1`, responses: peerFiles },
      ],
      { issue: { number: 29, state: 'open', body: '## 验收标准\n- [ ] A1 读取已保存设置并显示结果' } },
    );
    try {
      const event = eventFor(head, base);
      const wf = runWorkflow(root, fakeBin, fullHandle, event);
      assert.equal(wf.status, 0, wf.stderr);
      const published = publishedOf(fullHandle);
      assert.deepEqual(
        published.map((item) => item.name),
        ['Visual Diff', 'Behavior Diff', 'Code Tour', 'PR Collision Detector', 'Review Summary'],
      );
      assert.ok(
        published.every(
          (item) =>
            item.commit_oid === head &&
            isRecord(item.creator) &&
            item.creator.login === BOT &&
            isRecord(item.updated_by_actor) &&
            item.updated_by_actor.login === BOT,
        ),
      );
      const summaryBody = String(published[published.length - 1].body);
      for (const item of published.slice(0, -1)) {
        assert.ok(
          summaryBody.includes(`[${String(item.name)}](https://github.com/${REPO}/pull/${NUMBER}/artifacts/${String(item.number)})`),
        );
      }
      assert.ok(!summaryBody.includes('<script>'));
      const review = runTs(
        join(ROOT, 'scripts/pr-artifacts/review.ts'),
        [String(NUMBER)],
        ROOT,
        envFor(fakeBin, { FAKE_GH_SERVER: fullHandle.url }),
      );
      assert.equal(review.status, 0, review.stderr);
      const output = parseObject(review.stdout);
      assert.equal(output.untrusted, true);
      assert.equal(output.grantsAuthority, false);
      const artifacts = output.artifacts;
      assert.ok(Array.isArray(artifacts) && artifacts.length === 5);
      const identity = output.identity;
      assert.ok(isRecord(identity));
      assert.equal(identity.headSha, head);
      assert.equal(identity.baseSha, base);
      const identityOnly = runTs(
        join(ROOT, 'scripts/pr-artifacts/review.ts'),
        [String(NUMBER), '--identity'],
        ROOT,
        envFor(fakeBin, { FAKE_GH_SERVER: fullHandle.url }),
      );
      assert.equal(identityOnly.status, 0, identityOnly.stderr);
      const mergeRepo = join(root, 'merge-repo');
      try {
        git(root, ['clone', '--no-hardlinks', gitRepo, mergeRepo]);
        git(mergeRepo, ['checkout', '--detach', base]);
        mkdirSync(join(mergeRepo, 'scripts/pr-artifacts'), { recursive: true });
        symlinkSync(join(ROOT, 'scripts/pr-artifacts/review.ts'), join(mergeRepo, 'scripts/pr-artifacts/review.ts'), 'file');
        writeFileSync(join(mergeRepo, '.git/info/exclude'), '\n/scripts/\n', 'utf8');
        const merge = runTs(
          join(ROOT, 'scripts/helpers/merge-pr.ts'),
          [String(NUMBER), head],
          mergeRepo,
          envFor(fakeBin, { FAKE_GH_SERVER: fullHandle.url }),
        );
        assert.equal(merge.status, 0, `${merge.stdout}\n${merge.stderr}`);
        assert.match(merge.stdout, /已核对当前提交的检查和工件，未发起合并/u);
        const checkCalls = requestsOf(fullHandle)
          .map((item) => decodeURIComponent(String(item.url)))
          .filter((url) => url.startsWith('/__gh/pr/checks'));
        assert.ok(checkCalls.length > 0, 'merge-pr must read pull request checks');
        assert.ok(
          checkCalls.every((url) => !url.includes('--required')),
          JSON.stringify(checkCalls),
        );
        assert.equal(
          requestsOf(fullHandle).some(
            (item) => item.method === 'POST' && String(item.url).includes('__gh/pr/') && String(item.url).includes('merge'),
          ),
          false,
        );
      } finally {
        rmSync(mergeRepo, { recursive: true, force: true });
      }
    } finally {
      fullHandle.close();
    }
  } finally {
    handle.close();
    rmSync(gitRepo, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

function runWorkflowOn(
  state: JsonObject,
  rules: readonly JsonObject[] = [],
  eventHead?: string,
  eventBase?: string,
  eventConclusion = 'success',
): { result: WorkflowResult; handle: ServerHandle; fakeBin: string; close: () => void } {
  state = rebaseState(state, eventHead ?? SHA, eventBase ?? BASE);
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-pr-wf-'));
  const fakeBin = prepareFakeBin(root);
  const handle = startServer(root, fakeBin, state, rules);
  const pull = state.pull;
  assert.ok(isRecord(pull) && isRecord(pull.head) && isRecord(pull.base));
  const head = eventHead ?? String(pull.head.sha);
  const base = eventBase ?? String(pull.base.sha);
  const event = eventFor(head, base);
  if (isRecord(event.workflow_run)) event.workflow_run.conclusion = eventConclusion;
  return {
    result: runWorkflow(root, fakeBin, handle, event),
    handle,
    fakeBin,
    close: () => {
      handle.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function simpleState(path: string, body?: string): JsonObject {
  return baseState([{ filename: path }], { withUiSmoke: false, body });
}

function reviewWith(handle: ServerHandle, fakeBin: string, args: readonly string[] = [String(NUMBER)]): RunResult {
  return runTs(join(ROOT, 'scripts/pr-artifacts/review.ts'), args, ROOT, envFor(fakeBin, { FAKE_GH_SERVER: handle.url }));
}

invariant('workflow-pagination-full-files-and-incomplete-stops', () => {
  const docs = Array.from({ length: 100 }, (_, index) => ({
    filename: `docs/page-${index}.md`,
    status: 'added',
    additions: 1,
    deletions: 0,
    patch: '@@ -0,0 +1 @@\n+doc',
  }));
  const tail = [{ filename: 'e2e/ui-settings.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' }];
  const state = baseState([...docs, ...tail], { withUiSmoke: true });
  const okRun = runWorkflowOn(state);
  try {
    assert.equal(okRun.result.status, 0, okRun.result.stderr);
    const paths = requestsOf(okRun.handle).map((item) => String(item.url));
    assert.ok(paths.some((url) => url.includes('/pulls/42/files?per_page=100&page=2')));
    assert.ok(publishedOf(okRun.handle).some((item) => item.name === 'Review Summary'));
  } finally {
    okRun.close();
  }
  for (const rows of [docs, [...docs.slice(0, 99), tail[0]]]) {
    const bad = runWorkflowOn(structuredClone(state), [{ type: 'filesPageOverride', page: 2, rows }]);
    try {
      assert.notEqual(bad.result.status, 0);
      assert.match(bad.result.stderr, /Incomplete pull files/u);
      assert.equal(publishedOf(bad.handle).length, 0);
    } finally {
      bad.close();
    }
  }

  const paged = simpleState('src/routes.ts');
  const baseRun = workflowRun(RUN_ID, '.github/workflows/check.yml');
  const filler = Array.from({ length: 100 }, (_, index) => ({ ...structuredClone(baseRun), id: 900 + index }));
  paged.runs = { workflow_runs: [baseRun, ...filler] };
  const duplicateUrl = `/repos/${REPO}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${SHA}&per_page=100&page=2`;
  const badDuplicate = runWorkflowOn(structuredClone(paged), [
    { type: 'pageOverride', url: duplicateUrl, value: { total_count: 101, workflow_runs: [baseRun] } },
  ]);
  try {
    assert.notEqual(badDuplicate.result.status, 0);
    assert.match(badDuplicate.result.stderr, /repeated|Incomplete/u);
    assert.equal(publishedOf(badDuplicate.handle).length, 0);
  } finally {
    badDuplicate.close();
  }

  const pagedState = baseState([{ filename: 'src/app.ts' }], { withUiSmoke: true });
  assert.ok(
    isRecord(pagedState.jobs) &&
      Array.isArray(pagedState.jobs.jobs) &&
      isRecord(pagedState.runs) &&
      Array.isArray(pagedState.runs.workflow_runs) &&
      isRecord(pagedState.uiRuns) &&
      Array.isArray(pagedState.uiRuns.workflow_runs) &&
      isRecord(pagedState.checkRuns) &&
      Array.isArray(pagedState.checkRuns.check_runs),
  );
  const realJob = pagedState.jobs.jobs[0];
  const jobFillers = Array.from({ length: 100 }, (_, index) => ({
    ...structuredClone(realJob),
    id: 1000 + index,
    name: `other-${index}`,
    steps: [],
  }));
  pagedState.jobs = { jobs: [...jobFillers, realJob] };
  const realRun = pagedState.runs.workflow_runs[0];
  const runFillers = Array.from({ length: 100 }, (_, index) => ({ ...structuredClone(realRun), id: index + 1 }));
  pagedState.runs = { workflow_runs: [...runFillers, realRun] };
  const realUi = pagedState.uiRuns.workflow_runs[0];
  const uiFillers = Array.from({ length: 100 }, (_, index) => ({ ...structuredClone(realUi), id: index + 1 }));
  pagedState.uiRuns = { workflow_runs: [...uiFillers, realUi] };
  const realChecks = pagedState.checkRuns.check_runs;
  const checkFillers = Array.from({ length: 100 - realChecks.length }, (_, index) => ({
    name: 'other',
    id: 2000 + index,
    app: { slug: 'github-actions', id: 15368 },
    details_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${2000 + index}`,
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
  }));
  const older = { ...realChecks[0], id: 90, conclusion: 'cancelled', details_url: `https://github.com/${REPO}/actions/runs/40/job/90` };
  const firstCheckPage = [...checkFillers, older, ...realChecks.slice(0, -1)];
  const secondFillers = Array.from({ length: 49 }, (_, index) => ({
    ...checkFillers[0],
    id: 3000 + index,
    details_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${3000 + index}`,
  }));
  const secondCheckPage = [...secondFillers, ...realChecks.slice(-1)];
  pagedState.checkRuns = { check_runs: [...firstCheckPage, ...secondCheckPage] };
  const pagedRun = runWorkflowOn(pagedState);
  try {
    assert.equal(pagedRun.result.status, 0, pagedRun.result.stderr);
    const urls = requestsOf(pagedRun.handle).map((item) => String(item.url));
    for (const endpoint of [
      `actions/runs/${RUN_ID}/attempts/${ATTEMPT}/jobs?per_page=100&page=2`,
      'actions/workflows/check.yml/runs?event=pull_request&head_sha=' + SHA + '&per_page=100&page=2',
      'actions/workflows/ui-smoke.yml/runs?event=pull_request&head_sha=' + SHA + '&per_page=100&page=2',
      `commits/${SHA}/check-runs?per_page=100&page=2`,
    ]) {
      assert.ok(
        urls.some((url) => url.endsWith(endpoint)),
        endpoint,
      );
    }
    const review = reviewWith(pagedRun.handle, pagedRun.fakeBin);
    assert.equal(review.status, 0, review.stderr);
  } finally {
    pagedRun.close();
  }
});

invariant('workflow-drift-stops-before-every-put-and-cancelled-skips', () => {
  const fields = process.env.DSH_DRIFT_FIELD
    ? [process.env.DSH_DRIFT_FIELD]
    : ['head', 'base', 'run', 'attempt', 'title', 'body', 'target', 'changed'];
  const stages = process.env.DSH_DRIFT_STAGE ? [process.env.DSH_DRIFT_STAGE] : ['files', 'behavior', 'tour'];
  for (const field of fields) {
    for (const mutateAfter of stages) {
      const state = simpleState('src/app.ts');
      const nextValue = field === 'attempt' ? ATTEMPT + 1 : field === 'changed' ? 2 : field === 'run' ? RUN_ID + 1 : NEXT;
      const expected = mutateAfter === 'files' ? 0 : mutateAfter === 'behavior' ? 1 : 2;
      const rules =
        mutateAfter === 'files'
          ? [{ type: 'mutateAfterOpenPulls', count: 2, set: { [field]: nextValue } }]
          : [{ type: 'mutateAfterPut', count: mutateAfter === 'behavior' ? 1 : 2, set: { [field]: nextValue } }];
      const run = runWorkflowOn(state, rules);
      try {
        assert.equal(run.result.status, 0, `${field} ${mutateAfter}: ${run.result.stderr}`);
        const accepted = publishedOf(run.handle);
        assert.equal(
          accepted.length,
          expected,
          `${field} drift after ${mutateAfter}: ${JSON.stringify(requestsOf(run.handle).map((item) => `${String(item.method)} ${String(item.url)}`))} published=${JSON.stringify(accepted.map((item) => item.name))}`,
        );
        assert.ok(!accepted.some((item) => item.name === 'Review Summary'));
      } finally {
        run.close();
      }
    }
  }
  const cancelledState = simpleState('src/app.ts');
  assert.ok(
    isRecord(cancelledState.runs) && Array.isArray(cancelledState.runs.workflow_runs) && isRecord(cancelledState.runs.workflow_runs[0]),
  );
  cancelledState.runs.workflow_runs[0].conclusion = 'cancelled';
  const cancelled = runWorkflowOn(cancelledState, [], undefined, undefined, 'cancelled');
  try {
    assert.equal(cancelled.result.status, 0, cancelled.result.stderr);
    assert.equal(requestsOf(cancelled.handle).length, 0);
    assert.equal(publishedOf(cancelled.handle).length, 0);
  } finally {
    cancelled.close();
  }
});

invariant('workflow-limits-retries-and-complete-offline-copy', () => {
  const docBody = ['## 变更', '文档', '## 未测范围', '第一条' + '完整🌗&'.repeat(5_000) + '最后一条'].join('\n');
  const retryState = simpleState('README.md', docBody);
  const limit = 24_000;
  const retry = runWorkflowOn(retryState, [
    { type: 'putSize', measure: 'request', max: limit, status: 413, body: { message: 'Request Entity Too Large' } },
  ]);
  try {
    assert.equal(retry.result.status, 0, retry.result.stderr);
    const published = publishedOf(retry.handle);
    assert.ok(published.length > 3);
    assert.ok(
      published.every(
        (item) => Buffer.byteLength(JSON.stringify({ type: item.type, body: item.body, commit_oid: item.commit_oid })) <= limit,
      ),
    );
    const last = published.at(-1);
    assert.ok(last && last.name === 'Review Summary');
    const summaryParts = published.filter((item) => String(item.name).startsWith('Review Summary'));
    const text = summaryParts.map((item) => String(item.body)).join('');
    assert.ok(text.includes('最后一条'));
    assert.equal(text.split('&#38;').length - 1, 5_000);
    const review = reviewWith(retry.handle, retry.fakeBin);
    assert.equal(review.status, 0, review.stderr);
    const output = parseObject(review.stdout);
    assert.deepEqual(output.files, ['README.md']);
  } finally {
    retry.close();
  }

  const nonSize = runWorkflowOn(simpleState('README.md', docBody), [
    { type: 'putFail', status: 422, body: { errors: [{ field: 'name', code: 'too_long' }] } },
  ]);
  try {
    assert.notEqual(nonSize.result.status, 0);
    assert.equal(publishedOf(nonSize.handle).length, 0);
    const puts = requestsOf(nonSize.handle).filter((item) => item.method === 'PUT');
    assert.equal(puts.length, 1);
    assert.equal(readText(nonSize.result.outputPath), '');
  } finally {
    nonSize.close();
  }

  const throttled = runWorkflowOn(simpleState('src/app.ts'), [
    { type: 'putThrottle', name: 'Code Tour', times: 1, status: 429, headers: { 'retry-after': '0' }, body: { message: 'wait' } },
  ]);
  try {
    assert.equal(throttled.result.status, 0, throttled.result.stderr);
    const puts = requestsOf(throttled.handle).filter((item) => item.method === 'PUT');
    assert.equal(puts.filter((item) => decodeURIComponent(String(item.url)).endsWith('/Code Tour')).length, 2);
    assert.deepEqual(
      publishedOf(throttled.handle).map((item) => item.name),
      ['Behavior Diff', 'Code Tour', 'Review Summary'],
    );
  } finally {
    throttled.close();
  }

  const tooLong = runWorkflowOn(simpleState('README.md', docBody), [
    { type: 'putThrottle', name: 'Review Summary', times: 1, status: 422, body: { errors: [{ field: 'body', code: 'too_long' }] } },
  ]);
  try {
    assert.equal(tooLong.result.status, 0, tooLong.result.stderr);
    const summary = publishedOf(tooLong.handle).find((item) => item.name === 'Review Summary');
    assert.ok(summary && String(summary.body).includes('[dsh-page-bytes]: #'));
  } finally {
    tooLong.close();
  }

  const rateBudget = runWorkflowOn(simpleState('README.md', docBody), [
    { type: 'putThrottle', name: 'Review Summary', times: 1, status: 429, headers: { 'retry-after': '900' }, body: { message: 'wait' } },
  ]);
  try {
    assert.notEqual(rateBudget.result.status, 0);
    assert.match(rateBudget.result.stderr, /Rate limit/u);
    assert.equal(readText(rateBudget.result.outputPath).trim(), 'archive=true');
    assert.equal(publishedOf(rateBudget.handle).length, 0);
  } finally {
    rateBudget.close();
  }

  const offlineState = fullStateWithPeer();
  offlineState.files = [
    { filename: 'src/app.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' + '雪'.repeat(8_000) },
  ];
  if (isRecord(offlineState.pull)) {
    offlineState.pull.changed_files = 1;
    const cleanState = simpleState('README.md');
    assert.ok(isRecord(cleanState.pull));
    const cleanBody = String(cleanState.pull.body);
    offlineState.pull.body = cleanBody.replace('回退本单脚本。', `回退本单脚本。第一条${'完整🌗&'.repeat(1_200)}最后一条`);
  }
  offlineState.peerFiles = {
    '71': [{ filename: 'src/app.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+c' }],
  };
  assert.ok(isRecord(offlineState.peers));
  offlineState.openPulls = [offlineState.pull, structuredClone(offlineState.peers['71'])];
  const offline = runWorkflowOn(offlineState, [{ type: 'putSize', measure: 'request', max: 1, status: 413 }]);
  try {
    assert.notEqual(offline.result.status, 0, offline.result.stderr);
    assert.equal(
      readText(offline.result.outputPath).trim(),
      'archive=true',
      `${String(offline.result.status)} ${offline.result.stderr} puts=${JSON.stringify(
        requestsOf(offline.handle)
          .filter((item) => item.method === 'PUT')
          .map((item) => item.url),
      )}`,
    );
    assert.match(readText(offline.result.summaryPath), /pr-artifacts/u);
    const archiveDir = join(offline.result.runnerTemp, 'pr-artifacts');
    const names = readdirSync(archiveDir);
    assert.ok(
      names.includes('review-summary.md') &&
        names.includes('behavior-diff.html') &&
        names.includes('code-tour.html') &&
        names.includes('pr-collision-detector.html'),
      JSON.stringify(names),
    );
    const behaviorArchive = readText(join(archiveDir, 'behavior-diff.html'));
    assert.ok(behaviorArchive.includes('<meta name="dsh-local" content="true">'));
    const tourText = names
      .filter((name) => name.startsWith('code-tour'))
      .map((name) => readText(join(archiveDir, name)))
      .join('');
    assert.equal(tourText.split('雪').length - 1, 8_000);
    assert.ok(tourText.includes('末尾') || tourText.includes('@@'));
    const text = names
      .filter((name) => name.startsWith('review-summary'))
      .sort()
      .map((name) => readText(join(archiveDir, name)))
      .join('');
    assert.ok(text.includes('最后一条'));
    assert.equal(text.split('🌗').length - 1, 1_200);
    assert.ok(names.every((name) => !readText(join(archiveDir, name)).includes('Request Entity Too Large')));
  } finally {
    offline.close();
  }
});

invariant('ui-smoke-status-binding-pagination-and-screenshot-requirements', () => {
  const conclusionLabels: readonly (readonly [string, string])[] = [
    ['failure', '失败'],
    ['cancelled', '取消'],
    ['skipped', '跳过'],
    ['timed_out', '超时'],
    ['neutral', '未知'],
  ];
  for (const [conclusion, label] of conclusionLabels) {
    const state = baseState([{ filename: 'src/app.ts' }], { withUiSmoke: true });
    assert.ok(isRecord(state.uiRuns) && Array.isArray(state.uiRuns.workflow_runs) && isRecord(state.uiRuns.workflow_runs[0]));
    state.uiRuns.workflow_runs[0].conclusion = conclusion;
    const run = runWorkflowOn(state);
    try {
      assert.equal(run.result.status, 0, run.result.stderr);
      const summary = publishedOf(run.handle).find((item) => item.name === 'Review Summary');
      assert.ok(summary && String(summary.body).includes(label === '失败' ? '失败' : label));
    } finally {
      run.close();
    }
  }

  for (const status of ['queued', 'requested', 'waiting', 'pending']) {
    const state = baseState([{ filename: 'src/app.ts' }], { withUiSmoke: true });
    assert.ok(isRecord(state.uiRuns) && Array.isArray(state.uiRuns.workflow_runs) && isRecord(state.uiRuns.workflow_runs[0]));
    Object.assign(state.uiRuns.workflow_runs[0], { status, conclusion: null });
    const run = runWorkflowOn(state);
    try {
      assert.equal(run.result.status, 0, run.result.stderr);
      const summary = publishedOf(run.handle).find((item) => item.name === 'Review Summary');
      assert.ok(summary && String(summary.body).includes('待定（排队中）'));
    } finally {
      run.close();
    }
  }

  const wrongCases = (() => {
    const wrongSha = workflowRun(601, '.github/workflows/ui-smoke.yml', { head_sha: NEXT });
    const wrongPr = workflowRun(602, '.github/workflows/ui-smoke.yml');
    if (Array.isArray(wrongPr.pull_requests) && isRecord(wrongPr.pull_requests[0])) wrongPr.pull_requests[0].number = NUMBER + 1;
    const forkRepo = { id: 99, full_name: 'fork/project' };
    const wrongRepo = workflowRun(603, '.github/workflows/ui-smoke.yml', { repository: forkRepo });
    const wrongHeadRepo = workflowRun(604, '.github/workflows/ui-smoke.yml', { head_repository: forkRepo });
    const wrongEvent = workflowRun(605, '.github/workflows/ui-smoke.yml', { event: 'workflow_dispatch', pull_requests: [] });
    const wrongPath = workflowRun(606, '.github/workflows/other.yml');
    return [wrongSha, wrongPr, wrongRepo, wrongHeadRepo, wrongEvent, wrongPath];
  })();
  const wrongState = baseState([{ filename: 'src/app.ts' }], { withUiSmoke: true });
  wrongState.uiRuns = { workflow_runs: wrongCases };
  const wrongRun = runWorkflowOn(wrongState);
  try {
    assert.equal(wrongRun.result.status, 0, wrongRun.result.stderr);
    const summary = publishedOf(wrongRun.handle).find((item) => item.name === 'Review Summary');
    assert.ok(summary);
    assert.ok(String(summary.body).includes(`| UI Smoke | [待定（尚未创建）](https://github.com/${REPO}/commit/${SHA}/checks) |`));
    for (const id of [601, 602, 603, 604, 605, 606]) assert.ok(!String(summary.body).includes(`runs/${id}/attempts`));
  } finally {
    wrongRun.close();
  }

  const older = workflowRun(500, '.github/workflows/ui-smoke.yml', { run_attempt: 1 });
  const newer = workflowRun(501, '.github/workflows/ui-smoke.yml', { run_attempt: 3, status: 'in_progress', conclusion: null });
  const newestState = baseState([{ filename: 'src/app.ts' }], { withUiSmoke: true });
  newestState.uiRuns = { workflow_runs: [older, newer] };
  const newestRun = runWorkflowOn(newestState);
  try {
    assert.equal(newestRun.result.status, 0, newestRun.result.stderr);
    const summary = publishedOf(newestRun.handle).find((item) => item.name === 'Review Summary');
    assert.ok(
      summary && String(summary.body).includes(`| UI Smoke | [待定（进行中）](https://github.com/${REPO}/actions/runs/501/attempts/3) |`),
    );
  } finally {
    newestRun.close();
  }

  const malformed = runWorkflowOn(baseState([{ filename: 'src/app.ts' }], { withUiSmoke: true }), [
    {
      type: 'route',
      method: 'GET',
      path: `/repos/${REPO}/actions/workflows/ui-smoke.yml/runs?event=pull_request&head_sha=${SHA}&per_page=100`,
      responses: { total_count: 2, workflow_runs: [workflowRun(500, '.github/workflows/ui-smoke.yml')] },
    },
  ]);
  try {
    assert.notEqual(malformed.result.status, 0);
    assert.match(malformed.result.stderr, /Incomplete/u);
    assert.equal(publishedOf(malformed.handle).length, 0);
  } finally {
    malformed.close();
  }

  const docsNoUi = runWorkflowOn(baseState([{ filename: 'README.md' }], { withUiSmoke: false }));
  try {
    assert.equal(docsNoUi.result.status, 0, docsNoUi.result.stderr);
    const summary = publishedOf(docsNoUi.handle).find((item) => item.name === 'Review Summary');
    assert.ok(summary && String(summary.body).includes('## 检查通过') && String(summary.body).includes('| UI Smoke | 未触发 |'));
  } finally {
    docsNoUi.close();
  }

  const skippedUiState = baseState([{ filename: 'README.md' }], { withUiSmoke: true });
  assert.ok(isRecord(skippedUiState.checkRuns) && Array.isArray(skippedUiState.checkRuns.check_runs));
  const skippedUiRow = skippedUiState.checkRuns.check_runs.find((row) => isRecord(row) && row.name === 'ui-smoke');
  assert.ok(isRecord(skippedUiRow));
  skippedUiRow.conclusion = 'skipped';
  const skippedUi = runWorkflowOn(skippedUiState);
  try {
    assert.equal(skippedUi.result.status, 0, skippedUi.result.stderr);
    const summary = publishedOf(skippedUi.handle).find((item) => item.name === 'Review Summary');
    assert.ok(summary && String(summary.body).includes('## 检查不完整'));
  } finally {
    skippedUi.close();
  }

  const uiPublished = runWorkflowOn(baseState([{ filename: 'e2e/ui-settings.ts' }], { withUiSmoke: true }));
  try {
    assert.equal(uiPublished.result.status, 0, uiPublished.result.stderr);
    const artifacts = publishedOf(uiPublished.handle);
    const missingState = baseState([{ filename: 'e2e/ui-settings.ts' }], { withUiSmoke: true });
    assert.ok(isRecord(missingState.checkRuns) && Array.isArray(missingState.checkRuns.check_runs));
    missingState.checkRuns.check_runs = missingState.checkRuns.check_runs.filter((row) => isRecord(row) && row.name !== 'ui-smoke');
    const handle = startServer(dirname(uiPublished.handle.log), uiPublished.fakeBin, missingState, [], { initialArtifacts: artifacts });
    try {
      const review = reviewWith(handle, uiPublished.fakeBin);
      assert.notEqual(review.status, 0);
      assert.match(review.stderr, /拒审/u);
    } finally {
      handle.close();
    }
  } finally {
    uiPublished.close();
  }

  const mutations: readonly string[] = ['wrong-sha', 'same-image', 'small', 'duplicate-link', 'wrong-origin'];
  for (const mutation of mutations) {
    const state = fullState();
    const pull = state.pull;
    assert.ok(isRecord(pull));
    if (mutation === 'wrong-sha') pull.body = String(pull.body).replaceAll(SHA, NEXT);
    if (mutation === 'same-image')
      pull.body = `![变更前](https://raw.githubusercontent.com/${REPO}/${SHA}/assets/acceptance/before.png)\n![变更后](https://raw.githubusercontent.com/${REPO}/${SHA}/assets/acceptance/before.png)`;
    if (mutation === 'small' && isRecord(state.contents)) {
      const small = makePng(800, 600, 4);
      state.contents['assets/acceptance/before.png'] = {
        type: 'file',
        encoding: 'base64',
        path: 'assets/acceptance/before.png',
        size: small.length,
        content: small.toString('base64'),
      };
    }
    if (mutation === 'duplicate-link')
      pull.body = `${String(pull.body)}\n![变更前](https://raw.githubusercontent.com/${REPO}/${SHA}/assets/acceptance/before.png)`;
    if (mutation === 'wrong-origin') pull.body = String(pull.body).replace('https://raw.githubusercontent.com', 'https://evil.example');
    const run = runWorkflowOn(state);
    try {
      assert.notEqual(run.result.status, 0, `${mutation} must reject`);
      assert.equal(publishedOf(run.handle).length, 0);
    } finally {
      run.close();
    }
  }
});

invariant('review-refuses-untrusted-drifted-missing-and-mixed-evidence', () => {
  const state = baseState([{ filename: 'src/app.ts' }], { withUiSmoke: true });
  const published = runWorkflowOn(state);
  assert.equal(published.result.status, 0, published.result.stderr);
  const items = publishedOf(published.handle);
  assert.equal(reviewWith(published.handle, published.fakeBin).status, 0);
  published.close();

  const scenarioDir = mkdtempSync(join(tmpdir(), 'dsh-reach-pr-review-'));
  const fakeBin = prepareFakeBin(scenarioDir);
  try {
    const cases: readonly { name: string; mutate: (current: JsonObject, list: JsonObject[]) => void }[] = [
      {
        name: 'creator is not github-actions bot',
        mutate: (_current, list) => {
          const creator = list[0].creator;
          if (isRecord(creator)) creator.login = 'attacker';
        },
      },
      {
        name: 'commit_oid mismatch',
        mutate: (_current, list) => {
          list[0].commit_oid = NEXT;
        },
      },
      {
        name: 'missing required artifact',
        mutate: (_current, list) => {
          const index = list.findIndex((item) => item.name === 'Behavior Diff');
          assert.ok(index >= 0);
          list.splice(index, 1);
        },
      },
      {
        name: 'duplicate artifact name',
        mutate: (_current, list) => {
          list.push({ ...list[0], number: 999 });
        },
      },
      {
        name: 'extra stale volume on same head',
        mutate: (_current, list) => {
          list.push({ ...list[0], name: 'Review Summary 2', number: 998 });
        },
      },
      {
        name: 'modified artifact body',
        mutate: (_current, list) => {
          const body = list[0].body;
          list[0].body = String(body) + 'tampered';
        },
      },
      {
        name: 'head drifts during review',
        mutate: (current) => {
          if (isRecord(current.pull) && isRecord(current.pull.head)) current.pull.head.sha = NEXT;
        },
      },
      {
        name: 'run attempt drifts',
        mutate: (current) => {
          if (isRecord(current.runs) && Array.isArray(current.runs.workflow_runs) && isRecord(current.runs.workflow_runs[0])) {
            current.runs.workflow_runs[0].run_attempt = ATTEMPT + 1;
          }
        },
      },
      {
        name: 'ui smoke conclusion failed',
        mutate: (current) => {
          if (isRecord(current.uiRuns) && Array.isArray(current.uiRuns.workflow_runs) && isRecord(current.uiRuns.workflow_runs[0])) {
            current.uiRuns.workflow_runs[0].conclusion = 'failure';
          }
        },
      },
      {
        name: 'agent-e2e missing',
        mutate: (current) => {
          if (isRecord(current.checkRuns) && Array.isArray(current.checkRuns.check_runs)) {
            current.checkRuns.check_runs = current.checkRuns.check_runs.filter((row) => isRecord(row) && row.name !== 'agent-e2e');
          }
        },
      },
      {
        name: 'agent-e2e conclusion failed',
        mutate: (current) => {
          if (isRecord(current.checkRuns) && Array.isArray(current.checkRuns.check_runs)) {
            const row = current.checkRuns.check_runs.find((item) => isRecord(item) && item.name === 'agent-e2e');
            if (isRecord(row)) row.conclusion = 'failure';
          }
        },
      },
      {
        name: 'agent-e2e conclusion skipped',
        mutate: (current) => {
          if (isRecord(current.checkRuns) && Array.isArray(current.checkRuns.check_runs)) {
            const row = current.checkRuns.check_runs.find((item) => isRecord(item) && item.name === 'agent-e2e');
            if (isRecord(row)) row.conclusion = 'skipped';
          }
        },
      },
      {
        name: 'agent-e2e in progress',
        mutate: (current) => {
          if (isRecord(current.checkRuns) && Array.isArray(current.checkRuns.check_runs)) {
            const row = current.checkRuns.check_runs.find((item) => isRecord(item) && item.name === 'agent-e2e');
            if (isRecord(row)) {
              row.status = 'in_progress';
              row.conclusion = '';
            }
          }
        },
      },
      {
        name: 'agent-e2e head mismatch',
        mutate: (current) => {
          if (isRecord(current.checkRuns) && Array.isArray(current.checkRuns.check_runs)) {
            const row = current.checkRuns.check_runs.find((item) => isRecord(item) && item.name === 'agent-e2e');
            if (isRecord(row)) row.head_sha = NEXT;
          }
        },
      },
      {
        name: 'agent-e2e wrong app',
        mutate: (current) => {
          if (isRecord(current.checkRuns) && Array.isArray(current.checkRuns.check_runs)) {
            const row = current.checkRuns.check_runs.find((item) => isRecord(item) && item.name === 'agent-e2e');
            if (isRecord(row)) row.app = { id: 1, slug: 'other-app' };
          }
        },
      },
      {
        name: 'agent-e2e wrong job url',
        mutate: (current) => {
          if (isRecord(current.checkRuns) && Array.isArray(current.checkRuns.check_runs)) {
            const row = current.checkRuns.check_runs.find((item) => isRecord(item) && item.name === 'agent-e2e');
            if (isRecord(row)) row.details_url = `https://github.com/${REPO}/actions/runs/${AGENT_RUN_ID}/job/999999`;
          }
        },
      },
    ];
    for (const item of cases) {
      const current = structuredClone(state);
      const list = structuredClone(items);
      item.mutate(current, list);
      const handle = startServer(
        scenarioDir,
        fakeBin,
        current,
        [{ type: 'route', method: 'GET', path: `/repos/${REPO}/pulls/${NUMBER}/artifacts?per_page=4&page=1`, responses: list }],
        { initialArtifacts: list },
      );
      try {
        const review = reviewWith(handle, fakeBin);
        assert.notEqual(review.status, 0, `${item.name} unexpectedly passed`);
        assert.equal(review.stdout, '');
        assert.match(review.stderr, /拒审/u);
      } finally {
        handle.close();
      }
    }
  } finally {
    rmSync(scenarioDir, { recursive: true, force: true });
  }
});

invariant('review-legacy-cli-parses-untrusted-text-and-rejects-identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-legacy-'));
  const fakeBin = prepareFakeBin(root);
  try {
    const run = workflowRun(RUN_ID, '.github/workflows/check.yml', { run_attempt: ATTEMPT });
    const makePage = (kind: 'demo' | 'tour') =>
      [
        '<!doctype html><html lang="zh-CN"><head>',
        `<meta name="dsh-run" content="${RUN_ID}:${ATTEMPT}">`,
        `<meta name="dsh-change-summary" content="实际变动 1/1">`,
        `<title>${kind === 'demo' ? '交互演示' : '代码导览'}</title></head><body ${kind === 'demo' ? 'data-demo-page' : 'data-tour-page'}>`,
        `<main><h1>${kind === 'demo' ? '交互演示' : '代码导览'}</h1><section><h2>模块试用</h2></section><article data-${kind === 'demo' ? 'diff' : 'tour'}-item><h3>src/app.ts</h3></article></main>`,
        `<script type="application/json" id="render-data">{"meta":{"total":1,"shown":1,"localPreview":false,"summaryText":"1/1"},"items":[{"filename":"src/app.ts"}],"warnings":[]}</script>`,
        '</body></html>',
      ].join('');
    const checksBody = `## 01. Checks\n\n[查看第 ${ATTEMPT} 次运行](https://github.com/${REPO}/actions/runs/${RUN_ID}/attempts/${ATTEMPT}) · 通过`;
    const artifacts = [
      {
        number: 1,
        name: 'checks',
        type: 'generic',
        body: checksBody,
        commit_oid: SHA,
        creator: { login: BOT },
        updated_by_actor: { login: BOT },
      },
      {
        number: 2,
        name: 'demo',
        type: 'embedded_html',
        body: makePage('demo'),
        commit_oid: SHA,
        creator: { login: BOT },
        updated_by_actor: { login: BOT },
      },
      {
        number: 3,
        name: 'tour',
        type: 'embedded_html',
        body: makePage('tour'),
        commit_oid: SHA,
        creator: { login: BOT },
        updated_by_actor: { login: BOT },
      },
    ];
    const details: Record<string, unknown> = {};
    for (const item of artifacts) {
      details[String(item.number)] = {
        artifact: item,
        versions: [
          {
            version: 1,
            name: item.name,
            body: item.body,
            commit_oid: item.commit_oid,
            actor: { login: BOT },
            created_at: '2026-12-21T10:06:00Z',
          },
        ],
        has_next_page: false,
      };
    }
    const state = {
      pull: {
        number: NUMBER,
        state: 'open',
        title: 'legacy',
        body: 'legacy body',
        changed_files: 1,
        head: { sha: SHA, repo: repoObject() },
        base: { sha: BASE, repo: repoObject() },
      },
      runs: { total_count: 1, workflow_runs: [run] },
      artifacts,
    };
    const handle = startServer(root, fakeBin, state, [
      {
        type: 'route',
        method: 'GET',
        path: `/repos/${REPO}/pulls/${NUMBER}/artifacts?per_page=100`,
        responses: [artifacts.slice(0, 1), artifacts.slice(1)],
      },
      ...artifacts.map((item) => ({
        type: 'route',
        method: 'GET',
        path: `/repos/${REPO}/pulls/${NUMBER}/artifacts/${item.number}`,
        responses: details[String(item.number)],
      })),
    ]);
    try {
      const ok = reviewWith(handle, fakeBin, [String(NUMBER), '--legacy']);
      assert.equal(ok.status, 0, ok.stderr);
      const output = parseObject(ok.stdout);
      assert.equal(output.untrusted, true);
      assert.equal(output.grantsAuthority, false);
      assert.ok(isRecord(output.demo) && output.demo.title === '交互演示');
      const allGets = requestsOf(handle).every((item) => item.method === 'GET');
      assert.equal(allGets, true);
    } finally {
      handle.close();
    }

    for (const badArgs of [[], ['0'], ['-1'], ['abc'], ['42', '43']]) {
      const result = reviewWith(handle, fakeBin, badArgs);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /用法/u);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

invariant('merge-pr-refuses-dirty-pull-changed-head-and-failed-required-checks', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-reach-merge-refuse-'));
  const fakeBin = prepareFakeBin(root);
  const gitRepo = makeTempGitRepo();
  try {
    const base = git(gitRepo, ['rev-parse', 'HEAD']).trim();
    writeFileAt(gitRepo, 'README.md', '# Base\nchange\n');
    const head = gitCommit(gitRepo, 'docs');
    const checkout = join(root, 'checkout');
    git(root, ['clone', '--no-hardlinks', gitRepo, checkout]);
    git(checkout, ['checkout', '--detach', base]);
    mkdirSync(join(checkout, 'scripts/pr-artifacts'), { recursive: true });
    symlinkSync(join(ROOT, 'scripts/pr-artifacts/review.ts'), join(checkout, 'scripts/pr-artifacts/review.ts'), 'file');
    writeFileSync(join(checkout, '.git/info/exclude'), '\n/scripts/\n', 'utf8');
    const checkRules: Readonly<Record<string, readonly JsonObject[]>> = {
      'failed-check': [
        { name: 'check', state: 'FAILURE' },
        { name: 'agent-e2e', state: 'SUCCESS' },
      ],
      'failed-agent-e2e': [
        { name: 'check', state: 'SUCCESS' },
        { name: 'agent-e2e', state: 'FAILURE' },
      ],
      'missing-agent-e2e': [{ name: 'check', state: 'SUCCESS' }],
      'skipped-agent-e2e': [
        { name: 'check', state: 'SUCCESS' },
        { name: 'agent-e2e', state: 'SKIPPED' },
      ],
      'head-mismatch-agent-e2e': [
        { name: 'check', state: 'SUCCESS' },
        { name: 'agent-e2e', state: 'SUCCESS', head_sha: NEXT },
      ],
      'pending-check': [
        { name: 'check', state: 'PENDING' },
        { name: 'agent-e2e', state: 'SUCCESS' },
      ],
    };
    const modes: readonly string[] = ['dirty', 'blocked', 'draft', 'head-drift', ...Object.keys(checkRules)];
    for (const mode of modes) {
      const state = rebaseState(simpleState('README.md'), head, base);
      const pull = state.pull;
      assert.ok(isRecord(pull) && isRecord(pull.head));
      pull.body = `Closes #29\n## 变更\n说明\n## 验收证据\n- [x] A1 已验证\n## 验证\n验证提交 \`${head}\`\n- \`pnpm check\` 退出 0\n- \`pnpm e2e\` 退出 0\n## 未测范围\n未执行发布\n## 风险与回退\n回退`;
      if (mode === 'dirty') pull.mergeable_state = 'dirty';
      if (mode === 'blocked') pull.mergeable_state = 'blocked';
      if (mode === 'draft') pull.draft = true;
      if (mode === 'head-drift') {
        if (isRecord(pull.head)) pull.head.sha = NEXT;
      }
      const handle = startServer(root, fakeBin, state, checkRules[mode] ? [{ type: 'ghPrChecks', body: checkRules[mode] }] : []);
      try {
        const result = runTs(
          join(ROOT, 'scripts/helpers/merge-pr.ts'),
          [String(NUMBER), head],
          checkout,
          envFor(fakeBin, { FAKE_GH_SERVER: handle.url }),
        );
        assert.notEqual(result.status, 0, mode);
        assert.equal(
          requestsOf(handle).some((item) => item.method === 'POST' && String(item.url).includes('merge')),
          false,
        );
      } finally {
        handle.close();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

invariant('non-ui-changes-never-require-ui-smoke-and-ui-changes-do', () => {
  for (const path of ['tests/web-tools.e2e.ts', 'e2e.config.ts', 'README.md', 'src/routes.ts']) {
    const run = runWorkflowOn(baseState([{ filename: path }], { withUiSmoke: false }));
    try {
      assert.equal(run.result.status, 0, `${path}: ${run.result.stderr}`);
      const summary = publishedOf(run.handle).find((item) => item.name === 'Review Summary');
      assert.ok(summary, path);
      const body = String(summary.body);
      assert.ok(body.includes('## 检查通过'), `${path}: ${body.slice(0, 200)}`);
      assert.ok(body.includes('| UI Smoke | 未触发 |'), `${path}: ${body.slice(0, 200)}`);
      assert.ok(body.includes('| [agent-e2e]('), `${path}: ${body.slice(0, 400)}`);
      const review = reviewWith(run.handle, run.fakeBin);
      assert.equal(review.status, 0, `${path}: ${review.stderr}`);
    } finally {
      run.close();
    }
  }
  const ui = runWorkflowOn(baseState([{ filename: 'package.json' }], { withUiSmoke: false }));
  try {
    assert.equal(ui.result.status, 0, ui.result.stderr);
    const summary = publishedOf(ui.handle).find((item) => item.name === 'Review Summary');
    assert.ok(summary);
    const body = String(summary.body);
    assert.ok(!body.includes('## 检查通过'), body.slice(0, 200));
    assert.ok(body.includes('| UI Smoke | '), body.slice(0, 300));
    const review = reviewWith(ui.handle, ui.fakeBin);
    assert.notEqual(review.status, 0);
    assert.match(review.stderr, /拒审/u);
  } finally {
    ui.close();
  }
});

function hexId(seed: number): string {
  return (seed + 1).toString(16).padStart(8, '0') + 'f'.repeat(32);
}

function blobEntry(seed: number, text: string): [string, JsonObject] {
  const sha = hexId(seed);
  const data = Buffer.from(text, 'utf8');
  return [sha, { sha, encoding: 'base64', size: data.length, content: data.toString('base64') }];
}

function treeEntry(path: string, sha: string, type: 'blob' | 'tree'): JsonObject {
  return { path, mode: type === 'tree' ? '040000' : '100644', type, sha };
}

function treeObject(sha: string, entries: readonly JsonObject[]): JsonObject {
  return { sha, truncated: false, tree: entries };
}

function openPull(
  number: number,
  head: string,
  base: string,
  target: string,
  changed: number,
  headRepo: JsonObject = repoObject(),
): JsonObject {
  return {
    number,
    state: 'open',
    title: `PR ${number}`,
    head: { sha: head, repo: headRepo },
    base: { sha: base, ref: target, repo: repoObject() },
    changed_files: changed,
  };
}

function peerFile(filename: string, patch?: string): JsonObject {
  return patch === undefined
    ? { filename, status: 'modified', additions: 1, deletions: 1 }
    : { filename, status: 'modified', additions: 1, deletions: 1, patch };
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function volumeIndex(name: string): number {
  const match = / (\d+)$/u.exec(name);
  return match ? Number(match[1]) : 1;
}

function sortedVolumes(items: readonly JsonObject[], pattern: RegExp): { index: number; body: string; number: number }[] {
  return items
    .filter((item) => pattern.test(String(item.name)))
    .map((item) => ({ index: volumeIndex(String(item.name)), body: String(item.body), number: Number(item.number) }))
    .sort((left, right) => left.index - right.index);
}

function failureSummary(result: RunResult): string {
  const message = /Error: ([^\n]{1,200})/u.exec(result.stderr)?.[1] ?? result.stderr.slice(0, 200);
  return `status ${result.status}: ${message}`;
}

function restFiles(count: number): JsonObject[] {
  return Array.from({ length: count }, (_, index) => ({
    filename: `docs/page-${index}.md`,
    status: 'added',
    additions: 1,
    deletions: 0,
    patch: '@@ -0,0 +1 @@\n+doc',
  }));
}

invariant('workflow-completes-beyond-3000-files-from-git-trees', () => {
  const [readme, readmeBlob] = blobEntry(10, '# readme\n');
  const [configBlob, configBody] = blobEntry(11, 'port: 1\n');
  const [appBase, appBaseBody] = blobEntry(1, 'export const app = 1;\n');
  const [appHead, appHeadBody] = blobEntry(2, 'export const app = 2;\n');
  const [oldBlob, oldBody] = blobEntry(3, 'export const legacy = 1;\n');
  const [newBlob, newBody] = blobEntry(4, 'export const legacy = 2;\n');
  const [notesBlob, notesBody] = blobEntry(5, '# notes\n');
  const docsBlob = hexId(12);
  const emptyDocs = hexId(6);
  const fullDocs = hexId(13);
  const srcBase = hexId(7);
  const srcHead = hexId(8);
  const configTree = hexId(9);
  const rest = restFiles(3000);
  const state = baseState(rest);
  assert.ok(isRecord(state.pull));
  state.pull.changed_files = 3003;
  state.trees = Object.fromEntries([
    [
      BASE,
      treeObject(BASE, [
        treeEntry('README.md', readme, 'blob'),
        treeEntry('config', configTree, 'tree'),
        treeEntry('docs', emptyDocs, 'tree'),
        treeEntry('src', srcBase, 'tree'),
      ]),
    ],
    [
      SHA,
      treeObject(SHA, [
        treeEntry('README.md', readme, 'blob'),
        treeEntry('config', configTree, 'tree'),
        treeEntry('docs', fullDocs, 'tree'),
        treeEntry('src', srcHead, 'tree'),
      ]),
    ],
    [emptyDocs, treeObject(emptyDocs, [])],
    [
      fullDocs,
      treeObject(
        fullDocs,
        rest.map((file) => treeEntry(String(file.filename).slice('docs/'.length), docsBlob, 'blob')),
      ),
    ],
    [configTree, treeObject(configTree, [treeEntry('app.yml', configBlob, 'blob')])],
    [srcBase, treeObject(srcBase, [treeEntry('app.ts', appBase, 'blob'), treeEntry('legacy-old.ts', oldBlob, 'blob')])],
    [
      srcHead,
      treeObject(srcHead, [
        treeEntry('app.ts', appHead, 'blob'),
        treeEntry('legacy-new.ts', newBlob, 'blob'),
        treeEntry('notes.md', notesBlob, 'blob'),
      ]),
    ],
  ]);
  state.blobs = Object.fromEntries([
    [readme, readmeBlob],
    [configBlob, configBody],
    [appBase, appBaseBody],
    [appHead, appHeadBody],
    [oldBlob, oldBody],
    [newBlob, newBody],
    [notesBlob, notesBody],
  ]);
  const ok = runWorkflowOn(state);
  try {
    assert.equal(ok.result.status, 0, ok.result.stderr);
    const urls = requestsOf(ok.handle).map((item) => String(item.url));
    for (const sha of [BASE, SHA, emptyDocs, fullDocs, srcBase, srcHead]) {
      assert.ok(urls.includes(`/repos/${REPO}/git/trees/${sha}`), `tree ${sha} must be read`);
    }
    assert.equal(urls.includes(`/repos/${REPO}/git/trees/${configTree}`), false, 'unchanged directory must not be read');
    for (const sha of [appBase, appHead, oldBlob, newBlob, notesBlob]) {
      assert.ok(urls.includes(`/repos/${REPO}/git/blobs/${sha}`), `blob ${sha} must be read`);
    }
    assert.ok(urls.includes(`/repos/${REPO}/compare/${BASE}...${SHA}?per_page=1`));
    assert.equal(
      urls.some((url) => url.includes(`/pulls/${NUMBER}/files?`) && url.endsWith('page=30')),
      true,
    );
    assert.equal(
      urls.some((url) => url.includes(`/pulls/${NUMBER}/files?`) && url.endsWith('page=31')),
      false,
    );
    const published = publishedOf(ok.handle);
    const summary = published.find((item) => item.name === 'Review Summary');
    assert.ok(summary && String(summary.body).includes('- 3004 条变更路径，Git 目录中的重命名可能分别列出旧路径和新路径。'));
    const tour = published.filter((item) => /^Code Tour(?: \d+)?$/u.test(String(item.name)));
    const text = tour.map((item) => String(item.body)).join('');
    assert.equal(text.split('data-path="').length - 1, 3004);
    const expected: readonly (readonly [string, string, string])[] = [
      ['src/app.ts', 'modified', '>修改<'],
      ['src/legacy-old.ts', 'removed', '>删除<'],
      ['src/legacy-new.ts', 'added', '>新增<'],
      ['src/notes.md', 'added', '>新增<'],
    ];
    for (const [path, status, label] of expected) {
      const at = text.indexOf(`data-path="${path}"`);
      assert.ok(at > 0, `${path} must be listed`);
      const stop = text.slice(text.lastIndexOf('<details', at), text.indexOf('</details>', at));
      assert.ok(
        stop.includes(`data-status="${status}"`) && stop.includes(label) && stop.includes('文件对照'),
        `${path}: ${stop.slice(0, 400)}`,
      );
    }
    const review = reviewWith(ok.handle, ok.fakeBin);
    assert.equal(review.status, 0, review.stderr);
    const output = parseObject(review.stdout);
    const files = output.files;
    assert.ok(Array.isArray(files) && files.length === 3004);
    for (const [path] of expected) assert.ok(files.includes(path), `${path} must be reviewed`);
    const refusedState = structuredClone(state);
    if (isRecord(refusedState.trees)) delete refusedState.trees[SHA];
    const refused = startServer(dirname(ok.handle.log), ok.fakeBin, refusedState, [], { initialArtifacts: published });
    try {
      const refusal = reviewWith(refused, ok.fakeBin);
      assert.notEqual(refusal.status, 0);
      assert.match(refusal.stderr, /拒审/u);
    } finally {
      refused.close();
    }
  } finally {
    ok.close();
  }

  const cases: readonly { name: string; mutate: (current: JsonObject) => void; error: RegExp }[] = [
    {
      name: 'missing head tree',
      mutate: (current) => {
        if (isRecord(current.trees)) delete current.trees[SHA];
      },
      error: /HTTP 404|无法核对完整 Git 目录/u,
    },
    {
      name: 'truncated head tree',
      mutate: (current) => {
        const head = isRecord(current.trees) ? current.trees[SHA] : undefined;
        if (isRecord(head)) head.truncated = true;
      },
      error: /无法核对完整 Git 目录/u,
    },
    {
      name: 'changed_files above restored paths',
      mutate: (current) => {
        if (isRecord(current.pull)) current.pull.changed_files = 3010;
      },
      error: /Git 目录未覆盖全部变更或路径数与变更不符/u,
    },
    {
      name: 'blob size mismatch',
      mutate: (current) => {
        const blob = isRecord(current.blobs) ? current.blobs[appHead] : undefined;
        if (isRecord(blob)) blob.size = 1;
      },
      error: /文件内容不完整/u,
    },
  ];
  for (const item of cases) {
    const current = structuredClone(state);
    item.mutate(current);
    const bad = runWorkflowOn(current);
    try {
      assert.notEqual(bad.result.status, 0, `${item.name}: ${failureSummary(bad.result)}`);
      assert.match(bad.result.stderr, item.error, `${item.name}: ${failureSummary(bad.result)}`);
      assert.equal(publishedOf(bad.handle).length, 0, item.name);
    } finally {
      bad.close();
    }
  }
});

invariant('workflow-collision-paginates-encodes-target-excludes-fork-and-stops-on-drift', () => {
  const target = 'release/v1(ops)';
  const [readme] = blobEntry(24, '# r\n');
  const [appBase] = blobEntry(20, 'a\n');
  const [appHead] = blobEntry(21, 'b\n');
  const [renOld] = blobEntry(22, 'c\n');
  const [renNew] = blobEntry(23, 'd\n');
  const emptyDocs = hexId(30);
  const peerDocs = hexId(31);
  const srcBase = hexId(32);
  const peerSrc = hexId(33);
  const docsBlob = hexId(34);
  const peer75Head = hexId(75);
  const state = baseState([
    {
      filename: 'src/app.ts',
      additions: 2,
      deletions: 2,
      patch: '@@ -10,5 +10,5 @@\n ctx\n-old\n+new\n ctx\n ctx\n@@ -40,3 +40,3 @@\n-a\n+b\n c',
    },
    { filename: 'src/other.ts', additions: 1, deletions: 1, patch: '@@ -5 +5 @@\n-x\n+y' },
    { filename: 'src/credentials.ts', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' },
    { filename: 'docs/guide.md', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' },
  ]);
  assert.ok(isRecord(state.pull) && isRecord(state.pull.base));
  state.pull.base.ref = target;
  state.trees = Object.fromEntries([
    [
      BASE,
      treeObject(BASE, [treeEntry('README.md', readme, 'blob'), treeEntry('docs', emptyDocs, 'tree'), treeEntry('src', srcBase, 'tree')]),
    ],
    [
      peer75Head,
      treeObject(peer75Head, [
        treeEntry('README.md', readme, 'blob'),
        treeEntry('docs', peerDocs, 'tree'),
        treeEntry('src', peerSrc, 'tree'),
      ]),
    ],
    [emptyDocs, treeObject(emptyDocs, [])],
    [
      peerDocs,
      treeObject(
        peerDocs,
        Array.from({ length: 3000 }, (_, index) => treeEntry(`p-${index}.md`, docsBlob, 'blob')),
      ),
    ],
    [srcBase, treeObject(srcBase, [treeEntry('app.ts', appBase, 'blob'), treeEntry('ren-old.ts', renOld, 'blob')])],
    [peerSrc, treeObject(peerSrc, [treeEntry('app.ts', appHead, 'blob'), treeEntry('ren-new.ts', renNew, 'blob')])],
  ]);
  const p71 = openPull(71, hexId(71), BASE, target, 3);
  const p72 = openPull(72, hexId(72), hexId(50), target, 1);
  const p74 = openPull(74, hexId(74), BASE, target, 1);
  const p75 = openPull(75, peer75Head, BASE, target, 3002);
  const fork = openPull(73, hexId(73), BASE, target, 1, { id: 99, full_name: 'fork/dsh-reach' });
  const fillers = Array.from({ length: 95 }, (_, index) => openPull(100 + index, hexId(100 + index), BASE, target, 1));
  const peers = [p71, p72, p74, p75, fork, ...fillers];
  state.openPulls = [state.pull, ...peers];
  state.peers = Object.fromEntries(peers.map((pull) => [String(pull.number), structuredClone(pull)]));
  state.peerFiles = {
    '71': [
      peerFile('src/app.ts', '@@ -12,3 +12,3 @@\n-a\n+b\n c\n@@ -100 +100 @@\n-x\n+y'),
      peerFile('src/other.ts'),
      peerFile('docs/peer71.md', '@@ -0,0 +1 @@\n+p'),
    ],
    '72': [peerFile('src/app.ts', '@@ -11 +11 @@\n-a\n+b')],
    '74': [peerFile('src/settings.ts', '@@ -1 +1 @@\n-a\n+b')],
    '73': [peerFile('src/app.ts', '@@ -10 +10 @@\n-a\n+b')],
    ...Object.fromEntries(
      fillers.map((pull, index) => [String(pull.number), [peerFile(`docs/filler-${100 + index}.md`, '@@ -0,0 +1 @@\n+f')]]),
    ),
  };
  const listPage = (page: number) => `/repos/${REPO}/pulls?state=open&base=release%2Fv1%28ops%29&per_page=100&page=${page}`;
  const ok = runWorkflowOn(state);
  try {
    assert.equal(ok.result.status, 0, ok.result.stderr);
    const urls = requestsOf(ok.handle).map((item) => String(item.url));
    assert.ok(urls.includes(listPage(1)) && urls.includes(listPage(2)), 'open pulls must be read with the encoded target');
    assert.equal(urls.includes(`/repos/${REPO}/pulls/73`), false, 'fork pull detail must not be read');
    for (const sha of [peer75Head, peerDocs, peerSrc]) {
      assert.ok(urls.includes(`/repos/${REPO}/git/trees/${sha}`), `peer tree ${sha} must be read`);
    }
    assert.equal(
      urls.some((url) => url.startsWith(`/repos/${REPO}/pulls/75/files`)),
      false,
      'peer above 3000 files must not page files',
    );
    const collision = publishedOf(ok.handle).filter((item) => /^PR Collision Detector(?: \d+)?$/u.test(String(item.name)));
    assert.ok(collision.length > 0);
    const text = collision.map((item) => String(item.body)).join('');
    assert.ok(text.includes('<tr id="pair-71" data-kinds="textual shared">'));
    assert.ok(text.includes('本 PR L10-14，对方 L12-14'));
    assert.ok(
      text.includes(
        `href="https://github.com/${REPO}/blob/${BASE}/src/app.ts#L10-L14" target="_blank" rel="noreferrer"><code>src/app.ts</code></a>`,
      ),
    );
    assert.ok(text.includes('src/other.ts:未比较（缺少 patch）'));
    assert.ok(text.includes('<tr id="pair-72" data-kinds="shared">') && text.includes('src/app.ts:未比较（基线不同）'));
    assert.ok(text.includes('<tr id="pair-74" data-kinds="semantic">') && text.includes('配置与凭据 推断'));
    assert.ok(text.includes('<tr id="pair-75" data-kinds="shared">') && text.includes('src/app.ts:未比较（缺少 patch）'));
    assert.equal(text.includes('pair-73') || text.includes('>#73<'), false, 'fork pull must be excluded');
    assert.ok(text.includes('4 个在办 PR 与本 PR 有重合：共有路径 2 个（其中文档 0 个），基线行范围相交 1 处，功能域重合 1 类（推断）。'));
    assert.ok(text.includes(`列表来源 <a href="https://github.com/${REPO}/pulls?q=is%3Apr+is%3Aopen+base%3Arelease%2Fv1%28ops%29"`));
    const review = reviewWith(ok.handle, ok.fakeBin);
    assert.equal(review.status, 0, review.stderr);
  } finally {
    ok.close();
  }

  const rows = state.openPulls;
  assert.ok(Array.isArray(rows));
  const firstPage = rows.slice(0, 100).filter(isRecord);
  const compact = structuredClone(state);
  compact.openPulls = rows.slice(0, 6);
  const drift: readonly {
    name: string;
    paginated?: boolean;
    rules?: JsonObject[];
    mutate?: (current: JsonObject) => void;
    error: RegExp;
  }[] = [
    {
      name: 'repeated second page',
      paginated: true,
      rules: [{ type: 'pageOverride', url: listPage(2), value: firstPage }],
      error: /在办 PR 列表第 2 页重复，无法继续分页/u,
    },
    {
      name: 'list drifts between reads',
      rules: [{ type: 'route', method: 'GET', path: listPage(1), sequence: true, responses: [rows.slice(0, 6), rows.slice(0, 5)] }],
      error: /在办 PR 列表在读取期间发生变化，请重新生成/u,
    },
    {
      name: 'peer closes before detail',
      mutate: (current) => {
        const detail = isRecord(current.peers) ? current.peers['71'] : undefined;
        if (isRecord(detail)) detail.state = 'closed';
      },
      error: /PR #71 在读取期间发生变化，请重新生成/u,
    },
    {
      name: 'closed pull inside open list',
      mutate: (current) => {
        if (Array.isArray(current.openPulls) && isRecord(current.openPulls[1])) current.openPulls[1].state = 'closed';
      },
      error: /在办 PR 列表第 1 页含有无效记录/u,
    },
    {
      name: 'restored peer paths below changed_files',
      mutate: (current) => {
        const detail = isRecord(current.peers) ? current.peers['75'] : undefined;
        if (isRecord(detail)) detail.changed_files = 3005;
      },
      error: /还原的文件数量 3003 与 changed_files 3005 不一致/u,
    },
    {
      name: 'target with whitespace',
      mutate: (current) => {
        if (isRecord(current.pull) && isRecord(current.pull.base)) current.pull.base.ref = 'release v1';
      },
      error: /无效的目标分支/u,
    },
  ];
  for (const item of drift) {
    const current = structuredClone(item.paginated ? state : compact);
    item.mutate?.(current);
    const bad = runWorkflowOn(current, item.rules ?? []);
    try {
      assert.notEqual(bad.result.status, 0, `${item.name}: ${failureSummary(bad.result)}`);
      assert.match(bad.result.stderr, item.error, `${item.name}: ${failureSummary(bad.result)}`);
      assert.equal(publishedOf(bad.handle).length, 0, item.name);
    } finally {
      bad.close();
    }
  }
});

function busyState(lines: number, scenarios: number): JsonObject {
  const body = [
    'Closes #29',
    '## 变更',
    '完整显示 & 核对。',
    '## 行为对照',
    ...Array.from(
      { length: scenarios },
      (_, index) =>
        `- [真实观察] 场景${index + 1} | 修改前第${index + 1}项 | 修改后第${index + 1}项 | e2e/contracts/check-pr-artifacts.ts:${index + 1}`,
    ),
    '## 验收证据',
    '- [x] A1 已读取设置并显示结果（见 README.md:1）',
    '## 验证',
    '- 独立子代理代码审查 已核对全部改动',
    '- `pnpm check` 退出 0',
    '- `pnpm e2e` 退出 0',
    '## 未测范围',
    '未执行发布。',
    '## 风险与回退',
    '回退本单脚本。',
  ].join('\n');
  const big = Array.from({ length: lines }, (_, index) => `-旧${index + 1}\n+新${index + 1}`).join('\n');
  return baseState(
    [
      { filename: 'src/app.ts', additions: lines, deletions: lines, patch: `@@ -1,${lines} +1,${lines} @@\n${big}` },
      { filename: 'src/settings.ts', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' },
      {
        filename: 'tests/policy.test.ts',
        additions: 1,
        deletions: 1,
        patch: '@@ -1 +1 @@\n-const source = read("src/settings.ts")\n+const source = read("src/settings.ts");\n',
      },
    ],
    { body },
  );
}

invariant('workflow-collision-splits-30000-line-intersection-across-volumes', () => {
  const hunks = Array.from({ length: 30_000 }, (_, index) => `@@ -${index + 1} +${index + 1} @@\n-old\n+new`).join('\n');
  const state = baseState([
    { filename: 'src/app.ts', additions: 30_000, deletions: 30_000, patch: hunks },
    { filename: 'docs/guide.md', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' },
  ]);
  const peer = openPull(71, hexId(71), BASE, 'main', 1);
  state.openPulls = [state.pull, peer];
  state.peers = { '71': structuredClone(peer) };
  state.peerFiles = { '71': [peerFile('src/app.ts', '@@ -1,30000 +1,30000 @@\n ctx')] };
  const ok = runWorkflowOn(state);
  try {
    assert.equal(ok.result.status, 0, ok.result.stderr);
    const collision = sortedVolumes(publishedOf(ok.handle), /^PR Collision Detector(?: \d+)?$/u);
    assert.ok(collision.length >= 2, JSON.stringify(collision.map((volume) => volume.index)));
    const text = collision.map((volume) => volume.body).join('');
    assert.ok(text.includes('<tr id="pair-71" data-kinds="textual shared">'));
    const hits = new Set(
      Array.from(text.matchAll(/<code>src\/app\.ts<\/code><\/a> 本 PR L(\d+)，对方 L1-30000/gu), (match) => Number(match[1])),
    );
    assert.equal(hits.size, 30_000);
    assert.equal(
      Array.from(hits).reduce((left, right) => Math.min(left, right), 30_000),
      1,
    );
    assert.equal(
      Array.from(hits).reduce((left, right) => Math.max(left, right), 0),
      30_000,
    );
    const counts = Array.from(text.matchAll(/基线行范围相交 (\d+) 处/gu), (match) => Number(match[1]));
    assert.ok(counts.length === collision.length && counts.reduce((sum, count) => sum + count, 0) === 30_000, JSON.stringify(counts));
    const scopes = Array.from(text.matchAll(/本卷只列 PR #71 在 src\/app\.ts 的 (\d+) \/ 30000 条行交集/gu), (match) => Number(match[1]));
    assert.ok(scopes.length === collision.length && scopes.reduce((sum, count) => sum + count, 0) === 30_000, JSON.stringify(scopes));
    assert.deepEqual(scopes, counts);
    collision.forEach((volume) => {
      assert.ok(volume.body.includes(`<meta name="dsh-volume" content="${volume.index}/${collision.length}">`));
    });
    const review = reviewWith(ok.handle, ok.fakeBin);
    assert.equal(review.status, 0, review.stderr);
  } finally {
    ok.close();
  }
});

invariant('workflow-html-413-shrinks-relayouts-and-passes-review', () => {
  const limit = 40_000;
  const state = busyState(1_200, 80);
  const ok = runWorkflowOn(state, [
    { type: 'putSize', measure: 'request', max: limit, status: 413, body: { message: 'Request Entity Too Large' } },
  ]);
  try {
    assert.equal(ok.result.status, 0, ok.result.stderr);
    const published = publishedOf(ok.handle);
    const names = published.map((item) => String(item.name));
    for (const item of published) {
      assert.ok(
        Buffer.byteLength(JSON.stringify({ type: item.type, body: item.body, commit_oid: item.commit_oid })) <= limit,
        String(item.name),
      );
    }
    const tour = sortedVolumes(published, /^Code Tour(?: \d+)?$/u);
    const behavior = sortedVolumes(published, /^Behavior Diff(?: \d+)?$/u);
    assert.ok(tour.length >= 2 && behavior.length >= 2, JSON.stringify(names));
    const puts = requestsOf(ok.handle)
      .filter((item) => item.method === 'PUT')
      .map((item) => decodeURIComponent(String(item.url)));
    const attempts = (name: string) => puts.filter((url) => url.endsWith(`/artifacts/${name}`)).length;
    assert.ok(attempts('Behavior Diff') >= 2, JSON.stringify(puts));
    assert.ok(attempts('Code Tour') >= 2, JSON.stringify(puts));
    assert.ok(puts.length > published.length, JSON.stringify(puts));
    const summary = published.find((item) => item.name === 'Review Summary');
    assert.ok(summary);
    const limits = Array.from(
      String(summary.body).matchAll(/^\[dsh-(page|behavior|tour)-bytes\]: #(\d+)$/gmu),
      (match): readonly [string, number] => [match[1], Number(match[2])],
    );
    assert.deepEqual(limits, [
      ['behavior', 32_768],
      ['tour', 32_768],
    ]);
    const groups: readonly (readonly [ReturnType<typeof sortedVolumes>, string])[] = [
      [tour, 'Code Tour'],
      [behavior, 'Behavior Diff'],
    ];
    for (const [volumes, kind] of groups) {
      volumes.forEach((volume, position) => {
        assert.ok(volume.body.includes(`<meta name="dsh-volume" content="${volume.index}/${volumes.length}">`), `${kind} ${volume.index}`);
        assert.ok(volume.body.includes(`<meta name="dsh-kind" content="${kind}">`), `${kind} ${volume.index}`);
        if (position === 0) return;
        assert.ok(
          volume.body.includes(`href="https://github.com/${REPO}/pull/${NUMBER}/artifacts/${volumes[position - 1].number}">上一卷</a>`),
          `${kind} ${volume.index}`,
        );
      });
    }
    const tourText = tour.map((volume) => volume.body).join('');
    const added = new Set(Array.from(tourText.matchAll(/\+新(\d+)(?:\n|<\/span>)/gu), (match) => Number(match[1])));
    const removed = new Set(Array.from(tourText.matchAll(/-旧(\d+)(?:\n|<\/span>)/gu), (match) => Number(match[1])));
    assert.equal(added.size, 1_200);
    assert.equal(removed.size, 1_200);
    const behaviorText = behavior.map((volume) => volume.body).join('');
    for (let index = 1; index <= 80; index += 1) {
      assert.ok(behaviorText.includes(`场景${index}<`), `scenario ${index}`);
    }
    let crossCount = 0;
    for (const volume of tour) {
      for (const match of volume.body.matchAll(/<span>([^<]+)<span class="muted">（见第 (\d+) 卷）<\/span><\/span>/gu)) {
        crossCount += 1;
        assert.notEqual(Number(match[2]), volume.index, match[0]);
        const target = tour.find((item) => item.index === Number(match[2]));
        assert.ok(target, match[0]);
        const station = /^第 (\d+) 站$/u.exec(match[1]);
        if (station) {
          assert.ok(target.body.includes(`<span class="chapter-kicker">第 ${station[1]} 站</span>`), match[0]);
          continue;
        }
        assert.ok(new RegExp(`id="tour-stop-\\d+" data-path="${escapeRegExp(match[1])}"`, 'u').test(target.body), match[0]);
      }
    }
    assert.ok(crossCount >= 2, String(crossCount));
    const forward = /<span>tests\/policy\.test\.ts<span class="muted">（见第 (\d+) 卷）<\/span><\/span>/u.exec(tour[0].body);
    assert.ok(forward, tour[0].body.slice(0, 800));
    const testVolume = tour.find((volume) => volume.index === Number(forward[1]));
    assert.ok(testVolume && new RegExp('id="tour-stop-\\d+" data-path="tests/policy\\.test\\.ts"', 'u').test(testVolume.body));
    const backward = /<span>第 (\d+) 站<span class="muted">（见第 (\d+) 卷）<\/span><\/span>/u.exec(testVolume.body);
    assert.ok(backward, testVolume.body.slice(0, 800));
    assert.equal(backward[2], '1');
    assert.ok(
      tour[0].body.includes(
        `<section class="chapter stack" id="tour-station-settings" data-station="settings"><h2 class="chapter-title"><span class="chapter-kicker">第 ${backward[1]} 站</span>`,
      ),
    );
    const review = reviewWith(ok.handle, ok.fakeBin);
    assert.equal(review.status, 0, review.stderr);
    const output = parseObject(review.stdout);
    const artifacts = output.artifacts;
    assert.ok(Array.isArray(artifacts));
    assert.deepEqual(artifacts.map((item) => (isRecord(item) ? String(item.name) : '')).sort(), names.slice().sort());
    assert.deepEqual(output.files, ['src/app.ts', 'src/settings.ts', 'tests/policy.test.ts']);
  } finally {
    ok.close();
  }
});

invariant('workflow-offline-copy-cross-volume-anchors-resolve', () => {
  const state = busyState(30_000, 4);
  const offline = runWorkflowOn(state, [{ type: 'putSize', name: 'Behavior Diff', measure: 'request', max: 1, status: 413 }]);
  try {
    assert.notEqual(offline.result.status, 0, offline.result.stderr);
    assert.equal(readText(offline.result.outputPath).trim(), 'archive=true');
    const archiveDir = join(offline.result.runnerTemp, 'pr-artifacts');
    const files = readdirSync(archiveDir);
    const tourFiles = files
      .filter((name) => /^code-tour(?:-\d+)?\.html$/u.test(name))
      .sort((left, right) => volumeIndex(left) - volumeIndex(right));
    assert.ok(tourFiles.length >= 2, JSON.stringify(files));
    assert.ok(files.includes('behavior-diff.html') && files.includes('review-summary.md'), JSON.stringify(files));
    const bodies = new Map(tourFiles.map((name) => [name, readText(join(archiveDir, name))]));
    let crossVolume = 0;
    for (const [name, body] of bodies) {
      assert.ok(body.includes('<meta name="dsh-local" content="true">'), name);
      assert.ok(body.includes('href="./review-summary.md"'), name);
      for (const match of body.matchAll(/href="\.\/(code-tour(?:-\d+)?\.html)(?:#([^"]+))?"/gu)) {
        const target = bodies.get(match[1]);
        assert.ok(target, `${name} -> ${match[1]}`);
        if (match[2] === undefined) continue;
        assert.ok(target.includes(`id="${match[2]}"`), `${name} -> ${match[1]}#${match[2]}`);
        if (match[1] !== name) crossVolume += 1;
      }
    }
    assert.ok(crossVolume >= 2, `cross-volume anchors: ${crossVolume}`);
    const first = bodies.get('code-tour.html') ?? '';
    const toTest = Array.from(first.matchAll(/href="\.\/(code-tour-\d+\.html)#(tour-stop-\d+)"/gu));
    assert.ok(toTest.length >= 1, first.slice(0, 600));
    for (const match of toTest) {
      assert.ok((bodies.get(match[1]) ?? '').includes(`id="${match[2]}" data-path="tests/policy.test.ts"`), match[0]);
    }
    const testVolume = tourFiles.find((name) => (bodies.get(name) ?? '').includes('data-path="tests/policy.test.ts"'));
    assert.ok(testVolume !== undefined && testVolume !== 'code-tour.html', JSON.stringify(tourFiles));
    assert.ok((bodies.get(testVolume ?? '') ?? '').includes('href="./code-tour.html#tour-station-settings"'));
    const summary = readText(join(archiveDir, 'review-summary.md'));
    const linked = Array.from(
      summary.matchAll(/\]\(((?:code-tour|behavior-diff)(?:-\d+)?\.html|review-summary-\d+\.md)\)/gu),
      (match) => match[1],
    );
    assert.ok(linked.length >= tourFiles.length, summary);
    for (const name of linked) assert.ok(files.includes(name), name);
  } finally {
    offline.close();
  }
});

const only = process.env.DSH_CONTRACT_ONLY;
const selected = only ? asEntries().filter(([id]) => id.includes(only)) : asEntries();
await runChecks(selected, { failure: 'full' });
