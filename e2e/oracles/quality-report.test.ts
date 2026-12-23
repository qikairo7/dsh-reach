import { describe, expect, it } from 'vitest';
import type { FetchScore } from '../quality/fetch-cases.ts';
import type { Observation } from '../quality/measure.ts';
import { percentile, qualityReport, type QualityRow } from '../quality/report.ts';
import { searchCases } from '../quality/search-cases.ts';
import type { SearchScore } from '../quality/search-score.ts';

interface Table {
  readonly headers: string[];
  readonly rows: string[][];
}

const searchScore = (overrides: Partial<SearchScore> = {}): SearchScore => ({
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

const fetchScore = (overrides: Partial<FetchScore> = {}): FetchScore => ({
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

const observation = (overrides: Partial<Observation> = {}): Observation => ({
  ms: 100,
  requests: 1,
  services: ['alpha'],
  ...overrides,
});

const row = (overrides: Partial<QualityRow> & Pick<QualityRow, 'route' | 'id' | 'task' | 'state'>): QualityRow => ({
  category: 'fixture',
  ...overrides,
});

function parseTable(report: string, heading: string): Table {
  const lines = report.split('\n');
  const start = lines.indexOf(heading);
  if (start < 0) throw new Error('missing heading ' + heading);
  const tableLines: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('## ')) break;
    if (line.startsWith('|')) tableLines.push(line);
  }
  if (tableLines.length < 2) throw new Error('missing table under ' + heading);
  const parse = (line: string) =>
    line
      .slice(1, -1)
      .split('|')
      .map((cell) => cell.trim());
  return { headers: parse(tableLines[0]), rows: tableLines.slice(2).map(parse) };
}

function findRow(table: Table, first: string, second?: string): string[] {
  const found = table.rows.find((item) => item[0] === first && (second === undefined || item[1] === second));
  if (found === undefined) throw new Error('missing row ' + first + ' ' + (second ?? ''));
  return found;
}

function value(table: Table, rowCells: readonly string[], column: string): string {
  const index = table.headers.indexOf(column);
  if (index < 0) throw new Error('missing column ' + column);
  return rowCells[index];
}

function cell(table: Table, first: string, second: string, column: string): string {
  return value(table, findRow(table, first, second), column);
}

describe('qualityReport', () => {
  it('computes nearest-rank percentiles and returns undefined for no samples', () => {
    expect(percentile([], 0.5)).toBeUndefined();
    expect(percentile([40, 10, 30, 20], 0.5)).toBe(20);
    expect(percentile([40, 10, 30, 20], 0.95)).toBe(40);
  });

  it('distinguishes business requests, not-sent pauses, unsupported and failures with two success rates', () => {
    const rows: QualityRow[] = [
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
        search: searchScore({ top1Official: false, top3Useful: true }),
      }),
      row({
        route: 'alpha',
        task: 'search',
        id: 's3',
        state: 'observed',
        observation: observation({ ms: 150 }),
        search: searchScore(),
      }),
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
    ];
    const table = parseTable(qualityReport(rows), '## 总览');
    expect(cell(table, 'alpha', '搜索', '样本')).toBe('8');
    expect(cell(table, 'alpha', '搜索', '有效')).toBe('2');
    expect(cell(table, 'alpha', '搜索', '适用')).toBe('6');
    expect(cell(table, 'alpha', '搜索', '适用成功率')).toBe('2/6');
    expect(cell(table, 'alpha', '搜索', '有业务请求')).toBe('4');
    expect(cell(table, 'alpha', '搜索', '已发起成功率')).toBe('2/4');
    expect(cell(table, 'alpha', '搜索', '已响应')).toBe('3');
    expect(cell(table, 'alpha', '搜索', '失败（已发起）')).toBe('1');
    expect(cell(table, 'alpha', '搜索', '未出网/暂停')).toBe('2');
    expect(cell(table, 'alpha', '搜索', '不支持')).toBe('1');
    expect(cell(table, 'alpha', '搜索', '无候选')).toBe('0');
    expect(cell(table, 'alpha', '搜索', '未就绪')).toBe('1');
    expect(cell(table, 'beta', '正文', '样本')).toBe('2');
    expect(cell(table, 'beta', '正文', '有效')).toBe('1');
    expect(cell(table, 'beta', '正文', '适用')).toBe('2');
    expect(cell(table, 'beta', '正文', '适用成功率')).toBe('1/2');
    expect(cell(table, 'beta', '正文', '有业务请求')).toBe('1');
    expect(cell(table, 'beta', '正文', '已发起成功率')).toBe('1/1');
    expect(cell(table, 'beta', '正文', '无候选')).toBe('1');
    expect(cell(table, 'gamma', '正文', '适用')).toBe('0');
    expect(cell(table, 'gamma', '正文', '适用成功率')).toBe('—');
    expect(cell(table, 'gamma', '正文', '已发起成功率')).toBe('—');
  });

  it('excludes zero-request and unsupported rows from latency samples', () => {
    const rows: QualityRow[] = [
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
      row({
        route: 'alpha',
        task: 'search',
        id: 's5',
        state: 'unsupported',
        observation: observation({ ms: 5000, requests: 1 }),
      }),
    ];
    const table = parseTable(qualityReport(rows), '## 延迟、请求与成本');
    expect(cell(table, 'alpha', '搜索', '有业务请求')).toBe('2');
    expect(cell(table, 'alpha', '搜索', '总请求')).toBe('2');
    expect(cell(table, 'alpha', '搜索', '延迟样本')).toBe('2');
    expect(cell(table, 'alpha', '搜索', 'P50 ms')).toBe('100');
    expect(cell(table, 'alpha', '搜索', 'P95 ms')).toBe('300');
  });

  it('reports top1 and top3 under both denominators and labels offSite as non-expected domain', () => {
    const rows: QualityRow[] = [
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
        search: searchScore({
          results: 5,
          duplicates: 1,
          noise: 2,
          offSite: 3,
          dated: 4,
          unknownDate: 1,
          characters: 200,
        }),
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
    const report = qualityReport(rows);
    const hit = parseTable(report, '## 搜索命中');
    const alpha = findRow(hit, 'alpha');
    expect(value(hit, alpha, '适用样本')).toBe('4');
    expect(value(hit, alpha, '已发起')).toBe('3');
    expect(value(hit, alpha, '首条官方域（适用）')).toBe('1/4');
    expect(value(hit, alpha, '首条官方域（已发起）')).toBe('1/3');
    expect(value(hit, alpha, '前三条有效（适用）')).toBe('1/4');
    expect(value(hit, alpha, '前三条有效（已发起）')).toBe('1/3');
    const candidates = parseTable(report, '## 搜索候选');
    const alphaCandidates = findRow(candidates, 'alpha');
    expect(value(candidates, alphaCandidates, '返回候选')).toBe('10');
    expect(value(candidates, alphaCandidates, '相关候选')).toBe('2/10');
    expect(value(candidates, alphaCandidates, '重复候选')).toBe('2/10');
    expect(value(candidates, alphaCandidates, '低价值候选')).toBe('3/10');
    expect(value(candidates, alphaCandidates, '非期望域')).toBe('4/10');
    expect(value(candidates, alphaCandidates, '日期越界')).toBe('—');
    expect(value(candidates, alphaCandidates, '日期缺失')).toBe('2/10');
    expect(value(candidates, alphaCandidates, '字符数')).toBe('300');
    expect(candidates.headers).toContain('非期望域');
    expect(candidates.headers).not.toContain('越站');
  });

  it('limits out-of-date numerator and denominator to tasks with date ranges', () => {
    const dated = searchCases.find((item) => item.from !== undefined || item.to !== undefined);
    const undated = searchCases.find((item) => item.from === undefined && item.to === undefined);
    if (dated === undefined || undated === undefined) throw new Error('missing date fixtures');
    const rows: QualityRow[] = [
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
    const candidates = parseTable(qualityReport(rows), '## 搜索候选');
    const alpha = findRow(candidates, 'alpha');
    expect(value(candidates, alpha, '日期越界')).toBe('1/4');
    expect(value(candidates, alpha, '日期缺失')).toBe('5/112');
  });

  it('excludes the non-article sample from article rates and distinguishes rejection, false positives and timeouts', () => {
    const article = (route: string, id: string): QualityRow =>
      row({
        route,
        task: 'fetch',
        id,
        state: 'observed',
        observation: observation({ ms: 100 }),
        fetch: fetchScore({ usable: true, matchedTerms: 1, termCount: 1 }),
        sameSource: true,
      });
    const rows: QualityRow[] = [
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
    ];
    const report = qualityReport(rows);
    const overview = parseTable(report, '## 总览');
    expect(cell(overview, 'alpha', '正文', '样本')).toBe('4');
    expect(cell(overview, 'alpha', '正文', '有效')).toBe('2');
    expect(cell(overview, 'alpha', '正文', '适用')).toBe('4');
    expect(cell(overview, 'alpha', '正文', '适用成功率')).toBe('2/4');
    expect(cell(overview, 'alpha', '正文', '有业务请求')).toBe('3');
    expect(cell(overview, 'alpha', '正文', '已发起成功率')).toBe('2/3');
    expect(cell(overview, 'alpha', '正文', '未出网/暂停')).toBe('1');
    const structure = parseTable(report, '## 正文结构');
    expect(cell(structure, 'alpha', '正文', '已发起')).toBe('3');
    expect(cell(structure, 'alpha', '正文', '有效')).toBe('2');
    expect(cell(structure, 'alpha', '正文', '关键词完整度')).toBe('3/6');
    expect(cell(structure, 'alpha', '正文', '结构特征完整度')).toBe('2/3');
    expect(cell(structure, 'alpha', '正文', '请求 / 有效页')).toBe('3/2');
    const nonArticle = parseTable(report, '## 非正文样本');
    expect(value(nonArticle, findRow(nonArticle, 'alpha', '正文'), '判定')).toContain('超时');
    expect(value(nonArticle, findRow(nonArticle, 'alpha', '正文'), '判定')).toContain('不算拒绝');
    expect(value(nonArticle, findRow(nonArticle, 'beta', '正文'), '判定')).toBe('拒绝');
    expect(value(nonArticle, findRow(nonArticle, 'gamma', '正文'), '判定')).toContain('误报');
    expect(value(nonArticle, findRow(nonArticle, 'delta', '正文'), '判定')).toContain('未出网/暂停');
    expect(value(nonArticle, findRow(nonArticle, 'epsilon', '正文'), '判定')).toBe('不支持');
    expect(value(nonArticle, findRow(nonArticle, 'zeta', '正文'), '判定')).toContain('非拒绝');
    expect(value(nonArticle, findRow(nonArticle, 'eta', '正文'), '判定')).toContain('不算拒绝');
    expect(report).toContain('拒绝 1');
    expect(report).toContain('误报 1');
    expect(report).toContain('超时或上游失败 2');
    expect(report).toContain('未出网/暂停 1');
    expect(report).toContain('不支持 1');
    expect(report).toContain('其他失败 1');
    const review = parseTable(report, '## 需要复核的样本');
    expect(review.rows.flatMap((item) => item).join('\n')).not.toContain('unsupported-httpbin-png');
  });

  it('separates fetch and citation structure metrics and ignores zero-request rows in structure denominators', () => {
    const rows: QualityRow[] = [
      row({
        route: 'alpha',
        task: 'fetch',
        id: 'd1',
        category: 'dynamic',
        expectedFeatures: ['table', 'code'],
        state: 'observed',
        observation: observation({ ms: 100 }),
        fetch: fetchScore({
          usable: true,
          matchedTerms: 2,
          termCount: 2,
          features: ['table', 'code'],
          truncated: true,
          characters: 1000,
        }),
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
    const structure = parseTable(qualityReport(rows), '## 正文结构');
    expect(cell(structure, 'alpha', '正文', '已发起')).toBe('3');
    expect(cell(structure, 'alpha', '正文', '有效')).toBe('2');
    expect(cell(structure, 'alpha', '正文', '动态成功')).toBe('1/2');
    expect(cell(structure, 'alpha', '正文', '关键词完整度')).toBe('3/6');
    expect(cell(structure, 'alpha', '正文', '结构特征完整度')).toBe('3/4');
    expect(cell(structure, 'alpha', '正文', '截断')).toBe('1/3');
    expect(cell(structure, 'alpha', '正文', '空壳或登录墙')).toBe('1/3');
    expect(cell(structure, 'alpha', '正文', '地址不符')).toBe('1/3');
    expect(cell(structure, 'alpha', '正文', '请求 / 有效页')).toBe('4/2');
    expect(cell(structure, 'alpha', '正文', '正文字符')).toBe('1600');
    expect(cell(structure, 'alpha', '连续（引用）', '已发起')).toBe('1');
    expect(cell(structure, 'alpha', '连续（引用）', '有效')).toBe('1');
    expect(cell(structure, 'alpha', '连续（引用）', '动态成功')).toBe('—');
    expect(cell(structure, 'alpha', '连续（引用）', '关键词完整度')).toBe('1/2');
    expect(cell(structure, 'alpha', '连续（引用）', '结构特征完整度')).toBe('—');
    expect(cell(structure, 'alpha', '连续（引用）', '截断')).toBe('0/1');
    expect(cell(structure, 'alpha', '连续（引用）', '空壳或登录墙')).toBe('0/1');
    expect(cell(structure, 'alpha', '连续（引用）', '地址不符')).toBe('0/1');
    expect(cell(structure, 'alpha', '连续（引用）', '请求 / 有效页')).toBe('1/1');
    expect(cell(structure, 'alpha', '连续（引用）', '正文字符')).toBe('400');
  });

  it('reports request-based credit coverage, paid signals, unreported unknown, direct and not-initiated costs without guessing amounts', () => {
    const rows: QualityRow[] = [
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
    const report = qualityReport(rows);
    const table = parseTable(report, '## 延迟、请求与成本');
    expect(cell(table, 'alpha', '搜索', '成本回传')).toBe('2 credits（覆盖 2/2 请求）');
    expect(cell(table, 'alpha', '搜索', '付费回传')).toBe('0');
    expect(cell(table, 'alpha', '搜索', '免费回传')).toBe('2');
    expect(cell(table, 'alpha', '搜索', '信号未知')).toBe('0');
    expect(cell(table, 'alpha', '搜索', '未回传')).toBe('0');
    expect(cell(table, 'beta', '搜索', '成本回传')).toBe('1 credits（覆盖 1/2 请求，其余未知）');
    expect(cell(table, 'beta', '搜索', '付费回传')).toBe('0');
    expect(cell(table, 'beta', '搜索', '免费回传')).toBe('0');
    expect(cell(table, 'beta', '搜索', '信号未知')).toBe('1');
    expect(cell(table, 'beta', '搜索', '未回传')).toBe('1');
    expect(cell(table, 'gamma', '搜索', '成本回传')).toBe('未报告（未知）');
    expect(cell(table, 'gamma', '搜索', '未回传')).toBe('1');
    expect(cell(table, 'zeta', '搜索', '成本回传')).toBe('0 credits（覆盖 1/1 请求）');
    expect(cell(table, 'zeta', '搜索', '信号未知')).toBe('1');
    expect(cell(table, 'http', '正文', '成本回传')).toBe('未报告（直连）');
    expect(cell(table, 'http', '正文', '未回传')).toBe('1');
    expect(cell(table, 'delta', '正文', '成本回传')).toBe('未发起');
    expect(cell(table, 'epsilon', '正文', '成本回传')).toBe('—');
    expect(report).not.toMatch(/\b(?:USD|CNY|RMB)\b|[$¥]/u);
  });

  it('requires business requests for useful success and separates zero-request observed rows from initiated denominators', () => {
    const rows: QualityRow[] = [
      row({
        route: 'alpha',
        task: 'search',
        id: 'a1',
        state: 'failed',
        observation: observation({ ms: 100, requests: 1, failure: 'quota' }),
        search: searchScore(),
      }),
      row({
        route: 'alpha',
        task: 'search',
        id: 'a2',
        state: 'observed',
        observation: observation({ ms: 1, requests: 0 }),
        search: searchScore({
          top1Official: true,
          top3Useful: true,
          results: 5,
          relevant: 5,
          dated: 5,
          outOfDate: 5,
          unknownDate: 5,
          characters: 500,
        }),
      }),
      row({
        route: 'beta',
        task: 'search',
        id: 'b1',
        state: 'failed',
        observation: observation({ ms: 100, requests: 1, failure: 'unknown' }),
        search: searchScore(),
      }),
      row({
        route: 'beta',
        task: 'search',
        id: 'b2',
        state: 'observed',
        observation: observation({ ms: 1, requests: 0 }),
        search: searchScore({ top3Useful: true, results: 4, relevant: 4, characters: 400 }),
      }),
      row({
        route: 'beta',
        task: 'search',
        id: 'b3',
        state: 'observed',
        observation: observation({ ms: 120, requests: 1 }),
        search: searchScore({ top1Official: true, top3Useful: true, results: 2, relevant: 1, dated: 1, characters: 50 }),
      }),
    ];
    const report = qualityReport(rows);
    const overview = parseTable(report, '## 总览');
    expect(cell(overview, 'alpha', '搜索', '有效')).toBe('0');
    expect(cell(overview, 'alpha', '搜索', '适用')).toBe('2');
    expect(cell(overview, 'alpha', '搜索', '适用成功率')).toBe('0/2');
    expect(cell(overview, 'alpha', '搜索', '有业务请求')).toBe('1');
    expect(cell(overview, 'alpha', '搜索', '已发起成功率')).toBe('0/1');
    expect(cell(overview, 'alpha', '搜索', '已响应')).toBe('0');
    expect(cell(overview, 'alpha', '搜索', '零请求未验证')).toBe('1');
    expect(cell(overview, 'alpha', '搜索', '失败（已发起）')).toBe('1');
    expect(cell(overview, 'beta', '搜索', '有效')).toBe('1');
    expect(cell(overview, 'beta', '搜索', '适用')).toBe('3');
    expect(cell(overview, 'beta', '搜索', '适用成功率')).toBe('1/3');
    expect(cell(overview, 'beta', '搜索', '有业务请求')).toBe('2');
    expect(cell(overview, 'beta', '搜索', '已发起成功率')).toBe('1/2');
    expect(cell(overview, 'beta', '搜索', '已响应')).toBe('1');
    expect(cell(overview, 'beta', '搜索', '零请求未验证')).toBe('1');
    const hit = parseTable(report, '## 搜索命中');
    const alphaHit = findRow(hit, 'alpha');
    expect(value(hit, alphaHit, '适用样本')).toBe('2');
    expect(value(hit, alphaHit, '已发起')).toBe('1');
    expect(value(hit, alphaHit, '首条官方域（适用）')).toBe('0/2');
    expect(value(hit, alphaHit, '首条官方域（已发起）')).toBe('0/1');
    expect(value(hit, alphaHit, '前三条有效（适用）')).toBe('0/2');
    expect(value(hit, alphaHit, '前三条有效（已发起）')).toBe('0/1');
    const betaHit = findRow(hit, 'beta');
    expect(value(hit, betaHit, '适用样本')).toBe('3');
    expect(value(hit, betaHit, '已发起')).toBe('2');
    expect(value(hit, betaHit, '首条官方域（适用）')).toBe('1/3');
    expect(value(hit, betaHit, '首条官方域（已发起）')).toBe('1/2');
    expect(value(hit, betaHit, '前三条有效（适用）')).toBe('1/3');
    expect(value(hit, betaHit, '前三条有效（已发起）')).toBe('1/2');
    const candidates = parseTable(report, '## 搜索候选');
    const alphaCandidates = findRow(candidates, 'alpha');
    expect(value(candidates, alphaCandidates, '返回候选')).toBe('0');
    expect(value(candidates, alphaCandidates, '相关候选')).toBe('—');
    expect(value(candidates, alphaCandidates, '日期越界')).toBe('—');
    expect(value(candidates, alphaCandidates, '日期缺失')).toBe('—');
    const betaCandidates = findRow(candidates, 'beta');
    expect(value(candidates, betaCandidates, '返回候选')).toBe('2');
    expect(value(candidates, betaCandidates, '相关候选')).toBe('1/2');
    expect(value(candidates, betaCandidates, '日期缺失')).toBe('0/2');
    expect(value(candidates, betaCandidates, '字符数')).toBe('50');
    const review = parseTable(report, '## 需要复核的样本');
    expect(review.rows.some((item) => item[0] === 'alpha' && item[1] === '搜索' && item[2] === '失败（quota）' && item[4] === 'a1')).toBe(
      true,
    );
    expect(
      review.rows.some((item) => item[0] === 'alpha' && item[1] === '搜索' && item[2] === '未出网或未验证（零请求）' && item[4] === 'a2'),
    ).toBe(true);
    expect(
      review.rows.some((item) => item[0] === 'beta' && item[1] === '搜索' && item[2] === '未出网或未验证（零请求）' && item[4] === 'b2'),
    ).toBe(true);
  });

  it('counts cost coverage by requests, excludes zero-request credits and distinguishes paid signals', () => {
    const rows: QualityRow[] = [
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
    const report = qualityReport(rows);
    const table = parseTable(report, '## 延迟、请求与成本');
    expect(cell(table, 'alpha', '搜索', '有业务请求')).toBe('4');
    expect(cell(table, 'alpha', '搜索', '总请求')).toBe('5');
    expect(cell(table, 'alpha', '搜索', '延迟样本')).toBe('4');
    expect(cell(table, 'alpha', '搜索', '成本回传')).toBe('6 credits（覆盖 3/5 请求，其余未知）');
    expect(cell(table, 'alpha', '搜索', '付费回传')).toBe('1');
    expect(cell(table, 'alpha', '搜索', '免费回传')).toBe('1');
    expect(cell(table, 'alpha', '搜索', '信号未知')).toBe('1');
    expect(cell(table, 'alpha', '搜索', '未回传')).toBe('2');
    expect(cell(table, 'beta', '正文', '总请求')).toBe('2');
    expect(cell(table, 'beta', '正文', '成本回传')).toBe('1 credits（覆盖 1/2 请求，其余未知）');
    expect(cell(table, 'beta', '正文', '付费回传')).toBe('1');
    expect(cell(table, 'beta', '正文', '免费回传')).toBe('0');
    expect(cell(table, 'beta', '正文', '未回传')).toBe('1');
    expect(cell(table, 'gamma', '正文', '成本回传')).toBe('1 credits（覆盖 1/2 请求，其余未知）');
    expect(cell(table, 'gamma', '正文', '付费回传')).toBe('0');
    expect(cell(table, 'gamma', '正文', '免费回传')).toBe('1');
    expect(cell(table, 'gamma', '正文', '未回传')).toBe('1');
    expect(cell(table, 'delta', '搜索', '有业务请求')).toBe('0');
    expect(cell(table, 'delta', '搜索', '总请求')).toBe('0');
    expect(cell(table, 'delta', '搜索', '延迟样本')).toBe('0');
    expect(cell(table, 'delta', '搜索', '成本回传')).toBe('未发起');
    expect(cell(table, 'epsilon', '正文', '成本回传')).toBe('1 credits（覆盖 1/1 请求）');
    expect(cell(table, 'epsilon', '正文', '信号未知')).toBe('1');
    expect(cell(table, 'epsilon', '正文', '未回传')).toBe('0');
    expect(cell(table, 'zeta', '正文', '成本回传')).toBe('0 credits（覆盖 1/1 请求）');
    expect(cell(table, 'zeta', '正文', '免费回传')).toBe('1');
    expect(cell(table, 'zeta', '正文', '未回传')).toBe('0');
    expect(cell(table, 'eta', '正文', '成本回传')).toBe('未报告（未知）');
    expect(cell(table, 'eta', '正文', '未回传')).toBe('1');
    const overview = parseTable(report, '## 总览');
    expect(cell(overview, 'alpha', '搜索', '有效')).toBe('4');
    expect(cell(overview, 'alpha', '搜索', '适用成功率')).toBe('4/5');
    expect(cell(overview, 'alpha', '搜索', '已发起成功率')).toBe('4/4');
    expect(cell(overview, 'alpha', '搜索', '零请求未验证')).toBe('1');
    const nonArticle = parseTable(report, '## 非正文样本');
    const theta = findRow(nonArticle, 'theta', '正文');
    expect(value(nonArticle, theta, '判定')).toBe('误报（返回内容）');
    expect(value(nonArticle, theta, '成本')).toBe('1 credits（覆盖 1/2 请求，其余未知，免费）');
    const iota = findRow(nonArticle, 'iota', '正文');
    expect(value(nonArticle, iota, '判定')).toContain('未出网/未验证');
    expect(value(nonArticle, iota, '成本')).toBe('未发起');
    expect(report).not.toContain('99 credits');
    expect(report).not.toContain('105 credits');
    expect(report).not.toMatch(/\b(?:USD|CNY|RMB)\b|[$¥]/u);
  });

  it('aggregates per-request usage arrays, prefers them over legacy credits and counts coverage and paid signals by request', () => {
    const rows: QualityRow[] = [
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
        observation: observation({
          ms: 200,
          requests: 3,
          usage: [{ credits: 1, paid: true }, { credits: 0 }],
        }),
        search: searchScore({ top3Useful: true }),
      }),
      row({
        route: 'alpha',
        task: 'search',
        id: 'a3',
        state: 'observed',
        observation: observation({
          ms: 300,
          requests: 1,
          credits: 2,
          paid: false,
          usage: [],
        }),
        search: searchScore({ top3Useful: true }),
      }),
      row({
        route: 'alpha',
        task: 'search',
        id: 'a4',
        state: 'observed',
        observation: observation({
          ms: 1,
          requests: 0,
          credits: 50,
          paid: true,
          usage: [{ credits: 50, paid: true }],
        }),
        search: searchScore({ top3Useful: true }),
      }),
      row({
        route: 'alpha',
        task: 'search',
        id: 'a5',
        state: 'observed',
        observation: observation({
          ms: 400,
          requests: 1,
          usage: [{ credits: 0, paid: false }],
        }),
        search: searchScore({ top3Useful: true }),
      }),
      row({
        route: 'alpha',
        task: 'search',
        id: 'a6',
        state: 'observed',
        observation: observation({
          ms: 500,
          requests: 2,
          usage: [{ credits: 1 }, { credits: 1 }],
        }),
        search: searchScore({ top3Useful: true }),
      }),
    ];
    const report = qualityReport(rows);
    const table = parseTable(report, '## 延迟、请求与成本');
    expect(cell(table, 'alpha', '搜索', '有业务请求')).toBe('5');
    expect(cell(table, 'alpha', '搜索', '总请求')).toBe('9');
    expect(cell(table, 'alpha', '搜索', '成本回传')).toBe('7 credits（覆盖 8/9 请求，其余未知）');
    expect(cell(table, 'alpha', '搜索', '付费回传')).toBe('2');
    expect(cell(table, 'alpha', '搜索', '免费回传')).toBe('3');
    expect(cell(table, 'alpha', '搜索', '信号未知')).toBe('3');
    expect(cell(table, 'alpha', '搜索', '未回传')).toBe('1');
    expect(report).not.toContain('99 credits');
    expect(report).not.toContain('101 credits');
    expect(report).not.toMatch(/\b(?:USD|CNY|RMB)\b|[$¥]/u);
  });

  it('excludes no-candidate observations from requests, latency, cost and search metrics, and keeps direct credits without paid unknown', () => {
    const rows: QualityRow[] = [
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
        observation: observation({
          ms: 100,
          requests: 1,
          credits: 5,
          paid: true,
          usage: [{ credits: 5, paid: true }],
        }),
        search: searchScore({
          top1Official: true,
          top3Useful: true,
          results: 10,
          relevant: 10,
          dated: 10,
          outOfDate: 10,
          characters: 500,
        }),
      }),
      row({
        route: 'epsilon',
        task: 'fetch',
        id: 'unsupported-httpbin-png',
        category: 'unsupported',
        state: 'no-candidate',
        observation: observation({
          ms: 100,
          requests: 1,
          credits: 5,
          paid: true,
          usage: [{ credits: 5, paid: true }],
        }),
        fetch: fetchScore({ characters: 98 }),
      }),
    ];
    const report = qualityReport(rows);
    const table = parseTable(report, '## 延迟、请求与成本');
    expect(cell(table, 'http', '正文', '有业务请求')).toBe('1');
    expect(cell(table, 'http', '正文', '总请求')).toBe('2');
    expect(cell(table, 'http', '正文', '延迟样本')).toBe('1');
    expect(cell(table, 'http', '正文', '成本回传')).toBe('0 credits（覆盖 1/2 请求，其余未知）');
    expect(cell(table, 'http', '正文', '付费回传')).toBe('0');
    expect(cell(table, 'http', '正文', '免费回传')).toBe('0');
    expect(cell(table, 'http', '正文', '信号未知')).toBe('1');
    expect(cell(table, 'http', '正文', '未回传')).toBe('1');
    expect(cell(table, 'delta', '搜索', '有业务请求')).toBe('0');
    expect(cell(table, 'delta', '搜索', '总请求')).toBe('0');
    expect(cell(table, 'delta', '搜索', '延迟样本')).toBe('0');
    expect(cell(table, 'delta', '搜索', '成本回传')).toBe('未发起');
    expect(cell(table, 'delta', '搜索', '付费回传')).toBe('0');
    expect(cell(table, 'delta', '搜索', '未回传')).toBe('0');
    const overview = parseTable(report, '## 总览');
    expect(cell(overview, 'delta', '搜索', '样本')).toBe('1');
    expect(cell(overview, 'delta', '搜索', '有效')).toBe('0');
    expect(cell(overview, 'delta', '搜索', '适用')).toBe('1');
    expect(cell(overview, 'delta', '搜索', '适用成功率')).toBe('0/1');
    expect(cell(overview, 'delta', '搜索', '有业务请求')).toBe('0');
    expect(cell(overview, 'delta', '搜索', '已发起成功率')).toBe('—');
    expect(cell(overview, 'delta', '搜索', '无候选')).toBe('1');
    const hit = parseTable(report, '## 搜索命中');
    const deltaHit = findRow(hit, 'delta');
    expect(value(hit, deltaHit, '适用样本')).toBe('1');
    expect(value(hit, deltaHit, '已发起')).toBe('0');
    expect(value(hit, deltaHit, '首条官方域（适用）')).toBe('0/1');
    expect(value(hit, deltaHit, '前三条有效（适用）')).toBe('0/1');
    const candidates = parseTable(report, '## 搜索候选');
    const deltaCandidates = findRow(candidates, 'delta');
    expect(value(candidates, deltaCandidates, '返回候选')).toBe('0');
    expect(value(candidates, deltaCandidates, '相关候选')).toBe('—');
    expect(value(candidates, deltaCandidates, '日期越界')).toBe('—');
    const nonArticle = parseTable(report, '## 非正文样本');
    const epsilon = findRow(nonArticle, 'epsilon', '正文');
    expect(value(nonArticle, epsilon, '判定')).toBe('无候选');
    expect(value(nonArticle, epsilon, '请求')).toBe('0');
    expect(value(nonArticle, epsilon, '成本')).toBe('—');
    expect(report).not.toContain('5 credits');
  });

  it('aggregates multi-request usage for non-article samples and keeps unreported requests unknown', () => {
    const rows: QualityRow[] = [
      row({
        route: 'theta',
        task: 'fetch',
        id: 'unsupported-httpbin-png',
        category: 'unsupported',
        state: 'observed',
        observation: observation({
          ms: 100,
          requests: 3,
          usage: [{ credits: 1, paid: true }, { credits: 0, paid: false }, { credits: 0 }],
        }),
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
    const report = qualityReport(rows);
    const nonArticle = parseTable(report, '## 非正文样本');
    const theta = findRow(nonArticle, 'theta', '正文');
    expect(value(nonArticle, theta, '成本')).toBe('1 credits（覆盖 3/3 请求，付费 1，免费 1，信号未知 1）');
    const iota = findRow(nonArticle, 'iota', '正文');
    expect(value(nonArticle, iota, '判定')).toBe('拒绝');
    expect(value(nonArticle, iota, '成本')).toBe('1 credits（覆盖 1/2 请求，其余未知，免费）');
  });

  it('excludes zero-request observed rows from date out-of-range denominators', () => {
    const dated = searchCases.find((item) => item.from !== undefined || item.to !== undefined);
    if (dated === undefined) throw new Error('missing date fixture');
    const rows: QualityRow[] = [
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
    const candidates = parseTable(qualityReport(rows), '## 搜索候选');
    const alpha = findRow(candidates, 'alpha');
    expect(value(candidates, alpha, '返回候选')).toBe('6');
    expect(value(candidates, alpha, '日期越界')).toBe('1/4');
    expect(value(candidates, alpha, '日期缺失')).toBe('2/6');
  });

  it('groups review samples by reason and keeps raw URLs, bodies and keys out of the report', () => {
    const rows: QualityRow[] = [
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
      row({
        route: 'alpha',
        task: 'search',
        id: 's3',
        state: 'observed',
        observation: observation({ ms: 100 }),
        search: searchScore(),
      }),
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
    const report = qualityReport(rows);
    const table = parseTable(report, '## 需要复核的样本');
    expect(value(table, findRow(table, 'alpha', '搜索'), '原因')).toBe('失败（quota，HTTP 429）');
    const reviewRows = table.rows.filter((item) => item[0] === 'alpha' && item[1] === '搜索' && item[2] === '失败（quota，HTTP 429）');
    expect(reviewRows.length).toBe(1);
    expect(reviewRows[0][3]).toBe('2');
    expect(reviewRows[0][4]).toBe('s1、s2');
    expect(table.rows.some((item) => item[2] === '未命中' && item[4] === 's3')).toBe(true);
    expect(table.rows.some((item) => item[1] === '正文' && item[2] === '登录墙或拦截' && item[4] === 'f2')).toBe(true);
    expect(table.rows.some((item) => item[1] === '正文' && item[2] === '地址不符' && item[4] === 'f3')).toBe(true);
    expect(table.rows.some((item) => item[1] === '连续（引用）' && item[2] === '无候选' && item[4] === 'c1')).toBe(true);
    expect(table.rows.some((item) => item[4] === 'u1')).toBe(false);
    expect(report).not.toContain('https://');
    expect(report).not.toContain('Bearer');
    expect(report).not.toContain('token=');
    expect(report).not.toContain('apiKey');
  });
});
