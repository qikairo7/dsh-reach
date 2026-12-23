import { searchCases } from './search-cases.ts';
import type { FetchScore } from './fetch-cases.ts';
import type { Observation } from './measure.ts';
import type { SearchScore } from './search-score.ts';

export interface QualityRow {
  readonly route: string;
  readonly id: string;
  readonly category: string;
  readonly task: 'search' | 'fetch' | 'citation';
  readonly state: 'observed' | 'failed' | 'unsupported' | 'unavailable' | 'no-candidate';
  readonly observation?: Observation;
  readonly search?: SearchScore;
  readonly fetch?: FetchScore;
  readonly sameSource?: boolean;
  readonly expectedFeatures?: readonly string[];
}

const DATE_CONSTRAINED_IDS = new Set(
  searchCases.filter((sample) => sample.from !== undefined || sample.to !== undefined).map((sample) => sample.id),
);
const NON_ARTICLE_ID = 'unsupported-httpbin-png';
const DIRECT_ROUTE = 'http';
const REJECTION_STATUSES = new Set([400, 406, 415, 422]);

type NonArticleKind = 'reject' | 'false-positive' | 'timeout' | 'not-sent' | 'unsupported' | 'failure' | 'unavailable' | 'no-candidate';

interface NonArticleOutcome {
  readonly kind: NonArticleKind;
  readonly verdict: string;
  readonly evidence: string;
}

interface ReviewGroup {
  readonly route: string;
  readonly task: QualityRow['task'];
  readonly reason: string;
  readonly ids: string[];
}

export function percentile(values: number[], p: number): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1];
}

function ratio(n: number, d: number): string {
  return d ? n + '/' + d : '—';
}

function groupRows(rows: readonly QualityRow[], key: (row: QualityRow) => string): QualityRow[][] {
  const groups = new Map<string, QualityRow[]>();
  for (const row of rows) {
    const name = key(row);
    const group = groups.get(name);
    if (group === undefined) groups.set(name, [row]);
    else group.push(row);
  }
  return [...groups.values()];
}

function taskLabel(task: QualityRow['task']): string {
  if (task === 'search') return '搜索';
  if (task === 'citation') return '连续（引用）';
  return '正文';
}

function stateLabel(state: QualityRow['state']): string {
  if (state === 'observed') return '已响应';
  if (state === 'failed') return '失败';
  if (state === 'unsupported') return '不支持';
  if (state === 'unavailable') return '未就绪';
  return '无候选';
}

function isNonArticle(row: QualityRow): boolean {
  return row.task === 'fetch' && (row.id === NON_ARTICLE_ID || row.category === 'unsupported');
}

function isResponded(row: QualityRow): boolean {
  return row.state === 'observed' && requestsOf(row) > 0;
}

function isUseful(row: QualityRow): boolean {
  if (!isResponded(row)) return false;
  if (row.task === 'search') return row.search?.top3Useful === true;
  return row.fetch?.usable === true && row.sameSource === true;
}

function isApplicable(row: QualityRow): boolean {
  return row.state !== 'unsupported' && row.state !== 'unavailable';
}

function requestsOf(row: QualityRow): number {
  return row.observation?.requests ?? 0;
}

function isInitiated(row: QualityRow): boolean {
  return (row.state === 'observed' || row.state === 'failed') && requestsOf(row) > 0;
}

function isLatencyEligible(row: QualityRow): boolean {
  return isInitiated(row) && row.observation !== undefined;
}

function initiatedRequestsOf(row: QualityRow): number {
  return isInitiated(row) ? requestsOf(row) : 0;
}

interface CostSummary {
  readonly label: string;
  readonly paid: number;
  readonly free: number;
  readonly unknownSignal: number;
  readonly unreported: number;
}

interface UsageEntry {
  readonly credits: number;
  readonly paid?: boolean;
}

interface UsageTotals {
  readonly requests: number;
  readonly reported: number;
  readonly credits: number;
  readonly paid: number;
  readonly free: number;
  readonly unknownSignal: number;
  readonly unreported: number;
}

function reportedUsage(observation: Observation): UsageEntry[] {
  const entries: UsageEntry[] = [];
  if (observation.usage !== undefined && observation.usage.length > 0) {
    for (const entry of observation.usage) {
      if (!Number.isFinite(entry.credits) || entry.credits < 0) continue;
      entries.push({ credits: entry.credits, ...(typeof entry.paid === 'boolean' ? { paid: entry.paid } : {}) });
    }
  } else if (observation.credits !== undefined && Number.isFinite(observation.credits) && observation.credits >= 0) {
    entries.push({ credits: observation.credits, ...(typeof observation.paid === 'boolean' ? { paid: observation.paid } : {}) });
  }
  return entries.slice(0, Math.max(0, observation.requests));
}

function usageTotals(rows: readonly QualityRow[]): UsageTotals {
  let requests = 0;
  let reported = 0;
  let credits = 0;
  let paid = 0;
  let free = 0;
  let unknownSignal = 0;
  for (const row of rows) {
    const observation = row.observation;
    if (observation === undefined || !isInitiated(row)) continue;
    requests += requestsOf(row);
    for (const entry of reportedUsage(observation)) {
      reported += 1;
      credits += entry.credits;
      if (entry.paid === true) paid += 1;
      else if (entry.paid === false) free += 1;
      else unknownSignal += 1;
    }
  }
  return { requests, reported, credits, paid, free, unknownSignal, unreported: Math.max(0, requests - reported) };
}

function signalLabel(totals: UsageTotals): string {
  const parts: string[] = [];
  const counted = totals.reported > 1;
  if (totals.paid > 0) parts.push(counted ? `付费 ${totals.paid}` : '付费');
  if (totals.free > 0) parts.push(counted ? `免费 ${totals.free}` : '免费');
  if (totals.unknownSignal > 0) parts.push(counted ? `信号未知 ${totals.unknownSignal}` : '信号未知');
  return parts.join('，');
}

function costSummary(route: string, group: readonly QualityRow[]): CostSummary {
  const initiated = group.filter(isInitiated);
  if (initiated.length === 0) {
    return {
      label: group.every((row) => row.state === 'unsupported') ? '—' : '未发起',
      paid: 0,
      free: 0,
      unknownSignal: 0,
      unreported: 0,
    };
  }
  const totals = usageTotals(initiated);
  let label: string;
  if (totals.reported === 0) {
    label = route === DIRECT_ROUTE ? '未报告（直连）' : '未报告（未知）';
  } else if (totals.reported === totals.requests) {
    label = `${totals.credits} credits（覆盖 ${totals.reported}/${totals.requests} 请求）`;
  } else {
    label = `${totals.credits} credits（覆盖 ${totals.reported}/${totals.requests} 请求，其余未知）`;
  }
  return {
    label,
    paid: totals.paid,
    free: totals.free,
    unknownSignal: totals.unknownSignal,
    unreported: totals.unreported,
  };
}

function nonArticleCost(row: QualityRow): string {
  if (row.state === 'unsupported' || row.state === 'unavailable' || row.state === 'no-candidate') return '—';
  if (!isInitiated(row)) return '未发起';
  const totals = usageTotals([row]);
  if (totals.reported === 0) return row.route === DIRECT_ROUTE ? '未报告（直连）' : '未报告（未知）';
  const signals = signalLabel(totals);
  if (totals.reported === 1 && totals.requests === 1) return `${totals.credits} credits（${signals}）`;
  const coverage =
    totals.reported === totals.requests
      ? `覆盖 ${totals.reported}/${totals.requests} 请求`
      : `覆盖 ${totals.reported}/${totals.requests} 请求，其余未知`;
  return `${totals.credits} credits（${coverage}，${signals}）`;
}

function nonArticleOutcome(row: QualityRow): NonArticleOutcome {
  if (row.state === 'unsupported') return { kind: 'unsupported', verdict: '不支持', evidence: '入口不支持' };
  if (row.state === 'unavailable') return { kind: 'unavailable', verdict: '未就绪', evidence: '入口未就绪' };
  if (row.state === 'no-candidate') return { kind: 'no-candidate', verdict: '无候选', evidence: '没有可抓取候选' };
  if (row.state === 'observed') {
    if (requestsOf(row) === 0) return { kind: 'not-sent', verdict: '未出网/未验证（零请求）', evidence: '未发出请求' };
    const characters = row.fetch?.characters ?? 0;
    return { kind: 'false-positive', verdict: '误报（返回内容）', evidence: `返回 ${characters} 字符` };
  }
  const observation = row.observation;
  const failure = observation?.failure ?? 'failed';
  const status = observation?.status;
  const detail = status === undefined ? failure : `${failure}，HTTP ${status}`;
  if (requestsOf(row) === 0) return { kind: 'not-sent', verdict: '未出网/暂停', evidence: `未发出请求（${detail}）` };
  if (failure === 'deadline' || failure === 'transient' || status === 408 || status === 504) {
    return { kind: 'timeout', verdict: '超时或上游失败（不算拒绝）', evidence: detail };
  }
  if (failure === 'quota' || failure === 'auth' || failure === 'bot-wall') {
    return { kind: 'failure', verdict: '失败（非拒绝）', evidence: detail };
  }
  if (failure === 'invalid-response' || (status !== undefined && REJECTION_STATUSES.has(status))) {
    return { kind: 'reject', verdict: '拒绝', evidence: detail };
  }
  return { kind: 'failure', verdict: '失败（非拒绝）', evidence: detail };
}

function reviewReason(row: QualityRow): string {
  if (row.state === 'no-candidate') return '无候选';
  if (row.state === 'unavailable') return '未就绪';
  if (row.state === 'observed' && requestsOf(row) === 0) return '未出网或未验证（零请求）';
  if (row.state === 'failed') {
    const observation = row.observation;
    const failure = observation?.failure ?? 'failed';
    const detail = observation?.status === undefined ? failure : `${failure}，HTTP ${observation.status}`;
    if (requestsOf(row) === 0) return `未出网/暂停（${detail}）`;
    return `失败（${detail}）`;
  }
  if (row.task === 'search') return '未命中';
  if (row.fetch?.shell === true) return '空壳';
  if (row.fetch?.blocked === true) return '登录墙或拦截';
  if (row.sameSource === false) return '地址不符';
  return '未命中关键词';
}

function reviewGroups(rows: readonly QualityRow[]): ReviewGroup[] {
  const groups = new Map<string, ReviewGroup>();
  for (const row of rows) {
    const reason = reviewReason(row);
    const key = row.route + '\u0000' + row.task + '\u0000' + reason;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { route: row.route, task: row.task, reason, ids: [row.id] });
    else group.ids.push(row.id);
  }
  return [...groups.values()];
}

function sumScores(scores: readonly SearchScore[], read: (score: SearchScore) => number): number {
  return scores.reduce((total, score) => total + read(score), 0);
}

export function qualityReport(rows: readonly QualityRow[]): string {
  const metricRows = rows.filter((row) => !isNonArticle(row));
  const groups = groupRows(metricRows, (row) => row.route + '\u0000' + row.task);
  const searchGroups = groupRows(
    metricRows.filter((row) => row.task === 'search'),
    (row) => row.route,
  );
  const fetchGroups = groupRows(
    metricRows.filter((row) => row.task === 'fetch' || row.task === 'citation'),
    (row) => row.route + '\u0000' + row.task,
  );
  const nonArticleRows = rows.filter(isNonArticle);

  const lines = [
    '# DSH-Reach 联网质量观察',
    '',
    '每个来源使用同一组公开样本。搜索命中需同时满足预期域名、关键词和查询约束。原文命中按正文关键词和地址核对。两者都需要人工复核语义和时效。任务分为搜索、连续（引用）和正文。',
    '',
    '总览区分有业务请求、未出网/暂停、零请求未验证、不支持、失败、无候选与未就绪。有业务请求指客户端实际发出至少一次请求（requests > 0），包含成功响应与已发起失败。未出网/暂停指状态为 failed 且 requests = 0。零请求未验证指状态为 observed 但 requests = 0，不计为有效成功，也不计入延迟、成本、搜索候选与正文结构统计。无候选行即使携带观察记录也不计入有业务请求、延迟、请求与成本。不支持指来源没有该任务入口。失败按状态 failed 统计，其中已发起失败列为“失败（已发起）”，未出网/暂停单列。适用成功率的分母为适用样本（有观察记录的样本与无候选样本，排除不支持与未就绪），已发起成功率的分母为有业务请求的样本，分子只取有业务请求的有效成功。',
    '',
    '延迟只统计有业务请求且状态为已响应或失败的样本，按最近秩计算，零请求、不支持、未就绪与无候选不计入。请求数统计客户端发起的请求，不含服务端内部操作和传输层自动跟随的跳转。成本只统计有业务请求的样本回传的 credits，优先使用逐请求 usage 数组，数组为空或缺失时兼容旧版单笔 credits 与 paid；每条回传只覆盖 1 次请求，不外推到同一来源的其他请求，其余请求列为未知，未回传记为未知，不换算金额，直连未回传不推断为免费并单列。付费、免费与付费信号未知按每笔回传的 paid 标记区分。无候选即使携带旧观察记录也不计入有业务请求、延迟、请求与成本统计。正文任务中的非正文样本 unsupported-httpbin-png 不计入正文成功率、延迟、请求与成本统计，单列在“非正文样本”一节。日期越界只统计带日期范围的搜索任务。非期望域表示候选不在预期官方域或 site 约束内，不一定代表低质量。',
    '',
    '## 总览',
    '',
    '| 来源或模式 | 任务 | 样本 | 有效 | 适用 | 适用成功率 | 有业务请求 | 已发起成功率 | 已响应 | 零请求未验证 | 失败（已发起） | 未出网/暂停 | 不支持 | 无候选 | 未就绪 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const group of groups) {
    const first = group[0];
    const useful = group.filter(isUseful).length;
    const usefulInitiated = group.filter((row) => isInitiated(row) && isUseful(row)).length;
    const applicable = group.filter(isApplicable).length;
    const initiated = group.filter(isInitiated).length;
    const responded = group.filter(isResponded).length;
    const zeroRequestObserved = group.filter((row) => row.state === 'observed' && requestsOf(row) === 0).length;
    const failedInitiated = group.filter((row) => row.state === 'failed' && requestsOf(row) > 0).length;
    const notSent = group.filter((row) => row.state === 'failed' && requestsOf(row) === 0).length;
    const unsupported = group.filter((row) => row.state === 'unsupported').length;
    const noCandidate = group.filter((row) => row.state === 'no-candidate').length;
    const unavailable = group.filter((row) => row.state === 'unavailable').length;
    lines.push(
      '| ' +
        [
          first.route,
          taskLabel(first.task),
          group.length,
          useful,
          applicable,
          ratio(useful, applicable),
          initiated,
          ratio(usefulInitiated, initiated),
          responded,
          zeroRequestObserved,
          failedInitiated,
          notSent,
          unsupported,
          noCandidate,
          unavailable,
        ].join(' | ') +
        ' |',
    );
  }

  lines.push(
    '',
    '## 延迟、请求与成本',
    '',
    '| 来源或模式 | 任务 | 有业务请求 | 总请求 | 延迟样本 | P50 ms | P95 ms | 成本回传 | 付费回传 | 免费回传 | 信号未知 | 未回传 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const group of groups) {
    const first = group[0];
    const initiatedRows = group.filter(isInitiated);
    const totalRequests = initiatedRows.reduce((sum, row) => sum + requestsOf(row), 0);
    const cost = costSummary(first.route, group);
    const latency: number[] = [];
    for (const row of group) {
      if (isLatencyEligible(row) && row.observation !== undefined) latency.push(row.observation.ms);
    }
    lines.push(
      '| ' +
        [
          first.route,
          taskLabel(first.task),
          initiatedRows.length,
          totalRequests,
          latency.length,
          percentile(latency, 0.5) ?? '—',
          percentile(latency, 0.95) ?? '—',
          cost.label,
          cost.paid,
          cost.free,
          cost.unknownSignal,
          cost.unreported,
        ].join(' | ') +
        ' |',
    );
  }
  lines.push(
    '',
    '成本回传只统计有业务请求的样本，优先使用逐请求 usage 数组，数组为空或缺失时兼容旧版单笔 credits 与 paid；按请求汇总 credits 与覆盖数，每条回传只覆盖 1 次请求，其余请求列为未知。未回传的 credits 记为未知，不换算金额，直连未回传不推断为免费并单列。付费回传、免费回传、信号未知与未回传均按请求数计数。',
  );

  lines.push(
    '',
    '## 搜索命中',
    '',
    '| 来源或模式 | 适用样本 | 已发起 | 首条官方域（适用） | 首条官方域（已发起） | 前三条有效（适用） | 前三条有效（已发起） |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const group of searchGroups) {
    const route = group[0].route;
    const applicable = group.filter(isApplicable);
    if (applicable.length === 0) continue;
    const initiated = group.filter(isInitiated);
    const top1Applicable = applicable.filter((row) => isResponded(row) && row.search?.top1Official === true).length;
    const top1Initiated = initiated.filter((row) => isResponded(row) && row.search?.top1Official === true).length;
    const top3Applicable = applicable.filter((row) => isResponded(row) && row.search?.top3Useful === true).length;
    const top3Initiated = initiated.filter((row) => isResponded(row) && row.search?.top3Useful === true).length;
    lines.push(
      '| ' +
        [
          route,
          applicable.length,
          initiated.length,
          ratio(top1Applicable, applicable.length),
          ratio(top1Initiated, initiated.length),
          ratio(top3Applicable, applicable.length),
          ratio(top3Initiated, initiated.length),
        ].join(' | ') +
        ' |',
    );
  }

  lines.push(
    '',
    '## 搜索候选',
    '',
    '| 来源或模式 | 返回候选 | 相关候选 | 重复候选 | 低价值候选 | 非期望域 | 日期越界 | 日期缺失 | 字符数 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const group of searchGroups) {
    const route = group[0].route;
    const applicable = group.filter(isApplicable);
    if (applicable.length === 0) continue;
    const initiated = group.filter(isInitiated);
    const scores = initiated.flatMap((row) => (row.search === undefined ? [] : [row.search]));
    const total = sumScores(scores, (score) => score.results);
    const relevant = sumScores(scores, (score) => score.relevant);
    const duplicates = sumScores(scores, (score) => score.duplicates);
    const noise = sumScores(scores, (score) => score.noise);
    const offSite = sumScores(scores, (score) => score.offSite);
    const unknownDate = sumScores(scores, (score) => score.unknownDate);
    const characters = sumScores(scores, (score) => score.characters);
    const constrainedScores = initiated
      .filter((row) => DATE_CONSTRAINED_IDS.has(row.id))
      .flatMap((row) => (row.search === undefined ? [] : [row.search]));
    const datedConstrained = sumScores(constrainedScores, (score) => score.dated);
    const outOfDate = sumScores(constrainedScores, (score) => score.outOfDate);
    lines.push(
      '| ' +
        [
          route,
          total,
          ratio(relevant, total),
          ratio(duplicates, total),
          ratio(noise, total),
          ratio(offSite, total),
          ratio(outOfDate, datedConstrained),
          ratio(unknownDate, total),
          characters,
        ].join(' | ') +
        ' |',
    );
  }
  lines.push(
    '',
    '搜索候选只统计有业务请求的搜索样本；非期望域表示候选不在预期官方域或 site 约束内，可与低价值候选重叠；日期越界只统计带日期范围的搜索任务。',
  );

  lines.push(
    '',
    '## 正文结构',
    '',
    '| 来源或模式 | 任务 | 已发起 | 有效 | 动态成功 | 关键词完整度 | 结构特征完整度 | 截断 | 空壳或登录墙 | 地址不符 | 请求 / 有效页 | 正文字符 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const group of fetchGroups) {
    const first = group[0];
    const pages = group.filter(isInitiated);
    if (pages.length === 0) continue;
    const good = pages.filter(isUseful);
    const dynamic = pages.filter((row) => row.category.startsWith('dynamic'));
    const dynamicGood = dynamic.filter(isUseful);
    const withFetch = pages.filter((row) => row.fetch !== undefined);
    const matchedTerms = withFetch.reduce((sum, row) => sum + (row.fetch?.matchedTerms ?? 0), 0);
    const termCount = withFetch.reduce((sum, row) => sum + (row.fetch?.termCount ?? 0), 0);
    const features = withFetch.reduce((sum, row) => sum + (row.fetch?.features.length ?? 0), 0);
    const expectedFeatures = withFetch.reduce((sum, row) => sum + (row.expectedFeatures?.length ?? 0), 0);
    const responded = pages.filter(isResponded);
    const truncated = responded.filter((row) => row.fetch?.truncated === true).length;
    const gated = responded.filter((row) => row.fetch?.shell === true || row.fetch?.blocked === true).length;
    const addressChecked = responded.filter((row) => row.sameSource !== undefined);
    const addressMismatch = addressChecked.filter((row) => row.sameSource === false).length;
    const requests = pages.reduce((sum, row) => sum + requestsOf(row), 0);
    const characters = withFetch.reduce((sum, row) => sum + (row.fetch?.characters ?? 0), 0);
    lines.push(
      '| ' +
        [
          first.route,
          taskLabel(first.task),
          pages.length,
          good.length,
          ratio(dynamicGood.length, dynamic.length),
          ratio(matchedTerms, termCount),
          ratio(features, expectedFeatures),
          ratio(truncated, responded.length),
          ratio(gated, responded.length),
          ratio(addressMismatch, addressChecked.length),
          ratio(requests, good.length),
          characters,
        ].join(' | ') +
        ' |',
    );
  }
  lines.push(
    '',
    '正文结构只统计有业务请求的正文或连续样本；无请求、不支持与无候选见总览。截断、空壳或登录墙、地址不符以已响应页为分母；请求 / 有效页为全部客户端请求除以有效页数，包含失败请求。',
  );

  if (nonArticleRows.length > 0) {
    lines.push(
      '',
      '## 非正文样本',
      '',
      '| 来源或模式 | 任务 | 状态 | 请求 | 判定 | 依据 | 成本 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    );
    const outcomes = nonArticleRows.map((row) => ({ row, outcome: nonArticleOutcome(row) }));
    for (const { row, outcome } of outcomes) {
      lines.push(
        '| ' +
          [
            row.route,
            taskLabel(row.task),
            stateLabel(row.state),
            initiatedRequestsOf(row),
            outcome.verdict,
            outcome.evidence,
            nonArticleCost(row),
          ].join(' | ') +
          ' |',
      );
    }
    const countKind = (kind: NonArticleKind) => outcomes.filter((item) => item.outcome.kind === kind).length;
    const extras: string[] = [];
    if (countKind('unavailable') > 0) extras.push(`未就绪 ${countKind('unavailable')}`);
    if (countKind('no-candidate') > 0) extras.push(`无候选 ${countKind('no-candidate')}`);
    lines.push(
      '',
      `非正文判定汇总：拒绝 ${countKind('reject')}，误报 ${countKind('false-positive')}，超时或上游失败 ${countKind('timeout')}，未出网/暂停 ${countKind('not-sent')}，不支持 ${countKind('unsupported')}，其他失败 ${countKind('failure')}${extras.length ? '，' + extras.join('，') : ''}。`,
    );
  }

  lines.push('', '## 需要复核的样本', '');
  const reviewRows = rows.filter((row) => !isNonArticle(row) && row.state !== 'unsupported' && !isUseful(row));
  if (reviewRows.length === 0) {
    lines.push('无。');
  } else {
    lines.push('| 来源或模式 | 任务 | 原因 | 数量 | 样本 |', '| --- | --- | --- | --- | --- |');
    for (const group of reviewGroups(reviewRows)) {
      lines.push('| ' + [group.route, taskLabel(group.task), group.reason, group.ids.length, group.ids.join('、')].join(' | ') + ' |');
    }
  }
  return lines.join('\n') + '\n';
}
