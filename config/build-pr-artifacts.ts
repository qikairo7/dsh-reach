import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'prettier';
import { transformSync } from 'rolldown/utils';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OPEN = /^([ \t]*)node <<'NODE'$/u;
const CLOSE = /^([ \t]*)NODE[ \t]*$/u;

export async function compilePrArtifacts(source: string): Promise<string> {
  const transformed = transformSync('config/pr-artifacts.ts', source, {
    lang: 'ts',
    sourceType: 'commonjs',
    target: 'es2022',
  });
  if (transformed.errors.length > 0) {
    throw new Error(transformed.errors.map((error) => error.message).join('\n'));
  }
  const formatted = await format(transformed.code, {
    parser: 'babel',
    singleQuote: true,
    semi: true,
    trailingComma: 'all',
    printWidth: 140,
    arrowParens: 'always',
    endOfLine: 'lf',
  });
  return formatted.trimEnd();
}

function renderWorkflow(workflow: string, script: string): string {
  const normalized = workflow.replaceAll('\r\n', '\n');
  const lines = normalized.split('\n');
  const openings = lines.flatMap((line, index) => (OPEN.test(line) ? [index] : []));
  if (openings.length !== 1) throw new Error('pr-artifacts.yml must contain exactly one node heredoc');
  const start = openings[0];
  const indent = OPEN.exec(lines[start])![1];
  const end = lines.findIndex((line, index) => {
    if (index <= start) return false;
    const match = CLOSE.exec(line);
    return match !== null && match[1] === indent;
  });
  if (end < 0) throw new Error('pr-artifacts.yml heredoc terminator is missing');
  const body = script.split('\n').map((line) => (line.length > 0 ? `${indent}${line}` : ''));
  return [...lines.slice(0, start + 1), ...body, ...lines.slice(end)].join('\n');
}

async function readInputs(root: string): Promise<[string, string]> {
  return Promise.all([
    readFile(resolve(root, 'config/pr-artifacts.ts'), 'utf8'),
    readFile(resolve(root, '.github/workflows/pr-artifacts.yml'), 'utf8'),
  ]);
}

export async function renderPrArtifactsWorkflow(root = ROOT): Promise<string> {
  const [source, workflow] = await readInputs(root);
  return renderWorkflow(workflow, await compilePrArtifacts(source));
}

export async function checkPrArtifactsWorkflow(root = ROOT): Promise<boolean> {
  const [source, workflow] = await readInputs(root);
  return renderWorkflow(workflow, await compilePrArtifacts(source)) === workflow.replaceAll('\r\n', '\n');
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
