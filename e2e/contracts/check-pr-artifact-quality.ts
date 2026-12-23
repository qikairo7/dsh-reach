import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInvariantRegistry, equal, ok, runChecks, same } from '../../scripts/gates-lib.ts';
import { runPreview } from '../../scripts/pr-artifacts/preview.ts';

const repositoryRoot = resolve(import.meta.dirname, '..', '..');
const tsxLoader = import.meta.resolve('tsx');
const previewScript = join(repositoryRoot, 'scripts', 'pr-artifacts', 'preview.ts');

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr ?? ''}`);
  return result.stdout ?? '';
}

function createRepository(prefix: string) {
  const rootDirectory = mkdtempSync(join(tmpdir(), prefix));
  const repoDirectory = join(rootDirectory, 'repo');
  mkdirSync(repoDirectory, { recursive: true });
  git(repoDirectory, ['init', '-q']);
  git(repoDirectory, ['config', 'user.email', 'preview@example.com']);
  git(repoDirectory, ['config', 'user.name', 'Preview Fixture']);
  git(repoDirectory, ['config', 'core.autocrlf', 'false']);
  git(repoDirectory, ['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(repoDirectory, 'seed.txt'), 'seed\n');
  git(repoDirectory, ['add', '-A']);
  git(repoDirectory, ['commit', '-q', '-m', 'base']);
  const baseSha = git(repoDirectory, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(repoDirectory, 'change.txt'), 'change\n');
  git(repoDirectory, ['add', '-A']);
  git(repoDirectory, ['commit', '-q', '-m', 'head']);
  const headSha = git(repoDirectory, ['rev-parse', 'HEAD']).trim();
  return { rootDirectory, repoDirectory, baseSha, headSha };
}

function writeJsonLines(filePath: string, rows: readonly unknown[]): void {
  writeFileSync(filePath, `${rows.map((item) => JSON.stringify(item)).join('\n')}\n`);
}

function runPreviewCli(cwd: string, args: readonly string[]) {
  const result = spawnSync(process.execPath, ['--import', tsxLoader, previewScript, ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (result.error !== undefined) throw result.error;
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function zeroSearchScore() {
  return {
    top1Official: false,
    top3Useful: false,
    results: 0,
    relevant: 0,
    duplicates: 0,
    noise: 0,
    offSite: 0,
    dated: 0,
    outOfDate: 0,
    unknownDate: 0,
    characters: 0,
    evidenceIndex: null,
  };
}

interface HtmlTableRow {
  readonly route: string;
  readonly task: string;
  readonly cells: readonly string[];
}

function decodeEntities(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39);/gu, (entity) => {
    if (entity === '&amp;') return '&';
    if (entity === '&lt;') return '<';
    if (entity === '&gt;') return '>';
    if (entity === '&quot;') return '"';
    return "'";
  });
}

function qualityTableRows(html: string, tableName: string): HtmlTableRow[] {
  const tableMatch = new RegExp(`<table[^>]*data-table="${tableName}"[\\s\\S]*?</table>`, 'u').exec(html);
  if (tableMatch === null) throw new Error(`missing quality table ${tableName}`);
  return [...tableMatch[0].matchAll(/<tr[^>]*data-route="([^"]+)"[^>]*data-task="([^"]+)"[^>]*>([\s\S]*?)<\/tr>/gu)].map((match) => ({
    route: match[1] ?? '',
    task: match[2] ?? '',
    cells: [...(match[3] ?? '').matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gu)].map((cell) => decodeEntities(cell[1] ?? '').trim()),
  }));
}

function qualityRowCells(html: string, tableName: string, route: string, task: string): readonly string[] {
  const found = qualityTableRows(html, tableName).find((item) => item.route === route && item.task === task);
  if (found === undefined) throw new Error(`missing quality row ${tableName} ${route} ${task}`);
  return found.cells;
}

function assertQualityPageSafe(html: string, sentinels: readonly string[]): void {
  ok(!/<script\b/iu.test(html), 'quality page must not contain script tags');
  ok(!/<(?:iframe|object|embed|svg)\b|\son[a-z]+\s*=/iu.test(html), 'quality page must not contain active embeds or handlers');
  ok(
    !/(?:javascript|data)\s*:|(?:^|[;{])\s*behavior\s*:|expression\s*\(/imu.test(html),
    'quality page must not contain executable schemes',
  );
  ok(!/<link\b/iu.test(html), 'quality page must not load external links');
  ok(!/<img\b/iu.test(html), 'quality page must not load images');
  ok(!/https?:\/\//iu.test(html), 'quality page must not contain remote URLs');
  ok(!/@import\b/iu.test(html), 'quality page must not import styles');
  ok(!/url\s*\(/iu.test(html), 'quality page must not reference url()');
  for (const sentinel of sentinels) ok(!html.includes(sentinel), `quality page leaked ${sentinel}`);
}

function sampleQualityRows() {
  return [
    {
      route: 'fast',
      id: 'tech-ts-satisfies',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: {
        ms: 100,
        requests: 1,
        services: ['SERVICE_SENTINEL_8c4d'],
        usage: [{ credits: 1, paid: false, secret: 'USAGE_SECRET_SENTINEL' }],
      },
      search: {
        ...zeroSearchScore(),
        top1Official: true,
        top3Useful: true,
        results: 5,
        relevant: 2,
        duplicates: 1,
        noise: 1,
        offSite: 1,
        dated: 4,
        outOfDate: 1,
        unknownDate: 1,
        characters: 100,
      },
      url: 'https://secret.invalid/search',
      body: 'BODY_SENTINEL_9f3c',
    },
    {
      route: 'fast',
      id: 'date-log4shell',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 200, requests: 2, credits: 2, paid: true },
      search: {
        ...zeroSearchScore(),
        top1Official: true,
        top3Useful: true,
        results: 5,
        relevant: 1,
        duplicates: 0,
        noise: 0,
        offSite: 1,
        dated: 4,
        outOfDate: 1,
        unknownDate: 1,
        characters: 100,
      },
    },
    {
      route: 'fast',
      id: 'zero-request-search',
      category: 'technical',
      task: 'search',
      state: 'failed',
      observation: { ms: 1, requests: 0, failure: 'FAILURE_SENTINEL_3a7c', status: 429 },
      search: zeroSearchScore(),
    },
    {
      route: 'fast',
      id: 'zero-request-observed-search',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 999, requests: 0, credits: 50, paid: true },
      search: {
        ...zeroSearchScore(),
        top1Official: true,
        top3Useful: true,
        results: 99,
        relevant: 99,
        duplicates: 99,
        noise: 99,
        offSite: 99,
        dated: 99,
        outOfDate: 99,
        unknownDate: 99,
        characters: 999,
      },
    },
    { route: 'fast', id: 'unsupported-search-sample', category: 'technical', task: 'search', state: 'unsupported' },
    {
      route: 'fast',
      id: 'failed-search-one',
      category: 'technical',
      task: 'search',
      state: 'failed',
      observation: { ms: 400, requests: 1, failure: 'unknown', status: 500 },
      search: zeroSearchScore(),
    },
    {
      route: 'fast',
      id: 'failed-search-two',
      category: 'technical',
      task: 'search',
      state: 'failed',
      observation: { ms: 1000, requests: 1, failure: 'unknown' },
      search: zeroSearchScore(),
    },
    {
      route: 'fast',
      id: 'dynamic-element-plus-table-zh',
      category: 'dynamic-zh',
      task: 'fetch',
      state: 'observed',
      expectedFeatures: ['table', 'code', 'heading'],
      observation: { ms: 400, requests: 1, services: ['OBS_SERVICE_SENTINEL'] },
      fetch: {
        usable: true,
        matchedTerms: 3,
        termCount: 4,
        features: ['table', 'FEATURE_SENTINEL'],
        truncated: true,
        characters: 1500,
        shell: false,
        blocked: false,
      },
      sameSource: true,
      url: 'https://secret.invalid/fetch',
      body: 'FETCH_BODY_SENTINEL',
    },
    {
      route: 'fast',
      id: 'shell-fetch',
      category: 'official-docs',
      task: 'fetch',
      state: 'observed',
      expectedFeatures: ['heading', 'EXPECTED_SENTINEL'],
      observation: { ms: 450, requests: 1 },
      fetch: {
        usable: false,
        matchedTerms: 1,
        termCount: 3,
        features: ['heading'],
        truncated: false,
        characters: 500,
        shell: true,
        blocked: true,
      },
      sameSource: false,
    },
    {
      route: 'fast',
      id: 'failed-fetch',
      category: 'official-docs',
      task: 'fetch',
      state: 'failed',
      observation: { ms: 500, requests: 1 },
      fetch: { usable: false, matchedTerms: 0, termCount: 2, features: [], truncated: false, characters: 0, shell: false, blocked: false },
    },
    {
      route: 'fast',
      id: 'tech-mdn-allsettled',
      category: 'technical',
      task: 'citation',
      state: 'observed',
      expectedFeatures: ['heading'],
      observation: { ms: 700, requests: 2, credits: 1 },
      fetch: {
        usable: true,
        matchedTerms: 2,
        termCount: 2,
        features: ['heading'],
        truncated: false,
        characters: 800,
        shell: false,
        blocked: false,
      },
      sameSource: true,
    },
    {
      route: 'fast',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      task: 'fetch',
      state: 'failed',
      observation: { ms: 10, requests: 1, credits: 7 },
      fetch: { usable: false, matchedTerms: 0, termCount: 0, features: [], truncated: false, characters: 0, shell: false, blocked: false },
    },
    {
      route: 'http',
      id: 'http-direct-fetch',
      category: 'official-docs',
      task: 'fetch',
      state: 'observed',
      observation: { ms: 300, requests: 1 },
      fetch: { usable: true, matchedTerms: 1, termCount: 1, features: [], truncated: false, characters: 300, shell: false, blocked: false },
      sameSource: true,
    },
  ];
}

const { invariant, asEntries } = createInvariantRegistry();

invariant('quality:preview-omits-quality-when-flag-absent', async () => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createRepository('dsh-reach-preview-');
  try {
    const outputDirectory = join(rootDirectory, 'default-output');
    const result = await runPreview({
      cwd: repoDirectory,
      base: baseSha,
      head: headSha,
      repo: 'local/default',
      out: outputDirectory,
      render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
    });
    same(Object.keys(result).sort(), ['demoPath', 'input', 'tourPath'], 'default preview result has no qualityPath');
    same(readdirSync(outputDirectory).sort(), ['demo.html', 'tour.html'], 'default preview writes only demo and tour');

    const cliOutputDirectory = join(rootDirectory, 'default-cli');
    const cli = runPreviewCli(repoDirectory, [
      '--out',
      cliOutputDirectory,
      '--base',
      baseSha,
      '--head',
      headSha,
      '--repo',
      'local/default-cli',
    ]);
    equal(cli.status, 0, `default CLI exits 0: ${cli.stderr}`);
    const lines = cli.stdout.trimEnd().split(/\r?\n/u);
    equal(lines.length, 1, 'default CLI prints only the summary path');
    ok((lines[0] ?? '').endsWith('review-summary.md'), 'default CLI output is review-summary.md');
    ok(!/quality/u.test(cli.stdout), 'default CLI stdout does not mention quality');
    same(readdirSync(cliOutputDirectory).sort(), ['review-summary.md'], 'default CLI writes only review-summary.md');
    ok(
      !readFileSync(join(cliOutputDirectory, 'review-summary.md'), 'utf8').includes('quality.html'),
      'default summary has no quality link',
    );
  } finally {
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

invariant('quality:preview-renders-summary-without-raw-fields', async () => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createRepository('dsh-reach-quality-summary-');
  try {
    const qualityPath = join(repoDirectory, 'observations.jsonl');
    writeJsonLines(qualityPath, sampleQualityRows());
    const outputDirectory = join(rootDirectory, 'quality-output');
    const result = await runPreview({
      cwd: repoDirectory,
      base: baseSha,
      head: headSha,
      repo: 'local/quality',
      out: outputDirectory,
      quality: 'observations.jsonl',
      render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
    });
    same(Object.keys(result).sort(), ['demoPath', 'input', 'qualityPath', 'tourPath'], 'quality preview returns qualityPath');
    equal(result.qualityPath, join(outputDirectory, 'quality.html'), 'quality page path');
    same(readdirSync(outputDirectory).sort(), ['demo.html', 'quality.html', 'tour.html'], 'quality preview writes three files');
    const html = readFileSync(join(outputDirectory, 'quality.html'), 'utf8');
    for (const text of [
      '本地手动网络观察',
      '观测未绑定提交',
      '不能证明精确提交的 CI 成功',
      '不是 GitHub 云端 PR 工件',
      '已排除非正文样本 1 条',
      baseSha,
      headSha,
    ]) {
      ok(html.includes(text), `quality page missing ${text}`);
    }
    assertQualityPageSafe(html, [
      'tech-ts-satisfies',
      'date-log4shell',
      'zero-request-search',
      'zero-request-observed-search',
      'unsupported-search-sample',
      'failed-search-one',
      'failed-search-two',
      'dynamic-element-plus-table-zh',
      'shell-fetch',
      'failed-fetch',
      'tech-mdn-allsettled',
      'unsupported-httpbin-png',
      'http-direct-fetch',
      'technical',
      'dynamic-zh',
      'official-docs',
      'unsupported',
      'secret.invalid',
      'BODY_SENTINEL_9f3c',
      'FETCH_BODY_SENTINEL',
      'FAILURE_SENTINEL_3a7c',
      'OBS_SERVICE_SENTINEL',
      'SERVICE_SENTINEL_8c4d',
      'USAGE_SECRET_SENTINEL',
      'FEATURE_SENTINEL',
      'EXPECTED_SENTINEL',
      'observations.jsonl',
    ]);
    same(
      qualityRowCells(html, 'overview', 'fast', 'search'),
      ['fast', '搜索', '7', '2', '6', '2/6', '4', '2/4', '2', '1', '2', '1', '1', '0', '0'],
      'fast search overview row',
    );
    same(
      qualityRowCells(html, 'overview', 'fast', 'fetch'),
      ['fast', '正文', '3', '1', '3', '1/3', '3', '1/3', '2', '0', '1', '0', '0', '0', '0'],
      'fast fetch overview row',
    );
    same(
      qualityRowCells(html, 'overview', 'fast', 'citation'),
      ['fast', '连续（引用）', '1', '1', '1', '1/1', '1', '1/1', '1', '0', '0', '0', '0', '0', '0'],
      'fast citation overview row',
    );
    same(
      qualityRowCells(html, 'overview', 'http', 'fetch'),
      ['http', '正文', '1', '1', '1', '1/1', '1', '1/1', '1', '0', '0', '0', '0', '0', '0'],
      'http fetch overview row',
    );
    same(
      qualityRowCells(html, 'latency', 'fast', 'search'),
      ['fast', '搜索', '4', '5', '4', '200', '1000', '3 credits（覆盖 2/5 请求，其余未知）', '1', '1', '0', '3'],
      'fast search latency row',
    );
    same(
      qualityRowCells(html, 'latency', 'fast', 'fetch'),
      ['fast', '正文', '3', '3', '3', '450', '500', '未报告（未知）', '0', '0', '0', '3'],
      'fast fetch latency row',
    );
    same(
      qualityRowCells(html, 'latency', 'fast', 'citation'),
      ['fast', '连续（引用）', '1', '2', '1', '700', '700', '1 credits（覆盖 1/2 请求，其余未知）', '0', '0', '1', '1'],
      'fast citation latency row',
    );
    same(
      qualityRowCells(html, 'latency', 'http', 'fetch'),
      ['http', '正文', '1', '1', '1', '300', '300', '未报告（直连）', '0', '0', '0', '1'],
      'http fetch latency row',
    );
    same(qualityRowCells(html, 'search-hit', 'fast', 'search'), ['fast', '6', '4', '2/6', '2/4', '2/6', '2/4'], 'search hit row');
    same(
      qualityRowCells(html, 'search-candidates', 'fast', 'search'),
      ['fast', '10', '3/10', '1/10', '1/10', '2/10', '1/4', '2/10', '200'],
      'search candidates row',
    );
    same(
      qualityRowCells(html, 'article', 'fast', 'fetch'),
      ['fast', '正文', '3', '1', '1/1', '4/9', '3/5', '1/2', '1/2', '1/2', '3/1', '2000'],
      'fast fetch article row',
    );
    same(
      qualityRowCells(html, 'article', 'fast', 'citation'),
      ['fast', '连续（引用）', '1', '1', '—', '2/2', '1/1', '0/1', '0/1', '0/1', '2/1', '800'],
      'fast citation article row',
    );
    same(
      qualityRowCells(html, 'article', 'http', 'fetch'),
      ['http', '正文', '1', '1', '—', '1/1', '—', '0/1', '0/1', '0/1', '1/1', '300'],
      'http fetch article row',
    );
  } finally {
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

invariant('quality:preview-denominators-and-usage-priority', async () => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createRepository('dsh-reach-quality-denoms-');
  try {
    const counterexamplePath = join(rootDirectory, 'counterexample-observations.jsonl');
    writeJsonLines(counterexamplePath, [
      {
        route: 'fast',
        id: 'zero-request-observed-counterexample',
        category: 'technical',
        task: 'search',
        state: 'observed',
        observation: { ms: 999, requests: 0, credits: 9, paid: true },
        search: {
          ...zeroSearchScore(),
          top1Official: true,
          top3Useful: true,
          results: 99,
          relevant: 99,
          duplicates: 99,
          noise: 99,
          offSite: 99,
          dated: 99,
          outOfDate: 99,
          unknownDate: 99,
          characters: 999,
        },
      },
      {
        route: 'fast',
        id: 'date-log4shell',
        category: 'technical',
        task: 'search',
        state: 'observed',
        observation: { ms: 100, requests: 2, credits: 3, paid: true },
        search: {
          ...zeroSearchScore(),
          top1Official: true,
          top3Useful: true,
          results: 5,
          relevant: 2,
          duplicates: 1,
          noise: 1,
          offSite: 1,
          dated: 4,
          outOfDate: 1,
          unknownDate: 1,
          characters: 100,
        },
      },
      {
        route: 'fast',
        id: 'multi-request-free',
        category: 'technical',
        task: 'search',
        state: 'observed',
        observation: { ms: 200, requests: 3, credits: 4, paid: false },
        search: {
          ...zeroSearchScore(),
          top3Useful: true,
          results: 5,
          relevant: 1,
          offSite: 2,
          dated: 4,
          outOfDate: 1,
          unknownDate: 1,
          characters: 200,
        },
      },
      {
        route: 'fast',
        id: 'paid-signal-unknown',
        category: 'technical',
        task: 'search',
        state: 'observed',
        observation: { ms: 300, requests: 1, credits: 5 },
        search: { ...zeroSearchScore(), top3Useful: true, results: 2, relevant: 1, dated: 2, characters: 50 },
      },
      {
        route: 'fast',
        id: 'credits-unreported',
        category: 'technical',
        task: 'search',
        state: 'observed',
        observation: { ms: 400, requests: 1 },
        search: { ...zeroSearchScore(), top3Useful: true },
      },
      {
        route: 'fast',
        id: 'not-sent-counterexample',
        category: 'technical',
        task: 'search',
        state: 'failed',
        observation: { ms: 888, requests: 0, credits: 50, paid: true },
        search: zeroSearchScore(),
      },
      {
        route: 'fast',
        id: 'unsupported-counterexample',
        category: 'technical',
        task: 'search',
        state: 'unsupported',
        observation: { ms: 9999, requests: 9, credits: 99, paid: true },
      },
    ]);
    const counterexampleOut = join(rootDirectory, 'counterexample-output');
    await runPreview({
      cwd: repoDirectory,
      base: baseSha,
      head: headSha,
      repo: 'local/counterexample',
      out: counterexampleOut,
      quality: counterexamplePath,
      render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
    });
    const html = readFileSync(join(counterexampleOut, 'quality.html'), 'utf8');
    assertQualityPageSafe(html, ['zero-request-observed-counterexample', 'not-sent-counterexample', 'unsupported-counterexample']);
    for (const header of ['零请求未验证', '已发起成功率', '付费回传', '免费回传', '信号未知', '未回传']) {
      ok(html.includes(header), `quality page missing header ${header}`);
    }
    same(
      qualityRowCells(html, 'overview', 'fast', 'search'),
      ['fast', '搜索', '7', '4', '6', '4/6', '4', '4/4', '4', '1', '0', '1', '1', '0', '0'],
      'zero-request counterexample overview row',
    );
    same(
      qualityRowCells(html, 'latency', 'fast', 'search'),
      ['fast', '搜索', '4', '7', '4', '200', '400', '12 credits（覆盖 3/7 请求，其余未知）', '1', '1', '1', '4'],
      'zero-request counterexample latency row',
    );
    same(
      qualityRowCells(html, 'search-hit', 'fast', 'search'),
      ['fast', '6', '4', '1/6', '1/4', '4/6', '4/4'],
      'zero-request counterexample hit row',
    );
    same(
      qualityRowCells(html, 'search-candidates', 'fast', 'search'),
      ['fast', '12', '4/12', '1/12', '1/12', '3/12', '1/4', '2/12', '350'],
      'zero-request counterexample candidates row',
    );
    equal(qualityTableRows(html, 'article').length, 0, 'no article rows for search-only fixture');
    for (const forbidden of ['99 credits', '50 credits', '9 credits'])
      ok(!html.includes(forbidden), `counterexample credits must not appear: ${forbidden}`);

    const usagePath = join(rootDirectory, 'usage-observations.jsonl');
    writeJsonLines(usagePath, [
      {
        route: 'fast',
        id: 'usage-complete',
        category: 'technical',
        task: 'search',
        state: 'observed',
        observation: {
          ms: 100,
          requests: 3,
          raw: 'USAGE_RAW_SENTINEL',
          usage: [{ credits: 1, paid: false, secret: 'USAGE_SECRET_SENTINEL' }, { credits: 2, paid: true }, { credits: 0 }],
        },
        search: { ...zeroSearchScore(), top1Official: true, top3Useful: true, results: 3, relevant: 2, dated: 1, characters: 100 },
      },
      {
        route: 'fast',
        id: 'legacy-multi',
        category: 'technical',
        task: 'search',
        state: 'observed',
        observation: { ms: 300, requests: 2, credits: 5, paid: true },
        search: { ...zeroSearchScore(), top3Useful: true, results: 1, relevant: 1, characters: 20 },
      },
      { route: 'fast', id: 'no-candidate-clean', category: 'technical', task: 'search', state: 'no-candidate', search: zeroSearchScore() },
      {
        route: 'quality',
        id: 'usage-full',
        category: 'technical',
        task: 'search',
        state: 'observed',
        observation: { ms: 200, requests: 3, usage: [{ credits: 1, paid: false }, { credits: 2, paid: true }, { credits: 0 }] },
        search: { ...zeroSearchScore(), top3Useful: true, results: 2, relevant: 1, characters: 30 },
      },
      {
        route: 'auto',
        id: 'legacy-only',
        category: 'technical',
        task: 'search',
        state: 'observed',
        observation: { ms: 300, requests: 2, credits: 5, paid: true },
        search: { ...zeroSearchScore(), top3Useful: true, results: 1, relevant: 1, characters: 20 },
      },
      {
        route: 'http',
        id: 'direct-unknown',
        category: 'official-docs',
        task: 'fetch',
        state: 'observed',
        observation: { ms: 50, requests: 1 },
        fetch: {
          usable: true,
          matchedTerms: 1,
          termCount: 1,
          features: [],
          truncated: false,
          characters: 100,
          shell: false,
          blocked: false,
        },
        sameSource: true,
      },
    ]);
    const usageOut = join(rootDirectory, 'usage-output');
    await runPreview({
      cwd: repoDirectory,
      base: baseSha,
      head: headSha,
      repo: 'local/usage',
      out: usageOut,
      quality: usagePath,
      render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
    });
    const usageHtml = readFileSync(join(usageOut, 'quality.html'), 'utf8');
    assertQualityPageSafe(usageHtml, ['USAGE_RAW_SENTINEL', 'USAGE_SECRET_SENTINEL']);
    ok(usageHtml.includes('按请求'), 'usage page labels per-request accounting');
    same(
      qualityRowCells(usageHtml, 'overview', 'fast', 'search'),
      ['fast', '搜索', '3', '2', '3', '2/3', '2', '2/2', '2', '0', '0', '0', '0', '1', '0'],
      'usage fixture overview row',
    );
    same(
      qualityRowCells(usageHtml, 'latency', 'fast', 'search'),
      ['fast', '搜索', '2', '5', '2', '100', '300', '8 credits（覆盖 4/5 请求，其余未知）', '2', '1', '1', '1'],
      'usage fixture latency row',
    );
    same(
      qualityRowCells(usageHtml, 'latency', 'quality', 'search'),
      ['quality', '搜索', '1', '3', '1', '200', '200', '3 credits（覆盖 3/3 请求）', '1', '1', '1', '0'],
      'quality route usage row',
    );
    same(
      qualityRowCells(usageHtml, 'latency', 'auto', 'search'),
      ['auto', '搜索', '1', '2', '1', '300', '300', '5 credits（覆盖 1/2 请求，其余未知）', '1', '0', '0', '1'],
      'legacy credits partial coverage row',
    );
    const directCost = qualityRowCells(usageHtml, 'latency', 'http', 'fetch')[7] ?? '';
    ok(directCost.includes('直连') && /未报告|未知/u.test(directCost), `direct cost marked unknown: ${directCost}`);
    same(qualityRowCells(usageHtml, 'latency', 'http', 'fetch').slice(8), ['0', '0', '0', '1'], 'direct cost signals');
  } finally {
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

invariant('quality:preview-rejects-invalid-observations-without-writing', async () => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createRepository('dsh-reach-quality-invalid-');
  try {
    const zero = zeroSearchScore();
    const invalidCases: readonly {
      readonly name: string;
      readonly content: string | Buffer;
      readonly error: RegExp;
      readonly forbidden?: string;
    }[] = [
      { name: 'empty', content: '', error: /empty/u },
      { name: 'whitespace', content: '  \n\t\n', error: /empty/u },
      {
        name: 'malformed',
        content: '{"route":"fast","task":"search","state":"observed","secret":"MALFORMED_SENTINEL"',
        error: /Invalid observations JSON/u,
        forbidden: 'MALFORMED_SENTINEL',
      },
      {
        name: 'unknown-route',
        content: `${JSON.stringify({ route: 'mystery-route', task: 'search', state: 'unsupported' })}\n`,
        error: /Unknown route/u,
        forbidden: 'mystery-route',
      },
      {
        name: 'negative-ms',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: -1, requests: 1 }, search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'wrong-boolean',
        content: `${JSON.stringify({ route: 'fast', task: 'fetch', state: 'observed', observation: { ms: 1, requests: 1 }, fetch: { usable: 'yes', matchedTerms: 0, termCount: 0, features: [], truncated: false, characters: 0, shell: false, blocked: false } })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'missing-observation',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'no-candidate-observation',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'no-candidate', observation: { ms: 100, requests: 1, credits: 5, paid: true, failure: 'NO_CANDIDATE_SENTINEL' }, search: zero })}\n`,
        error: /Invalid observations data/u,
        forbidden: 'NO_CANDIDATE_SENTINEL',
      },
      {
        name: 'no-candidate-null-observation',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'no-candidate', observation: null })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'usage-not-array',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, usage: { credits: 1, paid: true } }, search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'usage-empty',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, usage: [] }, search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'usage-too-many',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, usage: [{ credits: 1 }, { credits: 2 }] }, search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'usage-zero-requests',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 0, usage: [{ credits: 0 }] }, search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'usage-missing-credits',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, usage: [{ paid: true }] }, search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'usage-string-credits',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, usage: [{ credits: 'USAGE_CREDITS_SENTINEL' }] }, search: zero })}\n`,
        error: /Invalid observations data/u,
        forbidden: 'USAGE_CREDITS_SENTINEL',
      },
      {
        name: 'usage-overflow',
        content: JSON.stringify({
          route: 'fast',
          task: 'search',
          state: 'observed',
          observation: { ms: 1, requests: 2, usage: [{ credits: 1e308 }, { credits: 1e308 }] },
          search: zero,
        }),
        error: /Invalid observations data/u,
      },
      {
        name: 'usage-infinite-credits',
        content: `{"route":"fast","task":"search","state":"observed","observation":{"ms":1,"requests":1,"usage":[{"credits":1e999}]},"search":${JSON.stringify(zero)}}\n`,
        error: /Invalid observations data/u,
        forbidden: '1e999',
      },
      {
        name: 'usage-wrong-paid',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, usage: [{ credits: 1, paid: 'USAGE_PAID_SENTINEL' }] }, search: zero })}\n`,
        error: /Invalid observations data/u,
        forbidden: 'USAGE_PAID_SENTINEL',
      },
      {
        name: 'usage-null-item',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, usage: [null] }, search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'usage-with-credits',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, usage: [{ credits: 1 }], credits: 2 }, search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'usage-with-paid',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, usage: [{ credits: 1 }], paid: true }, search: zero })}\n`,
        error: /Invalid observations data/u,
      },
      {
        name: 'wrong-paid',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1, credits: 1, paid: 'PAID_SENTINEL' }, search: zero })}\n`,
        error: /Invalid observations data/u,
        forbidden: 'PAID_SENTINEL',
      },
      {
        name: 'invalid-evidence-index',
        content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', observation: { ms: 1, requests: 1 }, search: { ...zero, evidenceIndex: -1 } })}\n`,
        error: /Invalid observations data/u,
      },
      { name: 'oversized-invalid-json', content: Buffer.alloc(1024 * 1024 + 1, 120), error: /Invalid observations JSON/u },
    ];
    for (const [index, testCase] of invalidCases.entries()) {
      const qualityPath = join(rootDirectory, `invalid-${index}.jsonl`);
      writeFileSync(qualityPath, testCase.content);
      const outputDirectory = join(rootDirectory, `invalid-output-${index}`);
      let caught: unknown;
      try {
        await runPreview({
          cwd: repoDirectory,
          base: baseSha,
          head: headSha,
          repo: 'local/invalid',
          out: outputDirectory,
          quality: qualityPath,
          render: () => {
            throw new Error('render should not run for invalid observations');
          },
        });
      } catch (error) {
        caught = error;
      }
      ok(caught instanceof Error, `${testCase.name} must reject`);
      ok(testCase.error.test(caught.message), `${testCase.name} error message ${caught.message}`);
      if (testCase.forbidden !== undefined) ok(!caught.message.includes(testCase.forbidden), `${testCase.name} must not leak raw input`);
      equal(existsSync(outputDirectory), false, `${testCase.name} writes no output directory`);
    }
    const missingOutput = join(rootDirectory, 'missing-output');
    let missingError: unknown;
    try {
      await runPreview({
        cwd: repoDirectory,
        base: baseSha,
        head: headSha,
        repo: 'local/invalid',
        out: missingOutput,
        quality: join(rootDirectory, 'missing.jsonl'),
        render: () => ({ demo: '', tour: '' }),
      });
    } catch (error) {
      missingError = error;
    }
    ok(missingError instanceof Error && /Observations file/u.test(missingError.message), 'missing observations file rejected');
    equal(existsSync(missingOutput), false, 'missing file writes nothing');
    const directoryInput = join(rootDirectory, 'directory-input');
    mkdirSync(directoryInput);
    let directoryError: unknown;
    try {
      await runPreview({
        cwd: repoDirectory,
        base: baseSha,
        head: headSha,
        repo: 'local/invalid',
        out: join(rootDirectory, 'directory-output'),
        quality: directoryInput,
        render: () => ({ demo: '', tour: '' }),
      });
    } catch (error) {
      directoryError = error;
    }
    ok(directoryError instanceof Error && /regular file/u.test(directoryError.message), 'directory observations rejected');
  } finally {
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

invariant('quality:preview-refuses-overwrite-and-cli-contract', async () => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createRepository('dsh-reach-quality-cli-');
  try {
    const qualityPath = join(rootDirectory, 'valid.jsonl');
    writeJsonLines(qualityPath, [{ route: 'fast', task: 'search', state: 'unsupported' }]);
    for (const filename of ['demo.html', 'tour.html', 'quality.html']) {
      const outputDirectory = join(rootDirectory, `existing-${filename}`);
      mkdirSync(outputDirectory);
      writeFileSync(join(outputDirectory, filename), `existing-${filename}`);
      let overwriteError: unknown;
      try {
        await runPreview({
          cwd: repoDirectory,
          base: baseSha,
          head: headSha,
          repo: 'local/existing',
          out: outputDirectory,
          quality: qualityPath,
          render: () => ({ demo: 'new-demo', tour: 'new-tour' }),
        });
      } catch (error) {
        overwriteError = error;
      }
      ok(overwriteError instanceof Error && /overwrite/u.test(overwriteError.message), `refuses to overwrite ${filename}`);
      same(readdirSync(outputDirectory), [filename], `existing ${filename} preserved alone`);
      equal(readFileSync(join(outputDirectory, filename), 'utf8'), `existing-${filename}`, `existing ${filename} content preserved`);
    }

    const samplePath = join(rootDirectory, 'cli-observations.jsonl');
    writeJsonLines(samplePath, sampleQualityRows());
    const cliOut = join(rootDirectory, 'cli-quality-output');
    const cli = runPreviewCli(repoDirectory, [
      '--out',
      cliOut,
      '--base',
      baseSha,
      '--head',
      headSha,
      '--repo',
      'local/cli-quality',
      '--quality',
      samplePath,
    ]);
    equal(cli.status, 0, `CLI with --quality exits 0: ${cli.stderr}`);
    const lines = cli.stdout.trimEnd().split(/\r?\n/u);
    equal(lines.length, 2, 'CLI prints summary and quality paths');
    ok((lines[0] ?? '').endsWith('review-summary.md'), 'first CLI path is summary');
    ok((lines[1] ?? '').endsWith('quality.html'), 'second CLI path is quality page');
    same(readdirSync(cliOut).sort(), ['quality.html', 'review-summary.md'], 'CLI writes summary and quality page');
    const html = readFileSync(join(cliOut, 'quality.html'), 'utf8');
    ok(html.includes(baseSha) && html.includes(headSha), 'quality page carries base and head revisions');
    ok(html.includes('本地手动网络观察'), 'quality page carries local disclaimer');
    const summary = readFileSync(join(cliOut, 'review-summary.md'), 'utf8');
    ok(/\[本地质量报告\]\(quality\.html\)/u.test(summary), 'summary links local quality report');
    ok(/color-scheme:\s*light dark/u.test(html), 'quality page declares color scheme');
    ok(/--fg:\s*#1f2328/u.test(html) && /--fg:\s*#f0f6fc/u.test(html), 'quality page carries light and dark foreground');
    ok(/@media \(forced-colors: active\)/u.test(html), 'quality page carries forced-colors rule');
    ok(/default-src 'none'/u.test(html), 'quality page CSP denies by default');
    ok(html.includes('href="./review-summary.md"'), 'quality page links back to summary');
    for (const section of ['overview', 'latency', 'search-hit', 'search-candidates', 'article', 'method']) {
      ok(html.includes(`href="#${section}-title"`), `quality page nav links ${section}`);
      ok(html.includes(`id="${section}-title"`), `quality page section id ${section}`);
    }
    for (const raw of ['tech-ts-satisfies', 'BODY_SENTINEL_9f3c', 'USAGE_SECRET_SENTINEL', 'cli-observations.jsonl']) {
      ok(!html.includes(raw), `quality page leaked ${raw}`);
      ok(!summary.includes(raw), `native summary leaked ${raw}`);
    }
    assertQualityPageSafe(html, ['tech-ts-satisfies', 'BODY_SENTINEL_9f3c', 'USAGE_SECRET_SENTINEL', 'cli-observations.jsonl']);

    const missingValueOut = join(rootDirectory, 'cli-missing-quality-value');
    const missingValue = runPreviewCli(repoDirectory, [
      '--out',
      missingValueOut,
      '--base',
      baseSha,
      '--head',
      headSha,
      '--repo',
      'local/cli-quality',
      '--quality',
    ]);
    ok(missingValue.status !== 0, 'CLI rejects --quality without value');
    ok(/--quality/u.test(missingValue.stderr), 'CLI error names --quality');
    equal(existsSync(missingValueOut), false, 'CLI missing value creates no output');
  } finally {
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

invariant('quality:preview-non-article-control-table-and-redaction', async () => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createRepository('dsh-reach-quality-control-');
  try {
    const qualityPath = join(rootDirectory, 'controls.jsonl');
    const out = join(rootDirectory, 'controls');
    const cases = [
      { requests: 1, failure: 'invalid-response', status: 415, usage: [{ credits: 1 }] },
      { requests: 2, failure: 'transient', status: 504 },
      { requests: 1, failure: 'SECRET_RAW_FAILURE', status: 429 },
      { requests: 0, failure: 'auth' },
    ];
    writeJsonLines(
      qualityPath,
      cases.map((item) => ({
        route: 'fast',
        task: 'fetch',
        category: 'unsupported',
        id: 'PRIVATE_FILE',
        state: 'failed',
        observation: { ms: 24, services: ['SECRET_SERVICE'], ...item },
      })),
    );
    await runPreview({ cwd: repoDirectory, repo: 'local/preview', out, quality: qualityPath, base: baseSha, head: headSha });
    const html = readFileSync(join(out, 'quality.html'), 'utf8');
    assertQualityPageSafe(html, ['SECRET_RAW_FAILURE', 'SECRET_SERVICE', 'PRIVATE_FILE']);
    ok(html.includes('href="#control-title"'), 'control section linked');
    const rows = qualityTableRows(html, 'control').map((item) => item.cells);
    same(
      rows.map((item) => item[3]),
      ['1', '2', '1', '0'],
      'control request counts',
    );
    same(
      rows.map((item) => item[4]),
      ['拒绝', '超时或上游失败（不算拒绝）', '失败（非拒绝）', '未出网/暂停'],
      'control verdicts',
    );
    ok(/HTTP 415/u.test(rows[0]?.[5] ?? ''), 'control row carries sanitized HTTP status');
    ok(/1 credits/u.test(rows[0]?.[6] ?? ''), 'control row carries credit coverage');
    equal(qualityTableRows(html, 'article').length, 0, 'no article rows when all samples are non-article');
  } finally {
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

invariant('quality:preview-reads-large-observations-completely', async () => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createRepository('dsh-reach-quality-large-');
  try {
    const qualityPath = join(rootDirectory, 'large.jsonl');
    const first = JSON.stringify({
      route: 'auto',
      task: 'search',
      state: 'unavailable',
      id: '起始',
      private: 'OBS_LARGE_SENTINEL' + '页😀'.repeat(16384),
    });
    const last = JSON.stringify({
      route: 'fast',
      task: 'search',
      state: 'observed',
      observation: { ms: 7, requests: 1 },
      search: zeroSearchScore(),
    });
    const content = (first + '\r\n').repeat(15) + last;
    ok(Buffer.byteLength(content) > 1024 * 1024, 'fixture exceeds one MiB');
    writeFileSync(qualityPath, content);
    const out = join(rootDirectory, 'large-success');
    await runPreview({
      cwd: repoDirectory,
      repo: 'local/quality',
      base: baseSha,
      head: headSha,
      quality: qualityPath,
      out,
      render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
    });
    const html = readFileSync(join(out, 'quality.html'), 'utf8');
    ok(html.includes('16 条记录 · 2 个路由 · 1 类任务'), 'all sixteen records read including last line without newline');
    ok(qualityRowCells(html, 'overview', 'fast', 'search').includes('1'), 'last record counted in overview');
    ok(!html.includes('OBS_LARGE_SENTINEL'), 'large record private field not rendered');

    const badOut = join(rootDirectory, 'large-failure');
    writeFileSync(qualityPath, Buffer.concat([Buffer.from(content + '\n'), Buffer.from([0xf0, 0x9f])]));
    let largeError: unknown;
    try {
      await runPreview({
        cwd: repoDirectory,
        repo: 'local/quality',
        base: baseSha,
        head: headSha,
        quality: qualityPath,
        out: badOut,
        render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
      });
    } catch (error) {
      largeError = error;
    }
    ok(largeError instanceof Error && /Invalid observations JSON/u.test(largeError.message), 'truncated UTF-8 rejected');
    ok(!existsSync(badOut) || readdirSync(badOut).length === 0, 'failed large read leaves no partial report');
  } finally {
    rmSync(rootDirectory, { recursive: true, force: true });
  }
});

await runChecks(asEntries());
