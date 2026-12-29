import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

interface BrowserScript {
  source?: string;
  functions: Array<{ functionName: string; ranges: Array<{ startOffset: number; endOffset: number; count: number }> }>;
}

interface BrowserPage {
  coverage: {
    startJSCoverage(options: { resetOnNavigation: boolean; reportAnonymousScripts: boolean }): Promise<void>;
    stopJSCoverage(): Promise<BrowserScript[]>;
  };
  close(options?: object): Promise<void>;
}

interface BrowserContext {
  newPage(): Promise<BrowserPage>;
  close(options?: object): Promise<void>;
}

interface Browser {
  newContext(options?: object): Promise<BrowserContext>;
}

const covDir = process.env.DSH_E2E_CLIENT_COV_DIR;
const root = resolve(process.env.DSH_E2E_REPO_ROOT ?? process.cwd());

if (covDir) {
  mkdirSync(covDir, { recursive: true });
  const clientUrl = pathToFileURL(join(root, 'dist', 'client.js')).href;
  const bundle = readFileSync(join(root, 'dist', 'client.js'), 'utf8')
    .split('//# sourceMappingURL=')[0]
    .trimEnd();
  if (!bundle) throw new Error('Empty client bundle');
  const save = async (page: BrowserPage) => {
    const result = [];
    for (const script of await page.coverage.stopJSCoverage()) {
      const offset = script.source?.indexOf(bundle) ?? -1;
      if (offset < 0) continue;
      if (script.source?.lastIndexOf(bundle) !== offset) throw new Error('Ambiguous client bundle');
      const functions = script.functions.flatMap((fn) => {
        const first = fn.ranges[0];
        if (!first || first.startOffset < offset || first.endOffset > offset + bundle.length) return [];
        return [
          {
            functionName: fn.functionName,
            ranges: fn.ranges.map((r) => ({
              startOffset: r.startOffset - offset,
              endOffset: r.endOffset - offset,
              count: r.count,
            })),
          },
        ];
      });
      if (functions.length) result.push({ url: clientUrl, functions });
    }
    if (result.length)
      writeFileSync(join(covDir, 'browser-' + process.pid + '-' + crypto.randomUUID() + '.json'), JSON.stringify({ result }));
  };
  const wrapContext = (context: BrowserContext) => {
    const open = context.newPage.bind(context);
    const close = context.close.bind(context);
    const pages = new Set<BrowserPage>();
    context.newPage = async () => {
      const page = await open();
      await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: true });
      pages.add(page);
      const closePage = page.close.bind(page);
      page.close = async (options) => {
        try {
          if (pages.delete(page)) await save(page);
        } finally {
          await closePage(options);
        }
      };
      return page;
    };
    context.close = async (options) => {
      try {
        for (const page of pages) {
          pages.delete(page);
          await save(page);
        }
      } finally {
        await close(options);
      }
    };
    return context;
  };
  const wrapBrowser = (browser: Browser) => {
    const create = browser.newContext.bind(browser);
    browser.newContext = async (options) => wrapContext(await create(options));
    return browser;
  };

  const webPackage = realpathSync(resolve(root, 'node_modules', '@e2e-dev', 'web'));
  const requireFromWeb = createRequire(join(webPackage, 'package.json'));
  const playwrightPath = requireFromWeb.resolve('playwright-core');
  const playwright = (await import(pathToFileURL(join(dirname(playwrightPath), 'index.mjs')).href)) as {
    chromium: {
      launch(options?: Record<string, unknown>): Promise<Browser>;
    };
  };
  const originalLaunch = playwright.chromium.launch;
  playwright.chromium.launch = async function (this: unknown, options?: Record<string, unknown>) {
    return wrapBrowser(await originalLaunch.call(this, options));
  };
}
