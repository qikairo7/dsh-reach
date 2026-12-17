#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Script, createContext } from 'node:vm';
import { parsers } from 'prettier/plugins/yaml';
import { runChecks, yamlCommentLines } from './gates-lib.mjs';
import { memberTail, parseModule, walk } from './module-syntax.mjs';
import { analyzeRange, hasFeature, hasUserVisible, nextVersion } from './release-notes.mjs';
import { latestTag, planRelease } from './publish-release.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORKFLOWS = '.github/workflows';
const PR_ARTIFACTS = `${WORKFLOWS}/pr-artifacts.yml`;
const KNOWN_SCOPES = new Set([
  'actions',
  'attestations',
  'checks',
  'contents',
  'deployments',
  'discussions',
  'id-token',
  'issues',
  'models',
  'packages',
  'pages',
  'pull-requests',
  'security-events',
  'statuses',
]);
const WRITE_SIGNALS = new Map([
  ['actions', /(?:actions\.|rerun|workflow run)/u],
  ['checks', /check-runs/u],
  ['contents', /(?:gh release|git push|npm publish|publish-release|pack --pack-destination)/u],
  ['discussions', /discussions\./u],
  ['id-token', /id-token/iu],
  ['issues', /(?:issues\.(?:create|update|createComment|addLabels)|gh issue (?:create|comment|edit|close))/u],
  ['packages', /(?:ghcr\.io|npm publish)/u],
  ['pull-requests', /(?:gh pr |pulls\.(?:update|create|merge))/u],
  ['security-events', /(?:code-scanning|sarif)/iu],
]);
const AEL_LINUX_URL = 'https://github.com/0xff-ai/ael/releases/download/v0.3.0/ael-x86_64-unknown-linux-gnu.tar.gz';
const AEL_LINUX_SHA256 = '77fb50379f891f3ae3923cd16dbd9d64b5da8dfcbc3b19fc58583ac9240c4b4c';
const ELAN_LINUX_URL = 'https://github.com/leanprover/elan/releases/download/v4.5.0/elan-x86_64-unknown-linux-gnu.tar.gz';
const ELAN_LINUX_SHA256 = '797beeb1244d07a6887942f85b32b5c03339c5a69adbb24ffa6ca747eb6bd5e4';
const UPLOAD_ARTIFACT_PIN = 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02';
const REAL_HEAD_SHA = '${{ github.event.pull_request.head.sha || github.sha }}';
const REAL_BASE_SHA = '${{ github.event.pull_request.base.sha || github.event.before }}';
export function indentOf(line) {
  return line.length - line.trimStart().length;
}

function topLevelSection(text, name) {
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex((line) => line === `${name}:`);
  if (start < 0) return '';
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/u.test(line)) break;
    body.push(line);
  }
  return body.join('\n');
}

function parsePermissions(lines, start, baseIndent) {
  const scopes = new Map();
  const problems = [];
  const head = lines[start].text.slice(lines[start].text.indexOf(':') + 1).trim();
  if (head !== '') {
    problems.push(`${lines[start].file}:${lines[start].line} permissions must list scopes one per line, got "${head}"`);
    return { scopes, problems, end: start };
  }
  let end = start;
  for (let index = start + 1; index < lines.length; index += 1) {
    const entry = lines[index];
    if (entry.text.trim() === '') continue;
    if (indentOf(entry.text) <= baseIndent) break;
    end = index;
    const match = /^(\S[^:]*):\s*(\S+)\s*$/u.exec(entry.text.trim());
    if (match === null) continue;
    const scope = match[1];
    const access = match[2];
    if (!KNOWN_SCOPES.has(scope)) problems.push(`${entry.file}:${entry.line} unknown permission scope "${scope}"`);
    if (access !== 'read' && access !== 'write')
      problems.push(`${entry.file}:${entry.line} permission "${scope}" must be read or write, got "${access}"`);
    scopes.set(scope, access);
  }
  return { scopes, problems, end };
}

function parseWorkflow(file, text) {
  const lines = text.split(/\r?\n/u).map((line, index) => ({ file, line: index + 1, text: line }));
  const jobs = [];
  const workflowPermissions = [];
  const permissionProblems = [];
  let section = null;
  let currentJob = null;
  for (let index = 0; index < lines.length; index += 1) {
    const entry = lines[index];
    if (entry.text.trim() === '') continue;
    const indent = indentOf(entry.text);
    if (indent === 0) {
      const key = /^([A-Za-z][\w-]*):/u.exec(entry.text);
      section = key === null ? null : key[1];
      currentJob = null;
      if (section === 'permissions') {
        const parsed = parsePermissions(lines, index, 0);
        workflowPermissions.push(...parsed.scopes);
        permissionProblems.push(...parsed.problems);
        index = parsed.end;
      }
      continue;
    }
    if (section !== 'jobs') continue;
    const head = /^ {2}([\w-]+):\s*$/u.exec(entry.text);
    if (head !== null) {
      currentJob = { name: head[1], line: entry.line, timeout: false, permissions: [] };
      jobs.push(currentJob);
      continue;
    }
    if (currentJob === null) continue;
    if (/^ {4}timeout-minutes:\s*\S+/u.test(entry.text)) currentJob.timeout = true;
    if (/^ {4}permissions:/u.test(entry.text)) {
      const parsed = parsePermissions(lines, index, 4);
      currentJob.permissions.push(...parsed.scopes);
      permissionProblems.push(...parsed.problems);
      index = parsed.end;
    }
  }
  return { file, jobs, workflowPermissions, permissionProblems, comments: yamlCommentLines(text) };
}

function usesProblems(file, text) {
  const problems = [];
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    const match = /^\s*(?:-\s*)?uses:\s*(\S+)/u.exec(line);
    if (match === null) continue;
    const value = match[1];
    if (value.startsWith('./')) continue;
    if (!/@[0-9a-f]{40}$/u.test(value)) problems.push(`${file}:${index + 1} uses "${value}" must be pinned to a 40-character commit`);
  }
  return problems;
}

function runProblems(file, text) {
  const problems = [];
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(\s*)(?:-\s*)?run:\s*(.*)$/u.exec(lines[index]);
    if (match === null) continue;
    const inline = match[2];
    if (inline !== '' && !/^[|>][+-]?\s*$/u.test(inline)) {
      if (inline.includes('${{')) problems.push(`${file}:${index + 1} run value embeds a workflow expression`);
      continue;
    }
    const base = match[1].length;
    for (let inner = index + 1; inner < lines.length; inner += 1) {
      const line = lines[inner];
      if (line.trim() === '') continue;
      if (indentOf(line) <= base) break;
      if (line.includes('${{')) problems.push(`${file}:${inner + 1} run body embeds a workflow expression`);
    }
  }
  return problems;
}

function declaredPermissions(parsed) {
  const declared = new Map(parsed.workflowPermissions);
  for (const job of parsed.jobs) for (const [scope, access] of job.permissions) declared.set(scope, access);
  return declared;
}

function permissionsProblems(parsed) {
  const problems = [...parsed.permissionProblems];
  if (parsed.workflowPermissions.length === 0) {
    for (const job of parsed.jobs) {
      if (job.permissions.length === 0)
        problems.push(`${parsed.file}:${job.line} job "${job.name}" has no permissions and the workflow declares none`);
    }
  }
  const text = parsed.text;
  for (const [scope, access] of declaredPermissions(parsed)) {
    if (access !== 'write') continue;
    if (parsed.file === PR_ARTIFACTS && scope === 'pull-requests' && /\bPUT\b/u.test(text) && text.includes('/artifacts/checks')) continue;
    const signal = WRITE_SIGNALS.get(scope);
    if (signal === undefined || !signal.test(text))
      problems.push(`${parsed.file} grants "${scope}: write" but nothing in the workflow uses it`);
  }
  return problems;
}

function workflowValue(node) {
  if (!node) return null;
  if (node.anchor || node.tag) throw new Error('workflow anchors and tags are unsupported');
  if (node.type === 'mapping' || node.type === 'flowMapping') {
    const entries = node.children.map(({ children: [key, value] }) => [workflowValue(key.children[0]), workflowValue(value.children[0])]);
    const mapping = Object.fromEntries(entries);
    if (Object.keys(mapping).length !== entries.length) throw new Error('duplicate workflow key');
    return mapping;
  }
  if (node.type === 'sequence' || node.type === 'flowSequence') return node.children.map((item) => workflowValue(item.children[0]));
  if (typeof node.value !== 'string' || node.type === 'alias') throw new Error(`unsupported workflow value ${node.type}`);
  return node.value;
}

function checkReportScript(script) {
  const source = /^node <<'NODE'\n([\s\S]+)\nNODE\s*$/u.exec(script)?.[1];
  if (!source || /^NODE$/mu.test(source)) throw new Error('pr-artifacts.yml must run only the inline Node report');
  const { parsed } = parseModule(source, 'pr-artifacts.cjs');
  const modules = new Map([
    ['node:child_process', 'execFileSync'],
    ['node:fs', 'readFileSync'],
  ]);
  const methods = new Set('parse stringify isSafeInteger isArray exit test filter map get join some sort'.split(' '));
  const helpers = new Set(['Map', 'Error']);
  const endpoints = [];
  let commands = 0;
  walk(parsed.program, (node, ancestors) => {
    if (['ImportExpression', 'ImportDeclaration', 'TaggedTemplateExpression', 'ThisExpression'].includes(node.type))
      throw new Error('pr-artifacts.yml must not load external code');
    if (node.type === 'FunctionDeclaration') helpers.add(node.id.name);
    if (node.type === 'VariableDeclarator' && node.init?.type === 'ArrowFunctionExpression') helpers.add(node.id.name);
    if (node.type !== 'CallExpression' && node.type !== 'NewExpression') return;
    if (node.callee.type === 'MemberExpression' && methods.has(memberTail(node.callee))) return;
    if (node.callee.type === 'MemberExpression' && node.callee.object.regex && memberTail(node.callee) === 'exec') return;
    const [first] = node.arguments;
    const name = node.callee.name;
    if (name === 'require') {
      const bindings = ancestors.at(-1).id?.properties;
      const binding = modules.get(first?.value);
      if (binding && bindings?.length === 1 && bindings[0].shorthand && bindings[0].key.name === binding) return;
    }
    if (name === 'readFileSync' && first?.name === 'GITHUB_EVENT_PATH') return;
    if (name === 'execFileSync' && first?.value === 'gh') {
      const options = node.arguments[2]?.properties?.map((item) => item.key?.name);
      assert.deepEqual(options?.sort(), ['encoding', 'input', 'stdio']);
      commands += 1;
      return;
    }
    if (name === 'api') {
      const path = first?.quasis?.map((part) => part.value.cooked).join('*');
      endpoints.push([path, node.arguments.length]);
      return;
    }
    if (node.callee.type === 'Identifier' && helpers.has(name)) return;
    if (node.callee.type === 'MemberExpression' && memberTail(node.callee) === 'push') {
      const flags = node.arguments.map((arg) => arg.value);
      assert.deepEqual(flags, ['--method', 'PUT', '--input', '-', '--silent']);
      return;
    }
    throw new Error(`pr-artifacts.yml unexpected call at offset ${node.start}`);
  });
  assert.equal(commands, 1, 'report must invoke gh through one entry point');
  assert.deepEqual(endpoints, [
    ['actions/runs/*/attempts/*/jobs?per_page=100', 1],
    ['actions/workflows/check.yml/runs?event=pull_request&head_sha=*&per_page=100', 1],
    ['pulls/*', 1],
    ['pulls/*/artifacts/checks', 2],
  ]);
  return new Script(source, { filename: PR_ARTIFACTS });
}

const reportMocks = new Script(`
  const { event, responses } = JSON.parse(fixture);
  const process = {
    env: { GITHUB_EVENT_PATH: 'event', GITHUB_REPOSITORY: 'example/project', GITHUB_SERVER_URL: 'https://example.invalid' },
    exit(code) { throw code === 0 ? 'report skipped' : 'unexpected exit'; },
  };
  const requests = [];
  function require(name) {
    if (name === 'node:fs') return { readFileSync(path) {
      if (path !== 'event') throw 'unexpected file';
      return JSON.stringify(event);
    } };
    if (name === 'node:child_process') return { execFileSync(command, args, options) {
      requests.push([command, args, options.input]);
      return JSON.stringify(responses[args[3]]);
    } };
    throw 'unexpected module';
  }
`);
const readRequests = new Script('JSON.stringify(requests)');

function replayReport(script, steps, changes = {}) {
  const repo = { id: 7, full_name: 'example/project' };
  const sha = 'a'.repeat(40);
  const pr = { number: 23, state: 'open', head: { repo, sha }, base: { repo } };
  const run = {
    id: 42,
    run_attempt: 2,
    head_sha: sha,
    status: 'completed',
    conclusion: changes.conclusion ?? 'success',
    event: 'pull_request',
    path: '.github/workflows/check.yml',
    repository: repo,
    head_repository: repo,
    pull_requests: [pr],
  };
  const job = { name: 'check', run_id: 42, run_attempt: 2, head_sha: sha, status: 'completed', conclusion: run.conclusion, steps };
  const root = `repos/${repo.full_name}`;
  const link = { ...pr, ...changes.link };
  const event = { repository: repo, workflow_run: { ...run, pull_requests: [link], ...changes.run } };
  const responses = {
    [`${root}/actions/runs/42/attempts/2/jobs?per_page=100`]: { total_count: 1, jobs: [{ ...job, ...changes.job }], ...changes.jobs },
    [`${root}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`]: {
      total_count: 1,
      workflow_runs: [{ ...run, ...changes.latest }],
      ...changes.runs,
    },
    [`${root}/pulls/23`]: { ...pr, ...changes.pr },
  };
  const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
  context.fixture = JSON.stringify({ event, responses });
  const options = { timeout: 500 };
  reportMocks.runInContext(context, options);
  let outcome = 'completed';
  try {
    script.runInContext(context, options);
  } catch (error) {
    if (typeof error !== 'string') throw error;
    outcome = error;
  }
  const writes = [];
  const requests = JSON.parse(readRequests.runInContext(context, options));
  for (const [command, args, input] of requests) {
    const path = args[3];
    assert.equal(command, 'gh');
    assert.deepEqual(args.slice(0, 3), ['api', '-H', 'X-GitHub-Api-Version: 2026-03-10']);
    if (Object.hasOwn(responses, path)) {
      assert.equal(args.length, 4);
      assert.equal(input, null);
    } else {
      assert.deepEqual(args.slice(3), [`${root}/pulls/23/artifacts/checks`, '--method', 'PUT', '--input', '-', '--silent']);
      const payload = JSON.parse(input);
      assert.deepEqual(payload, { type: 'generic', body: payload.body, commit_oid: sha });
      writes.push(payload.body);
    }
  }
  if (outcome !== 'completed') assert.equal(writes.length, 0, outcome);
  else {
    assert.equal(writes.length, 1, 'expected one PR report');
    const reads = requests.slice(0, -1).map(([, args]) => args[3]);
    assert.deepEqual(reads, Object.keys(responses));
  }
  return { outcome, body: writes[0] };
}

function workflowDocument(file, text) {
  const documents = parsers.yaml.parse(text).children;
  if (documents.length !== 1) throw new Error(`${file} must contain one workflow`);
  return workflowValue(documents[0].children[1].children[0]);
}

function checkWorkflowAccess({ file, text }) {
  const workflow = workflowDocument(file, text);
  const jobs = Object.values(workflow.jobs);
  if (file !== PR_ARTIFACTS) {
    const events = Array.isArray(workflow.on) ? workflow.on : typeof workflow.on === 'string' ? [workflow.on] : Object.keys(workflow.on);
    if (events.some((event) => ['workflow_run', 'pull_request_target'].includes(event)))
      throw new Error(`${file} has a privileged trigger`);
    for (const permissions of [workflow.permissions, ...jobs.map((job) => job.permissions)]) {
      if (permissions === undefined) continue;
      if (typeof permissions !== 'object' || !permissions) throw new Error(`${file} must list permission scopes`);
      for (const [scope, access] of Object.entries(permissions)) {
        if (access !== 'read' && !(file === `${WORKFLOWS}/publish.yml` && scope === 'contents' && access === 'write'))
          throw new Error(`${file} must not grant ${scope}: ${access}`);
      }
    }
    return;
  }
  const {
    name: _name,
    on,
    permissions,
    jobs: { report, ...otherJobs },
    ...extra
  } = workflow;
  if (!isDeepStrictEqual(on, { workflow_run: { workflows: ['01. Checks'], types: ['completed'] } }))
    throw new Error(`${file} must only listen for 01. Checks completed`);
  if (!isDeepStrictEqual(permissions, { actions: 'read', 'pull-requests': 'write' }))
    throw new Error(`${file} requires only actions: read and pull-requests: write`);
  const { steps, ...settings } = report;
  const expected = {
    'if': "github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.head_repository.full_name == github.repository",
    'runs-on': 'ubuntu-latest',
    'timeout-minutes': '5',
    'concurrency': {
      group: 'pr-artifacts-${{ github.event.workflow_run.pull_requests[0].number || github.event.workflow_run.id }}',
      'cancel-in-progress': 'false',
    },
  };
  if (Object.keys(extra).length || Object.keys(otherJobs).length || !isDeepStrictEqual(settings, expected) || steps.length !== 1)
    throw new Error(`${file} must run only the same-repository PR report job`);
  const { run, name: _stepName, ...options } = steps[0];
  if (!isDeepStrictEqual(options, { shell: 'bash', env: { GH_TOKEN: '${{ github.token }}' } }))
    throw new Error(`${file} must use only bash and the workflow token`);
  return checkReportScript(run);
}

async function audit() {
  const entries = await readdir(join(ROOT, WORKFLOWS), { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && /\.ya?ml$/u.test(entry.name))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();
  const results = [];
  for (const file of files) {
    const text = await readFile(join(ROOT, file), 'utf8');
    const parsed = parseWorkflow(file, text);
    parsed.text = text;
    parsed.uses = usesProblems(file, text);
    parsed.runs = runProblems(file, text);
    parsed.permissions = permissionsProblems(parsed);
    results.push(parsed);
  }
  return results;
}

function gather(results, pick) {
  return results.flatMap((result) => pick(result));
}

function unquoteScalar(raw) {
  const value = raw.trim();
  if (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))) {
    return value.slice(1, -1);
  }
  return value;
}

function pnpmSetupVersionProblems(results, expectedVersion) {
  const versions = [];
  const problems = [];
  for (const result of results) {
    const lines = result.text.split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
      const match = /^(\s*)(-\s+)?uses:\s*pnpm\/action-setup@\S+\s*$/u.exec(lines[index]);
      if (match === null) continue;
      const dashOnUses = match[2] !== undefined;
      const lineIndent = indentOf(lines[index]);
      const keyIndent = dashOnUses ? lineIndent + 2 : lineIndent;
      const stepIndent = dashOnUses ? lineIndent : Math.max(0, keyIndent - 2);
      let withIndent;
      const found = [];
      for (let inner = index + 1; inner < lines.length; inner += 1) {
        const line = lines[inner];
        if (line.trim() === '') continue;
        const indent = indentOf(line);
        if (indent <= stepIndent) break;
        const trimmed = line.trim();
        if (withIndent === undefined) {
          if (indent >= keyIndent && /^with:\s*$/u.test(trimmed)) withIndent = indent;
          continue;
        }
        if (indent <= withIndent) break;
        const version = /^version:\s*(.+?)\s*$/u.exec(trimmed);
        if (version !== null) found.push(unquoteScalar(version[1]));
      }
      if (found.length !== 1 || found[0].length === 0) {
        problems.push(`${result.file}:${index + 1} pnpm/action-setup must set exactly one with.version`);
        continue;
      }
      versions.push({ file: result.file, line: index + 1, version: found[0] });
    }
  }
  if (versions.length === 0 && problems.length === 0) {
    problems.push('workflows must include at least one pnpm/action-setup with.version');
  }
  for (const entry of versions) {
    if (entry.version !== expectedVersion) {
      problems.push(`${entry.file}:${entry.line} uses pnpm ${entry.version}, expected ${expectedVersion}`);
    }
  }
  return problems;
}

function workflowSteps(text, jobId, file) {
  const workflow = workflowDocument(file, text);
  const job = workflow.jobs?.[jobId];
  if (!Array.isArray(job?.steps) || 'if' in job || 'continue-on-error' in job || job.uses || job.defaults?.run || workflow.defaults?.run)
    throw new Error(`${file} requires an unconditional ${jobId} job with explicit steps`);
  return job.steps;
}

function controlledRun(script) {
  if (typeof script !== 'string') return null;
  return script
    .replace(/\$\{([A-Z][A-Z0-9_]*)\}(?![a-zA-Z0-9_])/gu, (_, key) => `$${key}`)
    .replace(/ \\\r?\n[ \t]+(?=https:\/\/github\.com\/)/gu, ' ')
    .split(/\r?\n/u)
    .map((line) => line.replace(/^[ \t]+|[ \t]+$/gu, ''))
    .filter(Boolean)
    .join('\n');
}

function matchesStep(step, expected) {
  if (!step || typeof step !== 'object' || 'continue-on-error' in step || 'working-directory' in step) return false;
  if (step.if !== expected.if || (expected.id && step.id !== expected.id)) return false;
  if (expected.uses) {
    if ('run' in step || step.uses !== expected.uses || step.with?.['if-no-files-found'] !== 'error') return false;
    if (step.with.name !== 'release-preview') return false;
    return typeof step.with.path === 'string' && isDeepStrictEqual(step.with.path.trim().split(/\r?\n/u).sort(), expected.paths);
  }
  if ('uses' in step || (step.shell !== undefined && step.shell !== 'bash')) return false;
  return controlledRun(step.run) === controlledRun(expected.run) && isDeepStrictEqual(step.env, expected.env);
}

function stepOrderProblems(steps, requirements, file) {
  const problems = [];
  let previous = null;
  for (const [name, expected] of requirements) {
    const matches = steps.filter((step) => matchesStep(step, expected));
    if (matches.length === 0) {
      problems.push(`${file} is missing a valid ${name} step`);
      continue;
    }
    const index = steps.indexOf(matches[0]);
    if (matches.length > 1 || (expected.id && steps.filter((step) => step?.id === expected.id).length !== 1))
      problems.push(`${file} has ambiguous step ${name}`);
    if (previous !== null && index <= previous.index) problems.push(`${file} ${name} must run after ${previous.name}`);
    previous = { name, index };
  }
  return problems;
}

function toolInstall(tool, home, url, digest, setup, finish) {
  const archive = `$${home}/${tool}-x86_64-unknown-linux-gnu.tar.gz`;
  return {
    run: [
      'set -euo pipefail',
      ...setup,
      `curl -fsSL -o "${archive}" ${url}`,
      `echo "${digest}  ${archive}" | sha256sum -c -`,
      `tar -xzf "${archive}" -C "$${home}"`,
      ...finish,
    ].join('\n'),
  };
}

const generateNotes =
  'set -euo pipefail\nmkdir -p "$OUTPUT_DIR"\nnode scripts/release-notes.mjs generate "$PREV_TAG" "$SHA" "$VERSION" "$OUTPUT_DIR"';
const previewPaths = ['engineering-changelog.json', 'engineering-changelog.md', 'release-notes.md'].map(
  (name) => '${{ runner.temp }}/release-preview/' + name,
);
const checkCommands = {
  ael: toolInstall(
    'ael',
    'AEL_HOME',
    AEL_LINUX_URL,
    AEL_LINUX_SHA256,
    ['AEL_HOME="$RUNNER_TEMP/ael"', 'mkdir -p "$AEL_HOME"'],
    ['echo "$AEL_HOME" >> "$GITHUB_PATH"', 'export PATH="$AEL_HOME:$PATH"', 'ael --version'],
  ),
  check: { run: 'ael check --strict' },
  vet: { run: 'ael vet' },
  elan: toolInstall(
    'elan',
    'ELAN_INSTALL',
    ELAN_LINUX_URL,
    ELAN_LINUX_SHA256,
    ['ELAN_INSTALL="$RUNNER_TEMP/elan-install"', 'ELAN_HOME="$RUNNER_TEMP/elan-home"', 'mkdir -p "$ELAN_INSTALL" "$ELAN_HOME"'],
    [
      'ELAN_INIT=$(find "$ELAN_INSTALL" -type f -name elan-init -print -quit)',
      'if [[ -z "$ELAN_INIT" ]]; then',
      'echo "::error::elan-init not found in archive" >&2',
      'exit 1',
      'fi',
      'ELAN_HOME="$ELAN_HOME" "$ELAN_INIT" -y --default-toolchain none --no-modify-path',
      'echo "ELAN_HOME=$ELAN_HOME" >> "$GITHUB_ENV"',
      'echo "$ELAN_HOME/bin" >> "$GITHUB_PATH"',
    ],
  ),
  lean: { run: 'lean -DwarningAsError=true proofs/CloudIsolation.lean' },
  audit: {
    run: 'node scripts/check-contracts.mjs audit "$BASE_SHA" "$HEAD_SHA"',
    env: { BASE_SHA: REAL_BASE_SHA, HEAD_SHA: REAL_HEAD_SHA },
  },
  plan: {
    id: 'plan',
    run: 'node scripts/publish-release.mjs plan latest "$SHA" push false >> "$GITHUB_OUTPUT"',
    env: { SHA: REAL_HEAD_SHA },
  },
  preview: {
    run: generateNotes,
    env: {
      PREV_TAG: '${{ steps.plan.outputs.prev }}',
      SHA: REAL_HEAD_SHA,
      VERSION: '${{ steps.plan.outputs.version }}',
      OUTPUT_DIR: '${{ runner.temp }}/release-preview',
    },
  },
  upload: {
    uses: UPLOAD_ARTIFACT_PIN,
    paths: previewPaths,
  },
};

const prepare = "steps.version.outputs.action != 'skip'";
const releaseOnly = "steps.version.outputs.action == 'release'";
const publishInput = "${{ github.event_name == 'workflow_dispatch' && github.event.inputs.publish || 'false' }}";
const packEnv = { PACK_DIR: '${{ runner.temp }}/pack' };
const tarball = '${{ steps.pack.outputs.tarball }}';
const releaseEnv = {
  PREV_TAG: '${{ steps.version.outputs.prev }}',
  SHA: '${{ steps.target.outputs.sha }}',
  VERSION: '${{ steps.version.outputs.version }}',
  OUTPUT_DIR: '${{ runner.temp }}/release',
};
const publishCommands = {
  version: {
    id: 'version',
    run: 'set -euo pipefail\nnode scripts/publish-release.mjs plan latest "$SHA" "$EVENT" "${INPUT_PUBLISH:-false}" >> "$GITHUB_OUTPUT"',
    env: { SHA: releaseEnv.SHA, EVENT: 'workflow_dispatch', INPUT_PUBLISH: publishInput },
  },
  generate: { if: prepare, run: generateNotes, env: releaseEnv },
  pack: {
    id: 'pack',
    if: prepare,
    env: packEnv,
    run: [
      'set -euo pipefail',
      'mkdir -p "$PACK_DIR"',
      'pnpm build',
      'pnpm pack --config.ignore-scripts=true --pack-destination "$PACK_DIR"',
      `TARBALL=$(find "$PACK_DIR" -maxdepth 1 -name '*.tgz' -print -quit)`,
      'if [[ -z "$TARBALL" ]]; then',
      'echo "::error::pnpm pack produced no tarball" >&2',
      'exit 1',
      'fi',
      'TARBALL_REL=$(realpath --relative-to="$PWD" "$TARBALL")',
      'echo "tarball=$TARBALL_REL" >> "$GITHUB_OUTPUT"',
      'ls -l "$TARBALL"',
    ].join('\n'),
  },
  checksums: {
    if: prepare,
    env: packEnv,
    run: 'set -euo pipefail\n(cd "$PACK_DIR" && sha256sum -- *.tgz > SHA256SUMS)\ncat "$PACK_DIR/SHA256SUMS"',
  },
  preflight: {
    if: prepare,
    run: 'node scripts/publish-release.mjs preflight "$PREV_TAG" "$SHA" "$VERSION" "$OUTPUT_DIR" "$TARBALL"',
    env: { ...releaseEnv, GH_TOKEN: '${{ github.token }}', TARBALL: tarball },
  },
  tagAndRelease: {
    if: releaseOnly,
    env: {
      GH_TOKEN: '${{ github.token }}',
      EVENT: '${{ github.event_name }}',
      INPUT_PUBLISH: publishInput,
      TAG: '${{ steps.version.outputs.tag }}',
      SHA: releaseEnv.SHA,
      TARBALL: tarball,
      OUTPUT_DIR: releaseEnv.OUTPUT_DIR,
      ...packEnv,
    },
    run: [
      'set -euo pipefail',
      'if [[ "$EVENT" != "workflow_dispatch" || "$INPUT_PUBLISH" != "true" ]]; then',
      'echo "::error::publishing requires an explicit manual workflow_dispatch with publish=true" >&2',
      'exit 1',
      'fi',
      `MAIN_SHA=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq '.object.sha')`,
      'if [[ -z "$MAIN_SHA" || "$MAIN_SHA" != "$SHA" ]]; then',
      'echo "::error::main moved from $SHA to ${MAIN_SHA:-missing} before tag and Release creation" >&2',
      'exit 1',
      'fi',
      'node scripts/publish-release.mjs tag "$TAG" "$SHA"',
      'node scripts/publish-release.mjs release "$TAG" "$OUTPUT_DIR/release-notes.md" "$TARBALL" "$PACK_DIR/SHA256SUMS" "$OUTPUT_DIR/engineering-changelog.json" "$OUTPUT_DIR/engineering-changelog.md"',
    ].join('\n'),
  },
  npm: {
    if: releaseOnly,
    run: 'npm publish "./$TARBALL" --access public',
    env: { NODE_AUTH_TOKEN: '${{ secrets.NPM_TOKEN }}', TARBALL: tarball },
  },
};

function releaseWorkflowProblems(checkText, publishText) {
  const problems = [];
  for (const [job, text, commands] of [
    ['check', checkText, checkCommands],
    ['publish', publishText, publishCommands],
  ]) {
    const file = `${job}.yml`;
    try {
      const steps = workflowSteps(text, job, file);
      problems.push(...stepOrderProblems(steps, Object.entries(commands), file));
    } catch (error) {
      problems.push(`${file}: ${error.message}`);
    }
  }
  if (checkText.includes('merge_commit_sha')) problems.push('check.yml must use the real head SHA instead of a merge commit SHA');
  for (const forbidden of ['> notes.md', 'pack/SHA256SUMS', '--pack-destination pack']) {
    if (publishText.includes(forbidden)) problems.push(`publish.yml must write release outputs only under runner.temp, saw ${forbidden}`);
  }
  return problems;
}

function checkReleaseRegressions(checkText, publishText) {
  const check = workflowDocument('check.yml', checkText).jobs.check;
  const publish = workflowDocument('publish.yml', publishText).jobs.publish;
  const step = (steps, needle) => {
    const found = steps.find((candidate) => typeof candidate.run === 'string' && candidate.run.includes(needle));
    assert.ok(found, `missing regression step ${needle}`);
    return found;
  };
  const failures = [];
  const verify = (label, mutate, valid = false) => {
    const checkJob = structuredClone(check);
    const publishJob = structuredClone(publish);
    const candidate = {
      checkName: 'check',
      publishName: 'publish',
      checkJobs: {},
      checkJob,
      checkSteps: checkJob.steps,
      publishSteps: publishJob.steps,
    };
    mutate(candidate);
    const problems = releaseWorkflowProblems(
      JSON.stringify({ jobs: { ...candidate.checkJobs, [candidate.checkName]: checkJob } }),
      JSON.stringify({ jobs: { [candidate.publishName]: publishJob } }),
    );
    if (valid !== (problems.length === 0)) failures.push(`${label}: ${valid ? problems.join(', ') : 'accepted'}`);
  };
  for (const [label, change] of [
    ['env', { run: 'true', env: { NOTE: 'ael vet' } }],
    ['name', { run: 'true', name: 'ael vet' }],
    ['wrong shell', { shell: 'echo {0}' }],
    ['heredoc', { run: 'cat <<END\nael vet\nEND' }],
    ['disabled step', { if: '${{ false }}' }],
    ['ignored error', { 'continue-on-error': true }],
    ['early exit', { run: 'exit 0; ael vet' }],
    ['compound command', { run: 'ael vet || true' }],
  ]) {
    verify(label, ({ checkSteps }) => Object.assign(step(checkSteps, 'ael vet'), change));
  }
  verify('duplicate', ({ checkSteps }) => {
    const expected = step(checkSteps, 'ael vet');
    checkSteps.push({ ...expected, name: 'duplicate ael vet' });
  });
  verify('wrong job', (candidate) => {
    candidate.checkName = 'other';
  });
  verify('disabled job', ({ checkJob }) => {
    checkJob.if = false;
  });
  verify('wrong argument', ({ checkSteps }) => {
    step(checkSteps, 'ael check --strict').run = 'ael check --strict=false';
  });
  for (const [group, commands] of [
    [
      'checkSteps',
      [
        'ael check --strict',
        'lean -DwarningAsError=true',
        'sha256sum -c -',
        'node scripts/check-contracts.mjs audit',
        'node scripts/publish-release.mjs plan',
      ],
    ],
    [
      'publishSteps',
      [
        'pnpm pack --config',
        '(cd ',
        'node scripts/release-notes.mjs generate',
        'node scripts/publish-release.mjs preflight',
        'node scripts/publish-release.mjs tag',
        'node scripts/publish-release.mjs release',
      ],
    ],
  ]) {
    for (const command of commands) {
      verify(`echo ${command}`, (candidate) => {
        const target = step(candidate[group], command);
        target.run = target.run.replace(command, `echo ${command}`);
      });
    }
  }
  verify('artifact metadata', ({ checkSteps }) => {
    const artifact = checkSteps.find((item) => item.uses === UPLOAD_ARTIFACT_PIN);
    artifact.with['if-no-files-found'] = 'warn';
    artifact.with.note = 'if-no-files-found: error';
  });
  verify('wrong publish job', (candidate) => {
    candidate.publishName = 'other';
  });
  verify('tag/release order', ({ publishSteps }) => {
    const release = step(publishSteps, 'node scripts/publish-release.mjs tag');
    const lines = release.run.split('\n');
    const tagIndex = lines.findIndex((line) => line.includes('publish-release.mjs tag'));
    const releaseIndex = lines.findIndex((line) => line.includes('publish-release.mjs release'));
    [lines[tagIndex], lines[releaseIndex]] = [lines[releaseIndex], lines[tagIndex]];
    release.run = lines.join('\n');
  });
  verify('npm arguments', ({ publishSteps }) => {
    step(publishSteps, 'npm publish').run += ' --dry-run';
  });
  verify('cross-job replacement', ({ checkSteps, checkJobs }) => {
    const [vet] = checkSteps.splice(checkSteps.indexOf(step(checkSteps, 'ael vet')), 1);
    checkJobs.other = { 'runs-on': 'ubuntu-latest', steps: [vet] };
  });
  verify(
    'unrelated first job',
    ({ checkJobs }) => {
      checkJobs.other = { 'runs-on': 'ubuntu-latest', steps: [{ run: 'echo other' }] };
    },
    true,
  );
  verify('check order', ({ checkSteps }) => {
    const check = step(checkSteps, 'ael check --strict');
    const vet = step(checkSteps, 'ael vet');
    const checkIndex = checkSteps.indexOf(check);
    const vetIndex = checkSteps.indexOf(vet);
    [checkSteps[checkIndex], checkSteps[vetIndex]] = [checkSteps[vetIndex], checkSteps[checkIndex]];
  });
  if (failures.length) throw new Error(failures.join(' | '));
}

const COMPLIANT = [
  'name: 01. Checks',
  'on: push',
  'permissions:',
  '  contents: read',
  'jobs:',
  '  check:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 15',
  '    steps:',
  '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  '      - name: Say "#!/bin/sh is not a YAML comment"',
  '        run: echo done',
].join('\n');

const pnpmSetupFixture = (versions) =>
  [
    'name: 01. Pnpm setup',
    'jobs:',
    '  check:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 5',
    '    steps:',
    ...versions.flatMap((version) => [
      '      - uses: pnpm/action-setup@0000000000000000000000000000000000000000',
      ...(version === null ? [] : ['        with:', `          version: ${version}`]),
    ]),
  ].join('\n');

const COMMENTED = `name: 02. Bad\n# a real YAML comment\n${COMPLIANT.split('\n').slice(1).join('\n')}`;

const ADVERSARIAL = [
  'name: 03. Adversarial',
  'jobs:',
  '  short:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 5',
  '    permissions:',
  '      contents: write',
  '    steps:',
  '      - uses: actions/checkout@v4',
  '      - name: Say "${{ github.event.pull_request.title }}"',
  '        run: echo "${{ github.event.pull_request.title }}"',
  '      - name: Block form',
  '        run: |',
  '          echo start',
  '          echo ${{ github.event.pull_request.number }}',
  '      - name: A literal that is not a comment',
  '        run: echo "#not a comment"',
  '  unpinned:',
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - uses: ./local/action',
  '        with:',
  '          note: ${{ steps.read.outputs.value }}',
].join('\n');

const INLINE_PERMISSIONS = COMPLIANT.replace('permissions:\n  contents: read', 'permissions: contents: write');

const ISSUE_WORKFLOW = [
  'name: 05. Issue',
  'on: workflow_dispatch',
  'permissions:',
  '  issues: write',
  'jobs:',
  '  report:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 5',
  '    steps:',
  '      - run: __RUN__',
].join('\n');

const GH_ISSUE = ISSUE_WORKFLOW.replace('__RUN__', 'gh issue create --title x --body-file y');
const DEAD_ISSUE = ISSUE_WORKFLOW.replace('__RUN__', 'echo nothing');
const STEP_FIXTURE = [
  'jobs:',
  '  probe:',
  '    steps:',
  '      - name: Generate',
  '        env:',
  '          OUTPUT_DIR: temp',
  '        run: generate',
  '      - name: Preflight',
  '        env:',
  '          GH_TOKEN: token',
  '        run: |',
  '          preflight',
  '      - name: Tag',
  '        run: tag',
].join('\n');

function problemsOf(text) {
  const parsed = parseWorkflow('probe.yml', text);
  parsed.text = text;
  parsed.uses = usesProblems('probe.yml', text);
  parsed.runs = runProblems('probe.yml', text);
  parsed.permissions = permissionsProblems(parsed);
  return parsed;
}

async function workflowContract(contract) {
  const text = await readFile(join(ROOT, WORKFLOWS, contract.file), 'utf8');
  const trigger = topLevelSection(text, 'on');
  for (const required of contract.requiredTriggers)
    if (!trigger.includes(required)) throw new Error(`${contract.file} must include trigger ${required}`);
  for (const required of contract.requiredTriggerText ?? [])
    if (!trigger.includes(required)) throw new Error(`${contract.file} trigger must include ${required}`);
  for (const forbidden of contract.forbiddenTriggers)
    if (trigger.includes(forbidden)) throw new Error(`${contract.file} must not trigger on ${forbidden.slice(0, -1)}`);
  for (const forbidden of contract.forbiddenTriggerText ?? [])
    if (trigger.includes(forbidden)) throw new Error(`${contract.file} trigger must not include ${forbidden}`);
  if (contract.permissions !== undefined || contract.forbiddenPermissions !== undefined) {
    const permissions = declaredPermissions(parseWorkflow(contract.file, text));
    for (const [scope, access] of Object.entries(contract.permissions ?? {})) {
      if (permissions.get(scope) !== access) throw new Error(`${contract.file} must grant ${scope}: ${access}`);
    }
    if (contract.exactPermissions && permissions.size !== Object.keys(contract.permissions ?? {}).length)
      throw new Error(
        `${contract.file} must declare only ${Object.entries(contract.permissions ?? {})
          .map(([scope, access]) => `${scope}: ${access}`)
          .join(', ')}`,
      );
    for (const scope of contract.forbiddenPermissions ?? []) {
      if (permissions.has(scope)) throw new Error(`${contract.file} must not grant ${scope}`);
    }
  }
  for (const required of contract.requiredText) if (!text.includes(required)) throw new Error(`${contract.file} must retain ${required}`);
  if (contract.file === 'publish.yml') {
    const steps = workflowSteps(text, 'publish', contract.file);
    if (!steps.some((step) => matchesStep(step, publishCommands.npm))) throw new Error('publish.yml must publish the local tarball');
  }
  for (const forbidden of contract.forbiddenText)
    if (text.includes(forbidden)) throw new Error(`${contract.file} must not use ${forbidden}`);
  return contract.result;
}

const WORKFLOW_CONTRACTS = [
  [
    'C207',
    {
      file: 'publish.yml',
      result:
        'publish validates main and check.yml with actions read only, creates the tag and GitHub Release, then publishes new tarballs to npm',
      requiredTriggers: ['workflow_dispatch:'],
      forbiddenTriggers: ['push:', 'schedule:', 'workflow_run:'],
      permissions: { contents: 'write', actions: 'read' },
      forbiddenPermissions: ['checks', 'pull-requests'],
      requiredText: [
        'refs/heads/main',
        '${{ github.repository_owner }}/dsh-reach',
        'actions/workflows/check.yml/runs?branch=main&event=push&head_sha=${SHA}',
        '.github/workflows/check.yml',
        'sort_by(.id)',
        'last',
        'completed:success',
        "registry-url: 'https://registry.npmjs.org'",
        'secrets.NPM_TOKEN',
      ],
      forbiddenText: [
        'npm view',
        'secrets.RELEASE_TOKEN',
        'gh pr create',
        'git push origin',
        'check-runs',
        'commits/${SHA}/check-runs',
        '--tag next',
        '--provenance',
      ],
    },
  ],
  [
    'C208',
    {
      file: 'check.yml',
      result: 'checks run once on main and pull requests with contents read, full check and offline replay',
      requiredTriggers: ['push:', 'branches: [main]', 'pull_request:'],
      forbiddenTriggers: ['schedule:', 'workflow_dispatch:', 'workflow_run:'],
      permissions: { contents: 'read' },
      exactPermissions: true,
      requiredText: [
        'node-version: 24.22.3',
        'pnpm check',
        'pnpm e2e',
        'fetch-depth:',
        'PLAN_ARCHIVE_GATE_BASE_SHA',
        'PLAN_ARCHIVE_GATE_HEAD_SHA',
        'github.event.pull_request.base.sha',
        'github.event.pull_request.head.sha',
      ],
      forbiddenText: ['matrix:'],
    },
  ],
  [
    'C209',
    {
      file: 'e2e-live.yml',
      result: 'real network checks are manual, separate and keyless',
      requiredTriggers: ['workflow_dispatch:'],
      forbiddenTriggers: ['push:', 'pull_request:', 'schedule:', 'workflow_run:'],
      requiredText: ['pnpm e2e:live'],
      forbiddenText: ['secrets.', '--with-env', 'TAVILY_API_KEY', 'vars.'],
    },
  ],
  [
    'C210',
    {
      file: 'ui-smoke.yml',
      result: 'real UI smoke triggers on UI and contract helper paths or manual dispatch, read-only',
      requiredTriggers: ['pull_request:', 'workflow_dispatch:'],
      forbiddenTriggers: ['push:', 'schedule:', 'workflow_run:'],
      permissions: { contents: 'read' },
      exactPermissions: true,
      requiredTriggerText: [
        "'src/client/**'",
        "'src/settings.ts'",
        "'e2e/ui-*.mjs'",
        "'e2e/contracts/check-ui-contract.mjs'",
        "'e2e/contracts/helpers/**'",
        "'scripts/helpers/**'",
        "'scripts/verify-live/**'",
        "'scripts/verify-live.mjs'",
        "'config/cordis.patch.yml'",
        "'package.json'",
        "'pnpm-lock.yaml'",
        "'.github/workflows/ui-smoke.yml'",
      ],
      forbiddenTriggerText: ['scripts/check-ui-contract.mjs'],
      requiredText: ['pnpm exec playwright install'],
      forbiddenText: [],
    },
  ],
];

const contractCases = WORKFLOW_CONTRACTS.map(([id, contract]) => [id, () => workflowContract(contract)]);

function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
}

function withGitEnv(env, run) {
  const saved = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase().startsWith('GIT_')));
  for (const key of Object.keys(saved)) delete process.env[key];
  Object.assign(process.env, env);
  try {
    return run();
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

function gitRun(cwd, env, args) {
  return execFileSync('git', args, { cwd, env: { ...cleanEnv(), ...env }, encoding: 'utf8' }).trim();
}

function withRepo({ tag = null, tags = [], messages = [] }, run) {
  const root = mkdtempSync(join(tmpdir(), 'release-gate-'));
  const cwd = join(root, 'repo');
  const hooks = join(root, 'hooks');
  const config = join(root, 'gitconfig');
  try {
    mkdirSync(cwd);
    mkdirSync(hooks);
    writeFileSync(config, '');
    const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_ATTR_NOSYSTEM: '1', GIT_TEMPLATE_DIR: hooks };
    const git = (args) => gitRun(cwd, env, args);
    const commit = (message) => git(['commit', '--quiet', '--no-verify', '--allow-empty', '-m', message]);
    if (baseHead === undefined) git(['init', '--quiet']);
    else cpSync(baseRepo, cwd, { recursive: true });
    if (!existsSync(join(cwd, '.git'))) throw new Error('临时仓库未在隔离目录初始化');
    if (baseHead === undefined) {
      for (const [key, value] of [
        ['user.name', 'release-gate'],
        ['user.email', 'release-gate@example.invalid'],
        ['commit.gpgsign', 'false'],
        ['core.hooksPath', '../hooks'],
        ['commit.template', ''],
      ]) {
        git(['config', key, value]);
      }
      commit('chore: base');
      cpSync(cwd, baseRepo, { recursive: true });
      baseHead = git(['rev-parse', 'HEAD']);
    }
    if (tag !== null) git(['tag', tag]);
    for (const name of tags) git(['tag', name]);
    for (const message of typeof messages === 'string' ? [messages] : messages) commit(message);
    const head = messages.length ? git(['rev-parse', 'HEAD']) : baseHead;
    return withGitEnv(env, () => run({ cwd, head }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function planned({ cwd, head }, prev, eventName = 'schedule', publishInput = 'false') {
  const before = process.cwd();
  process.chdir(cwd);
  try {
    return planRelease(prev, head, eventName, publishInput);
  } finally {
    process.chdir(before);
  }
}

function checkAll(checks) {
  const failures = [];
  for (const [actual, expected, message] of checks) {
    const left = JSON.stringify(actual);
    const right = JSON.stringify(expected);
    if (left !== right) failures.push(`${message}: expected ${right}, got ${left}`);
  }
  if (failures.length > 0) throw new Error(failures.join(' | '));
}

function doesThrow(run) {
  try {
    run();
    return false;
  } catch {
    return true;
  }
}

const RANGE_ROWS = {
  C216: [
    ['历史中文功能', 'v0.2.3', '功能(搜索): 保留中文类型', '0.3.0', { bucket: ['新增功能', '保留中文类型'], feature: true, visible: true }],
  ],
  C217: [
    ['feat 带普通列表', 'v1.2.3', 'feat(search): add provider\n\n- supports many sources\n- handles Chinese queries'],
    ['中文功能带普通列表', 'v1.2.3', '功能(搜索): 处理普通列表\n\n- 支持多来源\n- 支持中文查询'],
  ].map((row) => [...row, '1.3.0', { feature: true, empty: '其他变更' }]),
  C218: [['fix', 'v1.2.3', 'fix(router): 修正回退顺序', '1.2.4', { bucket: ['问题修复', '修正回退顺序'], feature: false, visible: true }]],
  C219: [
    [
      'fix(scope)!',
      'v1.2.3',
      'fix(api)!: drop legacy option',
      '2.0.0',
      { bucket: ['问题修复', 'drop legacy option'], breaking: true, nextBreaking: '2.0.0' },
    ],
    ['feat!', 'v1.2.3', 'feat!: replace config', '2.0.0', { bucket: ['新增功能', 'replace config'], breaking: true }],
  ],
  C220: ['BREAKING CHANGE', 'BREAKING-CHANGE'].map((note) => [
    `${note} 页脚`,
    'v1.2.3',
    `feat(api): change payload shape\n\n${note}: legacy payloads are rejected`,
    '2.0.0',
    { bucket: ['新增功能', 'change payload shape'], breaking: true, nextBreaking: '2.0.0' },
  ]),
  C221: [
    [
      '0.x 破坏性变更',
      'v0.2.3',
      'fix!: reject old config',
      '0.3.0',
      { bucket: ['问题修复', 'reject old config'], breaking: true, nextBreaking: '0.3.0' },
    ],
  ],
  C222: [
    [
      '混合等级',
      'v1.2.3',
      ['fix!: break the api', 'docs: update guide', 'fix: correct edge case', 'feat: add capability'],
      '2.0.0',
      { breaking: true, feature: true, visible: true, nextBreaking: '2.0.0' },
    ],
    ['feat 高于 fix', 'v1.2.3', ['docs: update guide', 'fix: correct edge case', 'feat: add capability'], '1.3.0'],
    ['0.x feat 高于 fix', 'v0.2.3', ['fix: correct edge case', 'feat: add capability'], '0.3.0'],
  ],
};

function runRanges(rows) {
  const failures = [];
  for (const [name, tag, messages, version, expected = {}] of rows) {
    try {
      withRepo({ tag, messages }, ({ cwd, head }) => {
        const analysis = analyzeRange(tag, head, cwd);
        const plan = planned({ cwd, head }, tag);
        const checks = [
          [analysis.commitCount, Array.isArray(messages) ? messages.length : 1, `${name} 提交范围`],
          [analysis.commits[0]?.hash, head, `${name} 最新提交`],
          [plan.version, version, `${name} plan.version`],
          [plan.action, 'release', `${name} plan.action`],
        ];
        if (expected.bucket) checks.push([analysis.buckets.get(expected.bucket[0]), [expected.bucket[1]], `${name} ${expected.bucket[0]}`]);
        if (expected.empty !== undefined) checks.push([analysis.buckets.get(expected.empty), [], `${name} ${expected.empty} 必须为空`]);
        if (expected.feature !== undefined) {
          checks.push([hasFeature(analysis.buckets), expected.feature, `${name} hasFeature`]);
          checks.push([plan.hasFeature, expected.feature, `${name} plan.hasFeature`]);
          if (expected.feature) checks.push([(analysis.buckets.get('新增功能')?.length ?? 0) > 0, true, `${name} 新增功能不能为空`]);
        }
        if (expected.visible !== undefined) checks.push([hasUserVisible(analysis.buckets), expected.visible, `${name} hasUserVisible`]);
        if (expected.breaking !== undefined) checks.push([analysis.breaking, expected.breaking, `${name} breaking`]);
        if (expected.nextBreaking !== undefined)
          checks.push([nextVersion(tag, analysis.buckets, true), expected.nextBreaking, `${name} nextVersion(breaking)`]);
        checkAll(checks);
      });
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (failures.length > 0) throw new Error(failures.join(' | '));
  return `${rows.map(([name]) => name).join('、')} 通过`;
}

function invalidVersions() {
  const invalid = ['v1.2', 'v1.2.3.4', 'v1.x.0', 'not-a-version', '', 'v01.2.3'];
  const latest = withRepo({ tags: ['v1.2.3', 'v1.2', 'v1.2.4.5', 'v2.x.0', 'v01.2.3', 'release-9'] }, ({ cwd, head }) =>
    latestTag(cwd, head),
  );
  checkAll([
    ...invalid.map((tag) => [doesThrow(() => nextVersion(tag, new Map())), true, `非法版本 ${JSON.stringify(tag)} 应被拒绝`]),
    [nextVersion('v1.2.3', new Map()), '1.2.4', '合法版本无功能时应升修订版本'],
    [nextVersion('-', new Map()), '0.0.1', '首个版本无功能时应为 0.0.1'],
    [latest, 'v1.2.3', 'latestTag 应忽略非法版本标签'],
  ]);
  return '非法版本被拒绝或忽略，合法版本保持既有行为';
}

function latestTagCases() {
  const cases = [
    [['v0.0.1000000', 'v0.1.0'], 'v0.1.0'],
    [['v0.1.1000000', 'v0.2.0'], 'v0.2.0'],
    [['v0.1000.0', 'v1.0.0'], 'v1.0.0'],
    [['v0.1001.0', 'v1.0.0'], 'v1.0.0'],
    [['v0.0.1000000000', 'v1.0.0'], 'v1.0.0'],
  ];
  const checks = cases.map(([tags, expected]) => [
    withRepo({ tags }, ({ cwd, head }) => latestTag(cwd, head)),
    expected,
    `latestTag(${tags.join(', ')}) 应选择 ${expected}`,
  ]);
  const plan = withRepo({ tags: ['v0.1001.0', 'v1.0.0'], messages: ['feat: add capability'] }, ({ cwd, head }) =>
    planned({ cwd, head }, 'latest'),
  );
  checkAll([
    ...checks,
    [plan.prev, 'v1.0.0', 'latest 应选择数值最大的标签'],
    [plan.version, '1.1.0', 'latest 应从最大标签计算下一版本'],
    [plan.action, 'release', 'latest 遇到功能提交应触发发版'],
  ]);
  return '标签排序的大数字段互不覆盖';
}

const workflowAudit = audit();
const CASES = [
  [
    'C141',
    async () => {
      const problems = gather(await workflowAudit, (result) =>
        result.jobs.filter((job) => !job.timeout).map((job) => `${result.file}:${job.line} job "${job.name}" has no timeout-minutes`),
      );
      if (problems.length > 0) throw new Error(`workflow jobs without timeout-minutes: ${problems.join(', ')}`);
      return 'every job sets timeout-minutes';
    },
  ],
  [
    'C142',
    async () => {
      const problems = gather(await workflowAudit, (result) => result.permissions);
      if (problems.length > 0) throw new Error(`workflow permissions: ${problems.join(' | ')}`);
      return 'permissions are declared and every write scope is used by the workflow';
    },
  ],
  [
    'C143',
    async () => {
      const problems = gather(await workflowAudit, (result) => result.uses);
      if (problems.length > 0) throw new Error(`unpinned workflow actions: ${problems.join(' | ')}`);
      return 'every remote uses is pinned to a commit';
    },
  ],
  [
    'C144',
    async () => {
      const problems = gather(await workflowAudit, (result) => result.runs);
      if (problems.length > 0) throw new Error(`workflow expressions inside run scripts: ${problems.join(' | ')}`);
      return 'no workflow expression reaches a run script body';
    },
  ],
  [
    'C145',
    async () => {
      const problems = gather(await workflowAudit, (result) => result.comments.map((line) => `${result.file}:${line}`));
      if (problems.length > 0) throw new Error(`workflow files must carry no YAML comments: ${problems.join(', ')}`);
      return 'workflow files carry no YAML comments';
    },
  ],
  [
    'C152',
    () => {
      const compliant = yamlCommentLines(COMPLIANT);
      if (compliant.length !== 0)
        throw new Error(`a trailing pin annotation and a quoted "#!" are not YAML comments, got ${compliant.join(', ')}`);
      const commented = yamlCommentLines(COMMENTED);
      if (commented.length !== 1 || commented[0] !== 2)
        throw new Error(`a line-start YAML comment must be reported at line 2, got ${commented.join(', ')}`);
      return 'a line-start # is a comment; trailing pin annotations and #! content are not';
    },
  ],
  [
    'C184',
    () => {
      const clean = problemsOf(COMPLIANT);
      if (clean.permissions.length !== 0 || clean.uses.length !== 0 || clean.runs.length !== 0)
        throw new Error(
          `a compliant workflow must pass every parser, got ${[...clean.permissions, ...clean.uses, ...clean.runs].join(' | ')}`,
        );
      const bad = problemsOf(ADVERSARIAL);
      if (!bad.permissions.some((problem) => problem.includes('job "unpinned" has no permissions')))
        throw new Error(`a job with no permissions and no workflow-level declaration must be reported, got ${bad.permissions.join(' | ')}`);
      if (!bad.permissions.some((problem) => problem.includes('grants "contents: write" but nothing in the workflow uses it')))
        throw new Error(`an unused write scope must be reported, got ${bad.permissions.join(' | ')}`);
      if (bad.uses.length !== 1 || !bad.uses[0].includes('actions/checkout@v4'))
        throw new Error(`an unpinned remote uses must be reported once, got ${bad.uses.join(' | ')}`);
      if (bad.runs.length !== 2 || !bad.runs.some((problem) => problem.includes('run value embeds a workflow expression')))
        throw new Error(`an expression inside an inline run value must be reported, got ${bad.runs.join(' | ')}`);
      if (!bad.runs.some((problem) => problem.includes('run body embeds a workflow expression')))
        throw new Error(`an expression inside a block run body must be reported, got ${bad.runs.join(' | ')}`);
      const inline = problemsOf(INLINE_PERMISSIONS);
      if (!inline.permissions.some((problem) => problem.includes('must list scopes one per line')))
        throw new Error(`permissions written on one line must be reported, got ${inline.permissions.join(' | ')}`);
      const ghIssue = problemsOf(GH_ISSUE);
      if (ghIssue.permissions.length !== 0)
        throw new Error(`a workflow that opens an issue with the gh cli must pass, got ${ghIssue.permissions.join(' | ')}`);
      const deadIssue = problemsOf(DEAD_ISSUE);
      if (!deadIssue.permissions.some((problem) => problem.includes('grants "issues: write" but nothing in the workflow uses it')))
        throw new Error(`issues: write without any issue write must be reported, got ${deadIssue.permissions.join(' | ')}`);
      const pnpmProblems = (versions) => pnpmSetupVersionProblems([{ file: 'probe.yml', text: pnpmSetupFixture(versions) }], '11.28.5');
      if (pnpmProblems(['11.28.5']).length !== 0)
        throw new Error(`the normal pnpm/action-setup fixture must pass, got ${pnpmProblems(['11.28.5']).join(' | ')}`);
      if (!pnpmProblems(['11.28.4']).some((problem) => problem.includes('uses pnpm 11.28.4, expected 11.28.5')))
        throw new Error(`a drifted pnpm/action-setup version must be reported, got ${pnpmProblems(['11.28.4']).join(' | ')}`);
      if (!pnpmProblems([null]).some((problem) => problem.includes('must set exactly one with.version')))
        throw new Error(`a pnpm/action-setup step without with.version must be reported, got ${pnpmProblems([null]).join(' | ')}`);
      if (!pnpmProblems([]).some((problem) => problem.includes('at least one pnpm/action-setup')))
        throw new Error(`workflows without pnpm/action-setup must be reported, got ${pnpmProblems([]).join(' | ')}`);
      if (!pnpmProblems(['11.28.5', '11.28.4']).some((problem) => problem.includes('11.28.4')))
        throw new Error(`every pnpm/action-setup step must be checked, got ${pnpmProblems(['11.28.5', '11.28.4']).join(' | ')}`);
      return 'a compliant file passes; a job without permissions, an unused write scope, an unpinned uses, an expression in a run body, inline permissions and every pnpm/action-setup version/missing case are each caught; gh issue create counts as using issues: write';
    },
  ],
  ...contractCases,
  [
    'C211',
    async () => {
      const results = await workflowAudit;
      const files = results.map((result) => result.file.split('/').at(-1));
      for (const retired of ['dependabot-auto-merge.yml', 'live-signal.yml', 'stale.yml']) {
        if (files.includes(retired)) throw new Error(`${retired} must stay removed`);
      }
      if (!results.some((result) => result.file === PR_ARTIFACTS)) throw new Error(`${PR_ARTIFACTS} is missing`);
      for (const result of results) checkWorkflowAccess(result);
      return 'only publish.yml may write contents and only the same-repository checks report may write PR artifacts';
    },
  ],
  [
    'C228',
    async () => {
      const text = await readFile(join(ROOT, PR_ARTIFACTS), 'utf8');
      const reject = (file, candidate) => {
        if (!doesThrow(() => checkWorkflowAccess({ file, text: candidate }))) throw new Error(`${file} accepted unsafe report access`);
      };
      reject(`${WORKFLOWS}/copy.yml`, text);
      reject(`${WORKFLOWS}/other.yml`, COMPLIANT.replace('on: push', 'on: [pull_request_target]'));
      reject(`${WORKFLOWS}/other.yml`, COMPLIANT.replace('contents: read', 'pull-requests: write'));
      for (const [before, after] of [
        ['01. Checks', '10. Publish'],
        ['[completed]', '[completed, requested]'],
        ['  workflow_run:', '  workflow_dispatch:\n  workflow_run:'],
        ['actions: read', 'actions: write'],
        ['actions: read', 'actions: read\n  contents: read'],
        ['    steps:', '    permissions: { contents: write }\n    steps:'],
        ['    steps:', '    steps:\n      - uses: actions/checkout@v4'],
        ["node <<'NODE'", "node pr.js\n          node <<'NODE'"],
        ["node <<'NODE'", "node <<'NODE'\n          require('./pr.js');"],
        ["node <<'NODE'", "node <<'NODE'\n          api(`pulls/${number}/artifacts/checks`, {});"],
        ['/jobs?per_page=100', '/logs'],
        ['/jobs?per_page=100', '/artifacts'],
        ['head_repository.full_name == github.repository', 'head_repository.full_name != github.repository'],
        ['/artifacts/checks', '/merge'],
      ]) {
        const changed = text.replace(before, after);
        if (changed === text || !doesThrow(() => checkWorkflowAccess({ file: PR_ARTIFACTS, text: changed })))
          throw new Error(`pr-artifacts.yml must reject replacing ${before} with ${after}`);
      }
      return 'alternate writers, triggers, permissions, checkout and external code are rejected';
    },
  ],
  [
    'C229',
    async () => {
      const text = await readFile(join(ROOT, PR_ARTIFACTS), 'utf8');
      const script = checkWorkflowAccess({ file: PR_ARTIFACTS, text });
      const checks = await readFile(join(ROOT, WORKFLOWS, 'check.yml'), 'utf8');
      const workflow = workflowValue(parsers.yaml.parse(checks).children[0].children[1].children[0]);
      assert.equal(workflow.name, '01. Checks');
      const jobSteps = workflow.jobs.check.steps;
      const named = jobSteps.filter((step) => step.name);
      for (const command of ['pnpm check', 'pnpm e2e']) {
        const matches = named.filter((step) => step.name === `Run ${command}`);
        assert.equal(matches.length, 1, `check.yml must name Run ${command} once`);
        assert.equal(matches[0].run, command);
      }
      const replay = jobSteps.findIndex((step) => step.name === 'Run pnpm e2e');
      assert.equal(jobSteps.filter((step) => /\bpnpm e2e\b/u.test(step.run)).length, 1);
      assert.deepEqual(jobSteps[replay], { name: 'Run pnpm e2e', id: 'e2e', run: 'pnpm e2e', shell: 'bash' });
      assert.deepEqual(jobSteps[replay + 1], {
        name: 'E2E summary ${{ steps.e2e.outputs.e2e_counts }}',
        if: 'always()',
        run: 'true',
        shell: 'bash',
      });
      assert.equal(jobSteps.filter((step) => step.name?.startsWith('E2E summary')).length, 1);
      const steps = named.map(({ name }) => ({ name, conclusion: 'success' }));
      const success = replayReport(script, steps);
      assert.match(success.body, /actions\/runs\/42\/attempts\/2/u);
      assert.match(success.body, /Run pnpm check \| 通过/u);
      assert.match(success.body, /Run pnpm e2e \| 通过/u);
      const failed = steps.map((step) => (step.name === 'Run pnpm e2e' ? { ...step, conclusion: 'failure' } : step));
      const failure = replayReport(script, failed, { conclusion: 'failure' });
      assert.match(failure.body, /attempts\/2\) · 失败/u);
      assert.match(failure.body, /Run pnpm check \| 通过/u);
      assert.match(failure.body, /Run pnpm e2e \| 失败/u);
      const fork = { id: 8, full_name: 'fork/project' };
      const other = 'b'.repeat(40);
      for (const changes of [
        { run: { event: 'push' } },
        { run: { path: '.github/workflows/publish.yml' } },
        { run: { head_repository: fork } },
        { run: { pull_requests: [] } },
        { link: { head: { repo: fork, sha: 'a'.repeat(40) } } },
        { link: { head: { repo: { id: 7 }, sha: other } } },
        { link: { base: { repo: fork } } },
        { job: { head_sha: other } },
        { job: { run_attempt: 1 } },
        { latest: { id: 43 } },
        { latest: { run_attempt: 3 } },
        { latest: { head_sha: other } },
        { latest: { conclusion: 'failure' } },
        { pr: { state: 'closed' } },
        { pr: { number: 24 } },
        { pr: { base: { repo: fork } } },
        { pr: { head: { repo: fork, sha: 'a'.repeat(40) } } },
        { pr: { head: { repo: { full_name: 'example/project' }, sha: other } } },
      ]) {
        assert.equal(replayReport(script, steps, changes).outcome, 'report skipped', JSON.stringify(changes));
      }
      for (const changes of [{ jobs: { total_count: 2 } }, { runs: { total_count: 2 } }, { job: { steps: [] } }]) {
        assert.match(replayReport(script, steps, changes).outcome, /incomplete/iu);
      }
      return 'offline PR reports bind the current attempt and head, report failures, skip stale or foreign runs and reject missing data';
    },
  ],
  [
    'C230',
    async () => {
      const script = checkWorkflowAccess({ file: PR_ARTIFACTS, text: await readFile(join(ROOT, PR_ARTIFACTS), 'utf8') });
      const replay = { name: 'Run pnpm e2e', status: 'completed', conclusion: 'success' };
      const summary = (counts) => ({ ...replay, name: `E2E summary ${counts}` });
      const report = (steps, conclusion = 'success') => replayReport(script, steps, { conclusion }).body;
      const timing = { started_at: '2026-12-17T01:59:58Z', completed_at: '2026-12-17T02:00:03Z' };
      const success = report([{ ...replay, ...timing }, summary('30/30/30')]);
      assert.match(success, /离线测试（PR 自报） · 通过 30 项，执行 30 项，选中 30 项/u);
      assert.match(success, /检查步骤 \| 结果 \| 耗时/u);
      assert.match(success, /Run pnpm e2e \| 通过 \| 5 秒/u);
      const failed = { ...replay, conclusion: 'failure' };
      const failure = report([failed, summary('2/3/30')], 'failure');
      assert.match(failure, /离线测试（PR 自报） · 通过 2 项，执行 3 项，选中 30 项/u);
      assert.match(failure, /Run pnpm e2e \| 失败 \| —/u);
      assert.match(report([failed, summary('0/1/1')], 'failure'), /通过 0 项，执行 1 项，选中 1 项/u);
      assert.match(report([replay, summary('10000/10000/10000')], 'failure'), /通过 10000 项/u);
      const valid = summary('1/1/1');
      const unknown = (body) => {
        assert.match(body, /^离线测试（PR 自报） · 未知$/mu);
        assert.doesNotMatch(body, /E2E summary|通过 \d+ 项|@attacker|example\.org/u);
      };
      const invalidCounts = ['', '0/0/0', '1/1/2', '1/2/2', '3/2/2', '2/2/1', '10001/10001/10001', '01/01/01', '-1/1/1', '1e0/1/1'];
      const unsafeCounts = ['1/1/1\n| @attacker |', '1/1/1\n', '1/1/1 [link](https://example.org)', '9'.repeat(1000)];
      for (const counts of [...invalidCounts, ...unsafeCounts]) unknown(report([replay, summary(counts)]));
      for (const steps of [
        [replay],
        [valid],
        [valid, replay],
        [replay, replay, valid],
        [replay, valid, valid],
        [replay, valid, summary('bad')],
        [replay, { ...valid, conclusion: 'skipped' }],
        [replay, { ...valid, status: 'in_progress' }],
        [replay, { ...valid, name: [valid.name] }],
        [{ ...replay, conclusion: 'cancelled' }, valid],
        [failed, summary('0/1/2')],
      ]) {
        unknown(report(steps));
      }
      for (const counts of ['1/1/1', '2/1/3', '0/2/1', '0/0/1', '0/1/10001']) unknown(report([failed, summary(counts)], 'failure'));
      const skipped = report([{ ...replay, ...timing, conclusion: 'skipped' }, valid], 'failure');
      unknown(skipped);
      assert.match(skipped, /Run pnpm e2e \| 跳过 \| —/u);
      for (const completed_at of ['invalid', '2026-12-17T01:59:57Z']) {
        assert.match(report([{ ...replay, ...timing, completed_at }, valid]), /Run pnpm e2e \| 通过 \| —/u);
      }
      const check = { ...replay, ...timing, name: 'Run pnpm check', completed_at: '2026-12-17T02:00:03.500Z' };
      assert.match(report([check, replay, valid]), /Run pnpm check \| 通过 \| 5.5 秒/u);
      return 'PR-reported replay counts and step durations reject missing, ambiguous, inconsistent and untrusted data';
    },
  ],
  [
    'C212',
    async () => {
      const manifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
      if (!String(manifest.engines?.node ?? '').includes('>=24.0.0'))
        throw new Error('package engines must support the Node 24 check runtime');
      const pnpmVersion = /^pnpm@(.+)$/u.exec(String(manifest.packageManager ?? ''))?.[1];
      if (pnpmVersion === undefined) throw new Error('packageManager must pin pnpm');
      if (manifest.scripts?.quick !== 'pnpm check:types && pnpm lint')
        throw new Error('package quick must stay a focused type-check and lint command');
      if (Object.hasOwn(manifest.scripts ?? {}, 'check:compat')) throw new Error('the duplicate compatibility entry must stay removed');
      const results = await workflowAudit;
      for (const result of results) {
        for (const match of result.text.matchAll(/^\s*node-version:\s*(\S+)/gmu)) {
          if (!/^24(?:\.\d+){0,2}$/u.test(match[1])) throw new Error(`${result.file} uses unsupported Node ${match[1]}`);
        }
      }
      const pnpmProblems = pnpmSetupVersionProblems(results, pnpmVersion);
      if (pnpmProblems.length > 0) throw new Error(pnpmProblems.join(' | '));
      return `Node 24 and every pnpm/action-setup step use pnpm ${pnpmVersion} from packageManager`;
    },
  ],
  [
    'C214',
    async () => {
      const manifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
      if (!/^@[^/]+\/dsh-reach$/u.test(String(manifest.name ?? ''))) throw new Error('the package name must stay @<owner>/dsh-reach');
      const notes = await readFile(join(ROOT, 'scripts/release-notes.mjs'), 'utf8');
      if (!notes.includes('/dsh-reach/compare')) throw new Error('release notes must link to the dsh-reach repository');
      return 'package identity and release links both target dsh-reach';
    },
  ],
  [
    'C215',
    async () => {
      const publisher = await import(pathToFileURL(join(ROOT, 'scripts/publish-release.mjs')).href);
      if (typeof publisher.planRelease !== 'function') throw new Error('publish-release.mjs must export planRelease()');
      const notes = await import(pathToFileURL(join(ROOT, 'scripts/release-notes.mjs')).href);
      for (const name of ['analyzeRange', 'hasFeature', 'hasUserVisible', 'nextVersion']) {
        if (typeof notes[name] !== 'function') throw new Error(`release-notes.mjs must export ${name}()`);
      }
      return 'publish entry loads in-process and exports the release helpers';
    },
  ],
  ...Object.entries(RANGE_ROWS).map(([id, rows]) => [id, () => runRanges(rows)]),
  ['C223', invalidVersions],
  ['C224', latestTagCases],
  [
    'C225',
    () => {
      const steps = workflowSteps(STEP_FIXTURE, 'probe', 'probe.yml');
      if (steps.length !== 3) throw new Error(`workflowSteps must return 3 steps, got ${steps.length}`);
      if (steps[1].env.GH_TOKEN !== 'token' || steps[1].run.trim() !== 'preflight')
        throw new Error(`workflowSteps must keep step env and multiline run bodies together, got ${JSON.stringify(steps[1])}`);
      const requirements = [
        ['generate', { run: 'generate', env: { OUTPUT_DIR: 'temp' } }],
        ['preflight', { run: 'preflight', env: { GH_TOKEN: 'token' } }],
        ['tag', { run: 'tag' }],
      ];
      const ordered = stepOrderProblems(steps, requirements, 'probe.yml');
      if (ordered.length !== 0) throw new Error(`ordered steps must pass, got ${ordered.join(' | ')}`);
      const reversed = stepOrderProblems([steps[1], steps[0], steps[2]], requirements, 'probe.yml');
      if (!reversed.some((problem) => problem.includes('must run after')))
        throw new Error(`out-of-order steps must be reported, got ${reversed.join(' | ')}`);
      return 'workflowSteps keeps step env and multiline commands together and stepOrderProblems rejects out-of-order steps';
    },
  ],
  [
    'C226',
    async () => {
      const checkText = await readFile(join(ROOT, WORKFLOWS, 'check.yml'), 'utf8');
      const publishText = await readFile(join(ROOT, WORKFLOWS, 'publish.yml'), 'utf8');
      const brace = (text) => text.replace(/\$([A-Z][A-Z0-9_]*)\b/gu, (_, key) => '${' + key + '}');
      for (const [checks, publish] of [
        [checkText, publishText],
        [brace(checkText), brace(publishText)],
      ]) {
        const problems = releaseWorkflowProblems(checks, publish);
        if (problems.length > 0) throw new Error(problems.join(' | '));
        checkReleaseRegressions(checks, publish);
      }
      return 'check and publish workflows pin verified tool installs, preview notes, audit contracts, preflight before tag and attach both engineering logs from runner.temp';
    },
  ],
  [
    'C227',
    () => {
      const plan = withRepo({ tag: 'v1.2.3', messages: ['feat(search): 预览发布说明'] }, ({ cwd, head }) =>
        planned({ cwd, head }, 'latest', 'push', 'false'),
      );
      checkAll([
        [plan.prev, 'v1.2.3', 'push preview prev'],
        [plan.version, '1.3.0', 'push preview version'],
        [plan.action === 'release', false, 'push preview must not release'],
      ]);
      return 'push false plan previews prev and version from the repository head without releasing';
    },
  ],
];

const baseRepo = mkdtempSync(join(tmpdir(), 'release-gate-base-'));
let baseHead;
try {
  await runChecks(CASES, { note: 'colon' });
} finally {
  rmSync(baseRepo, { recursive: true, force: true });
}
