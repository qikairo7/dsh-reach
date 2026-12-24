#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Script, createContext } from 'node:vm';
import { parsers } from 'prettier/plugins/yaml';
import { compileRenderer } from '../config/build-pr-artifacts.ts';
import { runChecks, type CheckEntry, yamlCommentLines } from './gates-lib.ts';
import { parseModule, walk } from './module-syntax.ts';
import { analyzeRange, hasFeature, hasUserVisible, nextVersion } from './release-notes.ts';
import { latestTag, planRelease } from './publish-release.ts';
import { verifyPublished } from './verify-published.ts';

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
const UPLOAD_ARTIFACT_PIN = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9';
const CHECKOUT_PIN = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1';
const PNPM_SETUP_PIN = 'pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115';
const SETUP_NODE_PIN = 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce';
const DISPATCH_SHA = '${{ github.sha }}';
const PUBLISH_ENVIRONMENT = 'publish';
const PUBLISH_DEPLOYMENT = "${{ github.event_name == 'workflow_dispatch' && github.event.inputs.publish == 'true' }}";
const VERIFY_IF = "github.event_name == 'workflow_dispatch' && github.event.inputs.publish == 'true' && needs.publish.result == 'success'";
const VERIFY_PUBLISHED_COMMAND = 'node scripts/verify-published.js "$REPOSITORY" "$TAG" "$SHA" "$VERSION"';
const REAL_HEAD_SHA = '${{ github.event.pull_request.head.sha || github.sha }}';
const REAL_BASE_SHA = '${{ github.event.pull_request.base.sha || github.event.before }}';
const MAX_RUN_CHARACTERS = 21000;

type WorkflowMapping = { [key: string]: WorkflowValue };
type WorkflowValue = string | null | WorkflowValue[] | WorkflowMapping;
type YamlNode = { type: string; value?: unknown; anchor?: unknown; tag?: unknown; children?: YamlNode[] };
type WorkflowLine = { file: string; line: number; text: string };
type WorkflowJob = { name: string; line: number; timeout: boolean; permissions: Array<[string, string]> };
type ParsedWorkflow = {
  file: string;
  jobs: WorkflowJob[];
  workflowPermissions: Array<[string, string]>;
  permissionProblems: string[];
  comments: number[];
};
type AuditedWorkflow = ParsedWorkflow & { text: string; uses: string[]; runs: string[]; permissions: string[] };
type WorkflowStep = {
  [key: string]: unknown;
  id?: unknown;
  if?: unknown;
  uses?: unknown;
  run?: unknown;
  shell?: unknown;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
  name?: unknown;
};
type StepExpectation = {
  id?: string;
  if?: unknown;
  uses?: string;
  with?: Record<string, unknown>;
  paths?: string[];
  run?: string;
  env?: Record<string, unknown>;
};
type MutableJob = {
  [key: string]: unknown;
  steps: WorkflowStep[];
  if?: unknown;
  defaults?: Record<string, unknown>;
  uses?: unknown;
};
type SyntaxNode = {
  type: string;
  start: number;
  name?: string;
  value?: unknown;
  init?: SyntaxNode | null;
  id?: SyntaxNode | null;
  callee?: SyntaxNode;
  object?: SyntaxNode;
  property?: SyntaxNode;
  computed?: boolean;
  left?: SyntaxNode;
  right?: SyntaxNode;
  operator?: string;
  regex?: unknown;
  arguments?: SyntaxNode[];
  quasis?: Array<{ value: { cooked?: string } }>;
  expressions?: SyntaxNode[];
  properties?: SyntaxNode[];
  shorthand?: boolean;
  key?: SyntaxNode;
};
type ReplayStep = {
  [key: string]: unknown;
  name?: unknown;
  status?: unknown;
  conclusion?: unknown;
  started_at?: unknown;
  completed_at?: unknown;
};
type ReplayChanges = {
  conclusion?: string;
  link?: Record<string, unknown>;
  run?: Record<string, unknown>;
  job?: Record<string, unknown>;
  jobs?: Record<string, unknown>;
  latest?: Record<string, unknown>;
  runs?: Record<string, unknown>;
  pr?: Record<string, unknown>;
  files?: unknown;
  mutation?: { stage: 'files' | 'checks' | 'demo'; field: 'head' | 'base' | 'attempt' };
};
type ReplayRequest = {
  method: 'GET' | 'PUT';
  args: string[];
  input: string | null;
  optionKeys: string[];
  maxBuffer?: unknown;
};
type ReplayWrite = { path: string; payload: { type?: unknown; body: string; commit_oid?: unknown } };
type ReplayResult = {
  outcome: string;
  body: string;
  writes: ReplayWrite[];
  requests: ReplayRequest[];
  rendered: unknown[];
  tempFiles: Array<{ path: string; content: string; encoding?: unknown }>;
};
type PrArtifactsAccess = { script: Script; renderer: string };
type RangeExpectation = {
  bucket?: [string, string];
  feature?: boolean;
  visible?: boolean;
  empty?: string;
  breaking?: boolean;
  nextBreaking?: string;
};
type RangeRow = [name: string, tag: string, messages: string | string[], version: string, expected?: RangeExpectation];
type WorkflowContract = {
  file: string;
  result: string;
  requiredTriggers: string[];
  requiredTriggerText?: string[];
  forbiddenTriggers: string[];
  forbiddenTriggerText?: string[];
  permissions?: Record<string, string>;
  exactPermissions?: boolean;
  forbiddenPermissions?: string[];
  requiredText: string[];
  forbiddenText: string[];
};
type RegressionCandidate = {
  checkName: string;
  publishName: string;
  verifyName: string;
  checkJobs: Record<string, MutableJob>;
  publishJobs: Record<string, MutableJob>;
  checkJob: MutableJob;
  publishJob: MutableJob;
  verifyJob: MutableJob;
  checkSteps: WorkflowStep[];
  publishSteps: WorkflowStep[];
  verifySteps: WorkflowStep[];
};
type Case = CheckEntry;
type RepoOptions = { tag?: string | null; tags?: string[]; messages?: string | string[] };
type RepoContext = { cwd: string; head: string };

const yamlParser = parsers.yaml as unknown as { parse(text: string): YamlNode };

function isWorkflowMapping(value: WorkflowValue | undefined): value is WorkflowMapping {
  return value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value);
}

function mappingOf(value: WorkflowValue | undefined): WorkflowMapping {
  return isWorkflowMapping(value) ? value : {};
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function topLevelSection(text: string, name: string): string {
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

function parsePermissions(
  lines: WorkflowLine[],
  start: number,
  baseIndent: number,
): { scopes: Map<string, string>; problems: string[]; end: number } {
  const scopes = new Map<string, string>();
  const problems: string[] = [];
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

function parseWorkflow(file: string, text: string): ParsedWorkflow {
  const lines: WorkflowLine[] = text.split(/\r?\n/u).map((line, index) => ({ file, line: index + 1, text: line }));
  const jobs: WorkflowJob[] = [];
  const workflowPermissions: Array<[string, string]> = [];
  const permissionProblems: string[] = [];
  let section: string | null = null;
  let currentJob: WorkflowJob | null = null;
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

function usesProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    const match = /^\s*(?:-\s*)?uses:\s*(\S+)/u.exec(line);
    if (match === null) continue;
    const value = match[1];
    if (value.startsWith('./')) continue;
    if (!/@[0-9a-f]{40}$/u.test(value)) problems.push(`${file}:${index + 1} uses "${value}" must be pinned to a 40-character commit`);
  }
  return problems;
}

function runProblems(file: string, text: string): string[] {
  const problems: string[] = [];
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
  let workflow: WorkflowMapping;
  try {
    workflow = workflowDocument(file, text);
  } catch {
    return problems;
  }
  const visit = (value: WorkflowValue, path: string): void => {
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) visit(item, `${path}[${index}]`);
      return;
    }
    if (!isWorkflowMapping(value)) return;
    for (const [key, child] of Object.entries(value)) {
      const childPath = path === '' ? key : `${path}.${key}`;
      if (key === 'run' && typeof child === 'string') {
        if (child.length > MAX_RUN_CHARACTERS)
          problems.push(`${file} ${childPath} is ${child.length} characters, exceeding the ${MAX_RUN_CHARACTERS}-character limit`);
        continue;
      }
      visit(child, childPath);
    }
  };
  visit(workflow, '');
  return problems;
}

function declaredPermissions(parsed: ParsedWorkflow): Map<string, string> {
  const declared = new Map<string, string>(parsed.workflowPermissions);
  for (const job of parsed.jobs) for (const [scope, access] of job.permissions) declared.set(scope, access);
  return declared;
}

function permissionsProblems(parsed: ParsedWorkflow & { text: string }): string[] {
  const problems = [...parsed.permissionProblems];
  if (parsed.workflowPermissions.length === 0) {
    for (const job of parsed.jobs) {
      if (job.permissions.length === 0)
        problems.push(`${parsed.file}:${job.line} job "${job.name}" has no permissions and the workflow declares none`);
    }
  }
  const text = parsed.text;
  const declarations = [...parsed.workflowPermissions, ...parsed.jobs.flatMap((job) => job.permissions)];
  for (const [scope, access] of declarations) {
    if (access !== 'write') continue;
    if (parsed.file === PR_ARTIFACTS && scope === 'pull-requests' && /\bPUT\b/u.test(text) && text.includes('/artifacts/Review%20Summary'))
      continue;
    const signal = WRITE_SIGNALS.get(scope);
    if (signal === undefined || !signal.test(text))
      problems.push(`${parsed.file} grants "${scope}: write" but nothing in the workflow uses it`);
  }
  return problems;
}

function workflowValue(node: YamlNode | undefined): WorkflowValue {
  if (!node) return null;
  if (node.anchor || node.tag) throw new Error('workflow anchors and tags are unsupported');
  if (node.type === 'mapping' || node.type === 'flowMapping') {
    const entries: Array<[string, WorkflowValue]> = (node.children ?? []).map((entry) => {
      const [key, value] = entry.children ?? [];
      return [String(workflowValue(key?.children?.[0])), workflowValue(value?.children?.[0])];
    });
    const mapping = Object.fromEntries(entries);
    if (Object.keys(mapping).length !== entries.length) throw new Error('duplicate workflow key');
    return mapping;
  }
  if (node.type === 'sequence' || node.type === 'flowSequence')
    return (node.children ?? []).map((item) => workflowValue(item.children?.[0]));
  if (typeof node.value !== 'string' || node.type === 'alias') throw new Error(`unsupported workflow value ${node.type}`);
  return node.value;
}

function syntaxName(node: SyntaxNode | null | undefined): string | undefined {
  return node?.type === 'Identifier' ? node.name : undefined;
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isSyntaxNode(value: unknown): value is SyntaxNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string' &&
    'start' in value &&
    typeof value.start === 'number'
  );
}

function syntaxMemberPath(node: SyntaxNode | null | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Identifier') return node.name;
  if (node.type !== 'MemberExpression' || node.computed === true) return undefined;
  const base = syntaxMemberPath(node.object);
  const property = syntaxName(node.property);
  return base !== undefined && property !== undefined ? `${base}.${property}` : undefined;
}

function syntaxLiteralString(node: SyntaxNode | null | undefined): string | undefined {
  return node?.type === 'Literal' && typeof node.value === 'string' ? node.value : undefined;
}

function syntaxConstantNumber(node: SyntaxNode | null | undefined): number | undefined {
  if (!node) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'number') return node.value;
  if (node.type !== 'BinaryExpression' || node.operator === undefined) return undefined;
  const left = syntaxConstantNumber(node.left);
  const right = syntaxConstantNumber(node.right);
  if (left === undefined || right === undefined) return undefined;
  if (node.operator === '*') return left * right;
  if (node.operator === '+') return left + right;
  if (node.operator === '-') return left - right;
  if (node.operator === '/') return left / right;
  return undefined;
}

function syntaxExpressionSignature(node: SyntaxNode | null | undefined): string | undefined {
  const path = syntaxMemberPath(node);
  if (path !== undefined) return path;
  if (node?.type === 'Literal' && typeof node.value === 'string') return JSON.stringify(node.value);
  if (node?.type === 'Literal' && typeof node.value === 'number') return String(node.value);
  return undefined;
}

function syntaxTemplate(node: SyntaxNode | null | undefined): string | undefined {
  if (node?.type !== 'TemplateLiteral' || !node.quasis || !node.expressions) return undefined;
  if (node.quasis.length !== node.expressions.length + 1) return undefined;
  let output = node.quasis[0]?.value.cooked ?? '';
  for (const [index, expression] of node.expressions.entries()) {
    const signature = syntaxExpressionSignature(expression);
    if (signature === undefined) return undefined;
    output += '${' + signature + '}' + (node.quasis[index + 1]?.value.cooked ?? '');
  }
  return output;
}

function syntaxObjectProperties(node: SyntaxNode | null | undefined): Map<string, SyntaxNode> | undefined {
  if (node?.type !== 'ObjectExpression' || !node.properties) return undefined;
  const properties = new Map<string, SyntaxNode>();
  for (const property of node.properties) {
    if (property.type !== 'Property' || property.computed === true) return undefined;
    const key = syntaxName(property.key);
    const value = isSyntaxNode(property.value) ? property.value : undefined;
    if (key === undefined || value === undefined || properties.has(key)) return undefined;
    properties.set(key, value);
  }
  return properties;
}

function isReplayRequest(value: unknown): value is ReplayRequest {
  return (
    isRecordValue(value) &&
    (value.method === 'GET' || value.method === 'PUT') &&
    isStringArray(value.args) &&
    (value.input === null || typeof value.input === 'string') &&
    isStringArray(value.optionKeys) &&
    'maxBuffer' in value
  );
}

function isReplayTempFile(value: unknown): value is { path: string; content: string; encoding?: unknown } {
  return isRecordValue(value) && typeof value.path === 'string' && typeof value.content === 'string';
}

function isArtifactPayload(value: unknown): value is ReplayWrite['payload'] {
  return (
    isRecordValue(value) && typeof value.body === 'string' && isDeepStrictEqual(Object.keys(value).sort(), ['body', 'commit_oid', 'type'])
  );
}

function checkReportScript(script: string): Script {
  const source = /^node <<'NODE'\n([\s\S]+)\nNODE\s*$/u.exec(script)?.[1];
  if (!source || /^NODE$/mu.test(source)) throw new Error('pr-artifacts.yml must run only the inline Node report');
  const { parsed } = parseModule(source, 'pr-artifacts.cjs', undefined);
  const methods = new Set(
    'parse stringify isSafeInteger isArray test filter map get join some sort startsWith includes min has set bindVolume bindSummary'.split(
      ' ',
    ),
  );
  const constructors = new Set(['Map', 'Error']);
  const helpers = new Set<string>();
  const trustedBindings = new Set([
    'childProcess',
    'fileSystem',
    'startedAt',
    'env',
    'eventPath',
    'repo',
    'server',
    'runnerTemp',
    'rendererSource',
    'rendererFile',
    'rendererModule',
    'render',
  ]);
  const seenBindings = new Set<string>();
  const allowedPushes = new Set(['args', 'links', 'jobs', 'files', 'items', 'totals']);
  const endpoints: Array<[string, number]> = [];
  const publishes: Array<{ path: string; type: string; body: string }> = [];
  let childProcessRequires = 0;
  let fileSystemRequires = 0;
  let rendererRequires = 0;
  let fileReads = 0;
  let fileWrites = 0;
  const archiveCalls: string[] = [];
  let commands = 0;
  let argsPushes = 0;
  let exitCalls = 0;
  let renderCalls = 0;
  let clockReads = 0;
  let apiWrappers = 0;
  walk(parsed.program, (node, ancestors) => {
    const syntax = node as unknown as SyntaxNode;
    if (['ImportExpression', 'ImportDeclaration', 'TaggedTemplateExpression', 'ThisExpression'].includes(syntax.type))
      throw new Error('pr-artifacts.yml must not load external code');
    if (syntax.type === 'AssignmentExpression' && syntax.left?.type === 'Identifier')
      throw new Error('pr-artifacts.yml must not reassign trusted bindings');
    if (syntax.type === 'FunctionDeclaration' && syntax.id?.name) {
      if (trustedBindings.has(syntax.id.name) || helpers.has(syntax.id.name))
        throw new Error(`pr-artifacts.yml must not redeclare ${syntax.id.name}`);
      helpers.add(syntax.id.name);
      return;
    }
    if (syntax.type === 'VariableDeclarator' && syntax.id?.type === 'Identifier' && syntax.id.name) {
      const name = syntax.id.name;
      if (trustedBindings.has(name)) {
        if (seenBindings.has(name)) throw new Error(`pr-artifacts.yml must bind ${name} once`);
        seenBindings.add(name);
      }
      const init = syntax.init;
      if (init?.type === 'ArrowFunctionExpression') {
        if (helpers.has(name)) throw new Error(`pr-artifacts.yml must not redeclare ${name}`);
        helpers.add(name);
      }
      if (name === 'env' && syntaxMemberPath(init) !== 'process.env')
        throw new Error('pr-artifacts.yml must read the workflow environment directly');
      const expectedEnv: Record<string, string> = {
        eventPath: 'env.GITHUB_EVENT_PATH',
        repo: 'env.GITHUB_REPOSITORY',
        server: 'env.GITHUB_SERVER_URL',
        runnerTemp: 'env.RUNNER_TEMP',
      };
      if (
        name === 'rendererSource' &&
        (init?.type !== 'BinaryExpression' ||
          init.operator !== '+' ||
          syntaxMemberPath(init.left) !== 'env.PR_ARTIFACTS_RENDERER' ||
          syntaxMemberPath(init.right) !== 'env.PR_ARTIFACTS_RENDERER_2')
      )
        throw new Error('pr-artifacts.yml renderer must use both trusted blocks in order');
      if (expectedEnv[name] !== undefined && syntaxMemberPath(init) !== expectedEnv[name])
        throw new Error(`pr-artifacts.yml must read ${name} from ${expectedEnv[name]}`);
      if (name === 'rendererFile' && syntaxTemplate(init) !== '${runnerTemp}/pr-artifacts-renderer-${process.pid}.cjs')
        throw new Error('pr-artifacts.yml must write the renderer to the fixed runner temp path');
      if (name === 'render') {
        if (syntaxMemberPath(init) !== 'rendererModule.render') throw new Error('pr-artifacts.yml must use only the trusted render export');
        helpers.add('render');
      }
    }
    if (syntax.type === 'NewExpression') {
      const constructor = syntaxName(syntax.callee);
      if (constructor === undefined || !constructors.has(constructor))
        throw new Error(`pr-artifacts.yml unexpected constructor at offset ${syntax.start}`);
      return;
    }
    if (syntax.type !== 'CallExpression') return;
    const callee = syntax.callee;
    if (!callee) return;
    const args = syntax.arguments ?? [];
    const [first, second, third] = args;
    const name = syntaxName(callee);
    const property = callee.type === 'MemberExpression' && callee.computed !== true ? syntaxName(callee.property) : undefined;
    if (syntaxMemberPath(callee) === 'Date.now') {
      const parent = ancestors.at(-1);
      assert.equal(parent?.type, 'VariableDeclarator');
      assert.equal(parent.id.type, 'Identifier');
      assert.equal(parent.id.name, 'startedAt');
      assert.equal(args.length, 0);
      clockReads += 1;
      return;
    }
    if (name === 'require') {
      const parent = ancestors.at(-1) as unknown as SyntaxNode | undefined;
      const declarator = parent?.type === 'VariableDeclarator' ? parent : undefined;
      const binding = syntaxName(declarator?.id);
      const moduleName = syntaxLiteralString(first);
      if (moduleName === 'node:child_process' && binding === 'childProcess') {
        childProcessRequires += 1;
        return;
      }
      if (moduleName === 'node:fs' && binding === 'fileSystem') {
        fileSystemRequires += 1;
        return;
      }
      if (moduleName === undefined && syntaxName(first) === 'rendererFile' && binding === 'rendererModule') {
        rendererRequires += 1;
        return;
      }
      throw new Error('pr-artifacts.yml must not load external code');
    }
    if (property === 'readFileSync' && syntaxName(callee.object) === 'fileSystem') {
      assert.equal(args.length, 2);
      assert.equal(syntaxName(first), 'eventPath');
      assert.equal(syntaxLiteralString(second), 'utf8');
      fileReads += 1;
      return;
    }
    const method = syntaxMemberPath(callee);
    if (
      method === 'rendered.archive' ||
      method === 'fileSystem.mkdirSync' ||
      method === 'fileSystem.appendFileSync' ||
      (method === 'fileSystem.writeFileSync' && syntaxName(first) !== 'rendererFile')
    ) {
      const guard = ancestors.findLast((ancestor) => ancestor.type === 'IfStatement');
      assert.ok(guard?.type === 'IfStatement' && guard.test.type === 'BinaryExpression' && guard.test.operator === '===');
      assert.ok(guard.test.left.type === 'Identifier' && guard.test.left.name === 'next');
      assert.ok(guard.test.right.type === 'Literal' && guard.test.right.value === null);
      assert.ok(!guard.alternate && guard.consequent.type === 'BlockStatement');
      const initial = guard.consequent.body[0];
      assert.ok(initial?.type === 'ExpressionStatement' && initial.expression.type === 'CallExpression');
      assert.ok(initial.expression.callee.type === 'Identifier' && initial.expression.callee.name === 'verifySnapshot');
      assert.equal(initial.expression.arguments.length, 0);
      if (method === 'fileSystem.mkdirSync') {
        assert.equal(args.length, 1);
        assert.equal(syntaxTemplate(first), '${runnerTemp}/pr-artifacts');
      } else if (method === 'fileSystem.appendFileSync') {
        assert.equal(args.length, 2);
        if (syntaxMemberPath(first) === 'env.GITHUB_STEP_SUMMARY') {
          assert.equal(
            syntaxTemplate(second),
            '原生分卷超出容量或上传时间。请下载本次运行的 pr-artifacts 副本，解压后打开 review-summary.md。提交 ${sha} 仍需核对原生产物。\n',
          );
        } else {
          assert.equal(syntaxMemberPath(first), 'env.GITHUB_OUTPUT');
          assert.equal(syntaxLiteralString(second), 'archive=true\n');
        }
        archiveCalls.push(String(syntaxMemberPath(first)));
        return;
      } else {
        const loop = ancestors.findLast((ancestor) => ancestor.type === 'ForOfStatement');
        assert.ok(loop?.type === 'ForOfStatement' && loop.left.type === 'VariableDeclaration' && loop.left.kind === 'const');
        const binding = loop.left.declarations[0]?.id;
        assert.ok(binding?.type === 'Identifier' && binding.name === 'file');
        assert.ok(
          loop.right.type === 'CallExpression' &&
            isSyntaxNode(loop.right.callee) &&
            syntaxMemberPath(loop.right.callee) === 'rendered.archive',
        );
        if (method === 'rendered.archive') {
          assert.equal(args.length, 0);
          assert.equal(loop.right.start, syntax.start);
        } else {
          assert.equal(args.length, 3);
          assert.equal(syntaxTemplate(first), '${runnerTemp}/pr-artifacts/${file.name}');
          assert.equal(syntaxMemberPath(second), 'file.body');
          const options = syntaxObjectProperties(third);
          assert.ok(options?.size === 1 && syntaxLiteralString(options.get('flag')) === 'wx');
        }
      }
      archiveCalls.push(method);
      return;
    }
    if (property === 'writeFileSync' && syntaxName(callee.object) === 'fileSystem') {
      assert.equal(args.length, 3);
      assert.equal(syntaxName(first), 'rendererFile');
      assert.equal(syntaxName(second), 'rendererSource');
      assert.equal(syntaxLiteralString(third), 'utf8');
      fileWrites += 1;
      return;
    }
    if (property === 'execFileSync' && syntaxName(callee.object) === 'childProcess') {
      assert.equal(syntaxLiteralString(first), 'gh');
      assert.equal(syntaxName(second), 'args');
      const options = syntaxObjectProperties(third);
      if (options === undefined) throw new Error('pr-artifacts.yml execFileSync must use explicit options');
      assert.deepEqual([...options.keys()].sort(), ['encoding', 'input', 'maxBuffer', 'stdio']);
      assert.equal(syntaxName(options.get('input')), 'input');
      assert.equal(syntaxLiteralString(options.get('encoding')), 'utf8');
      assert.equal(syntaxLiteralString(options.get('stdio')), 'pipe');
      assert.equal(syntaxConstantNumber(options.get('maxBuffer')), 144 * 1024 * 1024);
      commands += 1;
      return;
    }
    if (syntaxMemberPath(callee) === 'process.exit') {
      assert.equal(args.length, 1);
      assert.equal(syntaxConstantNumber(first), 0);
      exitCalls += 1;
      return;
    }
    if (property === 'push') {
      const target = syntaxName(callee.object);
      if (target === 'args') {
        assert.deepEqual(
          args.map((arg) => syntaxLiteralString(arg)),
          ['--method', 'PUT', '--input', '-', '--include'],
        );
        argsPushes += 1;
        return;
      }
      if (target !== undefined && allowedPushes.has(target)) return;
      throw new Error(`pr-artifacts.yml unexpected push at offset ${syntax.start}`);
    }
    if (name === 'api') {
      if (args.length === 1) {
        const endpoint = syntaxTemplate(first);
        if (endpoint === undefined) throw new Error('pr-artifacts.yml api path must be a fixed template');
        if (
          endpoint === '${path}' &&
          !ancestors.some((ancestor) => ancestor.type === 'FunctionDeclaration' && syntaxName(ancestor.id) === 'readEvidence')
        )
          throw new Error('unscoped evidence GET');
        endpoints.push([endpoint, 1]);
        return;
      }
      if (args.length === 2 && syntaxName(first) === 'path') {
        const insidePublish = ancestors.some(
          (ancestor) => ancestor.type === 'FunctionDeclaration' && syntaxName(ancestor.id) === 'publish',
        );
        if (!insidePublish) throw new Error('pr-artifacts.yml api wrapper must be the publish helper');
        apiWrappers += 1;
        return;
      }
      throw new Error(`pr-artifacts.yml unexpected api call at offset ${syntax.start}`);
    }
    if (name === 'publish') {
      const path = syntaxTemplate(first);
      if (path === undefined) throw new Error('pr-artifacts.yml publish path must be a fixed template');
      const payload = syntaxObjectProperties(second);
      if (payload === undefined) throw new Error('pr-artifacts.yml publish payload must be an object');
      assert.deepEqual([...payload.keys()].sort(), ['body', 'commit_oid', 'type']);
      const supplement = path.endsWith('/Review%20Summary%20${part.index}');
      const expectedType = supplement || path.endsWith('/Review%20Summary') ? 'generic' : 'embedded_html';
      const expectedBody = supplement ? 'part.body' : expectedType === 'generic' ? 'rendered.summary' : 'html';
      assert.equal(syntaxLiteralString(payload.get('type')), expectedType);
      assert.equal(syntaxMemberPath(payload.get('body')), expectedBody);
      assert.equal(syntaxName(payload.get('commit_oid')), 'sha');
      publishes.push({ path, type: expectedType, body: expectedBody });
      return;
    }
    if (name === 'render') {
      if (!helpers.has('render')) throw new Error('pr-artifacts.yml must load the trusted render export');
      assert.equal(args.length, 5);
      assert.equal(syntaxName(second), 'readEvidence');
      assert.equal(syntaxName(args[4]), 'uiSmokeStatus');
      const input = syntaxObjectProperties(first);
      if (input === undefined) throw new Error('pr-artifacts.yml render input must be an object');
      assert.equal(syntaxName(input.get('startedAt')), 'startedAt');
      assert.deepEqual([...input.keys()].sort(), [
        'attempt',
        'base',
        'body',
        'checks',
        'conclusion',
        'files',
        'number',
        'repo',
        'runId',
        'sha',
        'startedAt',
        'target',
        'title',
        'total',
      ]);
      renderCalls += 1;
      return;
    }
    if (name !== undefined && helpers.has(name)) return;
    if (syntaxMemberPath(callee) === 'rendered.waitForWrite' && (args.length === 0 || (args.length === 1 && syntaxName(first) === 'error')))
      return;
    if (
      syntaxMemberPath(callee) === 'result.smaller' &&
      args.length === 2 &&
      syntaxMemberPath(first) === 'error.rejected' &&
      syntaxMemberPath(second) === 'error.cause'
    )
      return;
    if (property !== undefined && methods.has(property)) return;
    if (callee.type === 'MemberExpression' && callee.object?.regex && property === 'exec') return;
    throw new Error(`pr-artifacts.yml unexpected call at offset ${syntax.start}`);
  });
  assert.equal(childProcessRequires, 1, 'report must bind node:child_process once');
  assert.equal(fileSystemRequires, 1, 'report must bind node:fs once');
  assert.equal(rendererRequires, 1, 'report must load the trusted renderer once');
  assert.equal(fileReads, 1, 'report must read only the event file');
  assert.equal(fileWrites, 1, 'report must write the trusted renderer once');
  assert.deepEqual(archiveCalls, [
    'fileSystem.mkdirSync',
    'rendered.archive',
    'fileSystem.writeFileSync',
    'env.GITHUB_STEP_SUMMARY',
    'env.GITHUB_OUTPUT',
  ]);
  assert.equal(commands, 1, 'report must invoke gh through one entry point');
  assert.equal(argsPushes, 1, 'report must set fixed gh PUT flags once');
  assert.equal(exitCalls, 1, 'report must exit only through the skip helper');
  assert.equal(renderCalls, 1, 'report must render the pages once');
  assert.equal(clockReads, 1, 'report must read its start time once');
  assert.equal(apiWrappers, 1, 'report must publish through one checked wrapper');
  assert.deepEqual(endpoints, [
    ['actions/runs/${id}/attempts/${attempt}/jobs?per_page=100${suffix}', 1],
    ['actions/workflows/ui-smoke.yml/runs?event=pull_request&head_sha=${sha}&per_page=100${suffix}', 1],
    ['actions/workflows/check.yml/runs?event=pull_request&head_sha=${sha}&per_page=100${suffix}', 1],
    ['pulls/${number}', 1],
    ['pulls/${number}/files?per_page=100&page=${page}', 1],
    ['${path}', 1],
  ]);
  assert.deepEqual(publishes, [
    { path: 'pulls/${number}/artifacts/Visual%20Diff${suffix}', type: 'embedded_html', body: 'html' },
    { path: 'pulls/${number}/artifacts/Behavior%20Diff${suffix}', type: 'embedded_html', body: 'html' },
    { path: 'pulls/${number}/artifacts/Code%20Tour${suffix}', type: 'embedded_html', body: 'html' },
    { path: 'pulls/${number}/artifacts/PR%20Collision%20Detector${suffix}', type: 'embedded_html', body: 'html' },
    { path: 'pulls/${number}/artifacts/Review%20Summary%20${part.index}', type: 'generic', body: 'part.body' },
    { path: 'pulls/${number}/artifacts/Review%20Summary', type: 'generic', body: 'rendered.summary' },
  ]);
  return new Script(source, { filename: PR_ARTIFACTS });
}

const reportMocks = new Script(`
  const { event, responses, mutations } = JSON.parse(fixture);
  const process = {
    env: {
      GITHUB_EVENT_PATH: 'event',
      GITHUB_REPOSITORY: 'example/project',
      GITHUB_SERVER_URL: 'https://example.invalid',
      RUNNER_TEMP: '/tmp/pr-artifacts-test',
      PR_ARTIFACTS_RENDERER: 'trusted-renderer',
      PR_ARTIFACTS_RENDERER_2: '',
    },
    pid: 4242,
    exit(code) { throw code === 0 ? 'report skipped' : 'unexpected exit'; },
  };
  const requests = [];
  const tempFiles = [];
  const renderedInputs = [];
  Date.now = () => 1_800_000_000_000;
  const rendererPath = '/tmp/pr-artifacts-test/pr-artifacts-renderer-4242.cjs';
  const filesPath = 'repos/example/project/pulls/23/files?per_page=100&page=1';
  let puts = 0;
  function apply(stage) {
    for (const mutation of mutations ?? []) {
      if (mutation.stage === stage) responses[mutation.path] = mutation.response;
    }
  }
  function require(name) {
    if (name === 'node:fs') return {
      readFileSync(path, encoding) {
        if (path !== 'event' || encoding !== 'utf8') throw 'unexpected file';
        return JSON.stringify(event);
      },
      writeFileSync(path, content, encoding) {
        tempFiles.push({ path, content, encoding });
      },
    };
    if (name === 'node:child_process') return {
      execFileSync(command, args, options) {
        if (command !== 'gh') throw 'unexpected command';
        const isPut = args.includes('--method');
        const path = args[3];
        requests.push({
          method: isPut ? 'PUT' : 'GET',
          args: [...args],
          input: options.input === undefined ? null : options.input,
          optionKeys: Object.keys(options).sort(),
          maxBuffer: options.maxBuffer,
        });
        if (isPut) {
          puts += 1;
          if (puts === 1) apply('checks');
          if (puts === 2) apply('demo');
          return JSON.stringify({ number: puts });
        }
        const output = JSON.stringify(responses[path]);
        if (path === filesPath) apply('files');
        return output;
      },
    };
    if (name === rendererPath) {
      if (tempFiles.length !== 1 || tempFiles[0].path !== rendererPath || tempFiles[0].content !== process.env.PR_ARTIFACTS_RENDERER)
        throw 'untrusted renderer file';
      return {
        render(input, read, wait, peers, smoke) {
          const { checks, ...fields } = input;
          renderedInputs.push(fields);
          const ui = smoke();
          const html = '<!doctype html><html lang="zh-CN"><head><meta name="dsh-run" content="' + input.runId + ':' + input.attempt + '"><meta name="dsh-head" content="' + input.sha + '"><meta name="dsh-base" content="' + input.base + '"></head><body>变更</body></html>';
          return {summary: input.checks + '\\n独立 [03. UI Smoke](' + ui.link + ') · ' + ui.label,behavior:html,tour:html,parts:[],waitForWrite:()=>true};
        },
      };
    }
    throw 'unexpected module';
  }
`);
const readReplayState = new Script('JSON.stringify({ requests, tempFiles, renderedInputs })');

function replayReport(script: Script, steps: ReplayStep[], changes: ReplayChanges = {}): ReplayResult {
  const repo = { id: 7, full_name: 'example/project' };
  const sha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const other = 'c'.repeat(40);
  const prBase = {
    number: 23,
    state: 'open',
    title: 'Test PR',
    body: 'Text',
    changed_files: 1,
    head: { repo, sha },
    base: { repo, sha: baseSha, ref: 'main' },
  };
  const pr = { ...prBase, ...changes.pr };
  const link = { ...prBase, ...changes.link };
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
    pull_requests: [link],
  };
  const uiSmokeRun = {
    ...run,
    id: 77,
    run_attempt: 1,
    conclusion: 'success',
    path: '.github/workflows/ui-smoke.yml',
  };
  const job = {
    name: 'check',
    run_id: 42,
    run_attempt: 2,
    head_sha: sha,
    status: 'completed',
    conclusion: run.conclusion,
    steps,
  };
  const root = `repos/${repo.full_name}`;
  const event = { repository: repo, workflow_run: { ...run, pull_requests: [link], ...changes.run } };
  const jobsPath = `${root}/actions/runs/42/attempts/2/jobs?per_page=100`;
  const uiRunsPath = `${root}/actions/workflows/ui-smoke.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`;
  const runsPath = `${root}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`;
  const prPath = `${root}/pulls/23`;
  const filesPath = `${root}/pulls/23/files?per_page=100&page=1`;
  const defaultFiles = [{ filename: 'src/app.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' }];
  const responses: Record<string, unknown> = {
    [jobsPath]: { total_count: 1, jobs: [{ ...job, ...changes.job }], ...changes.jobs },
    [uiRunsPath]: { total_count: 1, workflow_runs: [uiSmokeRun] },
    [runsPath]: {
      total_count: 1,
      workflow_runs: [{ ...run, ...changes.latest }],
      ...changes.runs,
    },
    [prPath]: pr,
    [filesPath]: changes.files ?? defaultFiles,
  };
  const mutations: Array<{ stage: string; path: string; response: unknown }> = [];
  if (changes.mutation !== undefined) {
    const { stage, field } = changes.mutation;
    if (field === 'attempt') {
      const mutatedRun = { ...run, run_attempt: 3, ...changes.latest };
      const currentRunsResponse = responses[runsPath];
      if (!isRecordValue(currentRunsResponse)) throw new Error('replay runs response must be an object');
      mutations.push({ stage, path: runsPath, response: { ...currentRunsResponse, workflow_runs: [mutatedRun] } });
    } else {
      const mutatedPr = {
        ...pr,
        head: { ...pr.head, ...(field === 'head' ? { sha: other } : {}) },
        base: { ...pr.base, ...(field === 'base' ? { sha: other } : {}) },
      };
      mutations.push({ stage, path: prPath, response: mutatedPr });
    }
  }
  const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
  context.fixture = JSON.stringify({ event, responses, mutations });
  const options = { timeout: 500 };
  reportMocks.runInContext(context, options);
  let outcome = 'completed';
  try {
    script.runInContext(context, options);
  } catch (error) {
    if (typeof error !== 'string') throw error;
    outcome = error;
  }
  const stateValue: unknown = JSON.parse(readReplayState.runInContext(context, options));
  if (
    !isRecordValue(stateValue) ||
    !Array.isArray(stateValue.requests) ||
    !Array.isArray(stateValue.tempFiles) ||
    !Array.isArray(stateValue.renderedInputs)
  )
    throw new Error('replay returned an invalid state');
  const requests: ReplayRequest[] = [];
  for (const request of stateValue.requests) {
    if (!isReplayRequest(request)) throw new Error('replay returned an invalid request');
    requests.push(request);
  }
  const tempFiles: Array<{ path: string; content: string; encoding?: unknown }> = [];
  for (const file of stateValue.tempFiles) {
    if (!isReplayTempFile(file)) throw new Error('replay returned an invalid temp file');
    tempFiles.push(file);
  }
  const renderedInputs: unknown[] = stateValue.renderedInputs;
  const state = { requests, tempFiles, renderedInputs };
  assert.equal(state.tempFiles.length, 1);
  assert.deepEqual(state.tempFiles[0], {
    path: '/tmp/pr-artifacts-test/pr-artifacts-renderer-4242.cjs',
    content: 'trusted-renderer',
    encoding: 'utf8',
  });
  for (const request of state.requests) {
    assert.equal(request.method === 'PUT' ? request.args.includes('--method') : !request.args.includes('--method'), true);
    assert.deepEqual(request.args.slice(0, 3), ['api', '-H', 'X-GitHub-Api-Version: 2026-03-10']);
    assert.equal(typeof request.args[3], 'string');
    assert.deepEqual(request.optionKeys, ['encoding', 'input', 'maxBuffer', 'stdio']);
    assert.equal(request.maxBuffer, 144 * 1024 * 1024);
    if (request.method === 'PUT') {
      assert.deepEqual(request.args.slice(4), ['--method', 'PUT', '--input', '-', '--include']);
      assert.equal(typeof request.input, 'string');
    } else {
      assert.equal(request.args.length, 4);
      assert.equal(request.input, null);
      assert.ok(Object.hasOwn(responses, request.args[3]), `unexpected GET ${request.args[3]}`);
    }
  }
  const writes: ReplayWrite[] = [];
  for (const request of state.requests) {
    if (request.method !== 'PUT') continue;
    if (typeof request.input !== 'string') throw new Error('artifact PUT must use stdin JSON');
    const payload: unknown = JSON.parse(request.input);
    if (!isArtifactPayload(payload)) throw new Error('artifact PUT payload must have type, body and commit_oid');
    writes.push({ path: request.args[3], payload });
  }
  for (const write of writes) {
    assert.ok(
      [
        `${root}/pulls/23/artifacts/Behavior%20Diff`,
        `${root}/pulls/23/artifacts/Code%20Tour`,
        `${root}/pulls/23/artifacts/Review%20Summary`,
      ].includes(write.path),
      `unexpected PUT ${write.path}`,
    );
    assert.equal(write.payload.commit_oid, sha);
    assert.equal(typeof write.payload.body, 'string');
    assert.ok(write.payload.body.length > 0);
  }
  if (outcome === 'completed') {
    assert.deepEqual(
      state.requests.map((request) => `${request.method} ${request.args[3]}`),
      [
        `GET ${root}/actions/runs/42/attempts/2/jobs?per_page=100`,
        `GET ${root}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`,
        `GET ${root}/pulls/23`,
        `GET ${root}/pulls/23/files?per_page=100&page=1`,
        `GET ${root}/actions/workflows/ui-smoke.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`,
        `GET ${root}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`,
        `GET ${root}/pulls/23`,
        `PUT ${root}/pulls/23/artifacts/Behavior%20Diff`,
        `GET ${root}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`,
        `GET ${root}/pulls/23`,
        `PUT ${root}/pulls/23/artifacts/Code%20Tour`,
        `GET ${root}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`,
        `GET ${root}/pulls/23`,
        `PUT ${root}/pulls/23/artifacts/Review%20Summary`,
      ],
    );
    assert.equal(state.renderedInputs.length, 1);
    assert.deepEqual(state.renderedInputs[0], {
      startedAt: 1_800_000_000_000,
      repo: 'example/project',
      number: 23,
      sha,
      base: baseSha,
      title: 'Test PR',
      body: 'Text',
      target: 'main',
      conclusion: changes.conclusion ?? 'success',
      files: defaultFiles,
      total: 1,
      runId: 42,
      attempt: 2,
    });
    assert.deepEqual(
      writes.map((write) => [write.path, write.payload.type]),
      [
        [`${root}/pulls/23/artifacts/Behavior%20Diff`, 'embedded_html'],
        [`${root}/pulls/23/artifacts/Code%20Tour`, 'embedded_html'],
        [`${root}/pulls/23/artifacts/Review%20Summary`, 'generic'],
      ],
    );
    assert.match(writes[1].payload.body, /content="42:2"/u);
    assert.match(writes[0].payload.body, /content="42:2"/u);
  }
  if (outcome !== 'completed' && outcome !== 'report skipped') assert.equal(writes.length, 0, outcome);
  return {
    outcome,
    body: writes.find((write) => write.payload.type === 'generic')?.payload.body ?? '',
    writes,
    requests: state.requests,
    rendered: state.renderedInputs,
    tempFiles: state.tempFiles,
  };
}

function workflowDocument(file: string, text: string): WorkflowMapping {
  const documents = yamlParser.parse(text).children ?? [];
  if (documents.length !== 1) throw new Error(`${file} must contain one workflow`);
  return workflowValue(documents[0].children?.[1]?.children?.[0]) as WorkflowMapping;
}

function checkWorkflowAccess({ file, text }: { file: string; text: string }): PrArtifactsAccess | undefined {
  const workflow = workflowDocument(file, text);
  const jobsValue = workflow.jobs;
  if (!isWorkflowMapping(jobsValue)) throw new Error(`${file} must define jobs`);
  if (file !== PR_ARTIFACTS) {
    const on = workflow.on;
    const events = Array.isArray(on) ? on.map(String) : typeof on === 'string' ? [on] : Object.keys(mappingOf(on));
    if (events.some((event) => ['workflow_run', 'pull_request_target'].includes(event)))
      throw new Error(`${file} has a privileged trigger`);
    const permissionEntries: Array<[string | null, WorkflowValue | undefined]> = [
      [null, workflow.permissions],
      ...Object.entries(jobsValue).map(([name, job]): [string, WorkflowValue | undefined] => [
        name,
        isWorkflowMapping(job) ? job.permissions : undefined,
      ]),
    ];
    for (const [jobName, permissions] of permissionEntries) {
      if (permissions === undefined) continue;
      if (!isWorkflowMapping(permissions)) throw new Error(`${file} must list permission scopes`);
      for (const [scope, access] of Object.entries(permissions)) {
        if (
          access !== 'read' &&
          !(file === `${WORKFLOWS}/publish.yml` && jobName === 'publish' && scope === 'contents' && access === 'write')
        )
          throw new Error(`${file} must not grant ${scope}: ${access}`);
      }
    }
    return;
  }
  const { name: _name, on, permissions, jobs: _jobs, ...extra } = workflow;
  const { report, ...otherJobs } = jobsValue;
  if (!isDeepStrictEqual(on, { workflow_run: { workflows: ['01. Checks'], types: ['completed'] } }))
    throw new Error(`${file} must only listen for 01. Checks completed`);
  if (!isDeepStrictEqual(permissions, { actions: 'read', checks: 'read', contents: 'read', 'pull-requests': 'write' }))
    throw new Error(`${file} requires read access to actions, checks and contents, and write access to pull requests`);
  if (!isWorkflowMapping(report)) throw new Error(`${file} must run only the same-repository PR report job`);
  const { steps, ...settings } = report;
  const expected = {
    'if': "github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.head_repository.full_name == github.repository",
    'runs-on': 'ubuntu-latest',
    'timeout-minutes': '15',
    'concurrency': {
      group: 'pr-artifacts-${{ github.event.workflow_run.pull_requests[0].number || github.event.workflow_run.id }}',
      'cancel-in-progress': 'false',
    },
  };
  if (
    Object.keys(extra).length ||
    Object.keys(otherJobs).length ||
    !isDeepStrictEqual(settings, expected) ||
    !Array.isArray(steps) ||
    steps.length !== 2
  )
    throw new Error(`${file} must run only the same-repository PR report job`);
  const [firstStep, archiveStep] = steps;
  assert.deepEqual(archiveStep, {
    name: 'Upload complete review copy',
    if: "failure() && steps.report.outputs.archive == 'true'",
    uses: UPLOAD_ARTIFACT_PIN,
    with: {
      name: 'pr-artifacts-${{ github.run_attempt }}',
      path: '${{ runner.temp }}/pr-artifacts/',
      'if-no-files-found': 'error',
    },
  });
  if (!isWorkflowMapping(firstStep)) throw new Error(`${file} must use only bash and the workflow token`);
  const { run, name, id, shell, env, ...options } = firstStep;
  if (
    Object.keys(options).length !== 0 ||
    id !== 'report' ||
    name !== 'Publish review artifacts' ||
    shell !== 'bash' ||
    !isWorkflowMapping(env) ||
    Object.keys(env).length !== 3 ||
    env.GH_TOKEN !== '${{ github.token }}'
  )
    throw new Error(`${file} must use only bash and the workflow token`);
  if (
    typeof env.PR_ARTIFACTS_RENDERER !== 'string' ||
    typeof env.PR_ARTIFACTS_RENDERER_2 !== 'string' ||
    !env.PR_ARTIFACTS_RENDERER_2.trim()
  )
    throw new Error('missing trusted renderer block');
  const renderer = env.PR_ARTIFACTS_RENDERER + env.PR_ARTIFACTS_RENDERER_2;
  if (renderer.trim() === '' || renderer.includes('${{')) throw new Error(`${file} must carry only the trusted renderer environment`);
  if (typeof run !== 'string') throw new Error(`${file} must run only the inline Node report`);
  return { script: checkReportScript(run), renderer };
}

async function audit(): Promise<AuditedWorkflow[]> {
  const entries = await readdir(join(ROOT, WORKFLOWS), { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && /\.ya?ml$/u.test(entry.name))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();
  const results: AuditedWorkflow[] = [];
  for (const file of files) {
    const text = await readFile(join(ROOT, file), 'utf8');
    const parsed: AuditedWorkflow = { ...parseWorkflow(file, text), text, uses: [], runs: [], permissions: [] };
    parsed.uses = usesProblems(file, text);
    parsed.runs = runProblems(file, text);
    parsed.permissions = permissionsProblems(parsed);
    results.push(parsed);
  }
  return results;
}

function gather<T, R>(results: readonly T[], pick: (result: T) => readonly R[]): R[] {
  return results.flatMap((result) => [...pick(result)]);
}

function unquoteScalar(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))) {
    return value.slice(1, -1);
  }
  return value;
}

function pnpmSetupVersionProblems(results: ReadonlyArray<{ file: string; text: string }>, expectedVersion: string): string[] {
  const versions: Array<{ file: string; line: number; version: string }> = [];
  const problems: string[] = [];
  for (const result of results) {
    const lines = result.text.split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
      const match = /^(\s*)(-\s+)?uses:\s*pnpm\/action-setup@\S+\s*$/u.exec(lines[index]);
      if (match === null) continue;
      const dashOnUses = match[2] !== undefined;
      const lineIndent = indentOf(lines[index]);
      const keyIndent = dashOnUses ? lineIndent + 2 : lineIndent;
      const stepIndent = dashOnUses ? lineIndent : Math.max(0, keyIndent - 2);
      let withIndent: number | undefined;
      const found: string[] = [];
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

function workflowSteps(text: string, jobId: string, file: string): WorkflowStep[] {
  const workflow = workflowDocument(file, text);
  const job = mappingOf(workflow.jobs)[jobId];
  if (
    !isWorkflowMapping(job) ||
    !Array.isArray(job.steps) ||
    'if' in job ||
    'continue-on-error' in job ||
    job.uses ||
    mappingOf(job.defaults).run ||
    mappingOf(workflow.defaults).run
  )
    throw new Error(`${file} requires an unconditional ${jobId} job with explicit steps`);
  return job.steps as WorkflowStep[];
}

function controlledRun(script: unknown): string | null {
  if (typeof script !== 'string') return null;
  return script
    .replace(/\$\{([A-Z][A-Z0-9_]*)\}(?![a-zA-Z0-9_])/gu, (_match: string, key: string) => `$${key}`)
    .replace(/ \\\r?\n[ \t]+(?=https:\/\/github\.com\/)/gu, ' ')
    .split(/\r?\n/u)
    .map((line) => line.replace(/^[ \t]+|[ \t]+$/gu, ''))
    .filter(Boolean)
    .join('\n');
}

function matchesStep(step: unknown, expected: StepExpectation): boolean {
  if (!step || typeof step !== 'object' || Array.isArray(step) || 'continue-on-error' in step || 'working-directory' in step) return false;
  const candidate = step as WorkflowStep;
  if (candidate.if !== expected.if || (expected.id && candidate.id !== expected.id)) return false;
  if (expected.uses) {
    if ('run' in candidate || candidate.uses !== expected.uses) return false;
    if (expected.with !== undefined)
      return (
        candidate.shell === undefined && isDeepStrictEqual(candidate.with, expected.with) && isDeepStrictEqual(candidate.env, expected.env)
      );
    const withConfig = candidate.with;
    if (!withConfig || withConfig['if-no-files-found'] !== 'error') return false;
    if (withConfig.name !== 'release-preview') return false;
    return typeof withConfig.path === 'string' && isDeepStrictEqual(withConfig.path.trim().split(/\r?\n/u).sort(), expected.paths);
  }
  if ('uses' in candidate || 'with' in candidate || (candidate.shell !== undefined && candidate.shell !== 'bash')) return false;
  return controlledRun(candidate.run) === controlledRun(expected.run) && isDeepStrictEqual(candidate.env, expected.env);
}

function stepOrderProblems(steps: WorkflowStep[], requirements: ReadonlyArray<readonly [string, StepExpectation]>, file: string): string[] {
  const problems: string[] = [];
  let previous: { name: string; index: number } | null = null;
  for (const [name, expected] of requirements) {
    const matches = steps.filter((step) => matchesStep(step, expected));
    const [match] = matches;
    if (match === undefined) {
      problems.push(`${file} is missing a valid ${name} step`);
      continue;
    }
    const index = steps.indexOf(match);
    if (matches.length > 1 || (expected.id && steps.filter((step) => step.id === expected.id).length !== 1))
      problems.push(`${file} has ambiguous step ${name}`);
    if (previous !== null && index <= previous.index) problems.push(`${file} ${name} must run after ${previous.name}`);
    previous = { name, index };
  }
  return problems;
}

function toolInstall(tool: string, home: string, url: string, digest: string, setup: string[], finish: string[]): { run: string } {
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
  'set -euo pipefail\nmkdir -p "$OUTPUT_DIR"\nnode scripts/release-notes.js generate "$PREV_TAG" "$SHA" "$VERSION" "$OUTPUT_DIR"';
const previewPaths = ['engineering-changelog.json', 'engineering-changelog.md', 'release-notes.md'].map(
  (name) => '${{ runner.temp }}/release-preview/' + name,
);
const checkCommands: Record<string, StepExpectation> = {
  issue: {
    if: "github.event_name == 'pull_request'",
    run: String.raw`set -euo pipefail
if ! number=$(jq -er '.pull_request.body | split("\n")[] | capture("^Closes #(?<id>[1-9][0-9]*)[[:space:]]*$").id' "$GITHUB_EVENT_PATH") || ! [[ "$number" =~ ^[1-9][0-9]*$ ]]; then
  echo "::error::请在 PR 正文中单独写一行 Closes #编号，只关联一张本仓工单。" >&2
  exit 1
fi
gh api "repos/$GITHUB_REPOSITORY/issues/$number" > "$RUNNER_TEMP/pr-issue.json"`,
    env: { GH_TOKEN: '${{ github.token }}' },
  },
  evidence: {
    if: "github.event_name == 'pull_request'",
    run: `set -euo pipefail
gate="$RUNNER_TEMP/pr-evidence"
mkdir -p "$gate"
git archive "$BASE_SHA" | tar -x -C "$gate"
pnpm --dir "$gate" install --frozen-lockfile --ignore-scripts
pnpm --dir "$gate" run build:tools
node "$gate/scripts/helpers/pr-evidence.js" "$RUNNER_TEMP/pr-issue.json"`,
    env: { BASE_SHA: REAL_BASE_SHA },
  },
  install: { run: 'pnpm install --frozen-lockfile' },
  buildTools: { run: 'pnpm build:tools' },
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
    run: 'node scripts/check-contracts.js audit "$BASE_SHA" "$HEAD_SHA"',
    env: { BASE_SHA: REAL_BASE_SHA, HEAD_SHA: REAL_HEAD_SHA },
  },
  plan: {
    id: 'plan',
    run: 'node scripts/publish-release.js plan latest "$SHA" push false >> "$GITHUB_OUTPUT"',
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
const DSHQ_COMMAND = 'node scripts/verify-dshq.js --tarball "$TARBALL"';
const releaseEnv = {
  PREV_TAG: '${{ steps.version.outputs.prev }}',
  SHA: '${{ steps.target.outputs.sha }}',
  VERSION: '${{ steps.version.outputs.version }}',
  OUTPUT_DIR: '${{ runner.temp }}/release',
};
const publishCommands: Record<string, StepExpectation> = {
  checkout: {
    uses: CHECKOUT_PIN,
    with: { ref: DISPATCH_SHA, 'fetch-depth': '0', 'fetch-tags': 'true', 'persist-credentials': 'false' },
  },
  pnpm: { uses: PNPM_SETUP_PIN, with: { version: '11.28.5' } },
  node: {
    uses: SETUP_NODE_PIN,
    with: { 'node-version': '24.22.3', 'package-manager-cache': 'false', 'registry-url': 'https://registry.npmjs.org' },
  },
  buildTools: { run: 'pnpm build:tools' },
  version: {
    id: 'version',
    run: 'set -euo pipefail\nnode scripts/publish-release.js plan latest "$SHA" "$EVENT" "${INPUT_PUBLISH:-false}" >> "$GITHUB_OUTPUT"',
    env: { SHA: releaseEnv.SHA, EVENT: 'workflow_dispatch', INPUT_PUBLISH: publishInput },
  },
  generate: { if: prepare, run: generateNotes, env: releaseEnv },
  packageVersion: {
    if: prepare,
    run: 'node scripts/check-package-version.js "$VERSION"',
    env: { VERSION: releaseEnv.VERSION },
  },
  pack: {
    id: 'pack',
    if: prepare,
    env: packEnv,
    run: [
      'set -euo pipefail',
      'mkdir -p "$PACK_DIR"',
      'pnpm build',
      'pnpm pack --config.ignore-scripts=true --pack-destination "$PACK_DIR"',
      `mapfile -t TARBALLS < <(find "$PACK_DIR" -maxdepth 1 -name '*.tgz' -print)`,
      'if [[ ${#TARBALLS[@]} -ne 1 ]]; then',
      'echo "::error::pnpm pack must produce exactly one tarball, got ${#TARBALLS[@]}" >&2',
      'exit 1',
      'fi',
      'TARBALL=${TARBALLS[0]}',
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
  dshq: {
    if: prepare,
    run: DSHQ_COMMAND,
    env: { TARBALL: tarball },
  },
  preflight: {
    if: prepare,
    run: 'node scripts/publish-release.js preflight "$PREV_TAG" "$SHA" "$VERSION" "$OUTPUT_DIR" "$TARBALL"',
    env: { ...releaseEnv, GH_TOKEN: '${{ github.token }}', TARBALL: tarball },
  },
  tagAndRelease: {
    if: releaseOnly,
    env: {
      GH_TOKEN: '${{ github.token }}',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'credential.https://github.com.helper',
      GIT_CONFIG_VALUE_0: '!gh auth git-credential',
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
      'node scripts/publish-release.js tag "$TAG" "$SHA"',
      'node scripts/publish-release.js release "$TAG" "$OUTPUT_DIR/release-notes.md" "$TARBALL" "$PACK_DIR/SHA256SUMS" "$OUTPUT_DIR/engineering-changelog.json" "$OUTPUT_DIR/engineering-changelog.md"',
    ].join('\n'),
  },
  npm: {
    if: releaseOnly,
    run: 'npm publish "./$TARBALL" --access public',
    env: { NODE_AUTH_TOKEN: '${{ secrets.NPM_TOKEN }}', TARBALL: tarball },
  },
};

function isCheckout(step: WorkflowStep) {
  return typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@');
}

const verifyEnv = {
  GH_TOKEN: '${{ github.token }}',
  REPOSITORY: '${{ github.repository }}',
  TAG: '${{ needs.publish.outputs.tag }}',
  SHA: DISPATCH_SHA,
  VERSION: '${{ needs.publish.outputs.version }}',
};
const verifyStepExpectations: ReadonlyArray<readonly [string, StepExpectation]> = [
  [
    'checkout',
    {
      uses: CHECKOUT_PIN,
      with: { ref: DISPATCH_SHA, 'persist-credentials': 'false' },
    },
  ],
  ['pnpm', { uses: PNPM_SETUP_PIN, with: { version: '11.28.5' } }],
  [
    'node',
    {
      uses: SETUP_NODE_PIN,
      with: { 'node-version': '24.22.3', 'package-manager-cache': 'false' },
    },
  ],
  ['install', { run: 'pnpm install --frozen-lockfile' }],
  ['buildTools', { run: 'pnpm build:tools' }],
  ['verifyPublished', { run: VERIFY_PUBLISHED_COMMAND, env: verifyEnv }],
];
const VERIFY_JOB_KEYS = new Set(['needs', 'if', 'runs-on', 'timeout-minutes', 'permissions', 'steps']);
const VERIFY_STEP_KEYS = new Set(['name', 'uses', 'with', 'shell', 'run', 'env']);

function releaseWorkflowProblems(checkText: string, publishText: string): string[] {
  const problems: string[] = [];
  let publishSteps: WorkflowStep[] = [];
  const workflows: Array<[string, string, Record<string, StepExpectation>]> = [
    ['check', checkText, checkCommands],
    ['publish', publishText, publishCommands],
  ];
  for (const [job, text, commands] of workflows) {
    const file = `${job}.yml`;
    try {
      const steps = workflowSteps(text, job, file);
      if (job === 'publish') publishSteps = steps;
      if (job === 'check') {
        if (!matchesStep(steps[0], checkCommands.issue)) problems.push('check.yml must read the issue before checkout');
        const checkouts = steps.filter(isCheckout);
        const options = checkouts[0]?.with;
        if (
          checkouts.length !== 1 ||
          options?.ref !== REAL_HEAD_SHA ||
          String(options['fetch-depth']) !== '0' ||
          String(options['persist-credentials']) !== 'false'
        ) {
          problems.push('check.yml must use the actual pull request head, full history and no persisted credentials');
        }
      }
      problems.push(...stepOrderProblems(steps, Object.entries(commands), file));
    } catch (error) {
      problems.push(`${file}: ${errorMessage(error)}`);
    }
  }
  if (checkText.includes('merge_commit_sha')) problems.push('check.yml must use the real head SHA instead of a merge commit SHA');
  if (/\bnpm\s+version\b/u.test(publishText))
    problems.push('publish.yml must verify the package version source without running npm version');
  const checkout = publishSteps.find(isCheckout);
  if (checkout?.with?.['persist-credentials'] !== false && checkout?.with?.['persist-credentials'] !== 'false')
    problems.push('publish.yml checkout must set persist-credentials: false');
  try {
    const workflow = workflowDocument('publish.yml', publishText);
    const jobs = mappingOf(workflow.jobs);
    const publishJob = mappingOf(jobs.publish);
    const verifyJob = jobs.verify;
    const extraJobs = Object.keys(jobs).filter((name) => name !== 'publish' && name !== 'verify');
    if (extraJobs.length > 0) problems.push(`publish.yml must not define extra jobs: ${extraJobs.join(', ')}`);
    if (!isDeepStrictEqual(mappingOf(workflow.permissions), { contents: 'read' }))
      problems.push('publish.yml must default to contents: read');
    if (!isDeepStrictEqual(publishJob.environment, { name: PUBLISH_ENVIRONMENT, deployment: PUBLISH_DEPLOYMENT }))
      problems.push(`publish.yml publish job must use the ${PUBLISH_ENVIRONMENT} environment with deployment only for publish=true`);
    if (!isDeepStrictEqual(mappingOf(publishJob.permissions), { contents: 'write', actions: 'read' }))
      problems.push('publish.yml publish job must grant only contents: write and actions: read');
    if (
      !isDeepStrictEqual(mappingOf(publishJob.outputs), {
        version: '${{ steps.version.outputs.version }}',
        tag: '${{ steps.version.outputs.tag }}',
      })
    )
      problems.push('publish.yml publish job must expose only the version and tag outputs');
    if (!isWorkflowMapping(verifyJob)) {
      problems.push('publish.yml must define the read-only verify job');
    } else {
      if (verifyJob.needs !== 'publish') problems.push('publish.yml verify job must depend on publish');
      if (verifyJob.if !== VERIFY_IF)
        problems.push('publish.yml verify job must run for every successful publish=true dispatch, including existing-tag reruns');
      if (!isDeepStrictEqual(mappingOf(verifyJob.permissions), { contents: 'read' }))
        problems.push('publish.yml verify job must grant only contents: read');
      const extraVerifyKeys = Object.keys(verifyJob).filter((key) => !VERIFY_JOB_KEYS.has(key));
      if (extraVerifyKeys.length > 0)
        problems.push(`publish.yml verify job must not define unexpected keys: ${extraVerifyKeys.join(', ')}`);
      if ('env' in workflow) problems.push('publish.yml workflow env must not affect the verify job');
      if (mappingOf(workflow.defaults).run) problems.push('publish.yml workflow defaults.run must not affect the verify job');
      if (verifyJob['runs-on'] !== 'ubuntu-latest') problems.push('publish.yml verify job must run on ubuntu-latest');
      if (String(verifyJob['timeout-minutes']) !== '15') problems.push('publish.yml verify job must keep the 15 minute timeout');
      if (!Array.isArray(verifyJob.steps) || verifyJob.steps.some((item) => !isRecordValue(item))) {
        problems.push('publish.yml verify job must define explicit steps');
      } else {
        const verifySteps: WorkflowStep[] = verifyJob.steps.flatMap((item) => (isRecordValue(item) ? [item] : []));
        if (verifySteps.length !== verifyStepExpectations.length)
          problems.push('publish.yml verify job must contain exactly the expected steps in order');
        for (const [index, step] of verifySteps.entries()) {
          const extraKeys = Object.keys(step).filter((key) => !VERIFY_STEP_KEYS.has(key));
          if (extraKeys.length > 0)
            problems.push(`publish.yml verify step ${index + 1} must not define unexpected keys: ${extraKeys.join(', ')}`);
          if (step.name !== undefined && (typeof step.name !== 'string' || step.name.includes('${{')))
            problems.push(`publish.yml verify step ${index + 1} name must be static text`);
        }
        for (const [index, [name, expected]] of verifyStepExpectations.entries()) {
          if (!matchesStep(verifySteps[index], expected)) problems.push(`publish.yml verify step ${index + 1} must match ${name}`);
        }
      }
    }
  } catch (error) {
    problems.push(`publish.yml verify wiring: ${errorMessage(error)}`);
  }
  for (const forbidden of ['> notes.md', 'pack/SHA256SUMS', '--pack-destination pack']) {
    if (publishText.includes(forbidden)) problems.push(`publish.yml must write release outputs only under runner.temp, saw ${forbidden}`);
  }
  return problems;
}

function checkReleaseRegressions(checkText: string, publishText: string): void {
  const check = mappingOf(workflowDocument('check.yml', checkText).jobs).check;
  const publishJobs = mappingOf(workflowDocument('publish.yml', publishText).jobs);
  const publish = publishJobs.publish;
  const verifyMapping = publishJobs.verify;
  if (!isWorkflowMapping(check) || !isWorkflowMapping(publish) || !isWorkflowMapping(verifyMapping))
    throw new Error('release workflows must define check, publish and verify jobs');
  const mutableJob = (value: WorkflowMapping): MutableJob => {
    const stepsValue = value.steps;
    if (!Array.isArray(stepsValue)) throw new Error('job must define explicit steps');
    const steps: WorkflowStep[] = [];
    for (const item of stepsValue) {
      if (!isRecordValue(item)) throw new Error('job step must be an object');
      const cloned = structuredClone(item);
      if (!isRecordValue(cloned)) throw new Error('job step must be an object');
      steps.push(cloned);
    }
    const clone: MutableJob = { steps };
    for (const [key, entry] of Object.entries(value)) {
      if (key !== 'steps') clone[key] = structuredClone(entry);
    }
    return clone;
  };
  const step = (steps: WorkflowStep[], needle: string): WorkflowStep => {
    const found = steps.find((candidate) => typeof candidate.run === 'string' && candidate.run.includes(needle));
    assert.ok(found, `missing regression step ${needle}`);
    return found;
  };
  const failures: string[] = [];
  const verify = (label: string, mutate: (candidate: RegressionCandidate) => void, valid = false, message?: string): void => {
    const checkJob = mutableJob(check);
    const publishJob = mutableJob(publish);
    const verifyJob = mutableJob(verifyMapping);
    const candidate: RegressionCandidate = {
      checkName: 'check',
      publishName: 'publish',
      verifyName: 'verify',
      checkJobs: {},
      publishJobs: {},
      checkJob,
      publishJob,
      verifyJob,
      checkSteps: checkJob.steps,
      publishSteps: publishJob.steps,
      verifySteps: verifyJob.steps,
    };
    mutate(candidate);
    const problems = releaseWorkflowProblems(
      JSON.stringify({ jobs: { ...candidate.checkJobs, [candidate.checkName]: checkJob } }),
      JSON.stringify({
        permissions: { contents: 'read' },
        jobs: {
          ...candidate.publishJobs,
          [candidate.publishName]: publishJob,
          [candidate.verifyName]: verifyJob,
        },
      }),
    );
    if (valid !== (problems.length === 0)) failures.push(`${label}: ${valid ? problems.join(', ') : 'accepted'}`);
    else if (message !== undefined && !problems.some((problem) => problem.includes(message)))
      failures.push(`${label}: expected a problem mentioning ${message}, got ${problems.join(', ')}`);
  };
  const mutations: Array<[string, Record<string, unknown>]> = [
    ['env', { run: 'true', env: { NOTE: 'ael vet' } }],
    ['name', { run: 'true', name: 'ael vet' }],
    ['wrong shell', { shell: 'echo {0}' }],
    ['heredoc', { run: 'cat <<END\nael vet\nEND' }],
    ['disabled step', { if: '${{ false }}' }],
    ['ignored error', { 'continue-on-error': true }],
    ['early exit', { run: 'exit 0; ael vet' }],
    ['compound command', { run: 'ael vet || true' }],
  ];
  for (const [label, change] of mutations) {
    verify(label, ({ checkSteps }) => Object.assign(step(checkSteps, 'ael vet'), change));
  }
  verify('synthetic merge checked as the version source', ({ checkSteps }) => {
    const checkout = checkSteps.find(isCheckout);
    assert.ok(checkout?.with);
    delete checkout.with.ref;
  });
  verify('shallow check checkout', ({ checkSteps }) => {
    const checkout = checkSteps.find(isCheckout);
    assert.ok(checkout?.with);
    checkout.with['fetch-depth'] = 1;
  });
  verify('persisted check checkout', ({ checkSteps }) => {
    const checkout = checkSteps.find(isCheckout);
    assert.ok(checkout?.with);
    checkout.with['persist-credentials'] = true;
  });
  verify('duplicate check checkout', ({ checkSteps }) => {
    const checkout = checkSteps.find(isCheckout);
    assert.ok(checkout);
    checkSteps.push({ ...checkout });
  });
  verify('issue lookup after checkout', ({ checkSteps }) => {
    const lookup = step(checkSteps, '/issues/$number');
    checkSteps.splice(checkSteps.indexOf(lookup), 1);
    checkSteps.splice(1, 0, lookup);
  });
  verify('missing issue lookup credential', ({ checkSteps }) => {
    const lookup = step(checkSteps, '/issues/$number');
    assert.ok(lookup.env);
    delete lookup.env.GH_TOKEN;
  });
  verify('candidate receives issue credential', ({ checkSteps }) => {
    const gate = step(checkSteps, 'scripts/helpers/pr-evidence.js');
    assert.ok(gate.env);
    gate.env.GH_TOKEN = '${{ github.token }}';
  });
  verify('disabled issue evidence', ({ checkSteps }) => Object.assign(step(checkSteps, 'scripts/helpers/pr-evidence.js'), { if: 'false' }));
  verify('missing issue evidence', ({ checkSteps }) => {
    checkSteps.splice(checkSteps.indexOf(step(checkSteps, 'scripts/helpers/pr-evidence.js')), 1);
  });
  verify('replaced issue evidence', ({ checkSteps }) => Object.assign(step(checkSteps, 'scripts/helpers/pr-evidence.js'), { run: 'true' }));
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
  const mutationGroups: Array<['checkSteps' | 'publishSteps', string[]]> = [
    [
      'checkSteps',
      [
        'ael check --strict',
        'lean -DwarningAsError=true',
        'sha256sum -c -',
        'pnpm build:tools',
        'node scripts/check-contracts.js audit',
        'node scripts/publish-release.js plan',
      ],
    ],
    [
      'publishSteps',
      [
        'pnpm pack --config',
        '(cd ',
        'pnpm build:tools',
        'node scripts/release-notes.js generate',
        'node scripts/check-package-version.js',
        'node scripts/verify-dshq.js',
        'node scripts/publish-release.js preflight',
        'node scripts/publish-release.js tag',
        'node scripts/publish-release.js release',
      ],
    ],
  ];
  for (const [group, commands] of mutationGroups) {
    for (const command of commands) {
      verify(`echo ${command}`, (candidate) => {
        const target = step(candidate[group], command);
        if (typeof target.run !== 'string') throw new Error(`missing command in ${command}`);
        target.run = target.run.replace(command, `echo ${command}`);
      });
    }
  }
  verify('artifact metadata', ({ checkSteps }) => {
    const artifact = checkSteps.find((item) => item.uses === UPLOAD_ARTIFACT_PIN);
    if (!artifact?.with) throw new Error('missing artifact step');
    artifact.with['if-no-files-found'] = 'warn';
    artifact.with.note = 'if-no-files-found: error';
  });
  verify('wrong publish job', (candidate) => {
    candidate.publishName = 'other';
  });
  verify('persisted publish checkout', ({ publishSteps }) => {
    const checkout = publishSteps.find(isCheckout);
    assert.ok(checkout?.with);
    checkout.with['persist-credentials'] = true;
  });
  verify('tag Git credentials missing', ({ publishSteps }) => {
    const tag = step(publishSteps, 'node scripts/publish-release.js tag');
    assert.ok(tag.env);
    delete tag.env.GIT_CONFIG_COUNT;
    delete tag.env.GIT_CONFIG_KEY_0;
    delete tag.env.GIT_CONFIG_VALUE_0;
  });
  verify('tag Git credentials wrong host', ({ publishSteps }) => {
    const tag = step(publishSteps, 'node scripts/publish-release.js tag');
    assert.ok(tag.env);
    tag.env.GIT_CONFIG_KEY_0 = 'credential.https://example.com.helper';
  });
  verify('tag Git credentials wrong helper', ({ publishSteps }) => {
    const tag = step(publishSteps, 'node scripts/publish-release.js tag');
    assert.ok(tag.env);
    tag.env.GIT_CONFIG_VALUE_0 = '!gh auth token';
  });
  verify('tag Git credentials leaked to DSHQ', ({ publishSteps }) => {
    const tag = step(publishSteps, 'node scripts/publish-release.js tag');
    const dshq = step(publishSteps, 'node scripts/verify-dshq.js');
    assert.ok(tag.env);
    assert.ok(dshq.env);
    for (const key of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) {
      assert.ok(key in tag.env);
      dshq.env[key] = tag.env[key];
    }
  });
  verify('missing DSHQ step', ({ publishSteps }) => {
    const dshq = step(publishSteps, 'node scripts/verify-dshq.js');
    publishSteps.splice(publishSteps.indexOf(dshq), 1);
  });
  verify('missing package version step', ({ publishSteps }) => {
    const versionSource = step(publishSteps, 'node scripts/check-package-version.js');
    publishSteps.splice(publishSteps.indexOf(versionSource), 1);
  });
  verify('package version env drift', ({ publishSteps }) => {
    const versionSource = step(publishSteps, 'node scripts/check-package-version.js');
    assert.ok(versionSource.env);
    versionSource.env.VERSION = '${{ steps.version.outputs.wrong }}';
  });
  verify('package version order', ({ publishSteps }) => {
    const versionSource = step(publishSteps, 'node scripts/check-package-version.js');
    const pack = step(publishSteps, 'pnpm pack --config');
    const sourceIndex = publishSteps.indexOf(versionSource);
    const packIndex = publishSteps.indexOf(pack);
    [publishSteps[sourceIndex], publishSteps[packIndex]] = [publishSteps[packIndex], publishSteps[sourceIndex]];
  });
  verify('npm version restored', ({ publishSteps }) => {
    const versionSource = step(publishSteps, 'node scripts/check-package-version.js');
    versionSource.run = 'npm version "$VERSION" --no-git-tag-version --allow-same-version';
  });
  verify('wrong DSHQ tarball', ({ publishSteps }) => {
    const dshq = step(publishSteps, 'node scripts/verify-dshq.js');
    assert.ok(dshq.env);
    dshq.env.TARBALL = '${{ steps.pack.outputs.wrong }}';
  });
  verify('token-bearing DSHQ step', ({ publishSteps }) => {
    const dshq = step(publishSteps, 'node scripts/verify-dshq.js');
    assert.ok(dshq.env);
    dshq.env.GH_TOKEN = '${{ github.token }}';
  });
  verify('source-run DSHQ step', ({ publishSteps }) => {
    const dshq = step(publishSteps, 'node scripts/verify-dshq.js');
    dshq.run = 'node config/tools.ts run scripts/verify-dshq --tarball "$TARBALL"';
  });
  verify('tag/release order', ({ publishSteps }) => {
    const release = step(publishSteps, 'node scripts/publish-release.js tag');
    if (typeof release.run !== 'string') throw new Error('missing release command');
    const lines = release.run.split('\n');
    const tagIndex = lines.findIndex((line) => line.includes('publish-release.js tag'));
    const releaseIndex = lines.findIndex((line) => line.includes('publish-release.js release'));
    [lines[tagIndex], lines[releaseIndex]] = [lines[releaseIndex], lines[tagIndex]];
    release.run = lines.join('\n');
  });
  verify('npm arguments', ({ publishSteps }) => {
    const npm = step(publishSteps, 'npm publish');
    if (typeof npm.run !== 'string') throw new Error('missing npm publish command');
    npm.run += ' --dry-run';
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
  const releaseMutations: Array<[string, (candidate: RegressionCandidate) => void]> = [
    ['publish environment missing', ({ publishJob }) => delete publishJob.environment],
    [
      'preview creates deployment',
      ({ publishJob }) => {
        publishJob.environment = { name: PUBLISH_ENVIRONMENT, deployment: true };
      },
    ],
    [
      'verify job missing',
      (candidate) => {
        candidate.verifyName = 'other';
      },
    ],
    [
      'verify condition skips existing tag',
      ({ verifyJob }) => {
        verifyJob.if = "needs.publish.outputs.action == 'release'";
      },
    ],
    [
      'verify condition runs on preview',
      ({ verifyJob }) => {
        verifyJob.if = 'always()';
      },
    ],
    [
      'verify ignores failure',
      ({ verifyJob }) => {
        verifyJob['continue-on-error'] = true;
      },
    ],
    [
      'extra publish job',
      (candidate) => {
        candidate.publishJobs.extra = {
          'runs-on': 'ubuntu-latest',
          permissions: { contents: 'write' },
          steps: [{ run: 'true' }],
        };
      },
    ],
    [
      'verify permissions write',
      ({ verifyJob }) => {
        verifyJob.permissions = { contents: 'write' };
      },
    ],
    [
      'verify token leaked',
      ({ verifySteps }) => {
        const target = step(verifySteps, 'node scripts/verify-published.js');
        assert.ok(target.env);
        target.env.NODE_AUTH_TOKEN = '${{ secrets.NPM_TOKEN }}';
      },
    ],
    [
      'upload artifact old pin',
      ({ checkSteps }) => {
        const artifact = checkSteps.find((item) => typeof item.uses === 'string' && item.uses.startsWith('actions/upload-artifact@'));
        assert.ok(artifact);
        artifact.uses = 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02';
      },
    ],
    ['preview npm condition missing', ({ publishSteps }) => delete step(publishSteps, 'npm publish').if],
    [
      'preview tag condition missing',
      ({ publishSteps }) => {
        delete step(publishSteps, 'node scripts/publish-release.js tag').if;
      },
    ],
    [
      'single tarball guard removed',
      ({ publishSteps }) => {
        const pack = step(publishSteps, 'pnpm pack --config');
        if (typeof pack.run !== 'string') throw new Error('missing pack command');
        pack.run = pack.run.replace('if [[ ${#TARBALLS[@]} -ne 1 ]]; then', 'if false; then');
      },
    ],
    [
      'verify extra write run',
      ({ verifySteps }) => {
        verifySteps.push({ run: 'gh api -X POST repos/example/dsh-reach/issues' });
      },
    ],
    [
      'verify extra uses',
      ({ verifySteps }) => {
        verifySteps.push({ uses: UPLOAD_ARTIFACT_PIN });
      },
    ],
    [
      'verify step condition',
      ({ verifySteps }) => {
        verifySteps[0].if = 'always()';
      },
    ],
    [
      'verify job env drift',
      ({ verifyJob }) => {
        verifyJob.env = { NODE_OPTIONS: '--require ./synthetic.js' };
      },
    ],
    [
      'verify timeout drift',
      ({ verifyJob }) => {
        verifyJob['timeout-minutes'] = 30;
      },
    ],
    [
      'verify step timeout drift',
      ({ verifySteps }) => {
        verifySteps[1]['timeout-minutes'] = 1;
      },
    ],
    [
      'verify step name expression',
      ({ verifySteps }) => {
        verifySteps[5].name = '${{ secrets.SYNTHETIC_NAME }}';
      },
    ],
    [
      'publish checkout tracks main',
      ({ publishSteps }) => {
        const checkout = publishSteps.find(isCheckout);
        assert.ok(checkout?.with);
        checkout.with.ref = 'main';
      },
    ],
    [
      'publish setup-node cache',
      ({ publishSteps }) => {
        const node = publishSteps.find((item) => typeof item.uses === 'string' && item.uses.startsWith('actions/setup-node@'));
        assert.ok(node?.with);
        node.with.cache = 'pnpm';
        delete node.with['package-manager-cache'];
      },
    ],
    [
      'publish pnpm cache',
      ({ publishSteps }) => {
        const pnpm = publishSteps.find((item) => typeof item.uses === 'string' && item.uses.startsWith('pnpm/action-setup@'));
        assert.ok(pnpm?.with);
        pnpm.with.cache = 'true';
      },
    ],
    [
      'verify checkout job output',
      ({ verifySteps }) => {
        assert.ok(verifySteps[0].with);
        verifySteps[0].with.ref = '${{ needs.publish.outputs.sha }}';
      },
    ],
    [
      'verify setup-node cache',
      ({ verifySteps }) => {
        assert.ok(verifySteps[2].with);
        verifySteps[2].with.cache = 'pnpm';
        delete verifySteps[2].with['package-manager-cache'];
      },
    ],
    [
      'verify sha from job output',
      ({ verifySteps }) => {
        const target = step(verifySteps, 'node scripts/verify-published.js');
        assert.ok(target.env);
        target.env.SHA = '${{ needs.publish.outputs.sha }}';
      },
    ],
    [
      'publish sha output restored',
      ({ publishJob }) => {
        publishJob.outputs = {
          sha: '${{ steps.target.outputs.sha }}',
          version: '${{ steps.version.outputs.version }}',
          tag: '${{ steps.version.outputs.tag }}',
        };
      },
    ],
  ];
  for (const [label, mutate] of releaseMutations) verify(label, mutate);
  verify(
    'verify step removed',
    ({ verifySteps }) => {
      verifySteps.splice(4, 1);
    },
    false,
    'buildTools',
  );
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

const pnpmSetupFixture = (versions: Array<string | null>): string =>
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

function problemsOf(text: string): AuditedWorkflow {
  const parsed: AuditedWorkflow = { ...parseWorkflow('probe.yml', text), text, uses: [], runs: [], permissions: [] };
  parsed.uses = usesProblems('probe.yml', text);
  parsed.runs = runProblems('probe.yml', text);
  parsed.permissions = permissionsProblems(parsed);
  return parsed;
}

async function workflowContract(contract: WorkflowContract): Promise<string> {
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

const WORKFLOW_CONTRACTS: Array<[string, WorkflowContract]> = [
  [
    'C207',
    {
      file: 'publish.yml',
      result:
        'publish uses the main-only environment with deployment only for publish=true, validates main and check.yml with actions read, creates the tag and GitHub Release, publishes one tarball to npm, then verifies the published release read-only for every publish=true dispatch',
      requiredTriggers: ['workflow_dispatch:'],
      forbiddenTriggers: ['push:', 'schedule:', 'workflow_run:'],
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
        'pnpm build:tools',
        'Verify the package version source',
        'node scripts/check-package-version.js "$VERSION"',
      ],
      forbiddenText: [
        'npm view',
        'npm version',
        '--allow-same-version',
        'Bump the working copy version',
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
        'pnpm build:tools',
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
      requiredText: ['pnpm build:tools', 'pnpm e2e:live'],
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
        "'e2e/ui-*.ts'",
        "'e2e/contracts/check-ui-contract.ts'",
        "'e2e/contracts/helpers/**'",
        "'scripts/helpers/**'",
        "'scripts/verify-live/**'",
        "'scripts/verify-live.ts'",
        "'config/tsconfig.tools.json'",
        "'config/cordis.patch.yml'",
        "'package.json'",
        "'pnpm-lock.yaml'",
        "'.github/workflows/ui-smoke.yml'",
      ],
      forbiddenTriggerText: [
        "'e2e/ui-*.mjs'",
        "'e2e/contracts/check-ui-contract.mjs'",
        "'scripts/verify-live.mjs'",
        'scripts/check-ui-contract.mjs',
        'scripts/check-ui-contract.ts',
      ],
      requiredText: [
        'pnpm build:tools',
        'pnpm exec playwright install',
        'node scripts/verify-live.js --live',
        'node scripts/verify-live.js --teardown',
      ],
      forbiddenText: [],
    },
  ],
  [
    'C236',
    {
      file: 'prove-zero.yml',
      result:
        'machine-code proofs run on pull requests and manual dispatch with contents read, pinned tools, verified official SHA256 downloads and a Z3 5.5.0 check',
      requiredTriggers: ['pull_request:', 'workflow_dispatch:'],
      forbiddenTriggers: ['push:', 'schedule:', 'workflow_run:'],
      permissions: { contents: 'read' },
      exactPermissions: true,
      requiredText: [
        'name: 07. Zero Proof',
        'fetch-depth: 0',
        'persist-credentials: false',
        'pnpm install --frozen-lockfile',
        'pnpm build:tools',
        'https://github.com/vercel-labs/zerolang/releases/download/v0.14.4/zero-linux-x64',
        '7a3c41afecbef6048c09adaabe613e5e276ec537b115a02e0ff1f2e10052d2ae',
        'https://github.com/Z3Prover/z3/releases/download/z3-5.5.0/z3_solver-5.5.0.0-py3-none-manylinux_2_27_x86_64.whl',
        'fd14a8733748c4e5a6f8aa458ab592753436c97ee0900a17bcfd6f618bc7d060',
        'sha256sum -c -',
        'GITHUB_PATH',
        'GITHUB_ENV',
        'z3 --version',
        'pnpm prove:zero',
        "CI: 'true'",
      ],
      forbiddenText: ['secrets.', 'pull_request_target', 'workflow_run:', '--no-verify', 'continue-on-error: true'],
    },
  ],
  [
    'C238',
    {
      file: 'compat-matrix.yml',
      result: 'compat matrix runs read-only DSH version matrix with isolated web_search and web_fetch smoke and always teardown',
      requiredTriggers: ['pull_request:', 'workflow_dispatch:'],
      forbiddenTriggers: ['push:', 'schedule:', 'workflow_run:', 'pull_request_target:'],
      permissions: { contents: 'read' },
      exactPermissions: true,
      requiredText: [
        'name: 06. Compat Matrix',
        'fail-fast: false',
        "dsh: ['0.2.2-rc.5', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5']",
        'persist-credentials: false',
        'pnpm install --frozen-lockfile',
        'pnpm build:tools',
        '@deepseek-ai/dsh@$COMPAT_VERSION',
        'node scripts/verify-compat.js --dsh-bin',
        "CI: 'true'",
        'node scripts/verify-compat.js --teardown',
        UPLOAD_ARTIFACT_PIN,
        'if: always()',
        'if: failure()',
        'retention-days: 7',
      ],
      forbiddenText: ['secrets.', 'npm install -g', '--allow-untested', 'DSH_E2E_API_KEY'],
    },
  ],
];

const contractCases: Case[] = WORKFLOW_CONTRACTS.map(([id, contract]) => [id, () => workflowContract(contract)]);

function cleanEnv(): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
}

function withGitEnv<T>(env: Record<string, string>, run: () => T): T {
  const saved: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toUpperCase().startsWith('GIT_')),
  );
  for (const key of Object.keys(saved)) delete process.env[key];
  Object.assign(process.env, env);
  try {
    return run();
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

function gitRun(cwd: string, env: Record<string, string>, args: string[]): string {
  return execFileSync('git', args, { cwd, env: { ...cleanEnv(), ...env }, encoding: 'utf8' }).trim();
}

function withRepo<T>(options: RepoOptions, run: (context: RepoContext) => T): T {
  const { tag = null, tags = [], messages = [] } = options;
  const root = mkdtempSync(join(tmpdir(), 'release-gate-'));
  const cwd = join(root, 'repo');
  const hooks = join(root, 'hooks');
  const config = join(root, 'gitconfig');
  try {
    mkdirSync(cwd);
    mkdirSync(hooks);
    writeFileSync(config, '');
    const env: Record<string, string> = {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: config,
      GIT_ATTR_NOSYSTEM: '1',
      GIT_TEMPLATE_DIR: hooks,
    };
    const git = (args: string[]): string => gitRun(cwd, env, args);
    const commit = (message: string): string => git(['commit', '--quiet', '--no-verify', '--allow-empty', '-m', message]);
    if (baseHead === undefined) git(['init', '--quiet']);
    else cpSync(baseRepo, cwd, { recursive: true });
    if (!existsSync(join(cwd, '.git'))) throw new Error('临时仓库未在隔离目录初始化');
    let head: string;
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
      head = git(['rev-parse', 'HEAD']);
      baseHead = head;
    } else {
      head = baseHead;
    }
    if (tag !== null) git(['tag', tag]);
    for (const name of tags) git(['tag', name]);
    for (const message of typeof messages === 'string' ? [messages] : messages) commit(message);
    if (messages.length) head = git(['rev-parse', 'HEAD']);
    return withGitEnv(env, () => run({ cwd, head }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function planned({ cwd, head }: RepoContext, prev: string, eventName = 'schedule', publishInput = 'false') {
  const before = process.cwd();
  process.chdir(cwd);
  try {
    return planRelease(prev, head, eventName, publishInput);
  } finally {
    process.chdir(before);
  }
}

function checkAll(checks: ReadonlyArray<readonly [unknown, unknown, string]>): void {
  const failures: string[] = [];
  for (const [actual, expected, message] of checks) {
    const left = JSON.stringify(actual);
    const right = JSON.stringify(expected);
    if (left !== right) failures.push(`${message}: expected ${right}, got ${left}`);
  }
  if (failures.length > 0) throw new Error(failures.join(' | '));
}

function doesThrow(run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch {
    return true;
  }
}

type SyntheticReleaseAsset = { id: number; name: string; size: number; digest: string; state: string };
type SyntheticPublishedRequest = { url: string; authorization: string | null; redirect: RequestInit['redirect'] };

const syntheticSha256 = (value: Buffer): string => createHash('sha256').update(value).digest('hex');
const syntheticIntegrity = (value: Buffer): string => 'sha512-' + createHash('sha512').update(value).digest('base64');
const syntheticShasum = (value: Buffer): string => createHash('sha1').update(value).digest('hex');
const syntheticDigest = (value: Buffer): string => `sha256:${syntheticSha256(value)}`;
const syntheticJsonResponse = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const syntheticBytesResponse = (value: Buffer) => new Response(new Uint8Array(value), { status: 200 });
const syntheticRedirectResponse = (location: string) => new Response(null, { status: 302, headers: { location } });

function createPublishedFixture() {
  const repository = 'example/dsh-reach';
  const packageName = '@example/dsh-reach';
  const version = '1.2.3';
  const tag = 'v1.2.3';
  const sha = 'a'.repeat(40);
  const releaseTarball = Buffer.from('synthetic-published-tarball');
  const releaseTarballName = 'example-dsh-reach-1.2.3.tgz';
  const checksumsText = `${syntheticSha256(releaseTarball)}  ${releaseTarballName}\n`;
  const logs = Buffer.from('{}');
  const npmTarballUrl = 'https://registry.npmjs.org/@example/dsh-reach/-/dsh-reach-1.2.3.tgz';
  const assets: SyntheticReleaseAsset[] = [
    { id: 11, name: releaseTarballName, size: releaseTarball.length, digest: syntheticDigest(releaseTarball), state: 'uploaded' },
    {
      id: 12,
      name: 'SHA256SUMS',
      size: Buffer.byteLength(checksumsText),
      digest: syntheticDigest(Buffer.from(checksumsText)),
      state: 'uploaded',
    },
    { id: 13, name: 'engineering-changelog.json', size: logs.length, digest: syntheticDigest(logs), state: 'uploaded' },
    { id: 14, name: 'engineering-changelog.md', size: logs.length, digest: syntheticDigest(logs), state: 'uploaded' },
  ];
  const state = {
    refSha: sha,
    releaseTag: tag,
    draft: false,
    assets,
    checksumsText,
    checksumsChunks: new Array<Uint8Array>(),
    checksumsCancelled: false,
    checksumsCancelThrows: false,
    npmLatest: version,
    npmName: packageName,
    npmVersion: version,
    npmTarballUrl,
    npmIntegrity: syntheticIntegrity(releaseTarball),
    npmShasum: syntheticShasum(releaseTarball),
    releaseTarball,
    npmTarball: releaseTarball,
    notReady: 0,
    npmNotReady: 0,
    npmVersionVisible: true,
    redirect: 'https://release-assets.githubusercontent.com/synthetic-tarball?sig=redacted',
  };
  const requests: SyntheticPublishedRequest[] = [];
  const fetchImpl = async (url: URL, init: RequestInit): Promise<Response> => {
    const headers = new Headers(init.headers);
    requests.push({ url: url.href, authorization: headers.get('authorization'), redirect: init.redirect });
    if (state.notReady > 0) {
      state.notReady -= 1;
      return syntheticJsonResponse({}, 404);
    }
    const npmMetadataUrl = `https://registry.npmjs.org/${encodeURIComponent(packageName)}`;
    if (url.href === npmMetadataUrl && state.npmNotReady > 0) {
      state.npmNotReady -= 1;
      return syntheticJsonResponse({}, 404);
    }
    const api = `https://api.github.com/repos/${repository}`;
    if (url.href === `${api}/git/ref/tags/${tag}`)
      return syntheticJsonResponse({ ref: `refs/tags/${tag}`, object: { type: 'commit', sha: state.refSha } });
    if (url.href === `${api}/releases/tags/${tag}`)
      return syntheticJsonResponse({
        tag_name: state.releaseTag,
        draft: state.draft,
        prerelease: false,
        published_at: '2026-12-22T00:00:00Z',
        assets: state.assets,
      });
    if (url.href === `${api}/releases/assets/11`) return syntheticRedirectResponse(state.redirect);
    if (url.href === `${api}/releases/assets/12`)
      return syntheticRedirectResponse('https://release-assets.githubusercontent.com/synthetic-checksums?sig=redacted');
    if (url.href.startsWith('https://release-assets.githubusercontent.com/synthetic-tarball'))
      return syntheticBytesResponse(state.releaseTarball);
    if (url.href.startsWith('https://release-assets.githubusercontent.com/synthetic-checksums')) {
      if (state.checksumsChunks.length > 0) {
        let index = 0;
        return new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                if (index >= state.checksumsChunks.length) {
                  controller.close();
                  return;
                }
                const chunk = state.checksumsChunks[index];
                index += 1;
                if (chunk !== undefined) controller.enqueue(chunk);
              },
              cancel() {
                state.checksumsCancelled = true;
                if (state.checksumsCancelThrows) throw new Error('synthetic cancel failure');
              },
            },
            { highWaterMark: 0 },
          ),
          { status: 200 },
        );
      }
      return syntheticBytesResponse(Buffer.from(state.checksumsText));
    }
    if (url.href === npmMetadataUrl)
      return syntheticJsonResponse({
        'dist-tags': { latest: state.npmLatest },
        versions: state.npmVersionVisible
          ? {
              [version]: {
                name: state.npmName,
                version: state.npmVersion,
                dist: { tarball: state.npmTarballUrl, integrity: state.npmIntegrity, shasum: state.npmShasum },
              },
            }
          : {},
      });
    if (url.href === new URL(state.npmTarballUrl).href) return syntheticBytesResponse(state.npmTarball);
    return syntheticJsonResponse({}, 404);
  };
  return {
    state,
    requests,
    fetchImpl,
    repository,
    packageName,
    version,
    tag,
    sha,
    tarball: releaseTarball,
    tarballSha256: syntheticSha256(releaseTarball),
    releaseTarballName,
  };
}

const RANGE_ROWS: Record<string, RangeRow[]> = {
  C216: [
    ['历史中文功能', 'v0.2.3', '功能(搜索): 保留中文类型', '0.3.0', { bucket: ['新增功能', '保留中文类型'], feature: true, visible: true }],
  ],
  C217: [
    [
      'feat 带普通列表',
      'v1.2.3',
      'feat(search): add provider\n\n- supports many sources\n- handles Chinese queries',
      '1.3.0',
      { feature: true, empty: '其他变更' },
    ],
    [
      '中文功能带普通列表',
      'v1.2.3',
      '功能(搜索): 处理普通列表\n\n- 支持多来源\n- 支持中文查询',
      '1.3.0',
      { feature: true, empty: '其他变更' },
    ],
  ],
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
  C220: [
    [
      'BREAKING CHANGE 页脚',
      'v1.2.3',
      'feat(api): change payload shape\n\nBREAKING CHANGE: legacy payloads are rejected',
      '2.0.0',
      { bucket: ['新增功能', 'change payload shape'], breaking: true, nextBreaking: '2.0.0' },
    ],
    [
      'BREAKING-CHANGE 页脚',
      'v1.2.3',
      'feat(api): change payload shape\n\nBREAKING-CHANGE: legacy payloads are rejected',
      '2.0.0',
      { bucket: ['新增功能', 'change payload shape'], breaking: true, nextBreaking: '2.0.0' },
    ],
  ],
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

function runRanges(rows: RangeRow[]): string {
  const failures: string[] = [];
  for (const [name, tag, messages, version, expected = {}] of rows) {
    try {
      withRepo({ tag, messages }, ({ cwd, head }) => {
        const analysis = analyzeRange(tag, head, cwd);
        const plan = planned({ cwd, head }, tag);
        const checks: Array<[unknown, unknown, string]> = [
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
      failures.push(errorMessage(error));
    }
  }
  if (failures.length > 0) throw new Error(failures.join(' | '));
  return `${rows.map(([name]) => name).join('、')} 通过`;
}

function invalidVersions(): string {
  const invalid = ['v1.2', 'v1.2.3.4', 'v1.x.0', 'not-a-version', '', 'v01.2.3'];
  const latest = withRepo({ tags: ['v1.2.3', 'v1.2', 'v1.2.4.5', 'v2.x.0', 'v01.2.3', 'release-9'] }, ({ cwd, head }) =>
    latestTag(cwd, head),
  );
  checkAll([
    ...invalid.map((tag): [boolean, boolean, string] => [
      doesThrow(() => nextVersion(tag, new Map<string, string[]>())),
      true,
      `非法版本 ${JSON.stringify(tag)} 应被拒绝`,
    ]),
    [nextVersion('v1.2.3', new Map([['其他变更', ['docs']]])), '1.2.4', '非空且无功能时应升修订版本'],
    [nextVersion('-', new Map<string, string[]>()), '0.0.1', '首个版本无功能时应为 0.0.1'],
    [latest, 'v1.2.3', 'latestTag 应忽略非法版本标签'],
  ]);
  return '非法版本被拒绝或忽略，合法版本保持既有行为';
}

function latestTagCases(): string {
  const cases: Array<[string[], string]> = [
    [['v0.0.1000000', 'v0.1.0'], 'v0.1.0'],
    [['v0.1.1000000', 'v0.2.0'], 'v0.2.0'],
    [['v0.1000.0', 'v1.0.0'], 'v1.0.0'],
    [['v0.1001.0', 'v1.0.0'], 'v1.0.0'],
    [['v0.0.1000000000', 'v1.0.0'], 'v1.0.0'],
  ];
  const checks = cases.map(([tags, expected]): [string, string, string] => [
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
const CASES: Case[] = [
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
      const pnpmProblems = (versions: Array<string | null>): string[] =>
        pnpmSetupVersionProblems([{ file: 'probe.yml', text: pnpmSetupFixture(versions) }], '11.28.5');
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
  [
    'C232',
    () => {
      const fixture = (script: string): string =>
        [
          'name: 06. Run limit',
          'jobs:',
          '  check:',
          '    runs-on: ubuntu-latest',
          '    timeout-minutes: 5',
          '    steps:',
          '      - shell: bash',
          '        run: |-',
          ...script.split('\n').map((line) => `          ${line}`),
        ].join('\n');
      const atLimit = problemsOf(fixture('x'.repeat(21000)));
      if (atLimit.runs.length !== 0) throw new Error(`a 21000-character run script must pass, got ${atLimit.runs.join(' | ')}`);
      const overLimit = problemsOf(fixture('x'.repeat(21001)));
      if (!overLimit.runs.some((problem) => problem.includes('21000') && problem.includes('21001')))
        throw new Error(`a 21001-character run script must be reported with both lengths, got ${overLimit.runs.join(' | ')}`);
      const multiline = problemsOf(fixture(['x'.repeat(20000), 'y'.repeat(1000)].join('\n')));
      if (!multiline.runs.some((problem) => problem.includes('21001')))
        throw new Error(`a multiline run script over the limit must be reported by its parsed length, got ${multiline.runs.join(' | ')}`);
      return 'run scripts allow exactly 21000 characters and reject 21001 in inline and multiline YAML';
    },
  ],
  ...contractCases,
  [
    'C211',
    async () => {
      const results = await workflowAudit;
      const rendererSource = (await compileRenderer(ROOT)).trimEnd();
      const files = results.map((result) => result.file.split('/').at(-1));
      for (const retired of ['dependabot-auto-merge.yml', 'live-signal.yml', 'stale.yml']) {
        if (files.includes(retired)) throw new Error(`${retired} must stay removed`);
      }
      if (!results.some((result) => result.file === PR_ARTIFACTS)) throw new Error(`${PR_ARTIFACTS} is missing`);
      for (const result of results) {
        const access = checkWorkflowAccess(result);
        if (result.file !== PR_ARTIFACTS) continue;
        if (access === undefined) throw new Error(`${PR_ARTIFACTS} must run the inline Node report`);
        if (access.renderer.replaceAll('\r\n', '\n').trimEnd() !== rendererSource)
          throw new Error(`${PR_ARTIFACTS} PR_ARTIFACTS_RENDERER must match the trusted native renderer bundle`);
      }
      return 'only publish.yml may write contents and the PR workflow carries the synchronized trusted renderer';
    },
  ],
  [
    'C228',
    async () => {
      const text = await readFile(join(ROOT, PR_ARTIFACTS), 'utf8');
      const reject = (file: string, candidate: string): void => {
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
        ['actions: read', 'actions: read\n  issues: read'],
        ['checks: read', 'checks: write'],
        ['contents: read', 'contents: write'],
        ['    steps:', '    permissions: { contents: write }\n    steps:'],
        ['    steps:', '    steps:\n      - uses: actions/checkout@v4'],
        ['id: report', 'id: other'],
        ['if: failure() && steps.report.outputs.archive', 'if: always() || steps.report.outputs.archive'],
        ['actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9', 'actions/upload-artifact@main'],
        ['path: ${{ runner.temp }}/pr-artifacts/', 'path: ${{ runner.temp }}/'],
        ['if-no-files-found: error', 'if-no-files-found: warn'],
        ['if (next === null)', 'if (!next)'],
        ['verifySnapshot();\n             if (!env.GITHUB_OUTPUT', 'skip();\n             if (!env.GITHUB_OUTPUT'],
        ['fileSystem.mkdirSync(`${runnerTemp}/pr-artifacts`)', 'fileSystem.mkdirSync(`${runnerTemp}/outside`)'],
        ['const file of rendered.archive()', 'const file of rendered.archive(env.GH_TOKEN)'],
        ['${runnerTemp}/pr-artifacts/${file.name}', '${runnerTemp}/${file.name}'],
        ['file.body, { flag: "wx" }', 'env.GH_TOKEN, { flag: "wx" }'],
        ['{ flag: "wx" }', '{ flag: "w" }'],
        ['appendFileSync(env.GITHUB_STEP_SUMMARY', 'appendFileSync(env.GITHUB_ENV'],
        ['appendFileSync(env.GITHUB_OUTPUT', 'appendFileSync(env.GITHUB_ENV'],
        ['"archive=true\\n"', 'env.GH_TOKEN'],
        ["node <<'NODE'", "node pr.js\n          node <<'NODE'"],
        ["node <<'NODE'", "node <<'NODE'\n          require('./pr.js');"],
        ["node <<'NODE'", "node <<'NODE'\n          api(`pulls/${number}/artifacts/merge`, {});"],
        ['/jobs?per_page=100', '/logs'],
        ['/jobs?per_page=100', '/artifacts'],
        ['actions/workflows/ui-smoke.yml/runs?event=pull_request', 'actions/workflows/ui-smoke.yml/runs?event=push'],
        ['actions/workflows/ui-smoke.yml/runs?event=pull_request', 'actions/workflows/other.yml/runs?event=pull_request'],
        ['/files?per_page=100&page=${page}', '/files?per_page=100&page=2'],
        ['head_repository.full_name == github.repository', 'head_repository.full_name != github.repository'],
        ['/artifacts/Visual%20Diff', '/merge'],
        ['/artifacts/Behavior%20Diff', '/merge'],
        ['/artifacts/Code%20Tour', '/merge'],
        ['/artifacts/PR%20Collision%20Detector', '/merge'],
        ['/artifacts/Review%20Summary%20${part.index}', '/merge'],
        ['/artifacts/Review%20Summary`', '/merge`'],
        ['PR_ARTIFACTS_RENDERER: |', 'PR_ARTIFACTS_RENDERER_ALT: |'],
        ['PR_ARTIFACTS_RENDERER_2: |', 'PR_ARTIFACTS_RENDERER_3: |'],
        ['env.PR_ARTIFACTS_RENDERER + env.PR_ARTIFACTS_RENDERER_2', 'env.PR_ARTIFACTS_RENDERER + env.GH_TOKEN'],
        ['GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ github.token }}\n          EXTRA_ENV: value'],
        ['PR_ARTIFACTS_RENDERER: |', 'PR_ARTIFACTS_RENDERER: |\n            ${{ github.event.pull_request.title }}'],
        ['const rendererFile = `${runnerTemp}/pr-artifacts-renderer-${process.pid}.cjs`;', 'const rendererFile = "/tmp/arbitrary.mjs";'],
        [
          'fileSystem.writeFileSync(rendererFile, rendererSource, "utf8");',
          'fileSystem.writeFileSync("/tmp/arbitrary.mjs", rendererSource, "utf8");',
        ],
        ['const rendered = render({', 'const rendered = require("./pr.js").render({'],
        ['const startedAt = Date.now();', 'const startedAt = 0;'],
        ['const startedAt = Date.now();', 'const startedAt = Date.now(env.GH_TOKEN);'],
        ['const startedAt = Date.now();', 'const startedAt = Date.now(); Date.now();'],
        ['const rendered = render({\n           startedAt,', 'const rendered = render({\n           startedAt: env.GH_TOKEN,'],
        ['result.smaller(error.rejected, error.cause)', 'result.smaller(env.GH_TOKEN, error.cause)'],
        ['result.smaller(error.rejected, error.cause)', 'result.smaller(error.rejected, env)'],
        ['type: "generic"', 'type: "embedded_html"'],
        ['commit_oid: sha', 'commit_oid: number'],
        ['args.push("--method", "PUT", "--input", "-", "--include");', 'args.push("--method", "PUT", "--input", "-");'],
        ['rendered.waitForWrite(error)', 'rendered.waitForWrite(env.GH_TOKEN)'],
        ['rendered.waitForWrite()', 'rendered.waitForWrite(env)'],
      ]) {
        const changed = text.replace(before, after);
        if (changed === text || !doesThrow(() => checkWorkflowAccess({ file: PR_ARTIFACTS, text: changed })))
          throw new Error(`pr-artifacts.yml must reject replacing ${before} with ${after}`);
      }
      return 'alternate writers, triggers, permissions, checkout, renderer drift, extra env and external code are rejected';
    },
  ],
  [
    'C235',
    async () => {
      const file = 'e2e-agent.yml';
      const text = await readFile(join(ROOT, WORKFLOWS, file), 'utf8');
      const problems = (candidate: string): string[] => {
        const workflow = workflowDocument(file, candidate);
        const events = Object.keys(mappingOf(workflow.on));
        const permissions = mappingOf(workflow.permissions);
        const job = mappingOf(workflow.jobs)['agent-e2e'];
        const failures: string[] = [];
        if (!isDeepStrictEqual(events, ['pull_request', 'workflow_dispatch'])) failures.push('agent E2E triggers changed');
        if (!isDeepStrictEqual(permissions, { contents: 'read' })) failures.push('agent E2E permissions changed');
        if (/secrets\.|E2E_MODEL_(?:BASE_URL|API_KEY)/u.test(candidate)) failures.push('agent E2E received model credentials');
        if (!candidate.includes('persist-credentials: false')) failures.push('agent E2E checkout credentials changed');
        if (!candidate.includes('pnpm exec e2e-web install chromium --with-deps')) failures.push('agent E2E browser install changed');
        if (!candidate.includes('dsh --version')) failures.push('agent E2E host version check changed');
        if (!candidate.includes('.e2e/run/**')) failures.push('agent E2E evidence upload changed');
        if (!candidate.includes('.e2e/network.jsonl')) failures.push('agent E2E network evidence upload changed');
        if (!isWorkflowMapping(job) || !Array.isArray(job.steps)) return [...failures, 'agent E2E job is missing'];
        const steps = job.steps as WorkflowStep[];
        const run = steps.find((step) => step.name === 'Run strict agent E2E without model credentials');
        if (run?.run !== 'pnpm e2e' || run.env?.CI !== 'true') failures.push('agent E2E must run strict replay with CI=true');
        const sanitize = steps.find((step) => step.name === 'Redact local run evidence');
        if (sanitize?.if !== 'always()' || sanitize.run !== 'pnpm e2e:sanitize .e2e/run .e2e/logs .e2e/network.jsonl') {
          failures.push('agent E2E must sanitize every uploaded text source after every outcome');
        }
        if (
          !steps.some((step) => step.if === 'always()' && typeof step.uses === 'string' && step.uses.startsWith('actions/upload-artifact@'))
        ) {
          failures.push('agent E2E evidence must upload after every outcome');
        }
        return failures;
      };
      assert.deepEqual(problems(text), []);
      for (const [label, changed] of [
        ['write permission', text.replace('contents: read', 'contents: write')],
        ['live command', text.replace('run: pnpm e2e', 'run: pnpm e2e:live --with-env')],
        ['missing strict mode', text.replace("          CI: 'true'", "          CI: 'false'")],
        ['persistent checkout credentials', text.replace('          persist-credentials: false', '          persist-credentials: true')],
        ['missing browser', text.replace('pnpm exec e2e-web install chromium --with-deps', 'pnpm exec e2e-web install chromium')],
        ['missing host check', text.replace('test "$(dsh --version)" = "$version"', 'true')],
        ['missing evidence', text.replace('.e2e/run/**', '.e2e/cache/**')],
        [
          'success-only upload',
          text.replace(
            '      - name: Upload run evidence\n        if: always()',
            '      - name: Upload run evidence\n        if: success()',
          ),
        ],
        [
          'success-only sanitizer',
          text.replace(
            '      - name: Redact local run evidence\n        if: always()',
            '      - name: Redact local run evidence\n        if: success()',
          ),
        ],
        ['missing host log sanitizer', text.replace('.e2e/run .e2e/logs .e2e/network.jsonl', '.e2e/run .e2e/network.jsonl')],
        [
          'model secret',
          text.replace("          CI: 'true'", "          CI: 'true'\n          E2E_MODEL_API_KEY: ${{ secrets.MODEL_KEY }}"),
        ],
      ]) {
        if (changed === text) throw new Error(`agent E2E mutation did not apply: ${label}`);
        assert.ok(problems(changed).length > 0, `agent E2E must reject ${label}`);
      }
      return 'agent E2E runs read-only strict replay without model credentials and preserves host and evidence checks';
    },
  ],
  [
    'C237',
    async () => {
      const file = 'prove-zero.yml';
      const text = await readFile(join(ROOT, WORKFLOWS, file), 'utf8');
      const zeroSha = '7a3c41afecbef6048c09adaabe613e5e276ec537b115a02e0ff1f2e10052d2ae';
      const z3Sha = 'fd14a8733748c4e5a6f8aa458ab592753436c97ee0900a17bcfd6f618bc7d060';
      const problems = (candidate: string): string[] => {
        const workflow = workflowDocument(file, candidate);
        const failures: string[] = [];
        if (workflow.name !== '07. Zero Proof') failures.push('Zero proof workflow name changed');
        if (!isDeepStrictEqual(workflow.on, { pull_request: null, workflow_dispatch: null }))
          failures.push('Zero proof must run on every pull request and manual dispatch');
        if (!isDeepStrictEqual(mappingOf(workflow.permissions), { contents: 'read' })) failures.push('Zero proof permissions changed');
        if (/secrets\./u.test(candidate)) failures.push('Zero proof must not read secrets');
        const job = mappingOf(workflow.jobs)['zero-proof'];
        if (!isWorkflowMapping(job) || !Array.isArray(job.steps)) return [...failures, 'zero-proof job is missing'];
        if (job['runs-on'] !== 'ubuntu-latest') failures.push('zero-proof runner changed');
        if (String(job['timeout-minutes']) !== '15') failures.push('zero-proof timeout changed');
        if (mappingOf(job.env).CI !== 'true') failures.push('zero-proof must set CI=true');
        const steps = job.steps as WorkflowStep[];
        const checkout = steps.find((step) => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@'));
        if (
          checkout?.uses !== 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1' ||
          checkout.with?.ref !== '${{ github.event.pull_request.head.sha || github.sha }}' ||
          String(checkout.with?.['fetch-depth']) !== '0' ||
          checkout.with?.['persist-credentials'] !== 'false'
        ) {
          failures.push('Zero proof checkout must use the real head with full history and no persisted credentials');
        }
        const pnpm = steps.find((step) => typeof step.uses === 'string' && step.uses.startsWith('pnpm/action-setup@'));
        if (pnpm?.uses !== 'pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115' || pnpm.with?.version !== '11.28.5')
          failures.push('Zero proof pnpm setup changed');
        const node = steps.find((step) => typeof step.uses === 'string' && step.uses.startsWith('actions/setup-node@'));
        if (
          node?.uses !== 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce' ||
          node.with?.['node-version'] !== '24.22.3' ||
          node.with?.cache !== 'pnpm'
        ) {
          failures.push('Zero proof Node setup changed');
        }
        const install = steps.findIndex((step) => step.run === 'pnpm install --frozen-lockfile');
        const build = steps.findIndex((step) => step.run === 'pnpm build:tools');
        const tools = steps.findIndex(
          (step) => typeof step.run === 'string' && step.run.includes('zero-linux-x64') && step.run.includes('manylinux_2_27_x86_64.whl'),
        );
        const verify = steps.findIndex((step) => typeof step.run === 'string' && step.run.includes('z3 --version'));
        const prove = steps.findIndex((step) => step.run === 'pnpm prove:zero');
        if (!(install >= 0 && build > install && tools > build && verify > tools && prove > verify)) {
          failures.push('Zero proof must install, build tools, install pinned tools, verify Z3 and prove in order');
        }
        const toolsRun = tools >= 0 ? String(steps[tools].run) : '';
        const requiredTools: Array<[string, string]> = [
          ['Zero release URL', 'https://github.com/vercel-labs/zerolang/releases/download/v0.14.4/zero-linux-x64'],
          [
            'Z3 release URL',
            'https://github.com/Z3Prover/z3/releases/download/z3-5.5.0/z3_solver-5.5.0.0-py3-none-manylinux_2_27_x86_64.whl',
          ],
          ['Zero SHA256', zeroSha],
          ['Z3 SHA256', z3Sha],
          ['Zero checksum verification', 'echo "$zero_sha256  $tools/zero" | sha256sum -c -'],
          ['Z3 checksum verification', 'echo "$z3_sha256  $tools/z3.whl" | sha256sum -c -'],
          ['Zero executable bit', 'chmod +x "$tools/zero"'],
          ['Z3 executable bit', 'chmod +x "$tools/z3"'],
          ['PATH export', '>> "$GITHUB_PATH"'],
          ['environment export', '>> "$GITHUB_ENV"'],
          ['ZERO_BIN export', 'ZERO_BIN=$tools/zero'],
          ['LD_LIBRARY_PATH export', 'LD_LIBRARY_PATH='],
        ];
        for (const [label, expected] of requiredTools) {
          if (!toolsRun.includes(expected)) failures.push(`Zero proof tools step is missing ${label}`);
        }
        const verifyRun = verify >= 0 ? String(steps[verify].run) : '';
        if (!verifyRun.includes('!= *"5.5.0"*') || !verifyRun.includes('exit 1'))
          failures.push('Zero proof must assert z3 --version is 5.5.0');
        return failures;
      };
      assert.deepEqual(problems(text), []);
      for (const [label, changed] of [
        ['write permission', text.replace('contents: read', 'contents: write')],
        ['unpinned action', text.replace('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', 'actions/checkout@v4')],
        ['pull request path filter', text.replace('  pull_request:\n', "  pull_request:\n    paths:\n      - 'src/**'\n")],
        ['wrong Zero version', text.replace('v0.14.4/zero-linux-x64', 'v0.14.3/zero-linux-x64')],
        ['wrong Zero digest', text.replace(zeroSha, '0'.repeat(64))],
        ['wrong Z3 digest', text.replace(z3Sha, '0'.repeat(64))],
        ['missing checksum check', text.replaceAll('sha256sum -c -', 'sha256sum')],
        ['missing build tools', text.replace('run: pnpm build:tools', 'run: echo skipped')],
        ['missing Z3 assertion', text.replace('if [[ "$version" != *"5.5.0"* ]]; then', 'if false; then')],
        ['CI disabled', text.replace("CI: 'true'", "CI: 'false'")],
        ['persistent credentials', text.replace('persist-credentials: false', 'persist-credentials: true')],
        ['missing full history', text.replace('fetch-depth: 0', 'fetch-depth: 1')],
        ['missing proof run', text.replace('run: pnpm prove:zero', 'run: echo skipped')],
        ['secret reference', text.replace("    env:\n      CI: 'true'", "    env:\n      CI: 'true'\n      TOKEN: ${{ secrets.TOKEN }}")],
      ]) {
        if (changed === text) throw new Error(`Zero proof mutation did not apply: ${label}`);
        assert.ok(problems(changed).length > 0, `Zero proof must reject ${label}`);
      }
      return 'Zero proof runs on every PR and manual dispatch with read-only access, pinned tools, verified SHA256 downloads, CI=true and a Z3 5.5.0 check before prove:zero';
    },
  ],
  [
    'C229',
    async () => {
      const text = await readFile(join(ROOT, PR_ARTIFACTS), 'utf8');
      const access = checkWorkflowAccess({ file: PR_ARTIFACTS, text });
      if (access === undefined) throw new Error(`${PR_ARTIFACTS} must run the inline Node report`);
      const { script } = access;
      const checks = await readFile(join(ROOT, WORKFLOWS, 'check.yml'), 'utf8');
      const workflow = workflowValue(yamlParser.parse(checks).children?.[0]?.children?.[1]?.children?.[0]) as WorkflowMapping;
      assert.equal(workflow.name, '01. Checks');
      const checkJob = mappingOf(workflow.jobs).check;
      if (!isWorkflowMapping(checkJob) || !Array.isArray(checkJob.steps)) throw new Error('check.yml must define check steps');
      const jobSteps = checkJob.steps as WorkflowStep[];
      const named = jobSteps.filter((step) => step.name);
      for (const [command, stepName] of [
        ['pnpm check', 'Run pnpm check'],
        ['pnpm e2e:replay', 'Run pnpm e2e'],
      ]) {
        const matches = named.filter((step) => step.name === stepName);
        assert.equal(matches.length, 1, `check.yml must name ${stepName} once`);
        assert.equal(matches[0].run, command);
      }
      const replay = jobSteps.findIndex((step) => step.name === 'Run pnpm e2e');
      assert.equal(jobSteps.filter((step) => typeof step.run === 'string' && /\bpnpm e2e:replay\b/u.test(step.run)).length, 1);
      assert.deepEqual(jobSteps[replay], { name: 'Run pnpm e2e', id: 'e2e', run: 'pnpm e2e:replay', shell: 'bash' });
      assert.deepEqual(jobSteps[replay + 1], {
        name: 'E2E summary ${{ steps.e2e.outputs.e2e_counts }}',
        if: 'always()',
        run: 'true',
        shell: 'bash',
      });
      assert.equal(jobSteps.filter((step) => typeof step.name === 'string' && step.name.startsWith('E2E summary')).length, 1);
      const steps = named.map(({ name }) => ({ name, conclusion: 'success' }));
      const success = replayReport(script, steps);
      assert.match(success.body, /actions\/runs\/42\/attempts\/2/u);
      assert.match(
        success.body,
        /独立 \[03\. UI Smoke\]\(https:\/\/example\.invalid\/example\/project\/actions\/runs\/77\/attempts\/1\) · 通过/u,
      );
      assert.match(success.body, /Run pnpm check \| 通过/u);
      assert.match(success.body, /Run pnpm e2e \| 通过/u);
      assert.equal(success.writes.length, 3);
      assert.deepEqual(
        success.writes.map(({ path, payload }) => [path, payload.type, payload.commit_oid]),
        [
          ['repos/example/project/pulls/23/artifacts/Behavior%20Diff', 'embedded_html', 'a'.repeat(40)],
          ['repos/example/project/pulls/23/artifacts/Code%20Tour', 'embedded_html', 'a'.repeat(40)],
          ['repos/example/project/pulls/23/artifacts/Review%20Summary', 'generic', 'a'.repeat(40)],
        ],
      );
      assert.equal(success.rendered.length, 1);
      assert.deepEqual(success.rendered[0], {
        startedAt: 1_800_000_000_000,
        repo: 'example/project',
        number: 23,
        sha: 'a'.repeat(40),
        base: 'b'.repeat(40),
        title: 'Test PR',
        body: 'Text',
        target: 'main',
        conclusion: 'success',
        files: [{ filename: 'src/app.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' }],
        total: 1,
        runId: 42,
        attempt: 2,
      });
      const failed = steps.map((step) => (step.name === 'Run pnpm e2e' ? { ...step, conclusion: 'failure' } : step));
      const failure = replayReport(script, failed, { conclusion: 'failure' });
      assert.equal(failure.writes.length, 3);
      assert.match(failure.body, /attempts\/2\) · 失败/u);
      assert.match(failure.body, /Run pnpm check \| 通过/u);
      assert.match(failure.body, /Run pnpm e2e \| 失败/u);
      const repo = { id: 7, full_name: 'example/project' };
      const fork = { id: 8, full_name: 'fork/project' };
      const baseSha = 'b'.repeat(40);
      const other = 'c'.repeat(40);
      const skippedChanges: ReplayChanges[] = [
        { conclusion: 'cancelled', job: { steps: [] } },
        { run: { event: 'push' } },
        { run: { path: '.github/workflows/publish.yml' } },
        { run: { head_repository: fork } },
        { run: { repository: fork } },
        { run: { pull_requests: [] } },
        { link: { head: { repo: fork, sha: 'a'.repeat(40) } } },
        { link: { head: { repo: { id: 7 }, sha: other } } },
        { link: { base: { repo: fork, sha: baseSha } } },
        { link: { base: { repo, sha: other } } },
        { link: { base: { repo, sha: 'not-a-sha' } } },
        { job: { head_sha: other } },
        { job: { run_attempt: 1 } },
        { latest: { id: 43 } },
        { latest: { run_attempt: 3 } },
        { latest: { head_sha: other } },
        { latest: { conclusion: 'failure' } },
        { pr: { state: 'closed' } },
        { pr: { number: 24 } },
        { pr: { base: { repo: fork, sha: baseSha } } },
        { pr: { base: { repo, sha: other } } },
        { pr: { base: { repo, sha: 'not-a-sha' } } },
        { pr: { changed_files: -1 } },
        { pr: { changed_files: '1' } },
        { pr: { head: { repo: fork, sha: 'a'.repeat(40) } } },
        { pr: { head: { repo: { id: 7, full_name: 'example/project' }, sha: other } } },
      ];
      for (const changes of skippedChanges) {
        assert.equal(replayReport(script, steps, changes).outcome, 'report skipped', JSON.stringify(changes));
      }
      const file = { filename: 'src/app.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' };
      const incompleteChanges: ReplayChanges[] = [
        { jobs: { total_count: 2 } },
        { jobs: { total_count: 101 } },
        { runs: { total_count: 2 } },
        { runs: { total_count: 101 } },
        { job: { steps: [] } },
        { pr: { changed_files: 0 } },
        { files: {} },
        { files: Array.from({ length: 101 }, (_, index) => ({ ...file, filename: `src/${index}.ts` })) },
        { files: [{ ...file, status: 'bogus' }] },
        { files: [{ ...file, patch: 42 }] },
        { files: [{ ...file, filename: '' }] },
        { files: [{ ...file, additions: -1 }] },
      ];
      for (const changes of incompleteChanges) {
        assert.match(replayReport(script, steps, changes).outcome, /incomplete|exceed/iu, JSON.stringify(changes));
      }
      return 'offline PR reports bind head, base, attempt and files, report failures, skip stale or foreign runs and reject incomplete data';
    },
  ],
  [
    'C230',
    async () => {
      const access = checkWorkflowAccess({ file: PR_ARTIFACTS, text: await readFile(join(ROOT, PR_ARTIFACTS), 'utf8') });
      if (access === undefined) throw new Error(`${PR_ARTIFACTS} must run the inline Node report`);
      const { script } = access;
      const replay: ReplayStep = { name: 'Run pnpm e2e', status: 'completed', conclusion: 'success' };
      const summary = (counts: string): ReplayStep => ({ ...replay, name: `E2E summary ${counts}` });
      const report = (steps: ReplayStep[], conclusion = 'success'): string => replayReport(script, steps, { conclusion }).body;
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
      const unknown = (body: string): void => {
        assert.match(body, /^离线测试（PR 自报） · 未知$/mu);
        assert.doesNotMatch(body, /E2E summary|通过 \d+ 项|@attacker|example\.org/u);
      };
      const invalidCounts = ['', '0/0/0', '1/1/2', '1/2/2', '3/2/2', '2/2/1', '10001/10001/10001', '01/01/01', '-1/1/1', '1e0/1/1'];
      const unsafeCounts = ['1/1/1\n| @attacker |', '1/1/1\n', '1/1/1 [link](https://example.org)', '9'.repeat(1000)];
      for (const counts of [...invalidCounts, ...unsafeCounts]) unknown(report([replay, summary(counts)]));
      const invalidReports: ReplayStep[][] = [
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
      ];
      for (const steps of invalidReports) {
        if (steps.some((step) => Array.isArray(step.name))) {
          const result = replayReport(script, steps);
          assert.match(result.outcome, /incomplete/iu);
          assert.equal(result.writes.length, 0);
        } else {
          unknown(report(steps));
        }
      }
      for (const counts of ['1/1/1', '2/1/3', '0/2/1', '0/0/1', '0/1/10001']) unknown(report([failed, summary(counts)], 'failure'));
      const skipped = report([{ ...replay, ...timing, conclusion: 'skipped' }, valid], 'failure');
      unknown(skipped);
      assert.match(skipped, /Run pnpm e2e \| 跳过 \| —/u);
      for (const completed_at of ['invalid', '2026-12-17T01:59:57Z']) {
        assert.match(report([{ ...replay, ...timing, completed_at }, valid]), /Run pnpm e2e \| 通过 \| —/u);
      }
      const check: ReplayStep = { ...replay, ...timing, name: 'Run pnpm check', completed_at: '2026-12-17T02:00:03.500Z' };
      assert.match(report([check, replay, valid]), /Run pnpm check \| 通过 \| 5.5 秒/u);
      return 'PR-reported replay counts and step durations reject missing, ambiguous, inconsistent and untrusted data';
    },
  ],
  [
    'C233',
    async () => {
      const access = checkWorkflowAccess({ file: PR_ARTIFACTS, text: await readFile(join(ROOT, PR_ARTIFACTS), 'utf8') });
      if (access === undefined) throw new Error(`${PR_ARTIFACTS} must run the inline Node report`);
      const { script } = access;
      const replay: ReplayStep = { name: 'Run pnpm e2e', status: 'completed', conclusion: 'success' };
      const steps = [replay, { ...replay, name: 'E2E summary 1/1/1' }];
      const stages: Array<{ stage: 'files' | 'checks' | 'demo'; writes: number }> = [
        { stage: 'files', writes: 0 },
        { stage: 'checks', writes: 1 },
        { stage: 'demo', writes: 2 },
      ];
      const fields: Array<'head' | 'base' | 'attempt'> = ['head', 'base', 'attempt'];
      for (const { stage, writes } of stages) {
        for (const field of fields) {
          const result = replayReport(script, steps, { mutation: { stage, field } });
          assert.equal(result.outcome, 'report skipped', `${stage}/${field}`);
          assert.equal(result.writes.length, writes, `${stage}/${field}`);
        }
      }
      return 'each artifact PUT rechecks the current run and PR; head, base and attempt drift stop later writes';
    },
  ],
  [
    'C212',
    async () => {
      const manifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as {
        engines?: { node?: unknown };
        packageManager?: unknown;
        scripts?: Record<string, unknown>;
      };
      if (!String(manifest.engines?.node ?? '').includes('>=24.0.0'))
        throw new Error('package engines must support the Node 24 check runtime');
      const pnpmVersion = /^pnpm@(.+)$/u.exec(String(manifest.packageManager ?? ''))?.[1];
      if (pnpmVersion === undefined) throw new Error('packageManager must pin pnpm');
      if (manifest.scripts?.quick !== 'pnpm check:types && pnpm lint')
        throw new Error('package quick must stay a focused type-check and lint command');
      const checkScript = manifest.scripts?.check;
      if (typeof checkScript !== 'string' || !checkScript.split(' && ').includes('pnpm check:invariants'))
        throw new Error('package check must run pnpm check:invariants as its own gate');
      if (/node --test|test:oracles|vitest/u.test(checkScript))
        throw new Error('package check must not retain the retired unit-test runners');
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
      const manifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as { name?: unknown };
      if (!/^@[^/]+\/dsh-reach$/u.test(String(manifest.name ?? ''))) throw new Error('the package name must stay @<owner>/dsh-reach');
      const notes = await readFile(join(ROOT, 'scripts/release-notes.ts'), 'utf8');
      if (!notes.includes('/dsh-reach/compare')) throw new Error('release notes must link to the dsh-reach repository');
      return 'package identity and release links both target dsh-reach';
    },
  ],
  [
    'C215',
    async () => {
      const runtimeExtension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
      const publisher = (await import(pathToFileURL(join(ROOT, `scripts/publish-release${runtimeExtension}`)).href)) as Record<
        string,
        unknown
      >;
      if (typeof publisher.planRelease !== 'function') throw new Error('publish-release.ts must export planRelease()');
      const notes = (await import(pathToFileURL(join(ROOT, `scripts/release-notes${runtimeExtension}`)).href)) as Record<string, unknown>;
      for (const name of ['analyzeRange', 'hasFeature', 'hasUserVisible', 'nextVersion']) {
        if (typeof notes[name] !== 'function') throw new Error(`release-notes.ts must export ${name}()`);
      }
      return 'publish entry loads in-process and exports the release helpers';
    },
  ],
  ...Object.entries(RANGE_ROWS).map(([id, rows]): Case => [id, () => runRanges(rows)]),
  ['C223', invalidVersions],
  ['C224', latestTagCases],
  [
    'C225',
    () => {
      const steps = workflowSteps(STEP_FIXTURE, 'probe', 'probe.yml');
      if (steps.length !== 3) throw new Error(`workflowSteps must return 3 steps, got ${steps.length}`);
      if (steps[1].env?.GH_TOKEN !== 'token' || typeof steps[1].run !== 'string' || steps[1].run.trim() !== 'preflight')
        throw new Error(`workflowSteps must keep step env and multiline run bodies together, got ${JSON.stringify(steps[1])}`);
      const requirements: Array<[string, StepExpectation]> = [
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
      const extraWriter = publishText.replace(
        '  verify:',
        '  extra:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: write\n    steps:\n      - run: true\n  verify:',
      );
      if (extraWriter === publishText || !doesThrow(() => checkWorkflowAccess({ file: `${WORKFLOWS}/publish.yml`, text: extraWriter })))
        throw new Error('publish.yml extra job must not receive contents: write');
      const brace = (text: string): string => text.replace(/\$([A-Z][A-Z0-9_]*)\b/gu, (_match: string, key: string) => '${' + key + '}');
      for (const [checks, publish] of [
        [checkText, publishText],
        [brace(checkText), brace(publishText)],
      ]) {
        const problems = releaseWorkflowProblems(checks, publish);
        if (problems.length > 0) throw new Error(problems.join(' | '));
        checkReleaseRegressions(checks, publish);
      }
      return 'workflows isolate checkout credentials, keep verify read-only and fail-closed, reject extra write jobs, check the packed tarball without credentials, and keep release assets in runner.temp';
    },
  ],
  [
    'C227',
    () => {
      const plan = withRepo({ tag: 'v1.2.3', messages: ['feat(search): 预览发布说明'] }, ({ cwd, head }) =>
        planned({ cwd, head }, 'latest', 'push', 'false'),
      );
      const existing = withRepo({ tag: 'v1.2.3', messages: [] }, ({ cwd, head }) =>
        planned({ cwd, head }, 'latest', 'workflow_dispatch', 'true'),
      );
      checkAll([
        [plan.prev, 'v1.2.3', 'push preview prev'],
        [plan.version, '1.3.0', 'push preview version'],
        [plan.action === 'release', false, 'push preview must not release'],
        [existing.prev, 'v1.2.3', 'existing tag prev'],
        [existing.version, '1.2.3', 'zero commits keep the current version'],
        [existing.action, 'skip', 'existing tag must not release again'],
      ]);
      return 'push preview computes the next version without releasing; existing-tag publish=true keeps the current version and skips';
    },
  ],
  [
    'C231',
    async () => {
      const manifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
      if (typeof manifest.scripts?.['build:tools'] !== 'string') throw new Error('package must expose build:tools for CI tool compilation');
      const results = await workflowAudit;
      for (const result of results) {
        if (result.file === PR_ARTIFACTS) continue;
        const install = result.text.indexOf('pnpm install --frozen-lockfile');
        const build = result.text.indexOf('pnpm build:tools');
        if (install < 0 || build < 0 || build < install)
          throw new Error(`${result.file} must run pnpm build:tools after pnpm install --frozen-lockfile`);
        for (const match of result.text.matchAll(/\bnode\s+(scripts\/[^\s"']+)/gu)) {
          if (!match[1].endsWith('.js')) throw new Error(`${result.file} must invoke compiled scripts with node, got ${match[1]}`);
        }
        if (/\.mjs\b/u.test(result.text)) throw new Error(`${result.file} must not reference migrated .mjs tooling`);
      }
      return 'CI compiles TypeScript tools first and invokes compiled script entrypoints';
    },
  ],
  [
    'C234',
    async () => {
      type PublishedFixture = ReturnType<typeof createPublishedFixture>;
      const run = (fixture: PublishedFixture, attempts = 1, delays: number[] = []) =>
        verifyPublished({
          repository: fixture.repository,
          packageName: fixture.packageName,
          tag: fixture.tag,
          sha: fixture.sha,
          version: fixture.version,
          token: 'synthetic-token',
          fetchImpl: fixture.fetchImpl,
          attempts,
          delayMs: 7,
          sleep: async (milliseconds) => {
            delays.push(milliseconds);
          },
          log: () => {},
        });
      const reject = async (label: string, fixture: PublishedFixture): Promise<PublishedFixture> => {
        await assert.rejects(() => run(fixture), Error, label);
        return fixture;
      };
      const fixture = createPublishedFixture();
      const result = await run(fixture);
      assert.equal(result.version, fixture.version);
      assert.equal(result.tarballSha256, fixture.tarballSha256);
      assert.equal(result.npmLatest, fixture.version);
      assert.ok(fixture.requests.some((request) => request.url === 'https://registry.npmjs.org/%40example%2Fdsh-reach'));
      for (const request of fixture.requests) {
        assert.equal(request.redirect, 'manual');
        assert.equal(request.authorization, new URL(request.url).hostname === 'api.github.com' ? 'Bearer synthetic-token' : null);
      }
      const retry = createPublishedFixture();
      retry.state.notReady = 1;
      const delays: number[] = [];
      await run(retry, 2, delays);
      assert.deepEqual(delays, [7]);
      const exhausted = createPublishedFixture();
      exhausted.state.notReady = 3;
      await assert.rejects(() => run(exhausted, 2));
      const budgeted = createPublishedFixture();
      budgeted.state.notReady = 1;
      let clock = 0;
      const budgetDelays: number[] = [];
      const budgetFetch = async (url: URL, init: RequestInit): Promise<Response> => {
        const response = await budgeted.fetchImpl(url, init);
        clock = 10 * 60_000 + 1;
        return response;
      };
      await assert.rejects(
        () =>
          verifyPublished({
            repository: budgeted.repository,
            packageName: budgeted.packageName,
            tag: budgeted.tag,
            sha: budgeted.sha,
            version: budgeted.version,
            token: 'synthetic-token',
            fetchImpl: budgetFetch,
            attempts: 2,
            delayMs: 0,
            now: () => clock,
            sleep: async (milliseconds) => {
              budgetDelays.push(milliseconds);
            },
            log: () => {},
          }),
        /budget exhausted/u,
      );
      assert.equal(budgeted.requests.length, 1);
      assert.deepEqual(budgetDelays, []);
      const simpleCases: Array<[string, Partial<PublishedFixture['state']>]> = [
        ['wrong tag', { refSha: 'b'.repeat(40) }],
        ['draft release', { draft: true }],
        ['missing npm version', { npmVersionVisible: false }],
        ['wrong npm latest', { npmLatest: '1.2.2' }],
        ['wrong npm version', { npmVersion: '1.2.4' }],
        ['unscoped npm package', { npmName: 'dsh-reach' }],
        ['other package path', { npmTarballUrl: 'https://registry.npmjs.org/@other/dsh-reach/-/dsh-reach-1.2.3.tgz' }],
        ['dot segment path', { npmTarballUrl: 'https://registry.npmjs.org/evil/../@example/dsh-reach/-/dsh-reach-1.2.3.tgz' }],
        ['untrusted npm url', { npmTarballUrl: 'https://evil.example/dsh-reach-1.2.3.tgz' }],
        ['untrusted release redirect', { redirect: 'https://evil.example/release.tgz' }],
      ];
      for (const [label, changes] of simpleCases) {
        const candidate = createPublishedFixture();
        Object.assign(candidate.state, changes);
        await reject(label, candidate);
        assert.equal(
          candidate.requests.some((request) => request.url.includes('evil.example') || request.url.endsWith('/dsh-reach-1.2.3.tgz')),
          false,
          label,
        );
      }
      const setChecksums = (fixture: PublishedFixture, text: string): void => {
        fixture.state.checksumsText = text;
        const checksumsAsset = fixture.state.assets.find((entry) => entry.name === 'SHA256SUMS');
        assert.ok(checksumsAsset);
        checksumsAsset.size = Buffer.byteLength(text);
        checksumsAsset.digest = syntheticDigest(Buffer.from(text));
      };
      const checksum = createPublishedFixture();
      setChecksums(checksum, `${checksum.tarballSha256}  wrong-name.tgz\n`);
      await assert.rejects(() => run(checksum));
      const checksumDigest = createPublishedFixture();
      const checksumsAsset = checksumDigest.state.assets.find((entry) => entry.name === 'SHA256SUMS');
      assert.ok(checksumsAsset);
      checksumsAsset.digest = `sha256:${'0'.repeat(64)}`;
      await assert.rejects(() => run(checksumDigest));
      const oversized = createPublishedFixture();
      oversized.state.checksumsChunks.push(new Uint8Array(600 * 1024), new Uint8Array(600 * 1024));
      await assert.rejects(() => run(oversized), /exceeds 1048576 bytes/u);
      assert.equal(oversized.state.checksumsCancelled, true, 'oversized checksums stream must be cancelled');
      const cancelFailure = createPublishedFixture();
      cancelFailure.state.checksumsChunks.push(new Uint8Array(600 * 1024), new Uint8Array(600 * 1024));
      cancelFailure.state.checksumsCancelThrows = true;
      await assert.rejects(() => run(cancelFailure), /exceeds 1048576 bytes/u);
      assert.equal(cancelFailure.state.checksumsCancelled, true, 'cancel failure must still report the size error');
      const chunked = createPublishedFixture();
      const checksumsBytes = Buffer.from(chunked.state.checksumsText);
      chunked.state.checksumsChunks.push(checksumsBytes.subarray(0, 20), checksumsBytes.subarray(20));
      let hangGuard: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          run(chunked),
          new Promise<never>((_resolve, reject) => {
            hangGuard = setTimeout(() => reject(new Error('chunked checksums stream must close after the last chunk')), 5_000);
          }),
        ]);
      } finally {
        clearTimeout(hangGuard);
      }
      assert.equal(chunked.state.checksumsCancelled, false, 'within-limit chunks must complete without cancellation');
      const digest = createPublishedFixture();
      const asset = digest.state.assets.find((entry) => entry.name === digest.releaseTarballName);
      assert.ok(asset);
      asset.digest = `sha256:${'0'.repeat(64)}`;
      await assert.rejects(() => run(digest));
      const npmLag = createPublishedFixture();
      npmLag.state.npmNotReady = 1;
      const lagDelays: number[] = [];
      await run(npmLag, 2, lagDelays);
      assert.deepEqual(lagDelays, [7]);
      assert.equal(npmLag.requests.filter((request) => request.url.includes('/releases/assets/')).length, 2);
      const encoded = createPublishedFixture();
      encoded.state.npmTarballUrl = 'https://registry.npmjs.org/%40example%2Fdsh-reach/-/dsh-reach-1.2.3.tgz';
      const encodedResult = await run(encoded);
      assert.equal(encodedResult.version, encoded.version);
      const multiple = createPublishedFixture();
      multiple.state.assets.push({
        id: 15,
        name: 'extra-1.2.3.tgz',
        size: multiple.tarball.length,
        digest: `sha256:${multiple.tarballSha256}`,
        state: 'uploaded',
      });
      await reject('multiple tarballs', multiple);
      const bytes = createPublishedFixture();
      const wrong = Buffer.from('different-package');
      bytes.state.npmTarball = wrong;
      bytes.state.npmIntegrity = syntheticIntegrity(wrong);
      bytes.state.npmShasum = syntheticShasum(wrong);
      await reject('npm tarball bytes differ', bytes);
      return 'published verification binds tag, release assets, scoped npm name, latest version and tarball bytes, retries propagation and rejects mismatches before credential exposure';
    },
  ],
];

const baseRepo = mkdtempSync(join(tmpdir(), 'release-gate-base-'));
let baseHead: string | undefined;
try {
  await runChecks(CASES, { note: 'colon' });
} finally {
  rmSync(baseRepo, { recursive: true, force: true });
}
