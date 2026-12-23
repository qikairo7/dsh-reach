import { closeSync, openSync, readSync, statSync, type Stats } from 'node:fs';
import { TextDecoder } from 'node:util';

import type { FetchScore } from '../../e2e/quality/fetch-cases.ts';
import type { Observation } from '../../e2e/quality/measure.ts';
import { qualityReport, type QualityRow as ReportQualityRow } from '../../e2e/quality/report.ts';
import type { SearchScore } from '../../e2e/quality/search-score.ts';
import { PROVIDER_IDS } from '../../src/catalog.ts';
import { BASE_CSS, escapeHtml } from './native-shell.ts';

export type QualityTask = ReportQualityRow['task'];
export type QualityState = ReportQualityRow['state'];

export interface QualityData {
  readonly rows: readonly ReportQualityRow[];
}

export interface QualityPageOptions {
  readonly base: string;
  readonly head: string;
  readonly observations: string;
}

export interface QualityRenderOptions {
  readonly base: string;
  readonly head: string;
  readonly data: QualityData;
}

interface ReportTable {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

const MODE_IDS: readonly string[] = ['fast', 'auto', 'quality'];
const TASKS: readonly QualityTask[] = ['search', 'fetch', 'citation'];
const STATES: readonly QualityState[] = ['observed', 'failed', 'unsupported', 'unavailable', 'no-candidate'];
const ALLOWED_ROUTES: ReadonlySet<string> = new Set([...PROVIDER_IDS, ...MODE_IDS]);
const TASK_SET: ReadonlySet<string> = new Set(TASKS);
const STATE_SET: ReadonlySet<string> = new Set(STATES);
const TEXT_HEADERS: ReadonlySet<string> = new Set(['来源或模式', '任务', '成本回传', '状态', '判定', '依据', '成本']);
const FAILURE_CODES = new Set(['auth', 'quota', 'bot-wall', 'transient', 'deadline', 'invalid-response', 'unknown']);

type ObservationUsage = NonNullable<Observation['usage']>[number];

function invalidData(): Error {
  return new Error('Invalid observations data');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTask(value: unknown): value is QualityTask {
  return typeof value === 'string' && TASK_SET.has(value);
}

function isState(value: unknown): value is QualityState {
  return typeof value === 'string' && STATE_SET.has(value);
}

function readTask(value: unknown): QualityTask {
  if (!isTask(value)) throw invalidData();
  return value;
}

function readState(value: unknown): QualityState {
  if (!isState(value)) throw invalidData();
  return value;
}

function readNonNegative(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) throw invalidData();
  return value;
}

function readCount(value: unknown): number {
  const number = readNonNegative(value);
  if (!Number.isInteger(number)) throw invalidData();
  return number;
}

function readBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw invalidData();
  return value;
}

function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  return readBoolean(value);
}

function readOptionalString(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw invalidData();
  return value;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) throw invalidData();
  const items: readonly unknown[] = value;
  const strings: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') throw invalidData();
    strings.push(item);
  }
  return strings;
}

function readOptionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  return readStringArray(value);
}

function readEvidenceIndex(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  return readCount(value);
}

function readUsage(value: unknown, requests: number): NonNullable<Observation['usage']> {
  if (!Array.isArray(value) || value.length === 0 || value.length > requests) throw invalidData();
  const items: readonly unknown[] = value;
  const usage: ObservationUsage[] = [];
  for (const item of items) {
    if (!isRecord(item)) throw invalidData();
    const credits = readNonNegative(item.credits);
    const paid = readOptionalBoolean(item.paid);
    usage.push({ credits, ...(paid === undefined ? {} : { paid }) });
  }
  return usage;
}

function readObservation(value: unknown): Observation | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalidData();
  const ms = readNonNegative(value.ms);
  const requests = readCount(value.requests);
  const measured = {
    ms,
    requests,
    services: [],
    ...(typeof value.failure === 'string' && FAILURE_CODES.has(value.failure) ? { failure: value.failure } : {}),
    ...(typeof value.status === 'number' && Number.isInteger(value.status) && value.status >= 100 && value.status <= 599
      ? { status: value.status }
      : {}),
  };
  if (value.usage !== undefined) {
    if (Object.hasOwn(value, 'credits') || Object.hasOwn(value, 'paid')) throw invalidData();
    return { ...measured, usage: readUsage(value.usage, requests) };
  }
  const credits = value.credits === undefined ? undefined : readNonNegative(value.credits);
  const paid = readOptionalBoolean(value.paid);
  return {
    ...measured,
    ...(credits === undefined ? {} : { credits }),
    ...(paid === undefined ? {} : { paid }),
  };
}

function readSearch(value: unknown): SearchScore | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalidData();
  return {
    top1Official: readBoolean(value.top1Official),
    top3Useful: readBoolean(value.top3Useful),
    results: readCount(value.results),
    relevant: readCount(value.relevant),
    duplicates: readCount(value.duplicates),
    noise: readCount(value.noise),
    offSite: readCount(value.offSite),
    dated: readCount(value.dated),
    outOfDate: readCount(value.outOfDate),
    unknownDate: readCount(value.unknownDate),
    characters: readCount(value.characters),
    evidenceIndex: readEvidenceIndex(value.evidenceIndex),
  };
}

function readFetch(value: unknown): FetchScore | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalidData();
  return {
    usable: readBoolean(value.usable),
    matchedTerms: readCount(value.matchedTerms),
    termCount: readCount(value.termCount),
    features: readStringArray(value.features),
    truncated: readBoolean(value.truncated),
    characters: readCount(value.characters),
    shell: readBoolean(value.shell),
    blocked: readBoolean(value.blocked),
  };
}

function readRow(value: unknown): ReportQualityRow {
  if (!isRecord(value)) throw invalidData();
  const route = value.route;
  if (typeof route !== 'string' || !ALLOWED_ROUTES.has(route)) throw new Error('Unknown route');
  const task = readTask(value.task);
  const state = readState(value.state);
  if (state === 'no-candidate' && Object.hasOwn(value, 'observation')) throw invalidData();
  const id = readOptionalString(value.id) ?? '';
  const category = readOptionalString(value.category) ?? '';
  const observation = readObservation(value.observation);
  const search = readSearch(value.search);
  const fetch = readFetch(value.fetch);
  const sameSource = readOptionalBoolean(value.sameSource);
  const expectedFeatures = readOptionalStringArray(value.expectedFeatures);
  if ((state === 'observed' || state === 'failed') && observation === undefined) throw invalidData();
  return {
    route,
    id,
    category,
    task,
    state,
    ...(observation === undefined ? {} : { observation }),
    ...(search === undefined ? {} : { search }),
    ...(fetch === undefined ? {} : { fetch }),
    ...(sameSource === undefined ? {} : { sameSource }),
    ...(expectedFeatures === undefined ? {} : { expectedFeatures }),
  };
}

function readStats(filePath: string): Stats {
  try {
    return statSync(filePath);
  } catch {
    throw new Error('Observations file could not be read');
  }
}

function* observationLines(filePath: string) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunk = Buffer.alloc(64 * 1024);
  let pending = '';
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    for (;;) {
      const length = readSync(fd, chunk, 0, chunk.length, null);
      if (!length) break;
      const lines = (pending + decoder.decode(chunk.subarray(0, length), { stream: true })).split('\n');
      pending = lines.pop() ?? '';
      yield* lines;
    }
    yield pending + decoder.decode();
  } catch (error) {
    if (error instanceof TypeError) throw new Error('Invalid observations JSON');
    throw new Error('Observations file could not be read');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function loadQualityObservations(filePath: string): QualityData {
  if (!readStats(filePath).isFile()) throw new Error('Observations file must be a regular file');
  const rows: ReportQualityRow[] = [];
  for (const line of observationLines(filePath)) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error('Invalid observations JSON');
    }
    rows.push(readRow(parsed));
  }
  if (rows.length === 0) throw new Error('Observations file is empty');
  return { rows };
}

function parseReportTable(report: string, heading: string): ReportTable | undefined {
  const lines = report.split('\n');
  const start = lines.indexOf(heading);
  if (start < 0) return undefined;
  const tableLines: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('|')) {
      tableLines.push(line);
      continue;
    }
    if (tableLines.length > 0 || line.startsWith('## ')) break;
  }
  if (tableLines.length < 2) return undefined;
  const parseLine = (line: string): string[] => {
    if (!line.endsWith('|')) throw new Error('Quality report table is malformed');
    return line
      .slice(1, -1)
      .split('|')
      .map((cell) => cell.trim());
  };
  const headers = parseLine(tableLines[0]);
  const rows = tableLines.slice(2).map(parseLine);
  for (const row of rows) {
    if (row.length !== headers.length) throw new Error('Quality report table is malformed');
  }
  return { headers, rows };
}

function requireReportTable(report: string, heading: string): ReportTable {
  const table = parseReportTable(report, heading);
  if (table === undefined) throw new Error('Quality report table is missing');
  return table;
}

function taskKey(label: string): QualityTask {
  if (label === '搜索') return 'search';
  if (label === '正文') return 'fetch';
  if (label === '连续（引用）') return 'citation';
  throw new Error('Unexpected quality report task');
}

function renderReportTable(name: string, titleId: string, table: ReportTable): string {
  const hasTaskColumn = table.headers[1] === '任务';
  const headerHtml = table.headers
    .map((header, index) => `<th scope="col"${index > 0 && !TEXT_HEADERS.has(header) ? ' class="num"' : ''}>${escapeHtml(header)}</th>`)
    .join('');
  const bodyHtml =
    table.rows.length === 0
      ? `<tr><td class="empty" colspan="${table.headers.length}">无适用样本</td></tr>`
      : table.rows
          .map((row) => {
            const route = row[0];
            const task: QualityTask = hasTaskColumn ? taskKey(row[1]) : 'search';
            const cells = row
              .map((cell, index) => {
                const header = table.headers[index];
                const numeric = index > 0 && !TEXT_HEADERS.has(header);
                return `<td${numeric ? ' class="num"' : ''}>${escapeHtml(cell)}</td>`;
              })
              .join('');
            return `<tr data-route="${escapeHtml(route)}" data-task="${task}">${cells}</tr>`;
          })
          .join('');
  return `<div class="table-wrap" tabindex="0" role="region" aria-labelledby="${titleId}"><table data-table="${name}" aria-labelledby="${titleId}"><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`;
}

const QUALITY_CSS = `
.report{max-width:1280px;grid-template-columns:minmax(0,1fr)}
.page-header,.section,.section-head,.footer{display:grid;gap:8px;min-width:0}
.page-header,.section{border-bottom:1px solid var(--line-subtle);padding-bottom:16px}
.facts,.revisions,nav{display:flex;align-items:baseline;flex-wrap:wrap;gap:8px 24px}
.facts div,.revisions div{display:flex;flex-wrap:wrap;gap:4px 8px;min-width:0}
dt,.note,.footer,.empty{color:var(--muted)}
dd,td:first-child{color:var(--fg);font-weight:500}
.revisions dd{font-family:var(--font-mono);font-size:14px}
h2{scroll-margin-top:12px}
.defs{margin:0;padding-left:20px;max-width:104ch}
.defs li+li{margin-top:4px}
th,td{white-space:nowrap;font-variant-numeric:tabular-nums}
th:first-child,td:first-child{position:sticky;left:0;box-shadow:1px 0 var(--line)}
td:first-child{background:var(--card)}
.num{text-align:right}
.empty{padding:12px;text-align:center}
@media(forced-colors:active){th:first-child,td:first-child{border-right:1px solid CanvasText}}
@media print{.table-wrap{overflow:visible}th,td{white-space:normal;overflow-wrap:anywhere}}
`;

export function renderQualityPage({ base, head, data }: QualityRenderOptions): string {
  const report = qualityReport(data.rows);
  const nonArticleTable = parseReportTable(report, '## 非正文样本');
  const nonArticleCount = nonArticleTable === undefined ? 0 : nonArticleTable.rows.length;
  const controls = nonArticleTable
    ? `<section class="section" aria-labelledby="control-title">
<div class="section-head"><h2 id="control-title">非正文对照</h2><p class="note">图片等对照样本单独列出。超时、凭据或额度不足都不能证明已正确拒绝非正文。</p></div>
${renderReportTable('control', 'control-title', nonArticleTable)}
</section>`
    : '';
  const metricCount = data.rows.length - nonArticleCount;
  const routeCount = new Set(data.rows.map((row) => row.route)).size;
  const taskCount = new Set(data.rows.map((row) => row.task)).size;
  const overviewTable = renderReportTable('overview', 'overview-title', requireReportTable(report, '## 总览'));
  const latencyTable = renderReportTable('latency', 'latency-title', requireReportTable(report, '## 延迟、请求与成本'));
  const searchHitTable = renderReportTable('search-hit', 'search-hit-title', requireReportTable(report, '## 搜索命中'));
  const searchCandidateTable = renderReportTable('search-candidates', 'search-candidates-title', requireReportTable(report, '## 搜索候选'));
  const articleTable = renderReportTable('article', 'article-title', requireReportTable(report, '## 正文结构'));

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'">
<title>联网质量观察摘要 · 本地预览</title>
<style>${BASE_CSS}${QUALITY_CSS}</style>
</head>
<body>
<a class="skip-link" href="#main">跳到正文</a>
<main class="report page-main" id="main" tabindex="-1">
<header class="page-header">
<div class="row"><p class="kicker">PR Artifacts · 本地预览</p><a href="./review-summary.md">返回审查摘要</a></div>
<h1>联网质量观察摘要</h1>
<p class="muted">本地手动网络观察。观测未绑定提交，不能证明精确提交的 CI 成功，也不是 GitHub 云端 PR 工件。</p>
<dl class="facts">
<div><dt>观察范围</dt><dd>${data.rows.length} 条记录 · ${routeCount} 个路由 · ${taskCount} 类任务</dd></div>
<div><dt>纳入汇总</dt><dd>${metricCount} 条</dd></div>
<div><dt>已排除非正文样本</dt><dd>${nonArticleCount} 条</dd></div>
</dl>
<nav aria-label="报告目录">
<a href="#overview-title">总览</a>
<a href="#latency-title">延迟、请求与成本</a>
<a href="#search-hit-title">搜索命中</a>
<a href="#search-candidates-title">搜索候选</a>
<a href="#article-title">正文结构</a>
${controls ? '<a href="#control-title">非正文对照</a>' : ''}
<a href="#method-title">统计口径</a>
</nav>
</header>
<section class="section" aria-labelledby="overview-title">
<div class="section-head"><h2 id="overview-title">总览</h2><p class="note">按来源或模式比较每类任务。比率列出命中数和样本总数，未发出请求的样本不算命中。</p></div>
${overviewTable}
</section>
<section class="section" aria-labelledby="latency-title">
<div class="section-head"><h2 id="latency-title">延迟、请求与成本</h2><p class="note">仅统计发出业务请求的样本。用量按请求汇总，未回传的费用记为未知，直连单列。</p></div>
${latencyTable}
</section>
<section class="section" aria-labelledby="search-hit-title">
<div class="section-head"><h2 id="search-hit-title">搜索命中</h2><p class="note">首条结果来自官方域名，不代表它满足关键词或日期要求。判断前三条结果是否有效时还要核对这些条件。</p></div>
${searchHitTable}
</section>
<section class="section" aria-labelledby="search-candidates-title">
<div class="section-head"><h2 id="search-candidates-title">搜索候选</h2><p class="note">只统计已发出请求的搜索任务。非期望域表示结果不在预期域名或指定站点内。仅对指定日期范围的任务统计日期越界。</p></div>
${searchCandidateTable}
</section>
<section class="section" aria-labelledby="article-title">
<div class="section-head"><h2 id="article-title">正文结构</h2><p class="note">已排除非正文样本 ${nonArticleCount} 条。截断、空壳或登录墙、地址不符均按已响应页计算。每个有效页的请求数包含失败请求。</p></div>
${articleTable}
</section>
${controls}
<section class="section" aria-labelledby="method-title">
<h2 id="method-title" tabindex="-1">统计口径</h2>
<ul class="defs">
<li>适用样本排除不支持和未就绪的任务。已发起样本包括实际发出请求后成功响应或失败的任务。两种成功率分别以适用样本和已发起样本为分母。</li>
<li>未发出请求的观察不计入有效或已响应样本。延迟按已发起样本的耗时计算，分位数采用最近秩法。</li>
<li>每条用量记录只覆盖一次请求，按实际回传的 credits 合计。兼容旧版单笔记录，按 paid 标记区分付费、免费和未知。没有回传时不推算金额或点数。</li>
<li>正文命中要求成功返回、地址一致、至少命中一个期望词，且未识别为空壳或访问限制。代码和表格另计。需要完整示例时请复核原文。</li>
</ul>
</section>
<footer class="footer">
<dl class="revisions">
<div><dt>本地预览 base</dt><dd>${escapeHtml(base)}</dd></div>
<div><dt>本地预览 head</dt><dd>${escapeHtml(head)}</dd></div>
</dl>
<p>本页不加载脚本或远程资源，不授予合并、发布或权限变更。</p>
</footer>
</main>
</body>
</html>
`;
}

export function createQualityPage({ base, head, observations }: QualityPageOptions): string {
  return renderQualityPage({ base, head, data: loadQualityObservations(observations) });
}
