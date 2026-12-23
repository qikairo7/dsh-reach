#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { createInvariantRegistry, equal, ok, runChecks, same } from '../../scripts/gates-lib.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PREVIEW = join(ROOT, 'scripts', 'pr-artifacts', 'preview.ts');
const REVIEW = join(ROOT, 'scripts', 'pr-artifacts', 'review.ts');
const REPO = 'octo/dsh-reach';
const VOLUME_BUDGET = 1_900_000;
const { invariant, asEntries } = createInvariantRegistry();

type RunResult = { status: number | null; stdout: string; stderr: string };
type FileTree = Record<string, string | Buffer>;
type Fixture = { root: string; repoDir: string; base: string; head: string; outDir: string };
type PageExpectation = { kind: 'Behavior Diff' | 'Code Tour' | 'Visual Diff'; head: string; base: string; scripts: number };
type MutantScripts = { dir: string; preview: string; review: string };
type LegacyArtifact = {
  name: string;
  type: string;
  number: number;
  body: string;
  commitOid?: string;
  creator?: string;
  updatedBy?: string;
};
type LegacyRoutes = Record<string, unknown>;

function git(cwd: string, args: readonly string[], input?: string | Buffer): RunResult {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', input });
}

function gitOk(cwd: string, args: readonly string[], input?: string | Buffer): string {
  const result = git(cwd, args, input);
  ok(result.status === 0, `git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

function treeFor(repoDir: string, files: FileTree, prefix: string, blobs: Map<string, string>): string {
  const entries: string[] = [];
  const directories = new Map<string, FileTree>();
  for (const [path, content] of Object.entries(files)) {
    const rest = prefix === '' ? path : path.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash < 0) {
      const existing = blobs.get(path);
      const sha = existing ?? gitOk(repoDir, ['hash-object', '-w', '--stdin'], content).trim();
      blobs.set(path, sha);
      entries.push(`100644 blob ${sha}\t${rest}\0`);
      continue;
    }
    const name = rest.slice(0, slash);
    const group = directories.get(name) ?? {};
    group[path] = content;
    directories.set(name, group);
  }
  for (const [name, group] of directories) {
    const sha = treeFor(repoDir, group, `${prefix}${name}/`, blobs);
    entries.push(`040000 tree ${sha}\t${name}\0`);
  }
  return gitOk(repoDir, ['mktree', '-z'], entries.join('')).trim();
}

function buildCommit(repoDir: string, files: FileTree, parent: string | undefined): string {
  const tree = treeFor(repoDir, files, '', new Map());
  const args = ['commit-tree', tree, '-m', 'fixture'];
  if (parent !== undefined) args.push('-p', parent);
  return gitOk(repoDir, args).trim();
}

function makeFixture(base: FileTree, head: FileTree): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'dsh-c-render-'));
  const repoDir = join(root, 'repo');
  mkdirSync(repoDir, { recursive: true });
  gitOk(repoDir, ['init', '-q']);
  gitOk(repoDir, ['config', 'user.email', 'render@example.com']);
  gitOk(repoDir, ['config', 'user.name', 'Render Fixture']);
  gitOk(repoDir, ['config', 'core.autocrlf', 'false']);
  gitOk(repoDir, ['config', 'commit.gpgsign', 'false']);
  const baseSha = buildCommit(repoDir, base, undefined);
  const headSha = buildCommit(repoDir, head, baseSha);
  return { root, repoDir, base: baseSha, head: headSha, outDir: join(root, 'out') };
}

async function withFixture<T>(base: FileTree, head: FileTree, run: (fixture: Fixture) => T | Promise<T>): Promise<T> {
  const fixture = makeFixture(base, head);
  try {
    return await run(fixture);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

let bodySequence = 0;

function runPreview(fixture: Fixture, options: { body?: string; repo?: string; script?: string } = {}): RunResult {
  const args = [
    options.script ?? PREVIEW,
    '--base',
    fixture.base,
    '--head',
    fixture.head,
    '--out',
    fixture.outDir,
    '--repo',
    options.repo ?? REPO,
  ];
  if (options.body !== undefined) {
    bodySequence += 1;
    const bodyPath = join(fixture.root, `body-${bodySequence}.md`);
    writeFileSync(bodyPath, options.body);
    args.push('--body', bodyPath);
  }
  return spawnSync(process.execPath, args, { cwd: fixture.repoDir, encoding: 'utf8' });
}

function readOutputs(outDir: string): Map<string, string> {
  const outputs = new Map<string, string>();
  for (const name of readdirSync(outDir).sort()) outputs.set(name, readFileSync(join(outDir, name), 'utf8'));
  return outputs;
}

function escapeExpected(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

function decodeEntities(value: string): string {
  return value.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

function metaContent(html: string, name: string): string | undefined {
  const match = new RegExp(`<meta name="${name}" content="([^"]*)">`, 'u').exec(html);
  return match?.[1];
}

function hrefs(html: string): string[] {
  return [...html.matchAll(/\bhref="([^"]*)"/gu)].map((match) => match[1]);
}

function dataPaths(html: string): string[] {
  return [...html.matchAll(/\bdata-path="([^"]*)"/gu)].map((match) => match[1]);
}

function srcValues(html: string): string[] {
  return [...html.matchAll(/\bsrc="([^"]*)"/gu)].map((match) => match[1]);
}

function pngBase64(width: number, height: number, paint: (x: number, y: number) => readonly [number, number, number]): string {
  const image = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [red, green, blue] = paint(x, y);
      const offset = (width * y + x) * 4;
      image.data[offset] = red;
      image.data[offset + 1] = green;
      image.data[offset + 2] = blue;
      image.data[offset + 3] = 255;
    }
  }
  return PNG.sync.write(image, { deflateLevel: 1 }).toString('base64');
}

function noisyPngBase64(width: number, height: number, seed: number, noisyRows: number): string {
  const salt = seed >>> 0;
  return pngBase64(width, height, (x, y) => {
    if (y >= noisyRows) return [x % 256, y % 256, 64];
    let value = (Math.imul(x + 1, 2654435761) ^ Math.imul(y + 1, 40503) ^ salt) >>> 0;
    value ^= value >>> 13;
    value = Math.imul(value, 1274126177) >>> 0;
    return [value & 255, (value >>> 8) & 255, (value >>> 16) & 255];
  });
}

function pngInfo(base64: string): { width: number; height: number } {
  const bytes = Buffer.from(base64, 'base64');
  ok(bytes.length > 32, 'PNG data too short');
  same([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature');
  equal(bytes.toString('ascii', 12, 16), 'IHDR', 'PNG IHDR');
  equal(bytes.readUInt32BE(8), 13, 'PNG IHDR length');
  equal(bytes.readUInt32BE(bytes.length - 12), 0, 'PNG IEND length');
  equal(bytes.toString('ascii', bytes.length - 8, bytes.length - 4), 'IEND', 'PNG IEND');
  equal(Buffer.from(PNG.sync.write(PNG.sync.read(bytes))).length > 0, true, 'PNG decodes with pngjs');
  const decoded = PNG.sync.read(bytes);
  equal(decoded.width, bytes.readUInt32BE(16), 'decoded PNG width');
  equal(decoded.height, bytes.readUInt32BE(20), 'decoded PNG height');
  return { width: decoded.width, height: decoded.height };
}

function assertSafePage(html: string, expectation: PageExpectation): void {
  ok(html.startsWith('<!doctype html>\n<html lang="zh-CN">'), `${expectation.kind} doctype/lang`);
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/u.exec(html)?.[1] ?? '';
  const directives = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "connect-src 'none'",
    "font-src 'none'",
    "frame-ancestors 'none'",
    'img-src data:',
    "object-src 'none'",
  ];
  for (const directive of directives) ok(csp.includes(directive), `${expectation.kind} CSP missing ${directive}`);
  ok(csp.includes(expectation.scripts === 0 ? "script-src 'none'" : "script-src 'unsafe-inline'"), `${expectation.kind} script policy`);
  ok(!csp.includes("script-src 'sha256-"), `${expectation.kind} must not pin script hashes`);
  equal(metaContent(html, 'dsh-run'), '0:0', `${expectation.kind} local run meta`);
  equal(metaContent(html, 'dsh-head'), expectation.head, `${expectation.kind} head meta`);
  equal(metaContent(html, 'dsh-base'), expectation.base, `${expectation.kind} base meta`);
  equal(metaContent(html, 'dsh-pr'), '0', `${expectation.kind} pr meta`);
  equal(metaContent(html, 'dsh-kind'), expectation.kind, `${expectation.kind} kind meta`);
  equal(metaContent(html, 'dsh-repo'), REPO, `${expectation.kind} repo meta`);
  equal(metaContent(html, 'dsh-local'), 'true', `${expectation.kind} local meta`);
  ok(!/<script[^>]+\bsrc=/iu.test(html), `${expectation.kind} external script`);
  ok(!/<link\b/iu.test(html), `${expectation.kind} link tags`);
  const unquoted = html.replace(/"[^"]*"|'[^']*'/gu, '""');
  const eventAttribute =
    /<[a-zA-Z][^>]*\s(?:onclick|onerror|onload|oninput|onchange|onsubmit|onmouseover|onfocus|onanimationstart)\s*=/iu.exec(unquoted);
  ok(eventAttribute === null, `${expectation.kind} inline event handlers: ${eventAttribute?.[0].slice(0, 120) ?? ''}`);
  ok(!/<(?:iframe|object|embed|svg)\b/iu.test(html), `${expectation.kind} active embedded content`);
  ok(!/<img\b[^>]*\bsrc="https?:/iu.test(html), `${expectation.kind} remote images`);
  ok(
    !/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage)\b/u.test(html),
    `${expectation.kind} network or storage API`,
  );
  ok(
    !/\b(?:document\.write|eval\s*\(|new Function|innerHTML|outerHTML|insertAdjacentHTML)\b/u.test(html),
    `${expectation.kind} HTML injection sinks`,
  );
  ok(!/href="javascript:/iu.test(html), `${expectation.kind} javascript URL`);
  ok(!/\/pull\/0\b|\/actions\/runs\/0\b|PR #0|Actions #0/u.test(html), `${expectation.kind} zero identities`);
  ok(!/text-overflow:\s*ellipsis|line-clamp/iu.test(html), `${expectation.kind} clipping CSS`);
  for (const href of hrefs(html)) {
    ok(
      href.startsWith('#') || href.startsWith('./') || href.startsWith(`https://github.com/${REPO}/`),
      `${expectation.kind} unexpected href ${href}`,
    );
  }
  for (const src of srcValues(html)) {
    ok(src.startsWith('data:image/png;base64,'), `${expectation.kind} unexpected src ${src.slice(0, 40)}`);
  }
  const scriptTags = html.match(/<script\b/giu)?.length ?? 0;
  equal(scriptTags, expectation.scripts, `${expectation.kind} script count`);
  if (expectation.scripts === 0) ok(!/<\/script/iu.test(html), `${expectation.kind} closing script tag without script`);
}

function assertBehaviorPage(html: string, expectation: { rows: number; markers: readonly string[]; forbidden?: readonly string[] }): void {
  ok(html.includes('<h1>行为对照</h1>'), 'behavior heading');
  equal(html.match(/<details class="panel behavior-case"/gu)?.length ?? 0, expectation.rows, 'behavior row count');
  for (const marker of expectation.markers) ok(html.includes(marker), `behavior missing ${marker}`);
  for (const marker of expectation.forbidden ?? []) ok(!html.includes(marker), `behavior leaked ${marker}`);
}

function assertTourDocument(html: string, expectation: { files: readonly string[]; head: string; base: string }): void {
  assertSafePage(html, { kind: 'Code Tour', head: expectation.head, base: expectation.base, scripts: 0 });
  ok(/<main[^>]*class="tour page-main"/u.test(html), 'tour main shell');
  ok(html.includes('<header class="card hero">'), 'tour hero header');
  ok(html.includes('id="tour-route"'), 'tour route');
  ok(html.includes('class="diagram"') && html.includes('class="flow"'), 'tour flow diagram');
  ok(html.includes('<nav class="nav row" aria-label="导览控制">'), 'tour nav controls');
  ok(html.includes('<input type="checkbox" data-tour-check>'), 'tour checkboxes');
  for (const file of expectation.files) {
    ok(html.includes(`data-path="${escapeExpected(file)}"`), `tour missing data-path ${file}`);
    ok(html.includes(`/blob/${expectation.head}/${encodePath(file)}`), `tour missing source link ${file}`);
  }
}

function volumeNames(outputs: ReadonlyMap<string, string>, baseName: string, extension: string): string[] {
  const pattern = new RegExp(`^${baseName}(?:-(\\d+))?\\${extension}$`, 'u');
  const names = [...outputs.keys()].filter((name) => pattern.test(name));
  return names.sort((left, right) => {
    const leftNumber = Number(pattern.exec(left)?.[1] ?? '1');
    const rightNumber = Number(pattern.exec(right)?.[1] ?? '1');
    return leftNumber - rightNumber;
  });
}

function assertVolumeBudget(outputs: ReadonlyMap<string, string>, names: readonly string[], expectedMinimum: number): void {
  ok(names.length >= expectedMinimum, `expected at least ${expectedMinimum} volumes, got ${names.length}`);
  for (const name of names) {
    const body = outputs.get(name) ?? '';
    ok(Buffer.byteLength(body) <= VOLUME_BUDGET, `${name} exceeds volume budget: ${Buffer.byteLength(body)}`);
  }
}

function assertVisualPage(
  html: string,
  expectation: { head: string; base: string; width: number; height: number; before: string; after: string },
): void {
  assertSafePage(html, { kind: 'Visual Diff', head: expectation.head, base: expectation.base, scripts: 1 });
  equal(html.split(expectation.before).length - 1, 1, 'before image embedded once');
  equal(html.split(expectation.after).length - 1, 1, 'after image embedded once');
  equal(html.match(/<img\b/gu)?.length ?? 0, 2, 'visual page image count');
  equal(html.match(/<h1\b/gu)?.length ?? 0, 1, 'visual page single heading');
  ok(html.includes('class="vd-shell page-main"'), 'visual shell');
  ok(html.includes('class="vd-root"'), 'visual root');
  ok(html.includes('role="toolbar"'), 'visual toolbar');
  ok(html.includes('id="vd-stage"'), 'visual stage');
  ok(html.includes('class="vd-drawer"'), 'visual evidence drawer');
  ok(html.includes(`<strong>${expectation.width} × ${expectation.height}</strong>`), 'visual declared size');
  ok(!html.includes('PNG 字节'), 'visual must not compare PNG bytes');
  for (const mode of ['vd-mode-curtain', 'vd-mode-split', 'vd-mode-onion', 'vd-size-fit', 'vd-size-original']) {
    ok(html.includes(`id="${mode}"`), `visual missing control ${mode}`);
  }
  ok(html.includes('id="vd-range"'), 'visual range control');
  ok(html.includes('class="skip-link"'), 'skip link');
  ok(html.includes(':focus-visible'), 'visible focus style');
  ok(html.includes('@media (forced-colors: active)'), 'forced colors support');
  ok(html.includes('@media (prefers-reduced-motion: reduce)'), 'reduced motion support');
  for (const src of srcValues(html)) {
    const base64 = src.slice('data:image/png;base64,'.length);
    const info = pngInfo(base64);
    ok(info.width > 0 && info.height > 0, 'PNG dimensions positive');
  }
}

function assertDeepTour(html: string, head: string, base: string): void {
  ok(html.includes(`href="https://github.com/${REPO}/blob/${head}/`), 'head source link');
  ok(html.includes(`href="https://github.com/${REPO}/blob/${base}/`), 'base source link');
}

function legacyPull(pr: number, headSha: string, baseSha: string): Record<string, unknown> {
  const repository = { id: 1495172634, full_name: 'qikairo7/dsh-reach' };
  return {
    number: pr,
    state: 'open',
    title: '历史产物',
    head: { sha: headSha, repo: repository },
    base: { sha: baseSha, repo: repository },
  };
}

function legacyRun(headSha: string, baseSha: string, pr: number, runId: number, attempt: number): Record<string, unknown> {
  const repository = { id: 1495172634, full_name: 'qikairo7/dsh-reach' };
  return {
    id: runId,
    run_attempt: attempt,
    status: 'completed',
    conclusion: 'success',
    event: 'pull_request',
    path: '.github/workflows/check.yml',
    head_sha: headSha,
    repository,
    head_repository: repository,
    pull_requests: [
      {
        number: pr,
        head: { sha: headSha, repo: repository },
        base: { sha: baseSha, repo: repository },
      },
    ],
  };
}

function legacyRoutes(
  pr: number,
  headSha: string,
  baseSha: string,
  runId: number,
  attempt: number,
  artifacts: readonly LegacyArtifact[],
): LegacyRoutes {
  const routes: LegacyRoutes = {};
  routes[`pulls/${pr}`] = legacyPull(pr, headSha, baseSha);
  routes[`actions/workflows/check.yml/runs?event=pull_request&head_sha=${headSha}&per_page=100`] = {
    total_count: 1,
    workflow_runs: [legacyRun(headSha, baseSha, pr, runId, attempt)],
  };
  const items: Record<string, unknown>[] = [];
  for (const artifact of artifacts) {
    const item = {
      name: artifact.name,
      type: artifact.type,
      number: artifact.number,
      commit_oid: artifact.commitOid ?? headSha,
      creator: { login: artifact.creator ?? 'github-actions[bot]' },
      updated_by_actor: { login: artifact.updatedBy ?? 'github-actions[bot]' },
      body: artifact.body,
    };
    items.push(item);
    routes[`pulls/${pr}/artifacts/${artifact.number}`] = {
      artifact: item,
      has_next_page: false,
      versions: [
        {
          version: 1,
          name: artifact.name,
          body: artifact.body,
          commit_oid: artifact.commitOid ?? headSha,
          created_at: '2026-01-01T00:00:00Z',
          actor: { login: 'github-actions[bot]' },
        },
      ],
    };
  }
  routes[`pulls/${pr}/artifacts?per_page=100`] = [items];
  return routes;
}

function fakeGhMain(): string {
  return [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    'const raw = process.argv.slice(2);',
    "const args = raw.filter((value, index, all) => value !== '--paginate' && value !== '--slurp' && value !== '-H' && !(index > 0 && all[index - 1] === '-H'));",
    "const prefix = 'repos/qikairo7/dsh-reach/';",
    'const key = args[0].startsWith(prefix) ? args[0].slice(prefix.length) : args[0];',
    "const routes = JSON.parse(fs.readFileSync(path.join(__dirname, 'routes.json'), 'utf8'));",
    'if (!(key in routes)) {',
    "  process.stderr.write('unexpected route ' + key + '\\n');",
    '  process.exit(1);',
    '}',
    'process.stdout.write(JSON.stringify(routes[key]));',
  ].join('\n');
}

function runLegacyReview(pr: number, routes: LegacyRoutes): RunResult {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-c-legacy-'));
  try {
    const bin = join(directory, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(directory, 'routes.json'), JSON.stringify(routes));
    writeFileSync(join(directory, 'gh-main.cjs'), fakeGhMain());
    writeFileSync(join(directory, 'api'), "require('./gh-main.cjs');\n");
    let pathPrefix: string;
    if (process.platform === 'win32') {
      const target = join(bin, 'gh.exe');
      try {
        linkSync(process.execPath, target);
      } catch {
        copyFileSync(process.execPath, target);
      }
      pathPrefix = ';';
    } else {
      const target = join(bin, 'gh');
      writeFileSync(target, `#!/bin/sh\nshift\nexec "${process.execPath}" "${join(directory, 'api')}" "$@"\n`, { mode: 0o755 });
      pathPrefix = ':';
    }
    const env = { ...process.env, PATH: `${bin}${pathPrefix}${process.env.PATH ?? ''}` };
    return spawnSync(process.execPath, [REVIEW, String(pr), '--legacy'], { cwd: directory, env, encoding: 'utf8' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function legacyDemo(body = '演示标题', runId = 9001, attempt = 2): string {
  return [
    '<!doctype html>',
    '<html lang="zh-CN"><head>',
    `<meta name="dsh-run" content="${runId}:${attempt}">`,
    '<meta name="dsh-change-summary" content="已纳入 3/3 个文件">',
    '</head><body data-demo-page>',
    `<h1>${body}</h1>`,
    '<section><h2>行为对照</h2><p>场景一</p></section>',
    '<article data-diff-item><span class="diff-title">src/a.ts</span><p>差异</p></article>',
    '<details class="warning" data-truncation><summary>读取边界</summary><ul><li>提示一</li></ul></details>',
    '<script type="application/json" id="render-data">{"meta":{"total":3,"shown":2,"localPreview":false,"summaryText":"摘要"},"items":[{"filename":"src/missing.ts","patchMissing":true}],"warnings":["数据警告"]}</script>',
    '</body></html>',
  ].join('\n');
}

function legacyTour(runId = 9001, attempt = 2): string {
  return [
    '<!doctype html>',
    '<html lang="zh-CN"><head>',
    `<meta name="dsh-run" content="${runId}:${attempt}">`,
    '</head><body data-tour-page>',
    '<h1>导览标题</h1>',
    '<section><h2>代码导览</h2></section>',
    '<article data-tour-item><span class="tour-path">src/b.ts</span></article>',
    '</body></html>',
  ].join('\n');
}

function legacyChecks(runId = 9001, attempt = 2): string {
  return `## 01. Checks\n[run](https://github.com/qikairo7/dsh-reach/actions/runs/${runId}/attempts/${attempt})`;
}

function expectThrow(run: () => void, pattern: RegExp, message: string): string {
  let caught: unknown = null;
  try {
    run();
  } catch (error: unknown) {
    caught = error;
  }
  ok(caught instanceof Error, `${message}: expected failure`);
  ok(pattern.test(caught.message), `${message}: ${caught.message}`);
  return caught.message.split('\n')[0];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expectReviewRejected(result: RunResult, pattern: RegExp, message: string): void {
  ok(result.status !== 0, `${message}: expected non-zero exit`);
  ok(pattern.test(result.stderr), `${message}: ${result.stderr.trim()}`);
}

function mutateFile(path: string, original: string, replacement: string): void {
  const source = readFileSync(path, 'utf8');
  ok(source.includes(original), `mutation target missing in ${path}`);
  writeFileSync(path, source.replace(original, replacement));
}

async function withMutantScripts<T>(run: (scripts: MutantScripts) => T | Promise<T>): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-c-mutant-'));
  try {
    mkdirSync(join(directory, 'scripts'), { recursive: true });
    cpSync(join(ROOT, 'scripts', 'pr-artifacts'), join(directory, 'scripts', 'pr-artifacts'), { recursive: true });
    copyFileSync(join(ROOT, 'package.json'), join(directory, 'package.json'));
    const mode = process.platform === 'win32' ? 'junction' : 'dir';
    symlinkSync(join(ROOT, 'node_modules'), join(directory, 'node_modules'), mode);
    symlinkSync(join(ROOT, 'e2e'), join(directory, 'e2e'), mode);
    symlinkSync(join(ROOT, 'src'), join(directory, 'src'), mode);
    return await run({
      dir: join(directory, 'scripts', 'pr-artifacts'),
      preview: join(directory, 'scripts', 'pr-artifacts', 'preview.ts'),
      review: join(directory, 'scripts', 'pr-artifacts', 'review.ts'),
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const BASIC_BASE: FileTree = {
  'src/cloud-policy.ts': "export const cloudPolicy = { mode: 'auto' };\n",
  'e2e/cloud-policy.test.ts': 'export const covered = false;\n',
  'README.md': '# demo\n',
};

const BASIC_HEAD: FileTree = {
  'src/cloud-policy.ts': "export const cloudPolicy = { mode: 'direct' };\nexport const cloudFallback = false;\n",
  'e2e/cloud-policy.test.ts': 'export const covered = true;\n',
  'README.md': '# demo\n',
};

const BEHAVIOR_BODY = [
  '## 行为对照',
  '- [真实观察] 关闭云端抓取后请求公开页面 | 直连读取成功，云端抓取状态不明确 | 直连读取成功且没有云端请求 | A1 与 src/cloud-policy.ts；pnpm e2e',
  '- [离线测试] 开启云端抓取后请求公开页面 | 只走直连 | 先走云端并保留直连后备 | A2 与 e2e/cloud-policy.test.ts',
].join('\n');

invariant('preview-native-shell-csp-metadata', async () => {
  await withFixture(BASIC_BASE, BASIC_HEAD, (fixture) => {
    const result = runPreview(fixture, { body: BEHAVIOR_BODY });
    equal(result.status, 0, `preview failed: ${result.stderr}`);
    const outputs = readOutputs(fixture.outDir);
    const behavior = outputs.get('behavior-diff.html') ?? '';
    const tour = outputs.get('code-tour.html') ?? '';
    const summary = outputs.get('review-summary.md') ?? '';
    ok(behavior !== '' && tour !== '' && summary !== '', 'missing preview outputs');
    assertSafePage(behavior, { kind: 'Behavior Diff', head: fixture.head, base: fixture.base, scripts: 0 });
    assertSafePage(tour, { kind: 'Code Tour', head: fixture.head, base: fixture.base, scripts: 0 });
    ok(summary.startsWith('# Review Summary\n'), 'summary header');
    ok(summary.includes(`- 基线 ${fixture.base} → 提交 ${fixture.head}`), 'summary revisions');
    ok(summary.includes('[Behavior Diff](behavior-diff.html)'), 'summary behavior link');
    ok(summary.includes('[Code Tour](code-tour.html)'), 'summary tour link');
    ok(behavior.includes(`href="https://github.com/${REPO}/compare/${fixture.base}...${fixture.head}"`), 'compare link');
    ok(behavior.includes(`href="https://github.com/${REPO}/commit/${fixture.base}"`), 'base commit link');
    ok(behavior.includes(`href="https://github.com/${REPO}/commit/${fixture.head}"`), 'head commit link');
    ok(behavior.includes('本地预览'), 'local preview pill');
    assertBehaviorPage(behavior, {
      rows: 2,
      markers: [
        '场景 1 / 2',
        '场景 2 / 2',
        'status-observed">真实观察',
        'status-test">离线测试',
        '修改前',
        '修改后',
        `href="https://github.com/${REPO}/blob/${fixture.head}/src/cloud-policy.ts"`,
        `href="https://github.com/${REPO}/blob/${fixture.head}/e2e/cloud-policy.test.ts"`,
      ],
    });
    assertTourDocument(tour, { files: ['src/cloud-policy.ts', 'e2e/cloud-policy.test.ts'], head: fixture.head, base: fixture.base });
    assertDeepTour(tour, fixture.head, fixture.base);
  });
});

invariant('preview-behavior-evidence-fallbacks', async () => {
  await withFixture(BASIC_BASE, BASIC_HEAD, (fixture) => {
    const scenarios = Array.from({ length: 25 }, (_, index) => {
      const number = index + 1;
      return `- [真实观察] 场景 ${number} | 前-${number} | 后-${number} | A${number} 依据尾部END${number}`;
    });
    const first = runPreview(fixture, { body: ['## 行为对照', ...scenarios].join('\n') });
    equal(first.status, 0, `behavior preview failed: ${first.stderr}`);
    const many = readOutputs(fixture.outDir).get('behavior-diff.html') ?? '';
    assertBehaviorPage(many, { rows: 25, markers: ['场景 21', '前-21', '后-21', 'A21 依据尾部END21', '场景 25', 'A25 依据尾部END25'] });
    for (let index = 1; index <= 25; index += 1) ok(many.includes(`A${index} 依据尾部END${index}`), `missing evidence ${index}`);
    for (const forbidden of ['已截断', '仅展示前', '…（已截断）'])
      ok(!many.includes(forbidden), `behavior must not truncate: ${forbidden}`);
    rmSync(fixture.outDir, { recursive: true, force: true });

    const fallback = runPreview(fixture, {
      body: [
        '## 行为对照',
        '- [未知来源] 格式错误 | 前 | 后 | A1',
        '## 验收证据',
        '- [x] A1 关闭服务后出网次数为零，命令 `pnpm e2e`。',
      ].join('\n'),
    });
    equal(fallback.status, 0, `fallback preview failed: ${fallback.stderr}`);
    const fallbackHtml = readOutputs(fixture.outDir).get('behavior-diff.html') ?? '';
    assertBehaviorPage(fallbackHtml, {
      rows: 1,
      markers: ['验收项 A1', '未知（PR 正文未提供修改前观察）', '关闭服务后出网次数为零，命令 <code>pnpm e2e</code>', '未验证'],
      forbidden: ['>格式错误<'],
    });
    rmSync(fixture.outDir, { recursive: true, force: true });

    const unverified = runPreview(fixture, {
      body: '## 行为对照\n- [未验证] 恶意输入被拒绝 | 可能继续请求 | 请求被拒绝 | A9 与 e2e/cloud-policy.test.ts',
    });
    equal(unverified.status, 0, `unverified preview failed: ${unverified.stderr}`);
    const unverifiedHtml = readOutputs(fixture.outDir).get('behavior-diff.html') ?? '';
    assertBehaviorPage(unverifiedHtml, { rows: 1, markers: ['status-unverified">未验证', 'PR 自报', '不代表 CI 通过', 'role="note"'] });
    rmSync(fixture.outDir, { recursive: true, force: true });

    const missing = runPreview(fixture, { body: '## 行为对照\n- [真实观察] 没有依据 | 前 | 后 |' });
    equal(missing.status, 0, `missing evidence preview failed: ${missing.stderr}`);
    const missingHtml = readOutputs(fixture.outDir).get('behavior-diff.html') ?? '';
    assertBehaviorPage(missingHtml, { rows: 0, markers: ['证据不足', '可核对的测试入口'], forbidden: ['>没有依据<'] });
    ok(
      missingHtml.includes(`href="https://github.com/${REPO}/blob/${fixture.head}/src/cloud-policy.ts"`),
      'missing evidence still lists files',
    );
    rmSync(fixture.outDir, { recursive: true, force: true });

    const empty = runPreview(fixture, { body: '' });
    equal(empty.status, 0, `empty body preview failed: ${empty.stderr}`);
    const emptyHtml = readOutputs(fixture.outDir).get('behavior-diff.html') ?? '';
    assertBehaviorPage(emptyHtml, {
      rows: 0,
      markers: ['证据不足', '可核对的测试入口', 'src/cloud-policy.ts'],
      forbidden: ['>修改前</h3>'],
    });
  });
});

invariant('preview-behavior-large-input-untruncated', async () => {
  await withFixture(BASIC_BASE, BASIC_HEAD, (fixture) => {
    const huge = `开头标记${'甲'.repeat(700_000)}末尾标记`;
    const body = ['## 行为对照', `- [真实观察] 超长场景 | ${huge} | 修改后结果 | A1 与 e2e/cloud-policy.test.ts`].join('\n');
    const result = runPreview(fixture, { body });
    equal(result.status, 0, `large behavior preview failed: ${result.stderr}`);
    const outputs = readOutputs(fixture.outDir);
    const names = volumeNames(outputs, 'behavior-diff', '.html');
    assertVolumeBudget(outputs, names, 2);
    const html = names.map((name) => outputs.get(name) ?? '').join('\n');
    equal(html.split('甲').length - 1, 700_000, 'unicode characters preserved');
    equal(names.filter((name) => (outputs.get(name) ?? '').includes('开头标记')).length, 1, 'head marker once');
    equal(names.filter((name) => (outputs.get(name) ?? '').includes('末尾标记')).length, 1, 'tail marker once');
    ok(html.includes('修改后结果'), 'after observation present');
    ok(html.includes('A1 与'), 'evidence present');
    ok(html.includes(`href="https://github.com/${REPO}/blob/${fixture.head}/e2e/cloud-policy.test.ts"`), 'evidence link present');
    for (const name of names) {
      const page = outputs.get(name) ?? '';
      assertSafePage(page, { kind: 'Behavior Diff', head: fixture.head, base: fixture.base, scripts: 0 });
      ok(page.includes('status-observed">真实观察'), `${name} keeps status`);
      ok(!/已截断|仅展示前|…（已截断）/u.test(page), `${name} must not truncate`);
      ok(page.isWellFormed(), `${name} must be well formed`);
    }
    const summary = outputs.get('review-summary.md') ?? '';
    for (const name of names) ok(summary.includes(`](${name})`), `summary links ${name}`);
  });
});

const TOUR_DEEP_DIRECTORY = `src/${'示例目录1234/'.repeat(150)}`;
const TOUR_DEEP_OLD = `${TOUR_DEEP_DIRECTORY}old.ts`;
const TOUR_DEEP_NEW = `${TOUR_DEEP_DIRECTORY}new.ts`;
const TOUR_SHARED_LINES = Array.from({ length: 20 }, (_, index) => `export const shared${index} = ${index};\n`).join('');
const TOUR_PATCH_LINES = Array.from({ length: 4000 }, (_, index) => `+第${index}行-${'甲'.repeat(180)}-尾${index}`);
const TOUR_PATCH = ['@@ -1 +1,4000 @@', '-export const line = 0;', ...TOUR_PATCH_LINES].join('\n');
const TOUR_HUGE = `+<script>alert(1)</script>${'汉😀'.repeat(500_000)}尾部完整`;

const TOUR_BASE: FileTree = {
  'src/settings.ts': 'export const settings = true;\n',
  'src/patch.ts': 'export const line = 0;\n',
  'src/huge.ts': 'export const huge = 0;\n',
  'src/legacy-name.ts': `${TOUR_SHARED_LINES}export const renamed = false;\n`,
  [TOUR_DEEP_OLD]: `${TOUR_SHARED_LINES}export const deep = false;\n`,
};

const TOUR_HEAD: FileTree = {
  'src/settings.ts': 'export const settings = true;\nexport const mode = "direct";\n',
  'src/patch.ts': `${TOUR_PATCH}\n`,
  'src/huge.ts': `${TOUR_HUGE}\n`,
  'src/new-name.ts': `${TOUR_SHARED_LINES}export const renamed = true;\n`,
  [TOUR_DEEP_NEW]: `${TOUR_SHARED_LINES}export const deep = true;\n`,
};

invariant('preview-tour-volumes-unicode-renames', async () => {
  await withFixture(TOUR_BASE, TOUR_HEAD, (fixture) => {
    const result = runPreview(fixture);
    equal(result.status, 0, `tour preview failed: ${result.stderr}`);
    const outputs = readOutputs(fixture.outDir);
    const names = volumeNames(outputs, 'code-tour', '.html');
    assertVolumeBudget(outputs, names, 2);
    const summary = outputs.get('review-summary.md') ?? '';
    for (const name of names) ok(summary.includes(`](${name})`), `summary links ${name}`);

    const decodedPaths: string[] = [];
    const allHtml: string[] = [];
    for (const [offset, name] of names.entries()) {
      const page = outputs.get(name) ?? '';
      allHtml.push(page);
      assertSafePage(page, { kind: 'Code Tour', head: fixture.head, base: fixture.base, scripts: 0 });
      ok(page.isWellFormed(), `${name} must be well formed`);
      ok(!page.includes('\ufffd'), `${name} must not contain replacement characters`);
      ok(page.includes(`第 ${offset + 1} / ${names.length} 卷`), `${name} volume marker`);
      const volumePaths = dataPaths(page);
      equal(volumePaths.length, 1, `${name} lists exactly one path`);
      decodedPaths.push(decodeEntities(volumePaths[0]));
      if (offset > 0) ok(page.includes(`href="./code-tour${offset === 1 ? '' : `-${offset}`}.html">上一卷`), `${name} previous link`);
      if (offset + 1 < names.length) ok(page.includes(`href="./code-tour-${offset + 2}.html">下一卷`), `${name} next link`);
      for (const match of page.matchAll(/\bhref="(\.\/code-tour(?:-\d+)?\.html)#([^"]+)"/gu)) {
        const targetName = match[1].slice(2);
        const target = outputs.get(targetName);
        ok(target !== undefined, `${name} links to missing volume ${targetName}`);
        ok(target.includes(`id="${match[2]}"`), `${name} links to missing anchor ${match[2]}`);
      }
    }
    const html = allHtml.join('\n');
    for (const file of ['src/settings.ts', 'src/patch.ts', 'src/huge.ts', 'src/new-name.ts', TOUR_DEEP_NEW]) {
      ok(decodedPaths.includes(file), `tour missing path ${file}`);
    }
    for (const file of [
      'src/settings.ts',
      'src/patch.ts',
      'src/huge.ts',
      'src/new-name.ts',
      'src/legacy-name.ts',
      TOUR_DEEP_NEW,
      TOUR_DEEP_OLD,
    ]) {
      ok(
        html.includes(`/blob/${fixture.head}/${encodePath(file)}`) || html.includes(`/blob/${fixture.base}/${encodePath(file)}`),
        `tour missing link ${file}`,
      );
    }
    ok(html.includes('重命名'), 'rename label present');
    ok(html.includes(escapeExpected(TOUR_DEEP_NEW)) && html.includes(escapeExpected(TOUR_DEEP_OLD)), 'deep paths visible');
    ok(html.includes(`/blob/${fixture.head}/${encodePath(TOUR_DEEP_NEW)}`), 'deep new link');
    ok(html.includes(`/blob/${fixture.base}/${encodePath(TOUR_DEEP_OLD)}`), 'deep old link');
    equal((html.match(/\+第\d+行-/gu) ?? []).length, 4000, 'all patch lines present');
    ok(html.includes('+第0行-') && html.includes('+第1999行-'), 'patch head and middle');
    ok(html.includes('-尾3999'), 'patch tail present');
    equal(html.split('甲').length - 1, 4000 * 180, 'long patch unicode preserved');
    equal(html.split('汉').length - 1, 500_000, 'huge unicode han preserved');
    equal(html.split('😀').length - 1, 500_000, 'huge unicode emoji preserved');
    equal((html.match(/&lt;script&gt;alert\(1\)&lt;\/script&gt;/gu) ?? []).length, 1, 'hostile patch escaped once');
    ok(html.includes('尾部完整'), 'huge tail present');
    ok(!/<script\b/u.test(html), 'tour must not contain script elements');
  });
});

const HOSTILE_NAME = `src/<img src=x onerror=alert(1)>"&'-${'z'.repeat(120)}.ts`;
const HOSTILE_OLD = 'old/</script><svg onload=alert(5)>.ts';
const HOSTILE_BASE: FileTree = {
  'src/safe.ts': 'export const safe = true;\n',
  [HOSTILE_OLD]: `${TOUR_SHARED_LINES}export const hostile = false;\n`,
};
const HOSTILE_HEAD: FileTree = {
  'src/safe.ts': 'export const safe = true;\nexport const changed = true;\n',
  [HOSTILE_NAME]: `@@ -1 +1 @@\n-</script><svg onload=alert(6)>\n+<script>globalThis.pwned=1</script>\n+尾部依据END\n`,
  [HOSTILE_OLD]: `${TOUR_SHARED_LINES}export const hostile = true;\n`,
};
const HOSTILE_BODY = [
  '## 行为对照',
  `- [真实观察] <img src=x onerror=alert(1)> \${{ env.SECRET }} | <script>alert(1)</script> | 安全结果尾部END | A1 与 ${HOSTILE_NAME}；${'x'.repeat(800)}尾部依据END`,
  '- [真实观察] 外部链接 | [坏链接](https://evil.example/pwn) | 后 | A2 与 https://evil.example/pwn',
  '```diff',
  '+<svg onload=alert(1)>',
  '```',
].join('\n');

invariant('preview-malicious-fields', async () => {
  await withFixture(HOSTILE_BASE, HOSTILE_HEAD, (fixture) => {
    const result = runPreview(fixture, { body: HOSTILE_BODY });
    equal(result.status, 0, `hostile preview failed: ${result.stderr}`);
    const outputs = readOutputs(fixture.outDir);
    const behavior = outputs.get('behavior-diff.html') ?? '';
    const tour = outputs.get('code-tour.html') ?? '';
    assertSafePage(behavior, { kind: 'Behavior Diff', head: fixture.head, base: fixture.base, scripts: 0 });
    assertSafePage(tour, { kind: 'Code Tour', head: fixture.head, base: fixture.base, scripts: 0 });
    for (const html of [behavior, tour]) {
      ok(!/<img src=x/iu.test(html), 'raw hostile img');
      ok(!/<svg onload/iu.test(html), 'raw hostile svg');
      ok(!/<script>globalThis/iu.test(html), 'raw hostile script');
      ok(!/evil\.example\/pwn"/u.test(html), 'external body link must not become an href');
    }
    ok(behavior.includes('&lt;img src=x onerror=alert(1)&gt;'), 'hostile text escaped');
    ok(behavior.includes('&#36;{{ env.SECRET }}'), 'workflow marker escaped');
    ok(behavior.includes('x'.repeat(800)) && behavior.includes('尾部依据END'), 'long evidence not truncated');
    ok(tour.includes(escapeExpected(HOSTILE_NAME)), 'hostile filename escaped in tour');
    ok(tour.includes(encodeURIComponent('<img src=x onerror=alert(1)>').slice(0, 8)), 'hostile filename encoded in link');
    ok(tour.includes('%3Cimg%20src%3Dx%20onerror%3Dalert%281%29%3E'), 'hostile filename fully encoded');
    ok(
      tour.includes(escapeExpected(HOSTILE_OLD)) || tour.includes('&lt;/script&gt;&lt;svg onload=alert(5)&gt;.ts'),
      'hostile old name escaped',
    );
    ok(tour.includes('尾部依据END'), 'hostile patch tail present');
  });
  await withFixture(BASIC_BASE, BASIC_HEAD, (fixture) => {
    const rejected = runPreview(fixture, { repo: 'bad/repo"><svg>' });
    ok(rejected.status !== 0, 'invalid repo must fail');
    ok(rejected.stderr.includes('--repo must be an owner/name GitHub repository'), `invalid repo error: ${rejected.stderr}`);
  });
});

const VISUAL_WIDTH = 1024;
const VISUAL_HEIGHT = 600;

function visualBase(extra: FileTree = {}): FileTree {
  return { 'src/client/view.ts': 'export const view = 1;\n', ...extra };
}

function visualHead(before: string | Buffer, after: string | Buffer, extra: FileTree = {}): FileTree {
  return {
    'src/client/view.ts': 'export const view = 2;\n',
    'assets/acceptance/before.png': before,
    'assets/acceptance/after.png': after,
    ...extra,
  };
}

function visualBody(head: string): string {
  return [
    `![变更前](https://raw.githubusercontent.com/${REPO}/${head}/assets/acceptance/before.png)`,
    `![变更后](https://raw.githubusercontent.com/${REPO}/${head}/assets/acceptance/after.png)`,
    '',
    '## 行为对照',
    '- [真实观察] 界面 | 前 | 后 | A1 与 src/client/view.ts',
  ].join('\n');
}

invariant('preview-visual-png-integrity', async () => {
  const before = pngBase64(VISUAL_WIDTH, VISUAL_HEIGHT, (x, y) => [x % 256, y % 256, 40]);
  const after = pngBase64(VISUAL_WIDTH, VISUAL_HEIGHT, (x, y) => [255 - (x % 256), y % 256, 200]);
  await withFixture(visualBase(), visualHead(Buffer.from(before, 'base64'), Buffer.from(after, 'base64')), (fixture) => {
    const result = runPreview(fixture, { body: visualBody(fixture.head) });
    equal(result.status, 0, `visual preview failed: ${result.stderr}`);
    const outputs = readOutputs(fixture.outDir);
    const names = volumeNames(outputs, 'visual-diff', '.html');
    equal(names.length, 1, 'small visual fixture fits one volume');
    const html = outputs.get('visual-diff.html') ?? '';
    assertVisualPage(html, { head: fixture.head, base: fixture.base, width: VISUAL_WIDTH, height: VISUAL_HEIGHT, before, after });
    const info = pngInfo(before);
    equal(info.width, VISUAL_WIDTH, 'before PNG width');
    equal(info.height, VISUAL_HEIGHT, 'before PNG height');
    ok(html.includes(`/blob/${fixture.head}/assets/acceptance/before.png`), 'before image link');
    ok(html.includes(`/blob/${fixture.head}/assets/acceptance/after.png`), 'after image link');
    ok(html.includes('分辨率 · 同一视口'), 'full viewport label');
  });
  await withFixture(visualBase(), visualHead(Buffer.from(before, 'base64'), Buffer.from(before, 'base64')), (fixture) => {
    const rejected = runPreview(fixture, { body: visualBody(fixture.head) });
    ok(rejected.status !== 0, 'identical before/after must be rejected');
    ok(rejected.stderr.includes('无法读取截图') || rejected.stderr.includes('变更前后截图相同'), `identical error: ${rejected.stderr}`);
  });
  await withFixture(
    visualBase(),
    visualHead(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), Buffer.from(after, 'base64')),
    (fixture) => {
      const rejected = runPreview(fixture, { body: visualBody(fixture.head) });
      ok(rejected.status !== 0, 'non PNG must be rejected');
    },
  );
  await withFixture(
    visualBase(),
    visualHead(
      Buffer.from(before, 'base64'),
      Buffer.from(
        pngBase64(1000, 600, () => [1, 2, 3]),
        'base64',
      ),
    ),
    (fixture) => {
      const rejected = runPreview(fixture, { body: visualBody(fixture.head) });
      ok(rejected.status !== 0, 'mismatched viewport must be rejected');
    },
  );
  await withFixture(visualBase(), visualHead(Buffer.from(before, 'base64'), Buffer.from(after, 'base64')), (fixture) => {
    const rejected = runPreview(fixture, { body: '' });
    ok(rejected.status !== 0, 'missing screenshot declaration must be rejected');
  });
});

invariant('preview-visual-tiles', async () => {
  const before = noisyPngBase64(VISUAL_WIDTH, VISUAL_HEIGHT, 0x12345678, 600);
  const after = noisyPngBase64(VISUAL_WIDTH, VISUAL_HEIGHT, 0x9e3779b9, 600);
  ok(before.length + after.length > VOLUME_BUDGET, 'noisy fixture must exceed one volume');
  await withFixture(visualBase(), visualHead(Buffer.from(before, 'base64'), Buffer.from(after, 'base64')), (fixture) => {
    const result = runPreview(fixture, { body: visualBody(fixture.head) });
    equal(result.status, 0, `tiled visual preview failed: ${result.stderr}`);
    const outputs = readOutputs(fixture.outDir);
    const names = volumeNames(outputs, 'visual-diff', '.html');
    assertVolumeBudget(outputs, names, 2);
    const summary = outputs.get('review-summary.md') ?? '';
    for (const name of names) ok(summary.includes(`](${name})`), `summary links ${name}`);
    for (const [offset, name] of names.entries()) {
      const page = outputs.get(name) ?? '';
      assertSafePage(page, { kind: 'Visual Diff', head: fixture.head, base: fixture.base, scripts: 1 });
      equal(srcValues(page).length, 2, `${name} has two images`);
      ok(page.includes('分片对照'), `${name} labels tile comparison`);
      ok(page.includes('分片尺寸'), `${name} labels tile dimensions`);
      ok(!page.includes('分辨率 · 同一视口'), `${name} must not claim full viewport`);
      ok(page.includes(`第 ${offset + 1} / ${names.length} 卷`), `${name} volume marker`);
      if (offset > 0) ok(page.includes('>上一卷</a>'), `${name} previous link`);
      if (offset + 1 < names.length) ok(page.includes('>下一卷</a>'), `${name} next link`);
      for (const src of srcValues(page)) {
        const info = pngInfo(src.slice('data:image/png;base64,'.length));
        ok(info.width > 0 && info.height > 0, `${name} tile dimensions`);
      }
      const images = srcValues(page).map((src) => PNG.sync.read(Buffer.from(src.slice('data:image/png;base64,'.length), 'base64')));
      const originals = [PNG.sync.read(Buffer.from(after, 'base64')), PNG.sync.read(Buffer.from(before, 'base64'))];
      const range = /横向 (\d+)–(\d+)，纵向 (\d+)–(\d+)/u.exec(page);
      ok(range !== null, `${name} declares tile pixel range`);
      const fromX = Number(range[1]) - 1;
      const fromY = Number(range[3]) - 1;
      for (const [index, tile] of images.entries()) {
        const original = originals[index];
        equal(tile.width, Number(range[2]) - Number(range[1]) + 1, `${name} tile width matches range`);
        equal(tile.height, Number(range[4]) - Number(range[3]) + 1, `${name} tile height matches range`);
        for (let y = 0; y < tile.height; y += 1) {
          const sourceStart = ((fromY + y) * original.width + fromX) * 4;
          const targetStart = y * tile.width * 4;
          ok(
            tile.data
              .subarray(targetStart, targetStart + tile.width * 4)
              .equals(original.data.subarray(sourceStart, sourceStart + tile.width * 4)),
            `${name} tile ${index} row ${y} pixels match original`,
          );
        }
      }
    }
  });
});

invariant('review-legacy-artifacts', async () => {
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const routes = legacyRoutes(7, headSha, baseSha, 9001, 2, [
    { name: 'checks', type: 'generic', number: 101, body: legacyChecks() },
    { name: 'demo', type: 'embedded_html', number: 102, body: legacyDemo() },
    { name: 'tour', type: 'embedded_html', number: 103, body: legacyTour() },
  ]);
  const result = runLegacyReview(7, routes);
  equal(result.status, 0, `legacy review failed: ${result.stderr}`);
  const output: unknown = JSON.parse(result.stdout);
  ok(isRecord(output), 'legacy output object');
  const identity = output.identity;
  ok(isRecord(identity), 'legacy identity');
  equal(identity.headSha, headSha, 'identity head');
  equal(identity.baseSha, baseSha, 'identity base');
  equal(identity.runId, 9001, 'identity run');
  equal(identity.attempt, 2, 'identity attempt');
  equal(output.untrusted, true, 'legacy output untrusted');
  equal(output.grantsAuthority, false, 'legacy output grants no authority');
  ok(
    Array.isArray(output.limitations) && output.limitations.some((line) => typeof line === 'string' && line.includes('未执行脚本')),
    'legacy limitations',
  );
  const demo = output.demo;
  ok(isRecord(demo), 'legacy demo');
  equal(demo.title, '演示标题', 'demo title');
  same(demo.sections, ['行为对照'], 'demo sections');
  same(demo.items, ['src/a.ts'], 'demo items');
  equal(demo.changeSummary, '已纳入 3/3 个文件', 'demo change summary');
  equal(demo.total, 3, 'demo total');
  equal(demo.shown, 2, 'demo shown');
  equal(demo.localPreview, false, 'demo local flag');
  same(demo.warnings, ['数据警告', '提示一'], 'demo warnings');
  same(demo.missingPatches, ['src/missing.ts'], 'demo missing patches');
  const tour = output.tour;
  ok(isRecord(tour), 'legacy tour');
  equal(tour.title, '导览标题', 'tour title');
  same(tour.items, ['src/b.ts'], 'tour items');
});

invariant('review-legacy-rejects-untrusted', async () => {
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const valid = (
    overrides: Partial<{ demo: string; tour: string; checks: string; commitOid: string; type: string; drop: string }> = {},
  ): RunResult => {
    const artifacts: LegacyArtifact[] = [
      { name: 'checks', type: 'generic', number: 101, body: overrides.checks ?? legacyChecks() },
      {
        name: 'demo',
        type: overrides.type ?? 'embedded_html',
        number: 102,
        body: overrides.demo ?? legacyDemo(),
        commitOid: overrides.commitOid,
      },
      { name: 'tour', type: 'embedded_html', number: 103, body: overrides.tour ?? legacyTour() },
    ].filter((artifact) => artifact.name !== overrides.drop);
    return runLegacyReview(7, legacyRoutes(7, headSha, baseSha, 9001, 2, artifacts));
  };
  expectReviewRejected(valid({ demo: legacyDemo('演示标题', 9001, 1) }), /dsh-run 绑定不符/u, 'wrong run binding');
  expectReviewRejected(
    valid({ demo: '<!doctype html><html><head><meta name="dsh-run" content="9001:2"></head><body><h1>标题</h1></body></html>' }),
    /HTML 类型不符/u,
    'missing page type',
  );
  expectReviewRejected(
    valid({
      demo: legacyDemo().replace(
        '</body>',
        '<script type="application/json" id="render-data">{"meta":{},"items":[],"warnings":[]}</script ></body>',
      ),
    }),
    /歧义脚本结束标记/u,
    'ambiguous script close',
  );
  expectReviewRejected(valid({ drop: 'demo' }), /demo Artifact 必须恰好一份/u, 'missing artifact');
  expectReviewRejected(valid({ commitOid: 'c'.repeat(40) }), /demo Artifact 身份、类型或内容不符/u, 'wrong commit');
  expectReviewRejected(valid({ type: 'generic' }), /demo Artifact 身份、类型或内容不符/u, 'wrong artifact type');
  expectReviewRejected(valid({ checks: legacyChecks(9001, 1) }), /checks 报告主运行链接未绑定当前 run attempt/u, 'wrong checks link');
});

invariant('counterexample-escape-html', async () => {
  return withMutantScripts(async (scripts) => {
    mutateFile(
      join(scripts.dir, 'native-shell.ts'),
      "return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\"', '&quot;').replaceAll(\"'\", '&#39;');",
      'return text;',
    );
    return withFixture(BASIC_BASE, BASIC_HEAD, (fixture) => {
      const result = runPreview(fixture, {
        body: '## 行为对照\n- [真实观察] <img src=x onerror=alert(1)> | 前 | 后 | A1 与 src/cloud-policy.ts',
        script: scripts.preview,
      });
      equal(result.status, 0, `mutant preview failed: ${result.stderr}`);
      const behavior = readOutputs(fixture.outDir).get('behavior-diff.html') ?? '';
      return expectThrow(
        () => assertSafePage(behavior, { kind: 'Behavior Diff', head: fixture.head, base: fixture.base, scripts: 0 }),
        /inline event handlers|active embedded content/u,
        'mutated escaping must be caught',
      );
    });
  });
});

invariant('counterexample-csp-connect', async () => {
  return withMutantScripts(async (scripts) => {
    mutateFile(join(scripts.dir, 'native-shell.ts'), "connect-src 'none'", 'connect-src *');
    return withFixture(BASIC_BASE, BASIC_HEAD, (fixture) => {
      const result = runPreview(fixture, { body: BEHAVIOR_BODY, script: scripts.preview });
      equal(result.status, 0, `mutant preview failed: ${result.stderr}`);
      const behavior = readOutputs(fixture.outDir).get('behavior-diff.html') ?? '';
      return expectThrow(
        () => assertSafePage(behavior, { kind: 'Behavior Diff', head: fixture.head, base: fixture.base, scripts: 0 }),
        /CSP missing connect-src 'none'/u,
        'weakened CSP must be caught',
      );
    });
  });
});

invariant('counterexample-png-integrity', async () => {
  return withMutantScripts(async (scripts) => {
    mutateFile(
      join(scripts.dir, 'native-collect.ts'),
      "if (!data.subarray(0, 8).equals(PNG_SIGNATURE)) return reject('无效的截图数据');",
      'if (false) return reject();',
    );
    mutateFile(join(scripts.dir, 'native-shell.ts'), 'if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {', 'if (false) {');
    mutateFile(join(scripts.dir, 'native.ts'), 'const tiles = imageTiles(source, capacity);', 'const tiles = [{ ...source, x: 0, y: 0 }];');
    const valid = pngBase64(VISUAL_WIDTH, VISUAL_HEIGHT, () => [1, 2, 3]);
    const broken = Buffer.from(valid, 'base64');
    broken[0] = 0x00;
    const brokenBase64 = broken.toString('base64');
    return withFixture(visualBase(), visualHead(Buffer.from(brokenBase64, 'base64'), Buffer.from(valid, 'base64')), (fixture) => {
      const result = runPreview(fixture, { body: visualBody(fixture.head), script: scripts.preview });
      equal(result.status, 0, `mutant preview failed: ${result.stderr}`);
      const visual = readOutputs(fixture.outDir).get('visual-diff.html') ?? '';
      return expectThrow(
        () =>
          assertVisualPage(visual, {
            head: fixture.head,
            base: fixture.base,
            width: VISUAL_WIDTH,
            height: VISUAL_HEIGHT,
            before: brokenBase64,
            after: valid,
          }),
        /PNG signature/u,
        'corrupt PNG signature must be caught',
      );
    });
  });
});

invariant('counterexample-volume-budget', async () => {
  return withMutantScripts(async (scripts) => {
    mutateFile(join(scripts.dir, 'native-volumes.ts'), 'export const budget = 1_900_000;', 'export const budget = 5_000_000;');
    return withFixture(TOUR_BASE, TOUR_HEAD, (fixture) => {
      const result = runPreview(fixture, { script: scripts.preview });
      equal(result.status, 0, `mutant preview failed: ${result.stderr}`);
      const outputs = readOutputs(fixture.outDir);
      const names = volumeNames(outputs, 'code-tour', '.html');
      return expectThrow(
        () => assertVolumeBudget(outputs, names, 2),
        /exceeds volume budget|expected at least/u,
        'oversized volume must be caught',
      );
    });
  });
});

invariant('counterexample-legacy-run-binding', async () => {
  return withMutantScripts(async (scripts) => {
    mutateFile(
      join(scripts.dir, 'review.ts'),
      'if (markers.length !== 1 || markers[0] !== expected) return reject(`${kind} 的 dsh-run 绑定不符`);',
      'if (false) return reject();',
    );
    const headSha = 'a'.repeat(40);
    const baseSha = 'b'.repeat(40);
    const directory = mkdtempSync(join(tmpdir(), 'dsh-c-mutant-legacy-'));
    try {
      const bin = join(directory, 'bin');
      mkdirSync(bin, { recursive: true });
      const routes = legacyRoutes(7, headSha, baseSha, 9001, 2, [
        { name: 'checks', type: 'generic', number: 101, body: legacyChecks() },
        { name: 'demo', type: 'embedded_html', number: 102, body: legacyDemo('演示标题', 9001, 1) },
        { name: 'tour', type: 'embedded_html', number: 103, body: legacyTour() },
      ]);
      writeFileSync(join(directory, 'routes.json'), JSON.stringify(routes));
      writeFileSync(join(directory, 'gh-main.cjs'), fakeGhMain());
      writeFileSync(join(directory, 'api'), "require('./gh-main.cjs');\n");
      let pathPrefix: string;
      if (process.platform === 'win32') {
        const target = join(bin, 'gh.exe');
        try {
          linkSync(process.execPath, target);
        } catch {
          copyFileSync(process.execPath, target);
        }
        pathPrefix = ';';
      } else {
        writeFileSync(join(bin, 'gh'), `#!/bin/sh\nshift\nexec "${process.execPath}" "${join(directory, 'api')}" "$@"\n`, { mode: 0o755 });
        pathPrefix = ':';
      }
      const env = { ...process.env, PATH: `${bin}${pathPrefix}${process.env.PATH ?? ''}` };
      const result = spawnSync(process.execPath, [scripts.review, '7', '--legacy'], { cwd: directory, env, encoding: 'utf8' });
      return expectThrow(
        () => expectReviewRejected(result, /dsh-run 绑定不符/u, 'mutated run binding'),
        /expected non-zero exit/u,
        'skipped run binding must be caught',
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

await runChecks(asEntries(), { note: 'paren', failure: 'full' });
