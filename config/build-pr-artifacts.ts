import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'rolldown/utils';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_OPEN = /^([ \t]*)node <<'NODE'$/u;
const SCRIPT_CLOSE = /^([ \t]*)NODE[ \t]*$/u;
const RENDERER_KEY = /^([ \t]*)PR_ARTIFACTS_RENDERER: \|$/u;
const RUN_KEY = /^([ \t]*)run: \|$/u;
const MAX_SCRIPT_CHARS = 21000;

function compileReport(source: string): string {
  const transformed = transformSync('pr-artifacts.ts', source, {
    lang: 'ts',
    sourceType: 'commonjs',
    target: 'es2022',
  });
  if (transformed.errors.length > 0) throw new Error(transformed.errors.map((error) => error.message).join('\n'));
  return transformed.code.trimEnd().replace(/^\t+/gmu, (tabs) => '  '.repeat(tabs.length));
}

export async function compilePrArtifacts(source: string): Promise<string> {
  const script = compileReport(source);
  if (script.includes('${{')) throw new Error('PR artifacts script contains a workflow expression');
  if (script.length > MAX_SCRIPT_CHARS) throw new Error(`PR artifacts script exceeds ${MAX_SCRIPT_CHARS} characters`);
  return `${script}\n`;
}

function rendererLines(renderer: string, indent: string): string[] {
  const normalized = renderer.replaceAll('\r\n', '\n');
  if (normalized.includes('${{')) throw new Error('render.mjs contains a GitHub Actions expression');
  if (/^\s*import\b/mu.test(normalized)) throw new Error('render.mjs must not import external code');
  if (/\bexport\s+default\b/u.test(normalized)) throw new Error('render.mjs must not use a default export');
  const exports = [...normalized.matchAll(/\bexport\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_$]+)/gu)].map(
    (entry) => entry[1],
  );
  if (exports.length !== 1 || exports[0] !== 'render') throw new Error('render.mjs must export only render');
  return [
    `${indent}PR_ARTIFACTS_RENDERER: |`,
    ...normalized
      .trimEnd()
      .split('\n')
      .map((line) => (line.length ? `${indent}  ${line}` : '')),
  ];
}

function renderWorkflow(workflow: string, script: string, renderer: string): string {
  const normalized = workflow.replaceAll('\r\n', '\n');
  const lines = normalized.split('\n');
  const rendererStart = lines.findIndex((line) => RENDERER_KEY.test(line));
  if (rendererStart < 0) throw new Error('pr-artifacts.yml PR_ARTIFACTS_RENDERER block is missing');
  const rendererIndent = RENDERER_KEY.exec(lines[rendererStart])![1];
  const runLine = lines.findIndex((line, index) => index > rendererStart && RUN_KEY.test(line));
  if (runLine < 0) throw new Error('pr-artifacts.yml run block is missing after PR_ARTIFACTS_RENDERER');
  const withRenderer = [...lines.slice(0, rendererStart), ...rendererLines(renderer, rendererIndent), ...lines.slice(runLine)];
  const scriptStart = withRenderer.findIndex((line) => SCRIPT_OPEN.test(line));
  const scriptEnd = withRenderer.findIndex((line, index) => index > scriptStart && SCRIPT_CLOSE.test(line));
  if (scriptStart < 0) throw new Error("pr-artifacts.yml must contain one node <<'NODE' heredoc");
  if (scriptEnd < 0) throw new Error('pr-artifacts.yml node heredoc terminator is missing');
  if (script.includes('${{')) throw new Error('PR artifacts script contains a workflow expression');
  if (script.length > MAX_SCRIPT_CHARS) throw new Error(`PR artifacts script exceeds ${MAX_SCRIPT_CHARS} characters`);
  const body = script
    .trimEnd()
    .split('\n')
    .map((line) => (line.length ? `          ${line}` : ''));
  return [...withRenderer.slice(0, scriptStart + 1), ...body, ...withRenderer.slice(scriptEnd)].join('\n');
}

async function readInputs(root: string): Promise<[string, string, string]> {
  return Promise.all([
    readFile(resolve(root, 'config/pr-artifacts.ts'), 'utf8'),
    readFile(resolve(root, '.github/workflows/pr-artifacts.yml'), 'utf8'),
    readFile(resolve(root, 'scripts/pr-artifacts/render.mjs'), 'utf8'),
  ]);
}

export async function renderPrArtifactsWorkflow(root = ROOT): Promise<string> {
  const [source, workflow, renderer] = await readInputs(root);
  return renderWorkflow(workflow, await compilePrArtifacts(source), renderer);
}

export async function checkPrArtifactsWorkflow(root = ROOT): Promise<boolean> {
  const [source, workflow, renderer] = await readInputs(root);
  return renderWorkflow(workflow, await compilePrArtifacts(source), renderer) === workflow.replaceAll('\r\n', '\n');
}

export async function writePrArtifactsWorkflow(root = ROOT): Promise<void> {
  await writeFile(resolve(root, '.github/workflows/pr-artifacts.yml'), await renderPrArtifactsWorkflow(root), 'utf8');
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const action = process.argv[2] ?? '--check';
  if (action === '--check') {
    const synchronized = await checkPrArtifactsWorkflow();
    if (!synchronized) {
      console.error('pr-artifacts.yml is out of sync with config/pr-artifacts.ts; run node config/build-pr-artifacts.ts --write');
      process.exitCode = 1;
    } else {
      console.log('pr-artifacts.yml is synchronized');
    }
  } else if (action === '--write') {
    await writePrArtifactsWorkflow();
    console.log('updated .github/workflows/pr-artifacts.yml');
  } else {
    throw new Error('Usage: node config/build-pr-artifacts.ts --check|--write');
  }
}
