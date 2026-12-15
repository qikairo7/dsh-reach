#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runChecks, yamlCommentLines } from './gates-lib.mjs';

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
        '${{ github.repository_owner }}/dsh-reach-next',
        'actions/workflows/check.yml/runs?branch=main&event=push&head_sha=${SHA}',
        '.github/workflows/check.yml',
        'sort_by(.id)',
        'last',
        'completed:success',
        "registry-url: 'https://registry.npmjs.org'",
        'npm view "@qikairo7/dsh-reach@${VERSION}" version',
        'secrets.NPM_TOKEN',
        'npm publish "$TARBALL" --access public',
      ],
      forbiddenText: [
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
      const results = await audit();
      const files = results.map((result) => result.file.split('/').at(-1));
      for (const retired of ['dependabot-auto-merge.yml', 'live-signal.yml', 'stale.yml']) {
        if (files.includes(retired)) throw new Error(`${retired} must stay removed`);
      }
      const offenders = results.filter((result) => result.file.endsWith('/publish.yml') === false);
      const writes = offenders.flatMap((result) =>
        [...declaredPermissions(result)].filter(([, access]) => access === 'write').map(([scope]) => `${result.file}:${scope}`),
      );
      if (writes.length > 0) throw new Error(`only publish.yml may carry write permissions, saw ${writes.join(', ')}`);
      return 'automatic merge, stale and issue writers are absent; publish is the only write workflow';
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
      const results = await audit();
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
      if (!notes.includes('/dsh-reach-next/compare')) throw new Error('release notes must link to the dsh-reach-next repository');
      if (/\/dsh-reach\/compare/u.test(notes)) throw new Error('release notes must not link to the dsh-reach repository');
      return 'package identity stays dsh-reach while release links target dsh-reach-next';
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
];

await runChecks(CASES, { note: 'colon' });
