import { readFileSync } from 'node:fs';

const DELIVERY_LABELS = ['delivery:observed', 'delivery:rollback', 'delivery:incident'] as const;
const RESULTS = ['TP', 'FP', 'TN', 'FN'] as const;
export const MIN_DELIVERY_SAMPLES = 30;
export const MIN_REVIEW_SAMPLES = 30;

type DeliveryLabel = (typeof DELIVERY_LABELS)[number];
type LabelResult = (typeof RESULTS)[number];

export interface MetricsMerged {
  pr: number;
  labels: string[];
}

export interface MetricsCall {
  id: string;
  pr: number;
  head: string;
  role: string;
  input: number | null;
  output: number | null;
  usd: number | null;
}

interface MetricsLabel {
  pr: number;
  head: string;
  result: LabelResult;
  evidence: string;
}

interface MetricsInput {
  merged: MetricsMerged[];
  calls: MetricsCall[];
  labels: MetricsLabel[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function invalid(): never {
  throw new Error('Invalid metrics input');
}

function conflict(): never {
  throw new Error('Conflicting metrics record');
}

function revisionMismatch(): never {
  throw new Error('Mismatched review revision');
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isTrimmedNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim();
}

function isNullableToken(value: unknown): value is number | null {
  return value === null || isNonNegativeInteger(value);
}

function isNullableUsd(value: unknown): value is number | null {
  return value === null || isNonNegativeNumber(value);
}

function isDeliveryLabel(value: string): value is DeliveryLabel {
  return value === 'delivery:observed' || value === 'delivery:rollback' || value === 'delivery:incident';
}

function isLabelResult(value: string): value is LabelResult {
  return value === 'TP' || value === 'FP' || value === 'TN' || value === 'FN';
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameCall(left: MetricsCall, right: MetricsCall): boolean {
  return (
    left.id === right.id &&
    left.pr === right.pr &&
    left.head === right.head &&
    left.role === right.role &&
    left.input === right.input &&
    left.output === right.output &&
    left.usd === right.usd
  );
}

function sameLabel(left: MetricsLabel, right: MetricsLabel): boolean {
  return left.pr === right.pr && left.head === right.head && left.result === right.result && left.evidence === right.evidence;
}

function normalizeMetricsInput(raw: unknown): MetricsInput {
  if (
    !isRecord(raw) ||
    !hasExactKeys(raw, ['merged', 'calls', 'labels']) ||
    !Array.isArray(raw.merged) ||
    !Array.isArray(raw.calls) ||
    !Array.isArray(raw.labels)
  )
    invalid();

  const mergedByPr = new Map<number, string[]>();
  for (const item of raw.merged) {
    if (
      !isRecord(item) ||
      !hasExactKeys(item, ['pr', 'labels']) ||
      !isPositiveInteger(item.pr) ||
      !Array.isArray(item.labels) ||
      !item.labels.every((label) => typeof label === 'string')
    )
      invalid();
    const deliveryLabels = [...new Set(item.labels.filter(isDeliveryLabel))].sort();
    const prior = mergedByPr.get(item.pr);
    if (prior) {
      if (!sameStrings(prior, deliveryLabels)) conflict();
      continue;
    }
    mergedByPr.set(item.pr, deliveryLabels);
  }

  const callsById = new Map<string, MetricsCall>();
  for (const item of raw.calls) {
    if (
      !isRecord(item) ||
      !hasExactKeys(item, ['id', 'pr', 'head', 'role', 'input', 'output', 'usd']) ||
      !isTrimmedNonEmptyString(item.id) ||
      !isPositiveInteger(item.pr) ||
      !isTrimmedNonEmptyString(item.head) ||
      !isTrimmedNonEmptyString(item.role) ||
      !isNullableToken(item.input) ||
      !isNullableToken(item.output) ||
      !isNullableUsd(item.usd)
    )
      invalid();
    const call: MetricsCall = {
      id: item.id,
      pr: item.pr,
      head: item.head,
      role: item.role,
      input: item.input,
      output: item.output,
      usd: item.usd,
    };
    const prior = callsById.get(call.id);
    if (prior) {
      if (!sameCall(prior, call)) conflict();
      continue;
    }
    callsById.set(call.id, call);
  }

  const headsByPr = new Map<number, Set<string>>();
  for (const call of callsById.values()) {
    const heads = headsByPr.get(call.pr) ?? new Set<string>();
    heads.add(call.head);
    headsByPr.set(call.pr, heads);
  }

  const labelsByPr = new Map<number, MetricsLabel>();
  for (const item of raw.labels) {
    if (
      !isRecord(item) ||
      !hasExactKeys(item, ['pr', 'head', 'result', 'evidence']) ||
      !isPositiveInteger(item.pr) ||
      !isTrimmedNonEmptyString(item.head) ||
      typeof item.result !== 'string' ||
      !isLabelResult(item.result) ||
      typeof item.evidence !== 'string'
    )
      invalid();
    const label: MetricsLabel = {
      pr: item.pr,
      head: item.head,
      result: item.result,
      evidence: item.evidence,
    };
    const prior = labelsByPr.get(label.pr);
    if (prior) {
      if (!sameLabel(prior, label)) conflict();
      continue;
    }
    labelsByPr.set(label.pr, label);
  }

  for (const label of labelsByPr.values()) {
    const heads = headsByPr.get(label.pr);
    if (heads && !heads.has(label.head)) revisionMismatch();
  }

  return {
    merged: [...mergedByPr.entries()].sort(([left], [right]) => left - right).map(([pr, labels]) => ({ pr, labels })),
    calls: [...callsById.values()],
    labels: [...labelsByPr.values()].sort((left, right) => left.pr - right.pr),
  };
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

function sumTokens(calls: readonly MetricsCall[], field: 'input' | 'output'): { total: bigint; missing: number } {
  let total = 0n;
  let missing = 0;
  for (const call of calls) {
    const value = call[field];
    if (value === null) {
      missing += 1;
      continue;
    }
    total += BigInt(value);
  }
  return { total, missing };
}

function sumUsd(calls: readonly MetricsCall[]): number | null {
  let total = 0;
  for (const call of calls) {
    if (call.usd === null) return null;
    total += call.usd;
  }
  return Number.isFinite(total) ? total : null;
}

function formatTokens(usage: { total: bigint; missing: number; complete?: boolean }): string {
  if (usage.missing === 0) return usage.total.toString();
  if (usage.total === 0n || usage.complete === false) return '未知';
  return `${usage.total}（另有 ${usage.missing} 次未返回）`;
}

function sumCombinedTokens(usage: readonly { total: bigint; missing: number }[]) {
  const emptyDimension = usage.some((item) => item.missing > 0 && item.total === 0n);
  return {
    total: usage.reduce((sum, item) => sum + item.total, 0n),
    missing: usage.reduce((sum, item) => sum + item.missing, 0),
    complete: !emptyDimension,
  };
}

function formatUsd(value: number | null): string {
  return value === null ? '未知' : value.toFixed(6);
}

function formatPercent(value: number | null): string {
  return value === null ? '未知' : (value * 100).toFixed(2) + '%';
}

function formatLongTermRate(value: number | null, samples: number, minimum: number): string {
  if (value === null) return '未知';
  return samples < minimum ? `样本不足（${samples}/${minimum}）` : formatPercent(value);
}

function sampleWarning(samples: number, minimum: number): string {
  return samples < minimum ? `当前仅 ${samples} 个有效样本，未达到 ${minimum} 个样本的观察门槛。` : '';
}

export function renderCallUsage(calls: readonly MetricsCall[]): string[] {
  const input = sumTokens(calls, 'input');
  const output = sumTokens(calls, 'output');
  const total = sumCombinedTokens([input, output]);
  return [
    ...(calls.some((call) => call.role === 'ocr-total')
      ? [
          '- 已记录的 OCR 调用数：未知（内部批次调用未逐次上报）',
          `- OCR 汇总批次：${calls.filter((call) => call.role === 'ocr-total').length}`,
          `- 已逐次记录：${calls.filter((call) => call.role !== 'ocr-total').length}`,
        ]
      : [`- 调用数：${calls.length}`]),
    `- 输入 Token：${formatTokens(input)}`,
    `- 输出 Token：${formatTokens(output)}`,
    `- 合计 Token：${formatTokens(total)}`,
    `- 费用（USD）：${formatUsd(sumUsd(calls))}`,
  ];
}

export function renderMetrics(raw: unknown): string {
  const input = normalizeMetricsInput(raw);
  const deliveryCounts: Record<DeliveryLabel, number> = {
    'delivery:observed': 0,
    'delivery:rollback': 0,
    'delivery:incident': 0,
  };
  let unknownMerged = 0;
  for (const merged of input.merged) {
    if (merged.labels.length === 0) unknownMerged += 1;
    for (const label of merged.labels) {
      if (isDeliveryLabel(label)) deliveryCounts[label] += 1;
    }
  }
  const observedMerged = input.merged.length - unknownMerged;
  const rollbackRate = ratio(deliveryCounts['delivery:rollback'], observedMerged);
  const incidentRate = ratio(deliveryCounts['delivery:incident'], observedMerged);

  const confirmed = input.labels.filter((label) => label.evidence.trim().length > 0);
  let truePositive = 0;
  let falsePositive = 0;
  let trueNegative = 0;
  let falseNegative = 0;
  for (const label of confirmed) {
    if (label.result === 'TP') truePositive += 1;
    else if (label.result === 'FP') falsePositive += 1;
    else if (label.result === 'TN') trueNegative += 1;
    else falseNegative += 1;
  }
  const unknownLabels = input.labels.length - confirmed.length;
  const precision = ratio(truePositive, truePositive + falsePositive);
  const recall = ratio(truePositive, truePositive + falseNegative);
  const falsePositiveRate = ratio(falsePositive, falsePositive + trueNegative);
  const falseDiscoveryProportion = ratio(falsePositive, truePositive + falsePositive);

  const lines = [
    '## PR 审查长期统计',
    '- 当前比例仅描述已积累样本，不代表可信的长期比例。',
    '- 达到观察门槛只解除样本不足提示，不证明比例稳定或可外推。',
    `- 有效交付样本：${observedMerged}；长期样本门槛：${MIN_DELIVERY_SAMPLES}。`,
    `- 有效审查样本：${confirmed.length}；长期样本门槛：${MIN_REVIEW_SAMPLES}。`,
    ...(observedMerged < MIN_DELIVERY_SAMPLES ? [sampleWarning(observedMerged, MIN_DELIVERY_SAMPLES)] : []),
    ...(confirmed.length < MIN_REVIEW_SAMPLES ? [sampleWarning(confirmed.length, MIN_REVIEW_SAMPLES)] : []),
    '',
    '### 合并事件',
    `- 已合并 PR：${input.merged.length}`,
    `- delivery:observed：${deliveryCounts['delivery:observed']}`,
    `- delivery:rollback：${deliveryCounts['delivery:rollback']}`,
    `- delivery:incident：${deliveryCounts['delivery:incident']}`,
    `- 回滚率（当前样本）：${formatPercent(rollbackRate)}`,
    `- 事故率（当前样本）：${formatPercent(incidentRate)}`,
    `- 长期回滚率：${formatLongTermRate(rollbackRate, observedMerged, MIN_DELIVERY_SAMPLES)}`,
    `- 长期事故率：${formatLongTermRate(incidentRate, observedMerged, MIN_DELIVERY_SAMPLES)}`,
    `- 缺证未知：${unknownMerged}`,
    '',
    '### 确认样本',
    `- 确认样本：${confirmed.length}`,
    `- TP：${truePositive}`,
    `- FP：${falsePositive}`,
    `- TN：${trueNegative}`,
    `- FN：${falseNegative}`,
    `- 精确率（当前样本）：${formatPercent(precision)}`,
    `- 召回率（当前样本）：${formatPercent(recall)}`,
    `- 误报率（当前样本）：${formatPercent(falsePositiveRate)}`,
    `- 误发现比例（当前样本）：${formatPercent(falseDiscoveryProportion)}`,
    `- 长期精确率：${formatLongTermRate(precision, confirmed.length, MIN_REVIEW_SAMPLES)}`,
    `- 长期召回率：${formatLongTermRate(recall, confirmed.length, MIN_REVIEW_SAMPLES)}`,
    `- 长期误报率：${formatLongTermRate(falsePositiveRate, confirmed.length, MIN_REVIEW_SAMPLES)}`,
    `- 长期误发现比例：${formatLongTermRate(falseDiscoveryProportion, confirmed.length, MIN_REVIEW_SAMPLES)}`,
    `- 缺证未知：${unknownLabels}`,
    '',
    '### 调用与费用',
    ...renderCallUsage(input.calls),
  ];
  return lines.join('\n') + '\n';
}

function readInput(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    invalid();
  }
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length !== 1) invalid();
  process.stdout.write(renderMetrics(readInput(args[0])));
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    const known = ['Invalid metrics input', 'Conflicting metrics record', 'Mismatched review revision'];
    const message = error instanceof Error && known.includes(error.message) ? error.message : 'Invalid metrics input';
    process.stderr.write(message + '\n');
    process.exitCode = 1;
  }
}
