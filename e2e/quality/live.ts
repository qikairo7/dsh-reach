import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { PROVIDER_IDS } from '../../src/catalog.ts';
import { modes, routePlan } from './plan.ts';
import { mountPlugin } from '../contracts/helpers/apply-host.ts';
import { readEnvFile } from '../lib/harness.ts';
import { fetchCases, scoreFetch, type FetchTarget } from './fetch-cases.ts';
import { searchCases } from './search-cases.ts';
import { scoreSearch } from './search-score.ts';
import { qualityReport, type QualityRow } from './report.ts';
import { measure } from './measure.ts';

const { values } = parseArgs({
  options: {
    live: { type: 'boolean' },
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
if (!values.live || !values.out || (values.all && values.cases))
  throw new Error('Use --live --out <new directory> and at most one of --all or --cases.');
function checkedSelection(option: string, entries: string[], allowed: ReadonlySet<string>) {
  for (const [index, entry] of entries.entries()) {
    if (!allowed.has(entry)) throw new Error('Unknown or unavailable ' + option + ' item ' + (index + 1));
  }
  return new Set(entries);
}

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
const directory = values.out;
const envPath = values['env-file'];
if (values.public && envPath !== undefined) throw new Error('Use --public without --env-file.');
const env: Record<string, string> = values.public ? {} : readEnvFile(envPath);
if (envPath !== undefined && !Object.keys(env).length) throw new Error('The specified environment file has no readable settings.');
mkdirSync(directory);
const rows: QualityRow[] = [];
const fallbacks = Number(values.fallbacks ?? 5);
const plans = [...routes].map((route) => ({ route, ...routePlan(route, fallbacks, !!values.public) }));
const save = (row: QualityRow) => {
  rows.push(row);
  appendFileSync(join(directory, 'observations.jsonl'), JSON.stringify(row) + '\n');
  console.log(row.route, row.task, row.id, row.state, row.observation?.requests ?? '-', row.observation?.ms ?? '-');
};
writeFileSync(
  join(directory, 'run.json'),
  JSON.stringify(
    {
      started: new Date().toISOString(),
      node: process.version,
      routes: [...routes],
      cases: [...selected],
      searchLanguages: Object.fromEntries(searchCases.filter((row) => selected.has(row.id)).map((row) => [row.id, row.language])),
      public: !!values.public,
      follow: !!values.follow,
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
    const score = scoreFetch(sample, result.value);
    const actual = result.value && URL.parse(result.value.url);
    const target = new URL(sample.url);
    const sameSource = actual
      ? actual.origin === target.origin &&
        actual.pathname.replace(/\/$/u, '') === target.pathname.replace(/\/$/u, '') &&
        actual.search === target.search
      : undefined;
    save({ ...base, state: result.value ? 'observed' : 'failed', observation: result.observation, fetch: score, sameSource });
  };
  for (const sample of searchCases) {
    if (!selected.has(sample.id)) continue;
    const base = { route, id: sample.id, category: sample.category };
    const call = search?.search;
    if (!call) {
      save({ ...base, task: 'search', state: 'unsupported' });
      if (values.follow) save({ ...base, task: 'citation', state: 'unsupported' });
      continue;
    }
    if (!search.available() || (await search.ready?.(undefined)) === false) {
      save({ ...base, task: 'search', state: 'unavailable' });
      if (values.follow) save({ ...base, task: 'citation', state: 'unavailable' });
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
    const score = scoreSearch(sample, result.value);
    save({ ...base, task: 'search', state: result.value ? 'observed' : 'failed', observation: result.observation, search: score });
    if (!values.follow) continue;
    const source = score.evidenceIndex === null ? undefined : result.value?.sources[score.evidenceIndex];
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
      (plan) => plan.route + ' → ' + (plan.provider === 'auto' ? '搜索 ' + plan.searchMode + '，抓取 ' + plan.fetchMode : '单独调用来源'),
    )
    .join('。');
  writeFileSync(
    join(directory, 'report.md'),
    qualityReport(rows) +
      '\n## 本轮配置\n\n' +
      detail +
      '。\n\n快速回退设置为 ' +
      fallbacks +
      '，实际最多回退 ' +
      plans[0].effectiveFastFallbacks +
      ' 次。搜索耗时与请求数包含正文增强。两项缓存时长均按配置允许的最小值 1 ms 运行。\n',
  );
}
console.log('Quality observations:', rows.length);
