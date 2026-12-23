import { readFile, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { transformSync } from 'rolldown/utils';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_OPEN = /^([ \t]*)node <<'NODE'$/u;
const SCRIPT_CLOSE = /^([ \t]*)NODE[ \t]*$/u;
const RENDERER_KEY = /^([ \t]*)PR_ARTIFACTS_RENDERER: \|$/u;
const RUN_KEY = /^([ \t]*)run: \|$/u;
const MAX_SCRIPT_CHARS = 21000;

function compileReport(source: string): string {
  const transform = (code: string) =>
    transformSync('pr-artifacts.ts', code, {
      lang: 'ts',
      sourceType: 'commonjs',
      target: 'es2022',
    });
  const transformed = transform(source);
  if (transformed.errors.length > 0) throw new Error(transformed.errors.map((error) => error.message).join('\n'));
  const compact = transformed.code
    .replace(/,\n\t+/gu, ', ')
    .replace(/;\n\t+(?=const )/gu, '; ')
    .trimEnd()
    .replace(/^\t+/gmu, (tabs) => ' '.repeat(tabs.length));
  const check = transform(compact);
  if (check.errors.length) throw new Error(check.errors.map((error) => error.message).join('\n'));
  if (check.code !== transformed.code) throw new Error('Compaction changed the PR artifacts script');
  return compact;
}

export async function compilePrArtifacts(source: string): Promise<string> {
  const script = compileReport(source);
  if (script.includes('${{')) throw new Error('PR artifacts script contains a workflow expression');
  if (script.length > MAX_SCRIPT_CHARS) throw new Error(`PR artifacts script exceeds ${MAX_SCRIPT_CHARS} characters`);
  return `${script}\n`;
}

function rendererLines(renderer: string, indent: string): string[] {
  const normalized = renderer.replaceAll('\r\n', '\n');
  if (normalized.includes('${{')) throw new Error('Renderer contains a workflow expression');
  if (/\bimport\s*\(|^\s*import\b/mu.test(normalized)) throw new Error('Renderer must not import external code');
  const code = normalized.trimEnd();
  const middle = Math.floor(code.length / 2);
  const boundary = code.slice(middle).search(/\S\n(?=\S)/u);
  const cut = boundary < 0 ? code.lastIndexOf('\n', middle) : middle + boundary + 1;
  const blocks = [code.slice(0, cut), code.slice(cut + 1)];
  return blocks.flatMap((block, index) => [
    indent + 'PR_ARTIFACTS_RENDERER' + (index ? '_2' : '') + ': |',
    ...block.split('\n').map((line) => (line.length ? indent + '  ' + line : '')),
  ]);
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

export async function compileRenderer(root = ROOT): Promise<string> {
  const bundle = await rolldown({ cwd: root, input: 'scripts/pr-artifacts/native.ts', platform: 'node' });
  try {
    const { output } = await bundle.generate({ format: 'cjs', minify: true, comments: false });
    const chunk = output[0];
    if (
      output.length !== 1 ||
      chunk.type !== 'chunk' ||
      chunk.imports.join() !== 'node:util' ||
      chunk.dynamicImports.length ||
      chunk.exports.join() !== 'render' ||
      Object.keys(chunk.modules).some((path) => {
        const name = relative(root, path).replaceAll('\\', '/');
        return (
          path !== '\0rolldown/runtime.js' &&
          !/^scripts\/pr-artifacts\/native(?:-[a-z-]+)?\.ts$/u.test(name) &&
          !/^node_modules\/(?:\.pnpm\/pngjs@7\.0\.0\/node_modules\/)?pngjs\/lib\/[\w-]+\.js$/u.test(name)
        );
      })
    )
      throw new Error('The workflow must use only the native renderer, node:util and its pinned PNG decoder');
    const code = chunk.code.replaceAll('\r\n', '\n');
    const legal = await Promise.all(
      ['.github/PR-ARTIFACTS-LICENSE.md', 'node_modules/pngjs/LICENSE'].map(async (path) =>
        (await readFile(resolve(root, path), 'utf8')).replaceAll('\r\n', '\n').trim(),
      ),
    );
    const source = '/*!\n' + legal.join('\n\n') + '\n*/\n' + code;
    const remaining = code.replace(/\brequire\("(?:node:util|util|stream|zlib|assert|buffer)"\)/gu, '');
    if (/\brequire\s*\(/u.test(remaining) || legal.some((text) => text.includes('*/'))) {
      throw new Error('The trusted bundle loads an unexpected dependency or has invalid license text');
    }
    return source;
  } finally {
    await bundle.close();
  }
}

async function readInputs(root: string): Promise<[string, string, string]> {
  return Promise.all([
    readFile(resolve(root, 'config/pr-artifacts.ts'), 'utf8'),
    readFile(resolve(root, '.github/workflows/pr-artifacts.yml'), 'utf8'),
    compileRenderer(root),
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
