#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WORKFLOWS = '.github/workflows';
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
export function indentOf(line) {
  return line.length - line.trimStart().length;
}

export function yamlCommentLines(text) {
  const hits = [];
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (/^\s*#(?!!)/u.test(line)) hits.push(index + 1);
  }
  return hits;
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
    const signal = WRITE_SIGNALS.get(scope);
    if (signal === undefined || !signal.test(text))
      problems.push(`${parsed.file} grants "${scope}: write" but nothing in the workflow uses it`);
  }
  return problems;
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

const COMMENTED = [
  'name: 02. Bad',
  '# a real YAML comment',
  'on: push',
  'jobs:',
  '  bad:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 5',
].join('\n');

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

const INLINE_PERMISSIONS = [
  'name: 04. Inline',
  'on: push',
  'permissions: contents: write',
  'jobs:',
  '  one:',
  '    runs-on: ubuntu-latest',
].join('\n');

const GH_ISSUE = [
  'name: 05. Gh Issue',
  'on: workflow_dispatch',
  'permissions:',
  '  issues: write',
  'jobs:',
  '  report:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 5',
  '    steps:',
  '      - run: gh issue create --title x --body-file y',
].join('\n');

const DEAD_ISSUE = [
  'name: 06. Dead Issue',
  'on: workflow_dispatch',
  'permissions:',
  '  issues: write',
  'jobs:',
  '  report:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 5',
  '    steps:',
  '      - run: echo nothing',
].join('\n');

function problemsOf(text) {
  const parsed = parseWorkflow('probe.yml', text);
  parsed.text = text;
  parsed.uses = usesProblems('probe.yml', text);
  parsed.runs = runProblems('probe.yml', text);
  parsed.permissions = permissionsProblems(parsed);
  return parsed;
}

const CASES = [
  [
    'C141',
    async () => {
      const problems = gather(await audit(), (result) =>
        result.jobs.filter((job) => !job.timeout).map((job) => `${result.file}:${job.line} job "${job.name}" has no timeout-minutes`),
      );
      if (problems.length > 0) throw new Error(`workflow jobs without timeout-minutes: ${problems.join(', ')}`);
      return 'every job sets timeout-minutes';
    },
  ],
  [
    'C142',
    async () => {
      const problems = gather(await audit(), (result) => result.permissions);
      if (problems.length > 0) throw new Error(`workflow permissions: ${problems.join(' | ')}`);
      return 'permissions are declared and every write scope is used by the workflow';
    },
  ],
  [
    'C143',
    async () => {
      const problems = gather(await audit(), (result) => result.uses);
      if (problems.length > 0) throw new Error(`unpinned workflow actions: ${problems.join(' | ')}`);
      return 'every remote uses is pinned to a commit';
    },
  ],
  [
    'C144',
    async () => {
      const problems = gather(await audit(), (result) => result.runs);
      if (problems.length > 0) throw new Error(`workflow expressions inside run scripts: ${problems.join(' | ')}`);
      return 'no workflow expression reaches a run script body';
    },
  ],
  [
    'C145',
    async () => {
      const problems = gather(await audit(), (result) => result.comments.map((line) => `${result.file}:${line}`));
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
      return 'a compliant file passes; a job without permissions, an unused write scope, an unpinned uses, an expression in a run body and inline permissions are each caught; gh issue create counts as using issues: write';
    },
  ],
  [
    'C206',
    async () => {
      const text = await readFile(join(ROOT, WORKFLOWS, 'publish.yml'), 'utf8');
      if (text.includes('workflow_run')) throw new Error('publish.yml must not trigger on workflow_run');
      if (!text.includes('schedule:')) throw new Error('publish.yml must schedule the daily release check');
      if (!text.includes("cron: '30 20 * * *'")) throw new Error('publish.yml must run the daily release check at 20:30 UTC');
      if (!text.includes('workflow_dispatch:')) throw new Error('publish.yml must keep the manual workflow_dispatch entry');
      return 'publish.yml runs on a daily schedule and manual dispatch, not on workflow_run';
    },
  ],
];

let passed = 0;
let failed = 0;
for (const [id, body] of CASES) {
  try {
    const detail = await body();
    passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
