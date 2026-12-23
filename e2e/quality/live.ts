import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { WebFetchResult, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { PROVIDER_IDS } from '../../src/catalog.ts';
import { modes, routePlan } from './plan.ts';
import { mountPlugin } from '../contracts/helpers/apply-host.ts';
import { readEnvFile } from '../lib/harness.ts';
import { fetchCases, scoreFetch, type FetchScore, type FetchTarget } from './fetch-cases.ts';
import { searchCases, type SearchCase } from './search-cases.ts';
import { scoreSearch, type SearchScore } from './search-score.ts';
import { qualityReport, type QualityRow } from './report.ts';
import { measure, type Observation } from './measure.ts';

type LiveOption = 'public' | 'all' | 'follow' | 'env-file' | 'routes' | 'cases' | 'fallbacks';
type Task = QualityRow['task'];
type State = QualityRow['state'];
type Language = SearchCase['language'];
type Feature = NonNullable<FetchTarget['features']>[number];
type BodyKind = WebFetchResult['body']['kind'];
type Usage = NonNullable<Observation['usage']>[number];

interface ScoredSearch {
  readonly route: string;
  readonly sample: SearchCase;
  readonly result?: WebSearchResult;
  readonly observation: Observation;
}

interface ScoredFetch {
  readonly route: string;
  readonly sample: FetchTarget;
  readonly result?: WebFetchResult;
  readonly observation: Observation;
}

interface QualityFixture {
  readonly search: readonly ScoredSearch[];
  readonly fetch: readonly ScoredFetch[];
  readonly rows: readonly QualityRow[];
}

interface Measured<T> {
  readonly value?: T;
  readonly observation: Observation;
}

type SearchObservation = QualityRow & { readonly search: SearchScore };
type FetchObservation = QualityRow & { readonly fetch: FetchScore };

interface Recorder {
  readonly rows: QualityRow[];
  save(row: QualityRow): void;
}

type LiveRoute = Readonly<{ route: string }> & ReturnType<typeof routePlan>;

interface LivePlan {
  readonly routes: ReadonlySet<string>;
  readonly selected: ReadonlySet<string>;
  readonly env: Record<string, string>;
  readonly publicRun: boolean;
  readonly follow: boolean;
  readonly fallbacks: number;
  readonly plans: readonly LiveRoute[];
}

type Run = { readonly kind: 'fixture'; readonly fixture: QualityFixture } | { readonly kind: 'live'; readonly plan: LivePlan };

const LIVE_OPTIONS: readonly LiveOption[] = ['public', 'all', 'follow', 'env-file', 'routes', 'cases', 'fallbacks'];
const OBSERVATION_FIELDS = ['ms', 'requests', 'services', 'failure', 'status', 'usage', 'credits', 'paid'];
const SEARCH_CASE_FIELDS = ['id', 'category', 'query', 'language', 'domains', 'terms', 'site', 'from', 'to'];
const SEARCH_SCORE_FIELDS = [
  'top1Official',
  'top3Useful',
  'results',
  'relevant',
  'duplicates',
  'noise',
  'offSite',
  'dated',
  'outOfDate',
  'unknownDate',
  'characters',
  'evidenceIndex',
];
const FETCH_SCORE_FIELDS = ['usable', 'matchedTerms', 'termCount', 'features', 'truncated', 'characters', 'shell', 'blocked'];
const ROW_FIELDS = ['route', 'id', 'category', 'task', 'state', 'observation', 'search', 'fetch', 'sameSource', 'expectedFeatures'];

const { values } = parseArgs({
  options: {
    live: { type: 'boolean' },
    fixture: { type: 'string' },
    public: { type: 'boolean' },
    all: { type: 'boolean' },
    follow: { type: 'boolean' },
    'env-file': { type: 'string' },
    routes: { type: 'string' },
    cases: { type: 'string' },
    out: { type: 'string' },
    fallbacks: { type: 'string' },
  },
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTask(value: unknown): value is Task {
  return value === 'search' || value === 'fetch' || value === 'citation';
}

function isState(value: unknown): value is State {
  return value === 'observed' || value === 'failed' || value === 'unsupported' || value === 'unavailable' || value === 'no-candidate';
}

function isLanguage(value: unknown): value is Language {
  return value === 'zh' || value === 'en';
}

function isFeature(value: unknown): value is Feature {
  return value === 'table' || value === 'code' || value === 'heading' || value === 'mixed' || value === 'long';
}

function isBodyKind(value: unknown): value is BodyKind {
  return value === 'html' || value === 'text';
}

function isSource(value: unknown): value is WebSearchSource {
  return (
    isRecord(value) &&
    typeof value.url === 'string' &&
    ['title', 'snippet', 'summary', 'publishedAt'].every((field) => value[field] === undefined || typeof value[field] === 'string')
  );
}

function isSources(value: unknown): value is WebSearchSource[] {
  return Array.isArray(value) && value.every(isSource);
}

function invalid(path: string, problem: string): never {
  throw new Error('Invalid fixture: ' + path + ' ' + problem + '.');
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) invalid(path, 'must be an object');
  return value;
}

function onlyFields(value: Record<string, unknown>, fields: readonly string[], path: string): void {
  for (const field of Object.keys(value)) if (!fields.includes(field)) invalid(path, 'has unknown field ' + field);
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string') invalid(path, 'must be a string');
  return value;
}

function label(value: unknown, path: string): string {
  const result = text(value, path);
  if (result.length === 0) invalid(path, 'must not be empty');
  return result;
}

function flag(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(path, 'must be a boolean');
  return value;
}

function count(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)
    invalid(path, 'must be a non-negative safe integer');
  return value;
}

function amount(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)
    invalid(path, 'must be a non-negative finite number');
  return value;
}

function httpStatus(value: unknown, path: string): number {
  const code = count(value, path);
  if (code < 100 || code > 599) invalid(path, 'must be an HTTP status code');
  return code;
}

function items<T>(value: unknown, path: string, read: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) invalid(path, 'must be an array');
  return value.map((item: unknown, index: number) => read(item, path + '[' + (index + 1) + ']'));
}

function optional<T>(value: unknown, path: string, read: (item: unknown, path: string) => T): T | undefined {
  return value === undefined ? undefined : read(value, path);
}

function texts(value: unknown, path: string): string[] {
  return items(value, path, text);
}

function readUsageEntry(value: unknown, path: string): Usage {
  const source = record(value, path);
  onlyFields(source, ['credits', 'paid'], path);
  const paid = optional(source.paid, path + '.paid', flag);
  return { credits: amount(source.credits, path + '.credits'), ...(paid === undefined ? {} : { paid }) };
}

function readObservation(value: unknown, path: string): Observation {
  const source = record(value, path);
  onlyFields(source, OBSERVATION_FIELDS, path);
  const failure = optional(source.failure, path + '.failure', text);
  const status = optional(source.status, path + '.status', httpStatus);
  const usage = optional(source.usage, path + '.usage', (entries, at) => items(entries, at, readUsageEntry));
  const credits = optional(source.credits, path + '.credits', amount);
  const paid = optional(source.paid, path + '.paid', flag);
  return {
    ms: amount(source.ms, path + '.ms'),
    requests: count(source.requests, path + '.requests'),
    services: texts(source.services, path + '.services'),
    ...(failure === undefined ? {} : { failure }),
    ...(status === undefined ? {} : { status }),
    ...(usage === undefined ? {} : { usage }),
    ...(credits === undefined ? {} : { credits }),
    ...(paid === undefined ? {} : { paid }),
  };
}

function readSearchResult(value: unknown, path: string): WebSearchResult {
  const source = record(value, path);
  onlyFields(source, ['content', 'sources', 'truncated'], path);
  if (!isSources(source.sources)) invalid(path + '.sources', 'must be an array of search sources');
  const content = optional(source.content, path + '.content', text);
  return {
    ...(content === undefined ? {} : { content }),
    sources: source.sources,
    truncated: optional(source.truncated, path + '.truncated', flag) ?? false,
  };
}

function readFetchResult(value: unknown, path: string): WebFetchResult {
  const source = record(value, path);
  onlyFields(source, ['url', 'statusCode', 'body', 'truncated'], path);
  const body = record(source.body, path + '.body');
  onlyFields(body, ['kind', 'content'], path + '.body');
  const kind = body.kind;
  if (!isBodyKind(kind)) invalid(path + '.body.kind', 'must be html or text');
  const content = text(body.content, path + '.body.content');
  return {
    url: text(source.url, path + '.url'),
    statusCode: httpStatus(source.statusCode, path + '.statusCode'),
    body: { kind, content },
    truncated: optional(source.truncated, path + '.truncated', flag) ?? false,
  };
}

function readSearchCase(value: unknown, path: string): SearchCase {
  const source = record(value, path);
  onlyFields(source, SEARCH_CASE_FIELDS, path);
  const language = source.language;
  if (!isLanguage(language)) invalid(path + '.language', 'must be zh or en');
  const site = optional(source.site, path + '.site', text);
  const from = optional(source.from, path + '.from', text);
  const to = optional(source.to, path + '.to', text);
  return {
    id: label(source.id, path + '.id'),
    category: label(source.category, path + '.category'),
    query: text(source.query, path + '.query'),
    language,
    domains: texts(source.domains, path + '.domains'),
    terms: texts(source.terms, path + '.terms'),
    ...(site === undefined ? {} : { site }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

function readFeatures(value: unknown, path: string): readonly Feature[] {
  return items(value, path, (item, at) => {
    if (!isFeature(item)) invalid(at, 'must be table, code, heading, mixed or long');
    return item;
  });
}

function readFetchTarget(value: unknown, path: string): FetchTarget {
  const source = record(value, path);
  onlyFields(source, ['id', 'category', 'url', 'terms', 'features'], path);
  const url = label(source.url, path + '.url');
  if (!URL.canParse(url)) invalid(path + '.url', 'must be an absolute URL');
  const features = optional(source.features, path + '.features', readFeatures);
  return {
    id: label(source.id, path + '.id'),
    category: label(source.category, path + '.category'),
    url,
    terms: texts(source.terms, path + '.terms'),
    ...(features === undefined ? {} : { features }),
  };
}

function readSearchScore(value: unknown, path: string): SearchScore {
  const source = record(value, path);
  onlyFields(source, SEARCH_SCORE_FIELDS, path);
  return {
    top1Official: flag(source.top1Official, path + '.top1Official'),
    top3Useful: flag(source.top3Useful, path + '.top3Useful'),
    results: count(source.results, path + '.results'),
    relevant: count(source.relevant, path + '.relevant'),
    duplicates: count(source.duplicates, path + '.duplicates'),
    noise: count(source.noise, path + '.noise'),
    offSite: count(source.offSite, path + '.offSite'),
    dated: count(source.dated, path + '.dated'),
    outOfDate: count(source.outOfDate, path + '.outOfDate'),
    unknownDate: count(source.unknownDate, path + '.unknownDate'),
    characters: count(source.characters, path + '.characters'),
    evidenceIndex: source.evidenceIndex === null ? null : count(source.evidenceIndex, path + '.evidenceIndex'),
  };
}

function readFetchScore(value: unknown, path: string): FetchScore {
  const source = record(value, path);
  onlyFields(source, FETCH_SCORE_FIELDS, path);
  return {
    usable: flag(source.usable, path + '.usable'),
    matchedTerms: count(source.matchedTerms, path + '.matchedTerms'),
    termCount: count(source.termCount, path + '.termCount'),
    features: texts(source.features, path + '.features'),
    truncated: flag(source.truncated, path + '.truncated'),
    characters: count(source.characters, path + '.characters'),
    shell: flag(source.shell, path + '.shell'),
    blocked: flag(source.blocked, path + '.blocked'),
  };
}

function readRow(value: unknown, path: string): QualityRow {
  const source = record(value, path);
  onlyFields(source, ROW_FIELDS, path);
  const task = source.task;
  if (!isTask(task)) invalid(path + '.task', 'must be search, fetch or citation');
  const state = source.state;
  if (!isState(state)) invalid(path + '.state', 'must be observed, failed, unsupported, unavailable or no-candidate');
  const observation = optional(source.observation, path + '.observation', readObservation);
  const search = optional(source.search, path + '.search', readSearchScore);
  const fetch = optional(source.fetch, path + '.fetch', readFetchScore);
  const sameSource = optional(source.sameSource, path + '.sameSource', flag);
  const expectedFeatures = optional(source.expectedFeatures, path + '.expectedFeatures', texts);
  return {
    route: label(source.route, path + '.route'),
    id: label(source.id, path + '.id'),
    category: label(source.category, path + '.category'),
    task,
    state,
    ...(observation === undefined ? {} : { observation }),
    ...(search === undefined ? {} : { search }),
    ...(fetch === undefined ? {} : { fetch }),
    ...(sameSource === undefined ? {} : { sameSource }),
    ...(expectedFeatures === undefined ? {} : { expectedFeatures }),
  };
}

function readScoredSearch(value: unknown, path: string): ScoredSearch {
  const source = record(value, path);
  onlyFields(source, ['route', 'case', 'result', 'observation'], path);
  return {
    route: label(source.route, path + '.route'),
    sample: readSearchCase(source.case, path + '.case'),
    result: optional(source.result, path + '.result', readSearchResult),
    observation: readObservation(source.observation, path + '.observation'),
  };
}

function readScoredFetch(value: unknown, path: string): ScoredFetch {
  const source = record(value, path);
  onlyFields(source, ['route', 'case', 'result', 'observation'], path);
  return {
    route: label(source.route, path + '.route'),
    sample: readFetchTarget(source.case, path + '.case'),
    result: optional(source.result, path + '.result', readFetchResult),
    observation: readObservation(source.observation, path + '.observation'),
  };
}

function readFixture(value: unknown): QualityFixture {
  const source = record(value, 'fixture');
  onlyFields(source, ['search', 'fetch', 'rows'], 'fixture');
  return {
    search: source.search === undefined ? [] : items(source.search, 'fixture.search', readScoredSearch),
    fetch: source.fetch === undefined ? [] : items(source.fetch, 'fixture.fetch', readScoredFetch),
    rows: source.rows === undefined ? [] : items(source.rows, 'fixture.rows', readRow),
  };
}

function loadFixture(path: string): QualityFixture {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error('Fixture file could not be read.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/u, ''));
  } catch {
    throw new Error('Fixture file is not valid JSON.');
  }
  return readFixture(parsed);
}

function createRecorder(directory: string): Recorder {
  const rows: QualityRow[] = [];
  return {
    rows,
    save(row) {
      rows.push(row);
      appendFileSync(join(directory, 'observations.jsonl'), JSON.stringify(row) + '\n');
      console.log(row.route, row.task, row.id, row.state, row.observation?.requests ?? '-', row.observation?.ms ?? '-');
    },
  };
}

function searchObservation(
  base: { readonly route: string; readonly id: string; readonly category: string },
  sample: SearchCase,
  measured: Measured<WebSearchResult>,
): SearchObservation {
  return {
    ...base,
    task: 'search',
    state: measured.value ? 'observed' : 'failed',
    observation: measured.observation,
    search: scoreSearch(sample, measured.value),
  };
}

function fetchObservation(
  base: {
    readonly route: string;
    readonly task: 'fetch' | 'citation';
    readonly id: string;
    readonly category: string;
    readonly expectedFeatures?: readonly string[];
  },
  sample: FetchTarget,
  measured: Measured<WebFetchResult>,
): FetchObservation {
  const actual = measured.value && URL.parse(measured.value.url);
  const target = new URL(sample.url);
  const sameSource = actual
    ? actual.origin === target.origin &&
      actual.pathname.replace(/\/$/u, '') === target.pathname.replace(/\/$/u, '') &&
      actual.search === target.search
    : undefined;
  return {
    ...base,
    state: measured.value ? 'observed' : 'failed',
    observation: measured.observation,
    fetch: scoreFetch(sample, measured.value),
    sameSource,
  };
}

function checkedSelection(option: string, entries: string[], allowed: ReadonlySet<string>): Set<string> {
  for (const [index, entry] of entries.entries()) {
    if (!allowed.has(entry)) throw new Error('Unknown or unavailable ' + option + ' item ' + (index + 1));
  }
  return new Set(entries);
}

function prepareLive(): LivePlan {
  const routes = checkedSelection(
    '--routes',
    values.routes?.split(',') ?? PROVIDER_IDS.filter((id) => id !== 'zhihu-site'),
    new Set([...PROVIDER_IDS, ...modes]),
  );
  const candidates = [...searchCases, ...fetchCases.filter((row) => row.live)];
  const caseIds = candidates.map((row) => row.id);
  const selected = checkedSelection(
    '--cases',
    values.all
      ? caseIds
      : (values.cases?.split(',') ?? ['tech-ts-satisfies', 'zh-mdn-array-map', 'docs-mdn-allsettled', 'dynamic-element-plus-table-zh']),
    new Set(caseIds),
  );
  if (values.fallbacks !== undefined && !['0', '1', '5'].includes(values.fallbacks)) throw new Error('Use 0, 1 or 5.');
  const envPath = values['env-file'];
  if (values.public && envPath !== undefined) throw new Error('Use --public without --env-file.');
  const env: Record<string, string> = values.public ? {} : readEnvFile(envPath);
  if (envPath !== undefined && !Object.keys(env).length) throw new Error('The specified environment file has no readable settings.');
  const fallbacks = Number(values.fallbacks ?? 5);
  const plans = [...routes].map((route) => ({ route, ...routePlan(route, fallbacks, !!values.public) }));
  return { routes, selected, env, publicRun: values.public === true, follow: values.follow === true, fallbacks, plans };
}

async function runLive(plan: LivePlan, recorder: Recorder, directory: string): Promise<void> {
  const { routes, selected, env, fallbacks, plans } = plan;
  const save = recorder.save;
  writeFileSync(
    join(directory, 'run.json'),
    JSON.stringify(
      {
        started: new Date().toISOString(),
        node: process.version,
        routes: [...routes],
        cases: [...selected],
        searchLanguages: Object.fromEntries(searchCases.filter((row) => selected.has(row.id)).map((row) => [row.id, row.language])),
        public: plan.publicRun,
        follow: plan.follow,
        fastMaxFallbacks: fallbacks,
        plans: plans.map(({ route, provider, searchMode, fetchMode, effectiveFastFallbacks }) => ({
          route,
          provider,
          searchMode,
          fetchMode,
          effectiveFastFallbacks,
        })),
        cacheTtlMs: 1,
      },
      null,
      2,
    ),
  );

  for (const { route, config, provider } of plans) {
    const host = mountPlugin({
      config,
      credentials: {
        resolve: async (name) => {
          const value = env[name]?.trim();
          return value ? { value, source: 'env' } : undefined;
        },
      },
    });
    const search = host.search.get(provider);
    const fetch = host.fetch.get(provider);
    const read = async (sample: FetchTarget, task: 'fetch' | 'citation') => {
      const base = { route, task, id: sample.id, category: sample.category, expectedFeatures: sample.features };
      const call = fetch?.fetch;
      if (!call) return save({ ...base, state: 'unsupported' });
      if (!fetch.available() || (await fetch.ready?.(undefined)) === false) return save({ ...base, state: 'unavailable' });
      const result = await measure((signal) => call({ url: sample.url }, signal));
      save(fetchObservation(base, sample, result));
    };
    for (const sample of searchCases) {
      if (!selected.has(sample.id)) continue;
      const base = { route, id: sample.id, category: sample.category };
      const call = search?.search;
      if (!call) {
        save({ ...base, task: 'search', state: 'unsupported' });
        if (plan.follow) save({ ...base, task: 'citation', state: 'unsupported' });
        continue;
      }
      if (!search.available() || (await search.ready?.(undefined)) === false) {
        save({ ...base, task: 'search', state: 'unavailable' });
        if (plan.follow) save({ ...base, task: 'citation', state: 'unavailable' });
        continue;
      }
      const query = [
        sample.query,
        sample.site && 'site:' + sample.site,
        sample.from && 'after:' + sample.from,
        sample.to && 'before:' + sample.to,
      ]
        .filter(Boolean)
        .join(' ');
      const result = await measure((signal) => call({ query, maxResults: 5 }, signal));
      const observation = searchObservation(base, sample, result);
      save(observation);
      if (!plan.follow) continue;
      const source = observation.search.evidenceIndex === null ? undefined : result.value?.sources[observation.search.evidenceIndex];
      const target = source && URL.parse(source.url);
      if (!target || target.protocol !== 'https:' || target.username || target.password || /[?#]/u.test(target.href)) {
        save({ ...base, task: 'citation', state: fetch?.fetch ? 'no-candidate' : 'unsupported' });
        continue;
      }
      await read({ ...sample, url: target.href }, 'citation');
    }
    for (const sample of fetchCases) if (sample.live && selected.has(sample.id)) await read(sample, 'fetch');
    const detail = plans
      .map(
        (item) => item.route + ' → ' + (item.provider === 'auto' ? '搜索 ' + item.searchMode + '，抓取 ' + item.fetchMode : '单独调用来源'),
      )
      .join('。');
    writeFileSync(
      join(directory, 'report.md'),
      qualityReport(recorder.rows) +
        '\n## 本轮配置\n\n' +
        detail +
        '。\n\n快速回退设置为 ' +
        fallbacks +
        '，实际最多回退 ' +
        plans[0].effectiveFastFallbacks +
        ' 次。搜索耗时与请求数包含正文增强。两项缓存时长均按配置允许的最小值 1 ms 运行。\n',
    );
  }
  console.log('Quality observations:', recorder.rows.length);
}

function runFixture(fixture: QualityFixture, recorder: Recorder, directory: string): void {
  const save = recorder.save;
  for (const entry of fixture.search) {
    const sample = entry.sample;
    save(
      searchObservation({ route: entry.route, id: sample.id, category: sample.category }, sample, {
        value: entry.result,
        observation: entry.observation,
      }),
    );
  }
  for (const entry of fixture.fetch) {
    const sample = entry.sample;
    save(
      fetchObservation(
        { route: entry.route, task: 'fetch', id: sample.id, category: sample.category, expectedFeatures: sample.features },
        sample,
        { value: entry.result, observation: entry.observation },
      ),
    );
  }
  for (const row of fixture.rows) save(row);
  writeFileSync(
    join(directory, 'report.md'),
    qualityReport(recorder.rows) +
      '\n## 本轮配置\n\n离线夹具运行，未发起网络请求。搜索结果 ' +
      fixture.search.length +
      ' 条，抓取结果 ' +
      fixture.fetch.length +
      ' 条，观察记录 ' +
      fixture.rows.length +
      ' 条。\n',
  );
  console.log('Quality observations:', recorder.rows.length);
}

const fixturePath = values.fixture;
const fixtureMode = fixturePath !== undefined;
if (fixtureMode === (values.live === true) || !values.out)
  throw new Error('Use --live --out <new directory> or --fixture <json> --out <new directory>.');
if (fixtureMode) {
  for (const option of LIVE_OPTIONS) {
    const setting = values[option];
    if (setting === true || typeof setting === 'string') throw new Error('Use --fixture without --' + option + '.');
  }
}
if (values.all && values.cases) throw new Error('Use --live --out <new directory> and at most one of --all or --cases.');

const directory = values.out;
const run: Run = fixtureMode ? { kind: 'fixture', fixture: loadFixture(fixturePath) } : { kind: 'live', plan: prepareLive() };
mkdirSync(directory);
const recorder = createRecorder(directory);
if (run.kind === 'fixture') runFixture(run.fixture, recorder, directory);
else await runLive(run.plan, recorder, directory);
