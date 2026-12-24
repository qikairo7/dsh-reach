#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { htmlReporter } from '@e2e-dev/html-reporter';
import type { FinishedRun, Report } from 'e2e';
import { parsers } from 'prettier/plugins/yaml';
import { runChecks } from '../../scripts/gates-lib.ts';

const require = createRequire(import.meta.url);
const UPLOAD_PIN = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9';

type YamlNode = { type: string; value?: unknown; children?: YamlNode[] };
type Mapping = Record<string, unknown>;

function isMapping(value: unknown): value is Mapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nodeValue(node: YamlNode | undefined): unknown {
  if (!node) return null;
  if (
    node.type === 'root' ||
    node.type === 'document' ||
    node.type === 'documentBody' ||
    node.type === 'mappingKey' ||
    node.type === 'mappingValue'
  ) {
    const meaningful = (node.children ?? []).filter(
      (child) => child.type !== 'documentHead' && child.type !== 'whiteSpace' && child.type !== 'comment' && child.type !== 'newline',
    );
    if (meaningful.length === 0) return null;
    if (node.type === 'mappingKey' || node.type === 'mappingValue') return nodeValue(meaningful[0]);
    return nodeValue(meaningful[meaningful.length - 1]);
  }
  if (node.type === 'mapping' || node.type === 'flowMapping') {
    const out: Mapping = {};
    for (const item of node.children ?? []) {
      if (item.type !== 'mappingItem') continue;
      const keyNode = item.children?.find((child) => child.type === 'mappingKey');
      const valueNode = item.children?.find((child) => child.type === 'mappingValue');
      out[String(nodeValue(keyNode))] = nodeValue(valueNode);
    }
    return out;
  }
  if (node.type === 'sequence' || node.type === 'flowSequence') {
    const items = (node.children ?? []).filter((child) => child.type === 'sequenceItem').map((child) => nodeValue(child.children?.[0]));
    return items.length > 0 ? items : (node.children ?? []).map((child) => nodeValue(child));
  }
  if (node.type === 'sequenceItem')
    return nodeValue(node.children?.find((child) => child.type !== 'whiteSpace' && child.type !== 'comment' && child.type !== 'newline'));
  if (node.type === 'doubleQuotedString' || node.type === 'singleQuotedString' || node.type === 'plain' || node.type === 'blockLiteral') {
    return String(node.value ?? '');
  }
  if (node.value !== undefined && node.value !== null) return node.value;
  return '';
}

function loadWorkflow(): Mapping {
  const parser = parsers.yaml as unknown as { parse(text: string): unknown };
  const doc = parser.parse(readFileSync('.github/workflows/e2e-agent.yml', 'utf8')) as YamlNode;
  const parsed = nodeValue(doc as unknown as YamlNode);
  assert(isMapping(parsed), 'e2e-agent.yml must parse to a mapping');
  return parsed;
}

function workflowProblems(workflow: Mapping, configText: string, manifestText: string): string[] {
  const problems: string[] = [];
  const manifest: unknown = JSON.parse(manifestText);
  const deps = isMapping(manifest) && isMapping(manifest.devDependencies) ? manifest.devDependencies : {};
  if (typeof deps['@e2e-dev/html-reporter'] !== 'string' || deps['@e2e-dev/html-reporter'].trim() === '') {
    problems.push('@e2e-dev/html-reporter must be declared in devDependencies');
  }
  if (!configText.includes("from '@e2e-dev/html-reporter'") || !/reporters:\s*\[[\s\S]*?htmlReporter\(/.test(configText)) {
    problems.push('e2e.config.ts must register htmlReporter() in reporters');
  }
  if (!/output:\s*['"]\.e2e\/run['"]/.test(configText)) {
    problems.push('e2e.config.ts output must stay .e2e/run so sanitize and upload cover the report');
  }
  const jobs = isMapping(workflow.jobs) ? workflow.jobs : {};
  const job = isMapping(jobs['agent-e2e']) ? jobs['agent-e2e'] : {};
  const steps = Array.isArray(job.steps) ? (job.steps as Array<Mapping>) : [];
  const sanitizeIndex = steps.findIndex(
    (step) => step.name === 'Redact local run evidence' && step.run === 'pnpm e2e:sanitize .e2e/run .e2e/logs .e2e/network.jsonl',
  );
  if (sanitizeIndex < 0) problems.push('agent E2E must keep Redact local run evidence before uploads');
  const reportUploads = steps.filter((step) => step.name === 'Upload HTML report');
  if (reportUploads.length !== 1) {
    problems.push('agent E2E must have exactly one Upload HTML report step');
  } else {
    const upload = reportUploads[0];
    const index = steps.indexOf(upload);
    if (upload.uses !== UPLOAD_PIN) problems.push('Upload HTML report must use the pinned actions/upload-artifact');
    if (upload.if !== '${{ !cancelled() }}') problems.push('Upload HTML report must run when !cancelled()');
    if (sanitizeIndex < 0 || index <= sanitizeIndex) problems.push('Upload HTML report must run after Redact local run evidence');
    const withBlock = isMapping(upload.with) ? upload.with : {};
    const paths =
      typeof withBlock.path === 'string'
        ? withBlock.path
            .split(/\r?\n/u)
            .map((p) => p.trim())
            .filter(Boolean)
        : [];
    if (!paths.includes('.e2e/run/report.html')) problems.push('Upload HTML report must include .e2e/run/report.html');
    if (paths.some((p) => !p.startsWith('.e2e/'))) problems.push('Upload HTML report paths must stay under .e2e/');
  }
  return problems;
}

function stepWithName(workflow: Mapping, name: string): Mapping {
  const job = (workflow.jobs as Mapping)['agent-e2e'] as Mapping;
  const step = (job.steps as Mapping[]).find((entry) => entry.name === name);
  assert(step, `step ${name} must exist`);
  return step;
}

await runChecks([
  [
    'html-reporter-config-and-workflow',
    () => {
      const problems = workflowProblems(loadWorkflow(), readFileSync('e2e.config.ts', 'utf8'), readFileSync('package.json', 'utf8'));
      assert.deepEqual(problems, []);
      return 'html-reporter configured in e2e.config.ts and uploaded after evidence sanitization';
    },
  ],
  [
    'html-reporter-workflow-negative-cases',
    () => {
      const base = loadWorkflow();
      const config = readFileSync('e2e.config.ts', 'utf8');
      const manifest = readFileSync('package.json', 'utf8');
      const badOrder = JSON.parse(JSON.stringify(base)) as Mapping;
      const job = (badOrder.jobs as Mapping)['agent-e2e'] as Mapping;
      const steps = job.steps as Mapping[];
      const idx = steps.findIndex((step) => step.name === 'Upload HTML report');
      const [removed] = steps.splice(idx, 1);
      steps.unshift(removed);
      assert(workflowProblems(badOrder, config, manifest).some((p) => p.includes('after Redact local run evidence')));
      const badIf = JSON.parse(JSON.stringify(base)) as Mapping;
      stepWithName(badIf, 'Upload HTML report').if = 'success()';
      assert(workflowProblems(badIf, config, manifest).some((p) => p.includes('!cancelled()')));
      assert(
        workflowProblems(
          base,
          "import { htmlReporter } from '@e2e-dev/html-reporter'\nexport default { output: '.e2e/run', reporters: [] }\n",
          manifest,
        ).some((p) => p.includes('htmlReporter()')),
      );
      assert(workflowProblems(base, config, manifest.replace('"@e2e-dev/html-reporter"', '"@e2e-dev/missing-reporter"')).length > 0);
    },
  ],
  [
    'html-reporter-renders-escaped-report',
    async () => {
      const entryPath = require.resolve('@e2e-dev/html-reporter');
      const template = readFileSync(path.join(path.dirname(entryPath), 'app', 'index.html'), 'utf8');
      const report = {
        schemaVersion: 'report-1',
        run: {
          id: '019b0000-0000-7000-8000-000000000001',
          specVersion: '0.1',
          runner: { name: 'e2e', version: '0.26.1' },
          status: 'passed',
          exitCode: 0,
          startedAt: '2026-12-24T00:00:00.000Z',
          project: { id: 'demo', configDigest: 'a'.repeat(64) },
          environment: { ci: true, trustNoticeShown: false, os: 'linux', arch: 'x64', runtime: 'node' },
          targets: [],
          serialGroups: [],
          results: [],
          errors: [{ category: 'runtime', code: 'TEST_ERROR', message: '</script><img src=x onerror=alert(1)>', retryable: false }],
          summary: { discovered: 1, selected: 1, executed: 1, passed: 0, failed: 1, interrupted: 0, flaky: 0, skipped: 0 },
          limits: { maxAgentContextBytes: 1, maxLedgerBytes: 1, maxObservationBytes: 1, maxEventsPerStep: 1, maxModelTokensPerCall: 1 },
          usage: {
            discoveredResults: 1,
            maxAgentContextBytes: 0,
            maxLedgerBytes: 0,
            maxObservationBytes: 0,
            artifactBytes: 0,
            downloads: 0,
            events: 0,
            modelTokens: 0,
            maxModelCallsInStep: 0,
            maxActionStepsInStep: 0,
          },
        },
      } as unknown as Report;
      const finished: FinishedRun = {
        report,
        status: 'passed',
        exitCode: 0,
        projectRoot: process.cwd(),
        reportPath: path.join(process.cwd(), '.e2e/run/report.json'),
        outputDir: path.join(process.cwd(), '.e2e/run'),
        artifactsRoot: path.join(process.cwd(), '.e2e/run/results'),
        aiTracePath: undefined,
        traces: new Map(),
        redact: (text) => text,
      };
      const reporter = htmlReporter({ media: 'none' });
      assert(reporter.reportFiles, 'htmlReporter must provide reportFiles');
      const files = await reporter.reportFiles(finished, new AbortController().signal);
      assert.equal(files.length, 1);
      assert(files[0].path.endsWith('report.html'));
      assert(files[0].content.includes('</html>'));
      assert(files[0].content.length > template.length);
      assert(!files[0].content.includes('</script><img src=x'), 'embedded payload must escape closing script tags');
      assert(files[0].content.includes('\\u003c/script>'), 'escaped payload contains unicode-escaped script marker');
    },
  ],
]);
