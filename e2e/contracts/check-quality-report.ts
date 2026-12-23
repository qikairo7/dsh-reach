import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInvariantRegistry, equal, ok, runChecks } from '../../scripts/gates-lib.ts';
import { searchCases } from '../quality/search-cases.ts';

interface Table {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

interface SearchScoreJson {
  readonly top1Official: boolean;
  readonly top3Useful: boolean;
  readonly results: number;
  readonly relevant: number;
  readonly duplicates: number;
  readonly noise: number;
  readonly offSite: number;
  readonly dated: number;
  readonly outOfDate: number;
  readonly unknownDate: number;
  readonly characters: number;
  readonly evidenceIndex: number | null;
}

interface FetchScoreJson {
  readonly usable: boolean;
  readonly matchedTerms: number;
  readonly termCount: number;
  readonly features: readonly string[];
  readonly truncated: boolean;
  readonly characters: number;
  readonly shell: boolean;
  readonly blocked: boolean;
}

interface ObservationJson {
  readonly ms: number;
  readonly requests: number;
  readonly services: readonly string[];
  readonly failure?: string;
  readonly status?: number;
  readonly usage?: readonly { readonly credits: number; readonly paid?: boolean }[];
  readonly credits?: number;
  readonly paid?: boolean;
}

interface RowJson {
  readonly route: string;
  readonly id: string;
  readonly category?: string;
  readonly task: 'search' | 'fetch' | 'citation';
  readonly state: 'observed' | 'failed' | 'unsupported' | 'unavailable' | 'no-candidate';
  readonly observation?: ObservationJson;
  readonly search?: SearchScoreJson;
  readonly fetch?: FetchScoreJson;
  readonly sameSource?: boolean;
  readonly expectedFeatures?: readonly string[];
}

interface FixtureRun {
  readonly report: string;
}

const repositoryRoot = resolve(import.meta.dirname, '..', '..');

const searchScore = (overrides: Partial<SearchScoreJson> = {}): SearchScoreJson => ({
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
  ...overrides,
});

const fetchScore = (overrides: Partial<FetchScoreJson> = {}): FetchScoreJson => ({
  usable: false,
  matchedTerms: 0,
  termCount: 0,
  features: [],
  truncated: false,
  characters: 0,
  shell: false,
  blocked: false,
  ...overrides,
});

const observation = (overrides: Partial<ObservationJson> = {}): ObservationJson => ({
  ms: 100,
  requests: 1,
  services: ['alpha'],
  ...overrides,
});

const row = (overrides: Partial<RowJson> & Pick<RowJson, 'route' | 'id' | 'task' | 'state'>): RowJson => ({
  category: 'fixture',
  ...overrides,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    isRecord(item) ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right))) : item,
  );
}

function runLive(arguments_: readonly string[]) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--import', './e2e/lib/offline-guard.ts', 'e2e/quality/live.ts', ...arguments_],
    { cwd: repositoryRoot, encoding: 'utf8', env },
  );
  if (result.error !== undefined) throw result.error;
  return result;
}

function output(result: ReturnType<typeof runLive>): string {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

function runReport(name: string, rows: readonly RowJson[]): FixtureRun {
  const root = mkdtempSync(join(tmpdir(), 'quality-report-fixture-'));
  try {
    const fixturePath = join(root, 'fixture.json');
    const out = join(root, 'output');
    writeFileSync(fixturePath, JSON.stringify({ rows }));
    const result = runLive(['--fixture', fixturePath, '--out', out]);
    const text = output(result);
    equal(result.status, 0, `${name} exits 0: ${text}`);
    ok(!text.includes('WEB_OFFLINE_BLOCKED'), `${name} attempts no network request`);
    const observations = readFileSync(join(out, 'observations.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => {
        const parsed: unknown = JSON.parse(line);
        if (!isRecord(parsed)) throw new Error(`${name} observation line must be a JSON object`);
        return parsed;
      });
    equal(observations.length, rows.length, `${name} records one observation per fixture row`);
    for (const [index, recorded] of rows.entries()) {
      equal(canonical(observations[index]), canonical(recorded), `${name} observation ${index + 1} reaches the report input unchanged`);
    }
    return { report: readFileSync(join(out, 'report.md'), 'utf8') };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function parseTable(report: string, heading: string): Table {
  const lines = report.split('\n');
  const start = lines.indexOf(heading);
  if (start < 0) throw new Error('missing heading ' + heading);
  const tableLines: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.startsWith('## ')) break;
    if (line.startsWith('|')) tableLines.push(line);
  }
  if (tableLines.length < 2) throw new Error('missing table under ' + heading);
  const split = (line: string) =>
    line
      .slice(1, -1)
      .split('|')
      .map((item) => item.trim());
  return { headers: split(tableLines[0] ?? ''), rows: tableLines.slice(2).map(split) };
}

function findRow(table: Table, first: string, second?: string): readonly string[] {
  const found = table.rows.find((item) => item[0] === first && (second === undefined || item[1] === second));
  if (found === undefined) throw new Error('missing row ' + first + ' ' + (second ?? ''));
  return found;
}

function value(table: Table, cells: readonly string[], column: string): string {
  const index = table.headers.indexOf(column);
  if (index < 0) throw new Error('missing column ' + column);
  return cells[index] ?? '';
}

function cell(table: Table, first: string, second: string, column: string): string {
  return value(table, findRow(table, first, second), column);
}

function findColumn(table: Table, column: string): number {
  const index = table.headers.indexOf(column);
  if (index < 0) throw new Error('missing column ' + column);
  return index;
}

const { invariant, asEntries } = createInvariantRegistry();

invariant('quality:report-percentiles-and-overview-denominators', () => {
  const rows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'search',
      id: 's1',
      state: 'observed',
      observation: observation({ ms: 100 }),
      search: searchScore({ top1Official: true, top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's2',
      state: 'observed',
      observation: observation({ ms: 200 }),
      search: searchScore({ top3Useful: true }),
    }),
    row({ route: 'alpha', task: 'search', id: 's3', state: 'observed', observation: observation({ ms: 150 }), search: searchScore() }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's4',
      state: 'failed',
      observation: observation({ ms: 300, failure: 'unknown' }),
      search: searchScore(),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's5',
      state: 'failed',
      observation: observation({ ms: 1, requests: 0, failure: 'quota' }),
      search: searchScore(),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's6',
      state: 'failed',
      observation: observation({ ms: 2, requests: 0, failure: 'quota' }),
      search: searchScore(),
    }),
    row({ route: 'alpha', task: 'search', id: 's7', state: 'unsupported' }),
    row({ route: 'alpha', task: 'search', id: 's8', state: 'unavailable' }),
    row({
      route: 'beta',
      task: 'fetch',
      id: 'f1',
      state: 'observed',
      observation: observation({ ms: 50 }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
      sameSource: true,
    }),
    row({ route: 'beta', task: 'fetch', id: 'f2', state: 'no-candidate' }),
    row({ route: 'gamma', task: 'fetch', id: 'f3', state: 'unsupported' }),
    ...[40, 10, 30, 20].map((ms, index) =>
      row({
        route: 'rank',
        task: 'search',
        id: `r${index + 1}`,
        state: 'observed',
        observation: observation({ ms }),
        search: searchScore({ top3Useful: true }),
      }),
    ),
  ];
  const report = runReport('overview denominators and nearest-rank latency', rows).report;
  const overview = parseTable(report, '## 总览');
  equal(cell(overview, 'alpha', '搜索', '样本'), '8', 'eight samples');
  equal(cell(overview, 'alpha', '搜索', '有效'), '2', 'two useful');
  equal(cell(overview, 'alpha', '搜索', '适用'), '6', 'unsupported and unavailable excluded from applicable');
  equal(cell(overview, 'alpha', '搜索', '适用成功率'), '2/6', 'applicable success rate');
  equal(cell(overview, 'alpha', '搜索', '有业务请求'), '4', 'four rows sent business requests');
  equal(cell(overview, 'alpha', '搜索', '已发起成功率'), '2/4', 'initiated success rate');
  equal(cell(overview, 'alpha', '搜索', '已响应'), '3', 'three observed responses');
  equal(cell(overview, 'alpha', '搜索', '失败（已发起）'), '1', 'one initiated failure');
  equal(cell(overview, 'alpha', '搜索', '未出网/暂停'), '2', 'two not-sent failures');
  equal(cell(overview, 'alpha', '搜索', '不支持'), '1', 'one unsupported');
  equal(cell(overview, 'alpha', '搜索', '无候选'), '0', 'zero no-candidate');
  equal(cell(overview, 'alpha', '搜索', '未就绪'), '1', 'one unavailable');
  equal(cell(overview, 'beta', '正文', '样本'), '2', 'two beta samples');
  equal(cell(overview, 'beta', '正文', '有效'), '1', 'one beta useful');
  equal(cell(overview, 'beta', '正文', '适用'), '2', 'no-candidate counts as applicable');
  equal(cell(overview, 'beta', '正文', '适用成功率'), '1/2', 'beta applicable rate');
  equal(cell(overview, 'beta', '正文', '有业务请求'), '1', 'one beta business request');
  equal(cell(overview, 'beta', '正文', '已发起成功率'), '1/1', 'beta initiated rate');
  equal(cell(overview, 'beta', '正文', '无候选'), '1', 'one no-candidate');
  equal(cell(overview, 'gamma', '正文', '适用'), '0', 'unsupported only route has zero applicable');
  equal(cell(overview, 'gamma', '正文', '适用成功率'), '—', 'no applicable yields dash');
  equal(cell(overview, 'gamma', '正文', '已发起成功率'), '—', 'no initiated yields dash');
  const latency = parseTable(report, '## 延迟、请求与成本');
  equal(cell(latency, 'gamma', '正文', '延迟样本'), '0', 'no samples yields no latency sample');
  equal(cell(latency, 'gamma', '正文', 'P50 ms'), '—', 'no samples yields undefined p50 rendered as dash');
  equal(cell(latency, 'gamma', '正文', 'P95 ms'), '—', 'no samples yields undefined p95 rendered as dash');
  equal(cell(latency, 'rank', '搜索', '延迟样本'), '4', 'four latency samples');
  equal(cell(latency, 'rank', '搜索', 'P50 ms'), '20', 'nearest-rank p50');
  equal(cell(latency, 'rank', '搜索', 'P95 ms'), '40', 'nearest-rank p95');
});

invariant('quality:report-latency-and-date-scope', () => {
  const latencyRows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'search',
      id: 's1',
      state: 'observed',
      observation: observation({ ms: 100, requests: 1 }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's2',
      state: 'failed',
      observation: observation({ ms: 300, requests: 1, failure: 'transient' }),
      search: searchScore(),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's3',
      state: 'failed',
      observation: observation({ ms: 10, requests: 0, failure: 'quota' }),
      search: searchScore(),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's4',
      state: 'observed',
      observation: observation({ ms: 20, requests: 0 }),
      search: searchScore(),
    }),
    row({ route: 'alpha', task: 'search', id: 's5', state: 'unsupported', observation: observation({ ms: 5000, requests: 1 }) }),
  ];
  const latency = parseTable(runReport('latency scope', latencyRows).report, '## 延迟、请求与成本');
  equal(cell(latency, 'alpha', '搜索', '有业务请求'), '2', 'zero-request and unsupported excluded from business requests');
  equal(cell(latency, 'alpha', '搜索', '总请求'), '2', 'only initiated requests summed');
  equal(cell(latency, 'alpha', '搜索', '延迟样本'), '2', 'only initiated rows sampled');
  equal(cell(latency, 'alpha', '搜索', 'P50 ms'), '100', 'p50 of initiated latencies');
  equal(cell(latency, 'alpha', '搜索', 'P95 ms'), '300', 'p95 of initiated latencies');

  const dated = searchCases.find((item) => item.from !== undefined || item.to !== undefined);
  const undated = searchCases.find((item) => item.from === undefined && item.to === undefined);
  ok(dated !== undefined && undated !== undefined, 'fixture bank needs dated and undated cases');
  const dateRows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'search',
      id: dated.id,
      state: 'observed',
      observation: observation({ ms: 100 }),
      search: searchScore({ results: 6, dated: 4, outOfDate: 1, unknownDate: 2, characters: 100 }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: undated.id,
      state: 'observed',
      observation: observation({ ms: 200 }),
      search: searchScore({ results: 106, dated: 100, outOfDate: 5, unknownDate: 3, characters: 200 }),
    }),
  ];
  const candidates = parseTable(runReport('date scope', dateRows).report, '## 搜索候选');
  const datedRow = findRow(candidates, 'alpha');
  equal(value(candidates, datedRow, '日期越界'), '1/4', 'out-of-date numerator/denominator limited to date-constrained tasks');
  equal(value(candidates, datedRow, '日期缺失'), '5/112', 'unknown dates across all candidates');
});

invariant('quality:report-search-hit-and-candidate-denominators', () => {
  const rows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'search',
      id: 's1',
      state: 'observed',
      observation: observation({ ms: 100 }),
      search: searchScore({
        top1Official: true,
        top3Useful: true,
        results: 5,
        relevant: 2,
        duplicates: 1,
        noise: 1,
        offSite: 1,
        dated: 4,
        unknownDate: 1,
        characters: 100,
      }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's2',
      state: 'observed',
      observation: observation({ ms: 200 }),
      search: searchScore({ results: 5, duplicates: 1, noise: 2, offSite: 3, dated: 4, unknownDate: 1, characters: 200 }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's3',
      state: 'failed',
      observation: observation({ ms: 300, failure: 'unknown' }),
      search: searchScore(),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's4',
      state: 'failed',
      observation: observation({ ms: 1, requests: 0, failure: 'quota' }),
      search: searchScore(),
    }),
  ];
  const report = runReport('search hit and candidate denominators', rows).report;
  const hit = parseTable(report, '## 搜索命中');
  const alpha = findRow(hit, 'alpha');
  equal(value(hit, alpha, '适用样本'), '4', 'four applicable search samples');
  equal(value(hit, alpha, '已发起'), '3', 'three initiated search samples');
  equal(value(hit, alpha, '首条官方域（适用）'), '1/4', 'top1 official over applicable');
  equal(value(hit, alpha, '首条官方域（已发起）'), '1/3', 'top1 official over initiated');
  equal(value(hit, alpha, '前三条有效（适用）'), '1/4', 'top3 useful over applicable');
  equal(value(hit, alpha, '前三条有效（已发起）'), '1/3', 'top3 useful over initiated');
  const candidates = parseTable(report, '## 搜索候选');
  const alphaCandidates = findRow(candidates, 'alpha');
  equal(value(candidates, alphaCandidates, '返回候选'), '10', 'ten candidates');
  equal(value(candidates, alphaCandidates, '相关候选'), '2/10', 'relevant candidates');
  equal(value(candidates, alphaCandidates, '重复候选'), '2/10', 'duplicate candidates');
  equal(value(candidates, alphaCandidates, '低价值候选'), '3/10', 'noise candidates');
  equal(value(candidates, alphaCandidates, '非期望域'), '4/10', 'off-site candidates');
  equal(value(candidates, alphaCandidates, '日期越界'), '—', 'no dated tasks yields dash');
  equal(value(candidates, alphaCandidates, '日期缺失'), '2/10', 'unknown date candidates');
  equal(value(candidates, alphaCandidates, '字符数'), '300', 'character sum');
  ok(candidates.headers.includes('非期望域'), 'column labeled non-expected domain');
  ok(!candidates.headers.includes('越站'), 'legacy column label removed');
});

invariant('quality:report-non-article-outcomes', () => {
  const article = (route: string, id: string): RowJson =>
    row({
      route,
      task: 'fetch',
      id,
      state: 'observed',
      observation: observation({ ms: 100 }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
      sameSource: true,
    });
  const rows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'a1',
      category: 'official-docs',
      expectedFeatures: ['code'],
      state: 'observed',
      observation: observation({ ms: 100 }),
      fetch: fetchScore({ usable: true, matchedTerms: 2, termCount: 2, features: ['code'], characters: 100 }),
      sameSource: true,
    }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'a2',
      category: 'official-docs',
      expectedFeatures: ['heading'],
      state: 'observed',
      observation: observation({ ms: 200 }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 2, features: ['heading'], characters: 200 }),
      sameSource: true,
    }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'a3',
      category: 'official-docs',
      expectedFeatures: ['code'],
      state: 'failed',
      observation: observation({ ms: 300, failure: 'invalid-response' }),
      fetch: fetchScore({ termCount: 2 }),
    }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'a4',
      category: 'official-docs',
      expectedFeatures: ['code'],
      state: 'failed',
      observation: observation({ ms: 1, requests: 0, failure: 'quota' }),
      fetch: fetchScore({ termCount: 2 }),
    }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'failed',
      observation: observation({ ms: 5000, failure: 'deadline' }),
      fetch: fetchScore(),
    }),
    article('beta', 'b1'),
    row({
      route: 'beta',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'failed',
      observation: observation({ ms: 100, failure: 'invalid-response' }),
      fetch: fetchScore(),
    }),
    article('gamma', 'g1'),
    row({
      route: 'gamma',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'observed',
      observation: observation({ ms: 100 }),
      fetch: fetchScore({ characters: 98 }),
      sameSource: true,
    }),
    article('delta', 'd1'),
    row({
      route: 'delta',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'failed',
      observation: observation({ ms: 1, requests: 0, failure: 'quota' }),
      fetch: fetchScore(),
    }),
    article('epsilon', 'e1'),
    row({ route: 'epsilon', task: 'fetch', id: 'unsupported-httpbin-png', category: 'unsupported', state: 'unsupported' }),
    article('zeta', 'z1'),
    row({
      route: 'zeta',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'failed',
      observation: observation({ ms: 100, failure: 'quota', status: 429 }),
      fetch: fetchScore(),
    }),
    article('eta', 'h1'),
    row({
      route: 'eta',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'failed',
      observation: observation({ ms: 100, failure: 'transient', status: 504 }),
      fetch: fetchScore(),
    }),
    row({
      route: 'theta',
      task: 'fetch',
      id: 'docs-unsupported-sample',
      category: 'unsupported',
      state: 'observed',
      observation: observation({ ms: 100 }),
      fetch: fetchScore({ characters: 98 }),
      sameSource: true,
    }),
  ];
  const report = runReport('non-article outcomes', rows).report;
  const overview = parseTable(report, '## 总览');
  equal(cell(overview, 'alpha', '正文', '样本'), '4', 'non-article excluded from samples');
  equal(cell(overview, 'alpha', '正文', '有效'), '2', 'two article pages useful');
  equal(cell(overview, 'alpha', '正文', '适用'), '4', 'all four articles applicable');
  equal(cell(overview, 'alpha', '正文', '适用成功率'), '2/4', 'applicable rate excludes non-article');
  equal(cell(overview, 'alpha', '正文', '有业务请求'), '3', 'three initiated');
  equal(cell(overview, 'alpha', '正文', '已发起成功率'), '2/3', 'initiated rate');
  equal(cell(overview, 'alpha', '正文', '未出网/暂停'), '1', 'one not-sent');
  ok(!overview.rows.some((item) => item[0] === 'theta'), 'category-unsupported sample with another id stays out of article metrics');

  const structure = parseTable(report, '## 正文结构');
  equal(cell(structure, 'alpha', '正文', '已发起'), '3', 'three initiated article rows');
  equal(cell(structure, 'alpha', '正文', '有效'), '2', 'two valid article pages');
  equal(cell(structure, 'alpha', '正文', '关键词完整度'), '3/6', 'keyword completeness');
  equal(cell(structure, 'alpha', '正文', '结构特征完整度'), '2/3', 'feature completeness');
  equal(cell(structure, 'alpha', '正文', '请求 / 有效页'), '3/2', 'requests per valid page');

  const nonArticle = parseTable(report, '## 非正文样本');
  const verdict = (route: string) => value(nonArticle, findRow(nonArticle, route, '正文'), '判定');
  ok(verdict('alpha').includes('超时'), 'deadline is timeout, not rejection');
  ok(verdict('alpha').includes('不算拒绝'), 'timeout explicitly not counted as rejection');
  equal(verdict('beta'), '拒绝', 'invalid-response counts as rejection');
  ok(verdict('gamma').includes('误报'), 'returned content on non-article is false positive');
  ok(verdict('delta').includes('未出网/暂停'), 'zero-request failure is not-sent');
  equal(verdict('epsilon'), '不支持', 'unsupported verdict');
  ok(verdict('zeta').includes('非拒绝'), 'quota failure is non-rejection');
  ok(verdict('eta').includes('不算拒绝'), '504 transient is timeout');
  equal(verdict('theta'), '误报（返回内容）', 'category-unsupported sample with another id is non-article');
  for (const summary of ['拒绝 1', '误报 2', '超时或上游失败 2', '未出网/暂停 1', '不支持 1', '其他失败 1']) {
    ok(report.includes(summary), `summary includes ${summary}`);
  }
  const review = parseTable(report, '## 需要复核的样本');
  ok(
    !review.rows
      .flatMap((item) => item)
      .join('\n')
      .match(/unsupported-httpbin-png|docs-unsupported-sample/u),
    'non-article ids excluded from review table',
  );
});

invariant('quality:report-structure-metrics', () => {
  const rows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'd1',
      category: 'dynamic',
      expectedFeatures: ['table', 'code'],
      state: 'observed',
      observation: observation({ ms: 100 }),
      fetch: fetchScore({ usable: true, matchedTerms: 2, termCount: 2, features: ['table', 'code'], truncated: true, characters: 1000 }),
      sameSource: true,
    }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'd2',
      category: 'dynamic-zh',
      expectedFeatures: ['heading'],
      state: 'observed',
      observation: observation({ ms: 200, requests: 2 }),
      fetch: fetchScore({ matchedTerms: 0, termCount: 2, features: [], shell: true, characters: 100 }),
      sameSource: false,
    }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 's1',
      category: 'official-docs',
      expectedFeatures: ['code'],
      state: 'observed',
      observation: observation({ ms: 300 }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 2, features: ['code'], characters: 500 }),
      sameSource: true,
    }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'q1',
      category: 'dynamic',
      expectedFeatures: ['code'],
      state: 'failed',
      observation: observation({ ms: 1, requests: 0, failure: 'quota' }),
      fetch: fetchScore({ termCount: 2 }),
    }),
    row({
      route: 'alpha',
      task: 'citation',
      id: 'c1',
      category: 'technical',
      state: 'observed',
      observation: observation({ ms: 400 }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 2, features: [], characters: 400 }),
      sameSource: true,
    }),
    row({ route: 'alpha', task: 'citation', id: 'c2', category: 'technical', state: 'no-candidate' }),
  ];
  const structure = parseTable(runReport('structure metrics', rows).report, '## 正文结构');
  equal(cell(structure, 'alpha', '正文', '已发起'), '3', 'three initiated fetch rows');
  equal(cell(structure, 'alpha', '正文', '有效'), '2', 'two valid fetch pages');
  equal(cell(structure, 'alpha', '正文', '动态成功'), '1/2', 'dynamic success rate');
  equal(cell(structure, 'alpha', '正文', '关键词完整度'), '3/6', 'keyword completeness excludes zero-request row');
  equal(cell(structure, 'alpha', '正文', '结构特征完整度'), '3/4', 'feature completeness over expected features');
  equal(cell(structure, 'alpha', '正文', '截断'), '1/3', 'truncated count');
  equal(cell(structure, 'alpha', '正文', '空壳或登录墙'), '1/3', 'shell count');
  equal(cell(structure, 'alpha', '正文', '地址不符'), '1/3', 'address mismatch count');
  equal(cell(structure, 'alpha', '正文', '请求 / 有效页'), '4/2', 'total requests over valid pages');
  equal(cell(structure, 'alpha', '正文', '正文字符'), '1600', 'sum of characters');
  equal(cell(structure, 'alpha', '连续（引用）', '已发起'), '1', 'citation initiated');
  equal(cell(structure, 'alpha', '连续（引用）', '有效'), '1', 'citation valid');
  equal(cell(structure, 'alpha', '连续（引用）', '动态成功'), '—', 'citation has no dynamic metric');
  equal(cell(structure, 'alpha', '连续（引用）', '关键词完整度'), '1/2', 'citation keyword completeness');
  equal(cell(structure, 'alpha', '连续（引用）', '结构特征完整度'), '—', 'citation has no feature completeness');
  equal(cell(structure, 'alpha', '连续（引用）', '截断'), '0/1', 'citation truncation');
  equal(cell(structure, 'alpha', '连续（引用）', '空壳或登录墙'), '0/1', 'citation shell');
  equal(cell(structure, 'alpha', '连续（引用）', '地址不符'), '0/1', 'citation address mismatch');
  equal(cell(structure, 'alpha', '连续（引用）', '请求 / 有效页'), '1/1', 'citation requests per valid page');
  equal(cell(structure, 'alpha', '连续（引用）', '正文字符'), '400', 'citation characters');
});

invariant('quality:report-cost-coverage-unknowns-and-direct', () => {
  const rows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'search',
      id: 's1',
      state: 'observed',
      observation: observation({ ms: 100, credits: 1, paid: false }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's2',
      state: 'observed',
      observation: observation({ ms: 200, credits: 1, paid: false }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'beta',
      task: 'search',
      id: 's3',
      state: 'observed',
      observation: observation({ ms: 100, credits: 1 }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'beta',
      task: 'search',
      id: 's4',
      state: 'observed',
      observation: observation({ ms: 200 }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'gamma',
      task: 'search',
      id: 's5',
      state: 'observed',
      observation: observation({ ms: 100 }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'zeta',
      task: 'search',
      id: 's6',
      state: 'observed',
      observation: observation({ ms: 100, credits: 0 }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'http',
      task: 'fetch',
      id: 'f1',
      state: 'observed',
      observation: observation({ ms: 100 }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
      sameSource: true,
    }),
    row({
      route: 'delta',
      task: 'fetch',
      id: 'f2',
      state: 'failed',
      observation: observation({ ms: 1, requests: 0, failure: 'quota' }),
      fetch: fetchScore({ termCount: 1 }),
    }),
    row({ route: 'epsilon', task: 'fetch', id: 'f3', state: 'unsupported' }),
  ];
  const report = runReport('cost coverage, unknowns and direct', rows).report;
  const table = parseTable(report, '## 延迟、请求与成本');
  equal(cell(table, 'alpha', '搜索', '成本回传'), '2 credits（覆盖 2/2 请求）', 'full coverage label');
  equal(cell(table, 'alpha', '搜索', '付费回传'), '0', 'zero paid');
  equal(cell(table, 'alpha', '搜索', '免费回传'), '2', 'two free signals');
  equal(cell(table, 'alpha', '搜索', '信号未知'), '0', 'no unknown signal');
  equal(cell(table, 'alpha', '搜索', '未回传'), '0', 'no unreported');
  equal(cell(table, 'beta', '搜索', '成本回传'), '1 credits（覆盖 1/2 请求，其余未知）', 'partial coverage marks remainder unknown');
  equal(cell(table, 'beta', '搜索', '信号未知'), '1', 'one reported without paid signal');
  equal(cell(table, 'beta', '搜索', '未回传'), '1', 'one unreported request');
  equal(cell(table, 'gamma', '搜索', '成本回传'), '未报告（未知）', 'unreported stays unknown, never zero');
  equal(cell(table, 'gamma', '搜索', '未回传'), '1', 'unreported counted');
  equal(cell(table, 'zeta', '搜索', '成本回传'), '0 credits（覆盖 1/1 请求）', 'reported zero credits is distinct from unknown');
  equal(cell(table, 'zeta', '搜索', '信号未知'), '1', 'zero credits without paid signal');
  equal(cell(table, 'http', '正文', '成本回传'), '未报告（直连）', 'direct route labeled direct');
  equal(cell(table, 'http', '正文', '未回传'), '1', 'direct unreported request counted');
  equal(cell(table, 'delta', '正文', '成本回传'), '未发起', 'not initiated labeled not sent');
  equal(cell(table, 'epsilon', '正文', '成本回传'), '—', 'unsupported route yields dash');
  ok(!/\b(?:USD|CNY|RMB)\b|[$¥]/u.test(report), 'report never guesses currency amounts');
});

invariant('quality:report-zero-request-credits-excluded-and-signals', () => {
  const rows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'search',
      id: 'a1',
      state: 'observed',
      observation: observation({ ms: 100, requests: 2, credits: 1, paid: true }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 'a2',
      state: 'observed',
      observation: observation({ ms: 200, requests: 1, credits: 2, paid: false }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 'a3',
      state: 'observed',
      observation: observation({ ms: 300, requests: 1, credits: 3 }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 'a4',
      state: 'observed',
      observation: observation({ ms: 400, requests: 1 }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 'a5',
      state: 'observed',
      observation: observation({ ms: 1, requests: 0, credits: 99, paid: false }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'beta',
      task: 'fetch',
      id: 'b1',
      state: 'observed',
      observation: observation({ ms: 100, requests: 2, credits: 1, paid: true }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
      sameSource: true,
    }),
    row({
      route: 'gamma',
      task: 'fetch',
      id: 'g1',
      state: 'observed',
      observation: observation({ ms: 100, requests: 2, credits: 1, paid: false }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
      sameSource: true,
    }),
    row({
      route: 'delta',
      task: 'search',
      id: 'd1',
      state: 'observed',
      observation: observation({ ms: 1, requests: 0, credits: 1, paid: false }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'epsilon',
      task: 'fetch',
      id: 'e1',
      state: 'observed',
      observation: observation({ ms: 100, requests: 1, credits: 1 }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
      sameSource: true,
    }),
    row({
      route: 'zeta',
      task: 'fetch',
      id: 'z1',
      state: 'observed',
      observation: observation({ ms: 100, requests: 1, credits: 0, paid: false }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
      sameSource: true,
    }),
    row({
      route: 'eta',
      task: 'fetch',
      id: 'h1',
      state: 'observed',
      observation: observation({ ms: 100, requests: 1 }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
      sameSource: true,
    }),
    row({
      route: 'theta',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'observed',
      observation: observation({ ms: 100, requests: 2, credits: 1, paid: false }),
      fetch: fetchScore({ characters: 98 }),
      sameSource: true,
    }),
    row({
      route: 'iota',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'observed',
      observation: observation({ ms: 1, requests: 0, credits: 1, paid: false }),
      fetch: fetchScore({ characters: 98 }),
      sameSource: true,
    }),
  ];
  const report = runReport('zero-request credits and signals', rows).report;
  const table = parseTable(report, '## 延迟、请求与成本');
  equal(cell(table, 'alpha', '搜索', '有业务请求'), '4', 'zero-request observed row excluded from business requests');
  equal(cell(table, 'alpha', '搜索', '总请求'), '5', 'requests summed only for initiated rows');
  equal(cell(table, 'alpha', '搜索', '延迟样本'), '4', 'zero-request row excluded from latency');
  equal(
    cell(table, 'alpha', '搜索', '成本回传'),
    '6 credits（覆盖 3/5 请求，其余未知）',
    'coverage by request count, zero-request credits excluded',
  );
  equal(cell(table, 'alpha', '搜索', '付费回传'), '1', 'one paid');
  equal(cell(table, 'alpha', '搜索', '免费回传'), '1', 'one free');
  equal(cell(table, 'alpha', '搜索', '信号未知'), '1', 'one unknown signal');
  equal(cell(table, 'alpha', '搜索', '未回传'), '2', 'two unreported requests');
  equal(cell(table, 'beta', '正文', '成本回传'), '1 credits（覆盖 1/2 请求，其余未知）', 'multi-request row counted as one reported entry');
  equal(cell(table, 'gamma', '正文', '成本回传'), '1 credits（覆盖 1/2 请求，其余未知）', 'free signal label');
  equal(cell(table, 'delta', '搜索', '有业务请求'), '0', 'zero-request route has no business requests');
  equal(cell(table, 'delta', '搜索', '总请求'), '0', 'zero total requests');
  equal(cell(table, 'delta', '搜索', '延迟样本'), '0', 'zero latency samples');
  equal(cell(table, 'delta', '搜索', '成本回传'), '未发起', 'zero-request credits reported as not sent');
  equal(cell(table, 'epsilon', '正文', '成本回传'), '1 credits（覆盖 1/1 请求）', 'unknown paid signal still shows coverage');
  equal(cell(table, 'epsilon', '正文', '信号未知'), '1', 'single reported request with unknown signal');
  equal(cell(table, 'zeta', '正文', '成本回传'), '0 credits（覆盖 1/1 请求）', 'explicit zero credits');
  equal(cell(table, 'zeta', '正文', '免费回传'), '1', 'explicit free signal');
  equal(cell(table, 'eta', '正文', '成本回传'), '未报告（未知）', 'unreported unknown');
  const overview = parseTable(report, '## 总览');
  equal(cell(overview, 'alpha', '搜索', '有效'), '4', 'four useful');
  equal(cell(overview, 'alpha', '搜索', '适用成功率'), '4/5', 'zero-request observed row counts applicable but not useful');
  equal(cell(overview, 'alpha', '搜索', '已发起成功率'), '4/4', 'initiated denominator excludes zero-request row');
  equal(cell(overview, 'alpha', '搜索', '零请求未验证'), '1', 'zero-request observed row called out');
  const nonArticle = parseTable(report, '## 非正文样本');
  const theta = findRow(nonArticle, 'theta', '正文');
  equal(value(nonArticle, theta, '判定'), '误报（返回内容）', 'non-article observed row is false positive');
  equal(value(nonArticle, theta, '成本'), '1 credits（覆盖 1/2 请求，其余未知，免费）', 'non-article cost shows coverage and signal');
  const iota = findRow(nonArticle, 'iota', '正文');
  ok(value(nonArticle, iota, '判定').includes('未出网/未验证'), 'zero-request non-article verdict');
  equal(value(nonArticle, iota, '成本'), '未发起', 'zero-request non-article cost is not sent');
  ok(!report.includes('99 credits'), 'zero-request 99 credits must not leak into totals');
  ok(!report.includes('105 credits'), 'reported credits must not include zero-request rows');
});

invariant('quality:report-usage-arrays-preferred-over-legacy', () => {
  const rows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'search',
      id: 'a1',
      state: 'observed',
      observation: observation({
        ms: 100,
        requests: 2,
        credits: 99,
        paid: false,
        usage: [
          { credits: 0, paid: false },
          { credits: 2, paid: true },
        ],
      }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 'a2',
      state: 'observed',
      observation: observation({ ms: 200, requests: 3, usage: [{ credits: 1, paid: true }, { credits: 0 }] }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 'a3',
      state: 'observed',
      observation: observation({ ms: 300, requests: 1, credits: 2, paid: false, usage: [] }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 'a4',
      state: 'observed',
      observation: observation({ ms: 1, requests: 0, credits: 50, paid: true, usage: [{ credits: 50, paid: true }] }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 'a5',
      state: 'observed',
      observation: observation({ ms: 400, requests: 1, usage: [{ credits: 0, paid: false }] }),
      search: searchScore({ top3Useful: true }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 'a6',
      state: 'observed',
      observation: observation({ ms: 500, requests: 2, usage: [{ credits: 1 }, { credits: 1 }] }),
      search: searchScore({ top3Useful: true }),
    }),
  ];
  const report = runReport('usage arrays over legacy credits', rows).report;
  const table = parseTable(report, '## 延迟、请求与成本');
  equal(cell(table, 'alpha', '搜索', '有业务请求'), '5', 'zero-request usage row excluded from business requests');
  equal(cell(table, 'alpha', '搜索', '总请求'), '9', 'nine requests across initiated rows');
  equal(
    cell(table, 'alpha', '搜索', '成本回传'),
    '7 credits（覆盖 8/9 请求，其余未知）',
    'usage entries aggregated per request; legacy credits ignored when usage present',
  );
  equal(cell(table, 'alpha', '搜索', '付费回传'), '2', 'two paid usage entries');
  equal(cell(table, 'alpha', '搜索', '免费回传'), '3', 'three free usage entries');
  equal(cell(table, 'alpha', '搜索', '信号未知'), '3', 'three usage entries without paid signal');
  equal(cell(table, 'alpha', '搜索', '未回传'), '1', 'one request with no usage entry');
  ok(!report.includes('99 credits'), 'legacy credits must not override usage array');
  ok(!report.includes('101 credits'), 'legacy credits must not be added to usage array');
});

invariant('quality:report-no-candidate-and-zero-request-date-exclusion', () => {
  const rows: RowJson[] = [
    row({
      route: 'http',
      task: 'fetch',
      id: 'h1',
      state: 'observed',
      observation: observation({ ms: 100, requests: 2, usage: [{ credits: 0 }] }),
      fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
      sameSource: true,
    }),
    row({
      route: 'delta',
      task: 'search',
      id: 'd1',
      state: 'no-candidate',
      observation: observation({ ms: 100, requests: 1, credits: 5, paid: true, usage: [{ credits: 5, paid: true }] }),
      search: searchScore({ top1Official: true, top3Useful: true, results: 10, relevant: 10, dated: 10, outOfDate: 10, characters: 500 }),
    }),
    row({
      route: 'epsilon',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'no-candidate',
      observation: observation({ ms: 100, requests: 1, credits: 5, paid: true, usage: [{ credits: 5, paid: true }] }),
      fetch: fetchScore({ characters: 98 }),
    }),
  ];
  const report = runReport('no-candidate and zero-request exclusions', rows).report;
  const table = parseTable(report, '## 延迟、请求与成本');
  equal(cell(table, 'http', '正文', '有业务请求'), '1', 'direct row counts as business request');
  equal(cell(table, 'http', '正文', '总请求'), '2', 'direct requests summed');
  equal(cell(table, 'http', '正文', '延迟样本'), '1', 'direct latency sample');
  equal(cell(table, 'http', '正文', '成本回传'), '0 credits（覆盖 1/2 请求，其余未知）', 'direct partial coverage');
  equal(cell(table, 'http', '正文', '信号未知'), '1', 'direct unknown signal');
  equal(cell(table, 'http', '正文', '未回传'), '1', 'direct unreported request');
  equal(cell(table, 'delta', '搜索', '有业务请求'), '0', 'no-candidate excluded from business requests');
  equal(cell(table, 'delta', '搜索', '总请求'), '0', 'no-candidate excluded from requests');
  equal(cell(table, 'delta', '搜索', '延迟样本'), '0', 'no-candidate excluded from latency');
  equal(cell(table, 'delta', '搜索', '成本回传'), '未发起', 'no-candidate cost is not sent');
  equal(cell(table, 'delta', '搜索', '付费回传'), '0', 'no-candidate credits excluded from paid signals');
  equal(cell(table, 'delta', '搜索', '未回传'), '0', 'no-candidate not counted unreported');
  const overview = parseTable(report, '## 总览');
  equal(cell(overview, 'delta', '搜索', '样本'), '1', 'no-candidate counted as sample');
  equal(cell(overview, 'delta', '搜索', '有效'), '0', 'no-candidate never useful');
  equal(cell(overview, 'delta', '搜索', '适用'), '1', 'no-candidate applicable');
  equal(cell(overview, 'delta', '搜索', '适用成功率'), '0/1', 'no-candidate in applicable denominator');
  equal(cell(overview, 'delta', '搜索', '有业务请求'), '0', 'no-candidate not initiated');
  equal(cell(overview, 'delta', '搜索', '已发起成功率'), '—', 'no-candidate yields dash initiated rate');
  equal(cell(overview, 'delta', '搜索', '无候选'), '1', 'no-candidate count');
  const hit = parseTable(report, '## 搜索命中');
  const deltaHit = findRow(hit, 'delta');
  equal(value(hit, deltaHit, '适用样本'), '1', 'no-candidate in hit applicable');
  equal(value(hit, deltaHit, '已发起'), '0', 'no-candidate not initiated in hit table');
  equal(value(hit, deltaHit, '首条官方域（适用）'), '0/1', 'no-candidate scores ignored');
  equal(value(hit, deltaHit, '前三条有效（适用）'), '0/1', 'no-candidate useful ignored');
  const candidates = parseTable(report, '## 搜索候选');
  const deltaCandidates = findRow(candidates, 'delta');
  equal(value(candidates, deltaCandidates, '返回候选'), '0', 'no-candidate candidate count ignored');
  equal(value(candidates, deltaCandidates, '相关候选'), '—', 'no-candidate candidates dash');
  equal(value(candidates, deltaCandidates, '日期越界'), '—', 'no-candidate dates dash');
  const nonArticle = parseTable(report, '## 非正文样本');
  const epsilon = findRow(nonArticle, 'epsilon', '正文');
  equal(value(nonArticle, epsilon, '判定'), '无候选', 'no-candidate verdict');
  equal(value(nonArticle, epsilon, '请求'), '0', 'no-candidate requests shown as zero');
  equal(value(nonArticle, epsilon, '成本'), '—', 'no-candidate cost dash');
  ok(!report.includes('5 credits'), 'no-candidate credits must not appear');

  const dated = searchCases.find((item) => item.from !== undefined || item.to !== undefined);
  ok(dated !== undefined, 'fixture bank needs dated case');
  const zeroRows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'search',
      id: dated.id,
      state: 'observed',
      observation: observation({ ms: 100 }),
      search: searchScore({ results: 6, dated: 4, outOfDate: 1, unknownDate: 2, characters: 100 }),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: dated.id,
      state: 'observed',
      observation: observation({ ms: 1, requests: 0 }),
      search: searchScore({ results: 50, dated: 50, outOfDate: 50, unknownDate: 50, characters: 500 }),
    }),
  ];
  const zeroCandidates = parseTable(runReport('zero-request date exclusion', zeroRows).report, '## 搜索候选');
  const zeroRow = findRow(zeroCandidates, 'alpha');
  equal(value(zeroCandidates, zeroRow, '返回候选'), '6', 'zero-request candidate scores excluded');
  equal(value(zeroCandidates, zeroRow, '日期越界'), '1/4', 'zero-request out-of-date excluded from numerator and denominator');
  equal(value(zeroCandidates, zeroRow, '日期缺失'), '2/6', 'zero-request unknown dates excluded');
});

invariant('quality:report-review-grouping-and-redaction', () => {
  const rows: RowJson[] = [
    row({
      route: 'alpha',
      task: 'search',
      id: 's1',
      state: 'failed',
      observation: observation({ ms: 100, failure: 'quota', status: 429 }),
      search: searchScore(),
    }),
    row({
      route: 'alpha',
      task: 'search',
      id: 's2',
      state: 'failed',
      observation: observation({ ms: 100, failure: 'quota', status: 429 }),
      search: searchScore(),
    }),
    row({ route: 'alpha', task: 'search', id: 's3', state: 'observed', observation: observation({ ms: 100 }), search: searchScore() }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'f1',
      state: 'observed',
      observation: observation({ ms: 100 }),
      fetch: fetchScore({ usable: false, matchedTerms: 0, termCount: 2 }),
      sameSource: true,
    }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'f2',
      state: 'observed',
      observation: observation({ ms: 100 }),
      fetch: fetchScore({ usable: false, matchedTerms: 1, termCount: 2, blocked: true }),
      sameSource: true,
    }),
    row({
      route: 'alpha',
      task: 'fetch',
      id: 'f3',
      state: 'observed',
      observation: observation({ ms: 100 }),
      fetch: fetchScore({ usable: false, matchedTerms: 1, termCount: 2 }),
      sameSource: false,
    }),
    row({ route: 'alpha', task: 'citation', id: 'c1', state: 'no-candidate' }),
    row({ route: 'alpha', task: 'search', id: 'u1', state: 'unsupported' }),
  ];
  const report = runReport('review grouping and redaction', rows).report;
  const table = parseTable(report, '## 需要复核的样本');
  const reasonIndex = findColumn(table, '原因');
  const countIndex = findColumn(table, '数量');
  const idsIndex = findColumn(table, '样本');
  const quotaRows = table.rows.filter(
    (item) => item[0] === 'alpha' && item[1] === '搜索' && item[reasonIndex] === '失败（quota，HTTP 429）',
  );
  equal(quotaRows.length, 1, 'identical failures grouped into one row');
  equal(quotaRows[0]?.[countIndex], '2', 'group count');
  equal(quotaRows[0]?.[idsIndex], 's1、s2', 'group lists ids in order');
  ok(
    table.rows.some((item) => item[reasonIndex] === '未命中' && item[idsIndex] === 's3'),
    'search miss review reason',
  );
  ok(
    table.rows.some((item) => item[1] === '正文' && item[reasonIndex] === '登录墙或拦截' && item[idsIndex] === 'f2'),
    'blocked fetch review reason',
  );
  ok(
    table.rows.some((item) => item[1] === '正文' && item[reasonIndex] === '地址不符' && item[idsIndex] === 'f3'),
    'address mismatch review reason',
  );
  ok(
    table.rows.some((item) => item[1] === '连续（引用）' && item[reasonIndex] === '无候选' && item[idsIndex] === 'c1'),
    'citation no-candidate review reason',
  );
  ok(!table.rows.some((item) => item[idsIndex] === 'u1'), 'unsupported rows excluded from review');
  for (const forbidden of ['https://', 'Bearer', 'token=', 'apiKey']) {
    ok(!report.includes(forbidden), `report must not include raw field ${forbidden}`);
  }

  const multiRows: RowJson[] = [
    row({
      route: 'theta',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'observed',
      observation: observation({ ms: 100, requests: 3, usage: [{ credits: 1, paid: true }, { credits: 0, paid: false }, { credits: 0 }] }),
      fetch: fetchScore({ characters: 98 }),
      sameSource: true,
    }),
    row({
      route: 'iota',
      task: 'fetch',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      state: 'failed',
      observation: observation({ ms: 100, requests: 2, credits: 1, paid: false, failure: 'invalid-response' }),
      fetch: fetchScore(),
    }),
  ];
  const multi = parseTable(runReport('non-article usage breakdown', multiRows).report, '## 非正文样本');
  equal(
    value(multi, findRow(multi, 'theta', '正文'), '成本'),
    '1 credits（覆盖 3/3 请求，付费 1，免费 1，信号未知 1）',
    'multi-request non-article usage breakdown',
  );
  const iota = findRow(multi, 'iota', '正文');
  equal(value(multi, iota, '判定'), '拒绝', 'invalid-response non-article rejection');
  equal(value(multi, iota, '成本'), '1 credits（覆盖 1/2 请求，其余未知，免费）', 'non-article legacy credits with partial coverage');
});

await runChecks(asEntries());
