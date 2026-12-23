#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { PNG } from 'pngjs';
import { equal, ok, runChecks } from '../scripts/gates-lib.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW = join(ROOT, 'scripts', 'pr-artifacts', 'preview.ts');
const REPO = 'octo/dsh-reach';

interface BrowserRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface BrowserElement {
  readonly textContent: string | null;
  readonly id: string;
  readonly value: string;
  readonly checked: boolean;
  readonly open: boolean;
  readonly disabled: boolean;
  readonly complete: boolean;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly className: string;
  readonly tagName: string;
  getAttribute(name: string): string | null;
  getAttributeNames(): readonly string[];
  hasAttribute(name: string): boolean;
  getBoundingClientRect(): BrowserRect;
  focus(): void;
  click(): void;
}

interface BrowserElementList extends Iterable<BrowserElement> {
  readonly length: number;
  readonly [index: number]: BrowserElement;
}

interface BrowserStyle {
  readonly order: string;
  readonly opacity: string;
  readonly clipPath: string;
  readonly overflowX: string;
  readonly width: string;
  readonly outlineStyle: string;
  readonly outlineWidth: string;
  readonly display: string;
  readonly visibility: string;
}

interface BrowserDocument {
  readonly title: string;
  readonly readyState: string;
  readonly documentElement: { readonly scrollWidth: number; readonly clientWidth: number };
  readonly body: BrowserElement & { readonly innerText: string };
  readonly activeElement: BrowserElement | null;
  querySelector(selector: string): BrowserElement | null;
  querySelectorAll(selector: string): BrowserElementList;
  getElementById(id: string): BrowserElement | null;
}

interface BrowserWindow {
  readonly innerWidth: number;
  readonly __pwned: unknown;
  getComputedStyle(element: BrowserElement, pseudo?: string): BrowserStyle;
  fetch(input: string): Promise<unknown>;
}

declare const document: BrowserDocument;
declare const window: BrowserWindow;

type RunResult = { status: number | null; stdout: string; stderr: string };
type FileTree = Record<string, string | Buffer>;
type Fixture = { root: string; repoDir: string; base: string; head: string; outDir: string };

function gitOk(cwd: string, args: readonly string[], input?: string | Buffer): string {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', input });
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

function runPreview(repoDir: string, base: string, head: string, outDir: string, bodyPath: string): RunResult {
  return spawnSync(process.execPath, [PREVIEW, '--base', base, '--head', head, '--out', outDir, '--repo', REPO, '--body', bodyPath], {
    cwd: repoDir,
    encoding: 'utf8',
  });
}

function makeFixture(base: FileTree, head: FileTree, body: string | ((headSha: string) => string)): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'dsh-c-ui-'));
  const repoDir = join(root, 'repo');
  mkdirSync(repoDir, { recursive: true });
  gitOk(repoDir, ['init', '-q']);
  gitOk(repoDir, ['config', 'user.email', 'ui@example.com']);
  gitOk(repoDir, ['config', 'user.name', 'UI Fixture']);
  gitOk(repoDir, ['config', 'core.autocrlf', 'false']);
  gitOk(repoDir, ['config', 'commit.gpgsign', 'false']);
  const baseSha = buildCommit(repoDir, base, undefined);
  const headSha = buildCommit(repoDir, head, baseSha);
  const fixture: Fixture = { root, repoDir, base: baseSha, head: headSha, outDir: join(root, 'out') };
  const bodyPath = join(root, 'body.md');
  writeFileSync(bodyPath, typeof body === 'function' ? body(headSha) : body);
  const result = runPreview(repoDir, baseSha, headSha, fixture.outDir, bodyPath);
  ok(result.status === 0, `preview failed: ${result.stderr}`);
  return fixture;
}

function removeFixture(fixture: Fixture): void {
  rmSync(fixture.root, { recursive: true, force: true });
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

function fileUrl(fixture: Fixture, name: string): string {
  return pathToFileURL(join(fixture.outDir, name)).href;
}

async function withPage<T>(
  browser: Browser,
  options: { javaScriptEnabled: boolean },
  run: (page: Page, requests: string[]) => Promise<T>,
): Promise<T> {
  const context = await browser.newContext({
    javaScriptEnabled: options.javaScriptEnabled,
    viewport: { width: 1280, height: 900 },
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    return await run(page, requests);
  } finally {
    await context.close();
  }
}

function assertLocalRequests(requests: readonly string[]): void {
  for (const url of requests) ok(url.startsWith('file://') || url.startsWith('data:'), `unexpected request ${url}`);
}

async function detailsOpen(page: Page, selector: string, index: number): Promise<boolean> {
  return page.evaluate(
    ({ query, position }) => {
      const list = document.querySelectorAll(query);
      return position < list.length && list[position].open;
    },
    { query: selector, position: index },
  );
}

async function computed(page: Page, selector: string, property: keyof BrowserStyle): Promise<string> {
  return page.evaluate(
    ({ query, name }) => {
      const element = document.querySelector(query);
      if (element === null) return '';
      const style = window.getComputedStyle(element);
      if (name === 'order') return style.order;
      if (name === 'opacity') return style.opacity;
      if (name === 'clipPath') return style.clipPath;
      if (name === 'overflowX') return style.overflowX;
      if (name === 'width') return style.width;
      if (name === 'outlineStyle') return style.outlineStyle;
      if (name === 'outlineWidth') return style.outlineWidth;
      if (name === 'display') return style.display;
      return style.visibility;
    },
    { query: selector, name: property },
  );
}

async function activeId(page: Page): Promise<string> {
  return page.evaluate(() => document.activeElement?.id ?? '');
}

async function activeClass(page: Page): Promise<string> {
  return page.evaluate(() => document.activeElement?.className ?? '');
}

async function withHtmlVariant<T>(
  fixture: Fixture,
  relativeName: string,
  transform: (html: string) => string,
  run: (outDir: string) => Promise<T>,
): Promise<T> {
  const variantDir = mkdtempSync(join(tmpdir(), 'dsh-c-ui-variant-'));
  try {
    cpSync(fixture.outDir, variantDir, { recursive: true });
    const target = join(variantDir, relativeName);
    const original = readFileSync(target, 'utf8');
    const mutated = transform(original);
    ok(mutated !== original, `HTML variant must change ${relativeName}`);
    writeFileSync(target, mutated);
    return await run(variantDir);
  } finally {
    rmSync(variantDir, { recursive: true, force: true });
  }
}

async function expectBrowserFailure(run: () => Promise<void>, pattern: RegExp, message: string): Promise<string> {
  let caught: unknown = null;
  try {
    await run();
  } catch (error: unknown) {
    caught = error;
  }
  ok(caught instanceof Error, `${message}: expected failure`);
  ok(pattern.test(caught.message), `${message}: ${caught.message.slice(0, 200)}`);
  return caught.message.split('\n')[0];
}

const VISUAL_WIDTH = 1024;
const VISUAL_HEIGHT = 600;
const VISUAL_BEFORE = pngBase64(VISUAL_WIDTH, VISUAL_HEIGHT, (x, y) => [x % 256, y % 256, 40]);
const VISUAL_AFTER = pngBase64(VISUAL_WIDTH, VISUAL_HEIGHT, (x, y) => [255 - (x % 256), y % 256, 200]);

function makeVisualFixture(): Fixture {
  return makeFixture(
    { 'src/client/view.ts': 'export const view = 1;\n' },
    {
      'src/client/view.ts': 'export const view = 2;\n',
      'assets/acceptance/before.png': Buffer.from(VISUAL_BEFORE, 'base64'),
      'assets/acceptance/after.png': Buffer.from(VISUAL_AFTER, 'base64'),
    },
    (head) =>
      [
        `![变更前](https://raw.githubusercontent.com/${REPO}/${head}/assets/acceptance/before.png)`,
        `![变更后](https://raw.githubusercontent.com/${REPO}/${head}/assets/acceptance/after.png)`,
        '',
        '## 行为对照',
        '- [真实观察] 界面 | 前 | 后 | A1 与 src/client/view.ts',
      ].join('\n'),
  );
}

const BASIC_BASE: FileTree = {
  'src/cloud-policy.ts': "export const cloudPolicy = { mode: 'auto' };\n",
  'e2e/cloud-policy.test.ts': 'export const covered = false;\n',
};

const BASIC_HEAD: FileTree = {
  'src/cloud-policy.ts': "export const cloudPolicy = { mode: 'direct' };\nexport const cloudFallback = false;\n",
  'e2e/cloud-policy.test.ts': 'export const covered = true;\n',
};

const BASIC_BODY = [
  '## 行为对照',
  '- [真实观察] 关闭云端抓取后请求公开页面 | 直连读取成功，云端抓取状态不明确 | 直连读取成功且没有云端请求 | A1 与 src/cloud-policy.ts；pnpm e2e',
  '- [离线测试] 开启云端抓取后请求公开页面 | 只走直连 | 先走云端并保留直连后备 | A2 与 e2e/cloud-policy.test.ts',
].join('\n');

const VOLUME_PATCH = [
  '@@ -1 +1,4000 @@',
  '-export const routing = 0;',
  ...Array.from({ length: 4000 }, (_, index) => `+第${index}行-${'甲'.repeat(180)}-尾${index}`),
].join('\n');

const VOLUME_BASE: FileTree = {
  'src/settings.ts': 'export const settings = 1;\n',
  'src/routing.ts': 'export const routing = 0;\n',
  'e2e/settings-huge.test.ts': 'export const covered = false;\n',
};

const VOLUME_HEAD: FileTree = {
  'src/settings.ts': 'export const settings = 2;\n',
  'src/routing.ts': `${VOLUME_PATCH}\n`,
  'e2e/settings-huge.test.ts': "import '../../src/settings.ts';\nexport const covered = true;\n",
};

const VOLUME_BODY = ['## 行为对照', '- [真实观察] 设置 | 前 | 后 | A1 与 src/settings.ts'].join('\n');

const HOSTILE_NAME = `src/<img src=x onerror=alert(1)>"&'-${'z'.repeat(120)}.ts`;
const HOSTILE_BASE: FileTree = { 'src/safe.ts': 'export const safe = true;\n' };
const HOSTILE_HEAD: FileTree = {
  'src/safe.ts': 'export const safe = true;\nexport const changed = true;\n',
  [HOSTILE_NAME]: 'export const hostile = true;\n',
};
const HOSTILE_BODY = [
  '## 行为对照',
  `- [真实观察] <img src=x onerror=alert(1)> \${{ env.SECRET }} | <script>alert(1)</script> | 安全结果尾部END | A1 与 ${HOSTILE_NAME}`,
  '- [真实观察] 外部链接 | [坏链接](https://evil.example/pwn) | 后 | A2 与 https://evil.example/pwn',
].join('\n');

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

try {
  await runChecks(
    [
      [
        'browser-native-layout',
        async () => {
          const fixture = makeFixture(BASIC_BASE, BASIC_HEAD, BASIC_BODY);
          const visual = makeVisualFixture();
          try {
            await withPage(browser, { javaScriptEnabled: false }, async (page, requests) => {
              await page.goto(fileUrl(fixture, 'behavior-diff.html'));
              assertLocalRequests(requests);
              equal(await page.locator('main.report.page-main').count(), 1, 'behavior report shell');
              equal(await page.locator('details.meta-details').count(), 1, 'behavior revision details');
              equal(await page.locator('details.behavior-case').count(), 2, 'behavior case details');
              equal(await page.locator('script').count(), 0, 'behavior page has no scripts');
              const behaviorOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
              ok(behaviorOverflow <= 1, `behavior horizontal overflow ${behaviorOverflow}`);

              await page.goto(fileUrl(fixture, 'code-tour.html'));
              assertLocalRequests(requests);
              equal(await page.locator('main.tour.page-main').count(), 1, 'tour shell');
              equal(await page.locator('header.card.hero').count(), 1, 'tour hero');
              ok((await page.locator('figure.diagram').count()) >= 1, 'tour diagram');
              equal(await page.locator('script').count(), 0, 'tour page has no scripts');
              const tourOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
              ok(tourOverflow <= 1, `tour horizontal overflow ${tourOverflow}`);

              await page.goto(fileUrl(visual, 'visual-diff.html'));
              assertLocalRequests(requests);
              equal(await page.locator('main.vd-shell.page-main').count(), 1, 'visual shell');
              ok((await page.locator('[role="toolbar"]').count()) >= 1, 'visual toolbar');
              equal(await page.locator('details.vd-drawer').count(), 1, 'visual evidence drawer');
              const visualOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
              ok(visualOverflow <= 1, `visual horizontal overflow ${visualOverflow}`);
            });
          } finally {
            removeFixture(fixture);
            removeFixture(visual);
          }
        },
      ],
      [
        'browser-no-js-readable-fallback',
        async () => {
          const fixture = makeFixture(BASIC_BASE, BASIC_HEAD, BASIC_BODY);
          const visual = makeVisualFixture();
          try {
            await withPage(browser, { javaScriptEnabled: false }, async (page, requests) => {
              await page.goto(fileUrl(fixture, 'behavior-diff.html'));
              assertLocalRequests(requests);
              equal(await page.locator('h1').first().textContent(), '行为对照', 'behavior heading');
              equal(await detailsOpen(page, 'details.behavior-case', 0), true, 'first case open');
              equal(await detailsOpen(page, 'details.behavior-case', 1), false, 'second case closed');
              await page.locator('details.behavior-case summary').nth(1).click();
              equal(await detailsOpen(page, 'details.behavior-case', 1), true, 'second case opens without JS');
              ok(await page.locator('details.behavior-case').nth(1).locator('.behavior-side-after').isVisible(), 'after side visible');
              ok(
                (await page.locator('details.behavior-case').nth(1).innerText()).includes('先走云端并保留直连后备'),
                'after text readable',
              );

              await page.goto(fileUrl(fixture, 'code-tour.html'));
              assertLocalRequests(requests);
              await page.locator('details.stop summary').first().click();
              equal(await detailsOpen(page, 'details.stop', 0), true, 'tour stop opens without JS');
              equal(await page.locator('input[type="checkbox"][data-tour-check]').count(), 2, 'tour checkboxes');
              await page.locator('input[type="checkbox"][data-tour-check]').first().click();
              equal(await page.locator('input[type="checkbox"][data-tour-check]').first().isChecked(), true, 'checkbox toggles without JS');
              const stationHref = await page.locator('figure.diagram a.node').first().getAttribute('href');
              ok(stationHref !== null && stationHref.startsWith('#tour-station-'), 'station link');
              await page.locator('figure.diagram a.node').first().click();
              equal(new URL(page.url()).hash, stationHref, 'station link updates hash');
              ok(await page.locator(stationHref).isVisible(), 'station target visible');

              await page.goto(fileUrl(visual, 'visual-diff.html'));
              assertLocalRequests(requests);
              equal(await page.locator('#vd-mode-curtain').isChecked(), true, 'curtain default');
              equal(await page.locator('#vd-range').isDisabled(), true, 'range stays disabled without JS');
              await page.locator('label[for="vd-mode-split"]').click();
              equal(await page.locator('#vd-mode-split').isChecked(), true, 'split radio checked without JS');
              equal(await computed(page, '.vd-pane-base', 'order'), '-1', 'split reorders panes without JS');
              ok(!(await computed(page, '.vd-pane-base', 'clipPath')).startsWith('inset('), 'split removes curtain clip');
              await page.locator('label[for="vd-mode-onion"]').click();
              equal(await page.locator('#vd-mode-onion').isChecked(), true, 'onion radio checked without JS');
              ok(Number(await computed(page, '.vd-pane-head', 'opacity')) < 1, 'onion lowers top pane opacity');
              await page.locator('label[for="vd-size-original"]').click();
              equal(await page.locator('#vd-size-original').isChecked(), true, 'original size checked without JS');
              equal(await computed(page, '.vd-canvas', 'overflowX'), 'auto', 'original size enables horizontal scroll');
              equal(await computed(page, '.vd-pane img', 'width'), `${VISUAL_WIDTH}px`, 'original size keeps native width');
            });
          } finally {
            removeFixture(fixture);
            removeFixture(visual);
          }
        },
      ],
      [
        'browser-keyboard-and-tabs',
        async () => {
          const fixture = makeFixture(BASIC_BASE, BASIC_HEAD, BASIC_BODY);
          const visual = makeVisualFixture();
          try {
            await withPage(browser, { javaScriptEnabled: true }, async (page) => {
              await page.goto(fileUrl(fixture, 'behavior-diff.html'));
              await page.keyboard.press('Tab');
              equal(await activeClass(page), 'skip-link', 'first tab reaches skip link');
              await page.keyboard.press('Enter');
              equal(new URL(page.url()).hash, '#main-content', 'skip link jumps to main content');
              const visited: string[] = [];
              for (let index = 0; index < 8; index += 1) {
                await page.keyboard.press('Tab');
                visited.push(await page.evaluate(() => document.activeElement?.tagName ?? ''));
              }
              ok(visited.includes('SUMMARY'), `tab reaches summary: ${visited.join(',')}`);
              ok(visited.includes('A'), `tab reaches links: ${visited.join(',')}`);
              await page.locator('details.behavior-case summary').nth(1).focus();
              await page.keyboard.press('Enter');
              equal(await detailsOpen(page, 'details.behavior-case', 1), true, 'Enter opens details');
              await page.keyboard.press('Space');
              equal(await detailsOpen(page, 'details.behavior-case', 1), false, 'Space closes details');
              await page.keyboard.press('Enter');
              equal(await detailsOpen(page, 'details.behavior-case', 1), true, 'Enter reopens details');

              await page.goto(fileUrl(visual, 'visual-diff.html'));
              equal(await page.locator('#vd-range').isDisabled(), false, 'range enabled with JS');
              await page.locator('#vd-range').focus();
              await page.keyboard.press('ArrowRight');
              equal(await page.locator('#vd-range').inputValue(), '51', 'arrow key moves range');
              equal(await page.locator('#vd-split-value').textContent(), '51%', 'range updates split label');
              let focused = '';
              for (let index = 0; index < 12; index += 1) {
                await page.keyboard.press('Tab');
                focused = await activeId(page);
                if (focused === 'vd-mode-curtain') break;
              }
              equal(focused, 'vd-mode-curtain', 'tab reaches mode radio');
              await page.keyboard.press('ArrowRight');
              equal(await page.locator('#vd-mode-split').isChecked(), true, 'arrow key selects split mode');
              ok((await computed(page, 'label[for="vd-mode-split"]', 'outlineStyle')) !== 'none', 'focused mode label shows outline');
              await page.locator('#vd-size-original').focus();
              await page.keyboard.press('Space');
              equal(await page.locator('#vd-size-original').isChecked(), true, 'Space selects original size');
              equal(await computed(page, '.vd-canvas', 'overflowX'), 'auto', 'original size enables scroll');

              await page.goto(fileUrl(fixture, 'code-tour.html'));
              await page.locator('details.stop summary').first().focus();
              await page.keyboard.press('Enter');
              equal(await detailsOpen(page, 'details.stop', 0), true, 'Enter opens tour stop');
              let onCheckbox = false;
              for (let index = 0; index < 8; index += 1) {
                await page.keyboard.press('Tab');
                onCheckbox = await page.evaluate(() => document.activeElement?.hasAttribute('data-tour-check') === true);
                if (onCheckbox) break;
              }
              ok(onCheckbox, 'tab reaches tour checkbox');
              await page.keyboard.press('Space');
              equal(await page.locator('input[type="checkbox"][data-tour-check]').first().isChecked(), true, 'Space checks tour item');
              const styleText = await page.evaluate(() => document.querySelector('style')?.textContent ?? '');
              ok(styleText.includes('counter-increment:tour-done'), 'tour progress counter rule');
              ok(styleText.includes('counter(tour-done)'), 'tour progress counter display');
              await page.keyboard.press('Space');
              equal(await page.locator('input[type="checkbox"][data-tour-check]').first().isChecked(), false, 'Space unchecks tour item');
            });
          } finally {
            removeFixture(fixture);
            removeFixture(visual);
          }
        },
      ],
      [
        'browser-csp-network-escaping',
        async () => {
          const fixture = makeFixture(BASIC_BASE, BASIC_HEAD, BASIC_BODY);
          const visual = makeVisualFixture();
          const hostile = makeFixture(HOSTILE_BASE, HOSTILE_HEAD, HOSTILE_BODY);
          try {
            await withPage(browser, { javaScriptEnabled: true }, async (page, requests) => {
              const dialogs: string[] = [];
              const pageErrors: string[] = [];
              page.on('dialog', (dialog) => {
                dialogs.push(dialog.message());
                void dialog.dismiss();
              });
              page.on('pageerror', (error) => pageErrors.push(error.message));

              await page.goto(fileUrl(fixture, 'behavior-diff.html'));
              assertLocalRequests(requests);
              const behaviorCsp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
              ok(behaviorCsp !== null && behaviorCsp.includes("connect-src 'none'"), 'behavior CSP blocks connections');
              ok(behaviorCsp !== null && behaviorCsp.includes("script-src 'none'"), 'behavior CSP blocks scripts');
              equal(
                await page.evaluate(() =>
                  window.fetch('https://example.invalid/leak').then(
                    () => 'allowed',
                    () => 'blocked',
                  ),
                ),
                'blocked',
                'behavior fetch blocked',
              );
              equal(
                await page.locator('script, script[src], link[rel="stylesheet"], iframe, object, embed').count(),
                0,
                'behavior no active embeds',
              );
              const behaviorHandlers = await page.evaluate(() => {
                let count = 0;
                for (const element of document.querySelectorAll('*')) {
                  for (const name of element.getAttributeNames()) if (name.toLowerCase().startsWith('on')) count += 1;
                }
                return count;
              });
              equal(behaviorHandlers, 0, 'behavior inline handlers');
              assertLocalRequests(requests);

              await page.goto(fileUrl(visual, 'visual-diff.html'));
              const visualCsp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
              ok(visualCsp !== null && visualCsp.includes("connect-src 'none'"), 'visual CSP blocks connections');
              ok(visualCsp !== null && visualCsp.includes("script-src 'unsafe-inline'"), 'visual CSP allows its inline script');
              equal(await page.locator('#vd-range').isDisabled(), false, 'visual inline script ran');
              equal(
                await page.evaluate(() =>
                  window.fetch('https://example.invalid/leak').then(
                    () => 'allowed',
                    () => 'blocked',
                  ),
                ),
                'blocked',
                'visual fetch blocked',
              );
              const visualHandlers = await page.evaluate(() => {
                let count = 0;
                for (const element of document.querySelectorAll('*')) {
                  for (const name of element.getAttributeNames()) if (name.toLowerCase().startsWith('on')) count += 1;
                }
                return count;
              });
              equal(visualHandlers, 0, 'visual inline handlers');
              assertLocalRequests(requests);

              await page.goto(fileUrl(hostile, 'behavior-diff.html'));
              assertLocalRequests(requests);
              equal(await page.locator('script').count(), 0, 'hostile behavior has no script elements');
              equal(
                await page.evaluate(() => document.querySelectorAll('img[src="x"], svg').length),
                0,
                'hostile behavior injects no elements',
              );
              const hostileText = await page.evaluate(() => document.body.innerText);
              ok(hostileText.includes('<img src=x onerror=alert(1)>'), 'hostile text shown literally');
              ok(hostileText.includes('${{ env.SECRET }}'), 'workflow marker shown literally');
              ok(hostileText.includes('<script>alert(1)</script>'), 'script text shown literally');
              const hostileHrefs = await page.evaluate(() =>
                Array.from(document.querySelectorAll('a[href]'), (element) => element.getAttribute('href') ?? ''),
              );
              for (const href of hostileHrefs) {
                ok(
                  href.startsWith('#') || href.startsWith('./') || href.startsWith(`https://github.com/${REPO}/`),
                  `hostile behavior href ${href}`,
                );
                ok(!href.includes('evil.example'), 'external link must not become href');
              }

              await page.goto(fileUrl(hostile, 'code-tour.html'));
              assertLocalRequests(requests);
              equal(await page.locator('script').count(), 0, 'hostile tour has no script elements');
              equal(
                await page.evaluate(() => document.querySelectorAll('img[src="x"], svg').length),
                0,
                'hostile tour injects no elements',
              );
              const tourText = await page.evaluate(() => document.body.innerText);
              ok(tourText.includes(HOSTILE_NAME), 'hostile filename shown literally');
              const tourHrefs = await page.evaluate(() =>
                Array.from(document.querySelectorAll('a[href]'), (element) => element.getAttribute('href') ?? ''),
              );
              for (const href of tourHrefs) {
                ok(
                  href.startsWith('#') || href.startsWith('./') || href.startsWith(`https://github.com/${REPO}/`),
                  `hostile tour href ${href}`,
                );
              }
              equal(dialogs.length, 0, `no dialogs: ${dialogs.join(',')}`);
              equal(pageErrors.length, 0, `no page errors: ${pageErrors.join(',')}`);
              equal(await page.evaluate(() => window.__pwned === undefined), true, 'no hostile script execution');
            });
          } finally {
            removeFixture(fixture);
            removeFixture(visual);
            removeFixture(hostile);
          }
        },
      ],
      [
        'browser-png-integrity',
        async () => {
          const visual = makeVisualFixture();
          try {
            await withPage(browser, { javaScriptEnabled: true }, async (page, requests) => {
              await page.goto(fileUrl(visual, 'visual-diff.html'));
              assertLocalRequests(requests);
              const images = await page.evaluate(() =>
                Array.from(document.querySelectorAll('img'), (image) => ({
                  src: image.getAttribute('src') ?? '',
                  complete: image.complete,
                  naturalWidth: image.naturalWidth,
                  naturalHeight: image.naturalHeight,
                  width: image.getBoundingClientRect().width,
                  height: image.getBoundingClientRect().height,
                })),
              );
              equal(images.length, 2, 'visual page has two images');
              for (const image of images) {
                ok(image.src.startsWith('data:image/png;base64,'), 'embedded PNG data URL');
                equal(image.complete, true, 'image fully loaded');
                equal(image.naturalWidth, VISUAL_WIDTH, 'decoded image width');
                equal(image.naturalHeight, VISUAL_HEIGHT, 'decoded image height');
                ok(image.width > 0 && image.height > 0, 'image rendered with nonzero size');
              }
              const text = await page.evaluate(() => document.body.innerText);
              ok(!text.includes('PNG 字节'), 'visual page does not compare PNG bytes');
            });
          } finally {
            removeFixture(visual);
          }
        },
      ],
      [
        'browser-cross-volume-links',
        async () => {
          const fixture = makeFixture(VOLUME_BASE, VOLUME_HEAD, VOLUME_BODY);
          try {
            const volumes =
              readFileSync(join(fixture.outDir, 'review-summary.md'), 'utf8')
                .match(/\]\((code-tour(?:-\d+)?\.html)\)/gu)
                ?.map((entry) => entry.slice(2, -1)) ?? [];
            ok(volumes.length >= 2, `expected multiple tour volumes, got ${volumes.length}`);
            for (const name of volumes) ok(existsSync(join(fixture.outDir, name)), `summary volume exists ${name}`);
            await withPage(browser, { javaScriptEnabled: false }, async (page, requests) => {
              await page.goto(fileUrl(fixture, 'code-tour.html'));
              assertLocalRequests(requests);
              const firstVolume = await page.locator('meta[name="dsh-volume"]').getAttribute('content');
              equal(firstVolume, `1/${volumes.length}`, 'first volume marker');
              const relativeLinks = await page.evaluate(() =>
                Array.from(document.querySelectorAll('a[href]'), (element) => element.getAttribute('href') ?? ''),
              );
              for (const href of relativeLinks) {
                if (!href.startsWith('./')) continue;
                const target = href.slice(2).split('#')[0];
                ok(existsSync(join(fixture.outDir, target)), `relative link target exists ${href}`);
              }
              const cross = page.locator('a[href^="./code-tour-"][href*="#tour-stop-"]').first();
              ok((await cross.count()) > 0, 'cross volume anchor link present');
              const crossHref = await cross.getAttribute('href');
              ok(crossHref !== null, 'cross volume href');
              const targetFile = crossHref.slice(2, crossHref.indexOf('#'));
              const targetHash = crossHref.slice(crossHref.indexOf('#') + 1);
              await cross.click();
              await page.waitForURL((url) => url.pathname.endsWith(targetFile) && url.hash === `#${targetHash}`);
              const targetVisible = await page.evaluate((id) => {
                const element = document.getElementById(id);
                return element !== null && element.getBoundingClientRect().height > 0;
              }, targetHash);
              ok(targetVisible, 'cross volume anchor target visible');
              const targetVolume = await page.locator('meta[name="dsh-volume"]').getAttribute('content');
              ok(targetVolume !== null && !targetVolume.startsWith('1/'), `target volume metadata ${targetVolume}`);
              await page.goto(fileUrl(fixture, 'code-tour.html'));
              await page.locator('nav[aria-label="分卷"] a', { hasText: '下一卷' }).click();
              await page.waitForURL((url) => url.pathname.endsWith('code-tour-2.html'));
              equal(await page.locator('meta[name="dsh-volume"]').getAttribute('content'), `2/${volumes.length}`, 'next volume marker');
              await page.locator('nav[aria-label="分卷"] a', { hasText: '上一卷' }).click();
              await page.waitForURL((url) => url.pathname.endsWith('code-tour.html'));
              equal(await page.locator('meta[name="dsh-volume"]').getAttribute('content'), `1/${volumes.length}`, 'previous volume marker');
            });
          } finally {
            removeFixture(fixture);
          }
        },
      ],
      [
        'counterexample-browser-label-association',
        async () => {
          const visual = makeVisualFixture();
          try {
            return await withHtmlVariant(
              visual,
              'visual-diff.html',
              (html) => html.replace('<label class="vd-seg-btn" for="vd-mode-split">', '<label class="vd-seg-btn">'),
              async (outDir) =>
                expectBrowserFailure(
                  async () => {
                    await withPage(browser, { javaScriptEnabled: false }, async (page) => {
                      await page.goto(pathToFileURL(join(outDir, 'visual-diff.html')).href);
                      await page.locator('label', { hasText: '并排' }).click();
                      if (!(await page.locator('#vd-mode-split').isChecked())) throw new Error('split radio not checked');
                    });
                  },
                  /split radio not checked/u,
                  'broken label association',
                ),
            );
          } finally {
            removeFixture(visual);
          }
        },
      ],
      [
        'counterexample-browser-volume-target',
        async () => {
          const fixture = makeFixture(VOLUME_BASE, VOLUME_HEAD, VOLUME_BODY);
          try {
            return await withHtmlVariant(
              fixture,
              'code-tour.html',
              (html) => html.replace('./code-tour-2.html">下一卷', './code-tour-missing.html">下一卷'),
              async (outDir) =>
                expectBrowserFailure(
                  async () => {
                    await withPage(browser, { javaScriptEnabled: false }, async (page) => {
                      await page.goto(pathToFileURL(join(outDir, 'code-tour.html')).href);
                      const hrefs = await page.evaluate(() =>
                        Array.from(document.querySelectorAll('a[href]'), (element) => element.getAttribute('href') ?? ''),
                      );
                      for (const href of hrefs) {
                        if (href.startsWith('./') && !existsSync(join(outDir, href.slice(2).split('#')[0]))) {
                          throw new Error(`missing volume target ${href}`);
                        }
                      }
                    });
                  },
                  /missing volume target/u,
                  'broken next volume link',
                ),
            );
          } finally {
            removeFixture(fixture);
          }
        },
      ],
    ],
    { note: 'paren' },
  );
} finally {
  await browser.close();
}
