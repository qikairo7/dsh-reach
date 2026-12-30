import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export interface EvaluationTokenUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly totalTokens: number | null;
}

export interface EvaluationPricing {
  readonly version: string;
  readonly currency: string;
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
}

export interface EvaluationCost {
  readonly currency: string | null;
  readonly input: number | null;
  readonly output: number | null;
  readonly total: number | null;
}

export interface EvaluationRunMetadata {
  readonly schema: 'dsh-evaluation-metadata-v1';
  readonly runId: string;
  readonly modelId: string;
  readonly endpointAlias: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly git: {
    readonly revision: string | null;
    readonly dirty: boolean | null;
  };
}

export interface EvaluationPricingMetadata {
  readonly version: string | null;
  readonly currency: string | null;
  readonly inputPerMillion: number | null;
  readonly outputPerMillion: number | null;
}

interface PricingOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly endpointAlias?: string;
  readonly git?: () => EvaluationRunMetadata['git'];
  readonly now?: () => string;
  readonly random?: () => string;
}

const SAFE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/u;
const SAFE_CURRENCY = /^[A-Z]{3}$/u;
const SAFE_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u;
const PRICING_KEYS = new Set(['version', 'currency', 'inputPerMillion', 'outputPerMillion']);
const DEFAULT_ENDPOINT_ALIAS = 'configured-endpoint';
const MAX_GIT_STATUS_BYTES = 8 * 1024 * 1024;

export function unknownTokenUsage(): EvaluationTokenUsage {
  return { inputTokens: null, outputTokens: null, totalTokens: null };
}

export function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function sumTokenUsage(usages: readonly EvaluationTokenUsage[]): EvaluationTokenUsage {
  const inputTokens = sumTokenCount(usages.map((usage) => usage.inputTokens));
  const outputTokens = sumTokenCount(usages.map((usage) => usage.outputTokens));
  const totalTokens = sumTokenCount(usages.map((usage) => usage.totalTokens));
  return { inputTokens, outputTokens, totalTokens };
}

function sumTokenCount(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value === null || !Number.isSafeInteger(value) || value < 0) return null;
    total += value;
  }
  return Number.isSafeInteger(total) ? total : null;
}

export function tokenUsageFromStep(usage: unknown): EvaluationTokenUsage {
  if (usage === null || typeof usage !== 'object') return unknownTokenUsage();
  const record = usage as Record<string, unknown>;
  const raw = record.raw;
  const source = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : record;
  const inputTokens =
    raw !== null && typeof raw === 'object' ? tokenCount(source.prompt_tokens ?? source.input_tokens) : tokenCount(source.inputTokens);
  const outputTokens =
    raw !== null && typeof raw === 'object'
      ? tokenCount(source.completion_tokens ?? source.output_tokens)
      : tokenCount(source.outputTokens);
  const totalTokens = raw !== null && typeof raw === 'object' ? tokenCount(source.total_tokens) : tokenCount(source.totalTokens);
  return inputTokens === null || outputTokens === null || totalTokens === null
    ? unknownTokenUsage()
    : { inputTokens, outputTokens, totalTokens };
}

export function sumStepTokenUsage(usages: readonly unknown[]): EvaluationTokenUsage {
  if (usages.length === 0) return unknownTokenUsage();
  return sumTokenUsage(usages.map(tokenUsageFromStep));
}

export function estimatedCost(usage: EvaluationTokenUsage, pricing: EvaluationPricing | null): EvaluationCost {
  const input = costComponent(usage.inputTokens, pricing?.inputPerMillion);
  const output = costComponent(usage.outputTokens, pricing?.outputPerMillion);
  const total = sumCost(input, output);
  return { currency: pricing?.currency ?? null, input, output, total };
}

function costComponent(tokens: number | null, price: number | undefined): number | null {
  if (tokens === null || price === undefined) return null;
  const cost = (tokens / 1_000_000) * price;
  return Number.isFinite(cost) ? Number(cost.toFixed(12)) : null;
}

function sumCost(input: number | null, output: number | null): number | null {
  if (input === null || output === null) return null;
  const total = input + output;
  return Number.isFinite(total) ? Number(total.toFixed(12)) : null;
}

export function pricingMetadata(pricing: EvaluationPricing | null): EvaluationPricingMetadata {
  return {
    version: pricing?.version ?? null,
    currency: pricing?.currency ?? null,
    inputPerMillion: pricing?.inputPerMillion ?? null,
    outputPerMillion: pricing?.outputPerMillion ?? null,
  };
}

export function readPricing(options: Pick<PricingOptions, 'env'> = {}): EvaluationPricing | null {
  const raw = (options.env ?? process.env).EVAL_LLM_PRICING;
  if (raw === undefined) return null;
  if (raw.trim() === '') throw new Error('EVAL_LLM_PRICING must be a JSON object');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('EVAL_LLM_PRICING must be valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('EVAL_LLM_PRICING must be a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).some((key) => !PRICING_KEYS.has(key))) {
    throw new Error('EVAL_LLM_PRICING contains unsupported fields');
  }
  const version = safeLiteral(record.version, 'EVAL_LLM_PRICING.version', SAFE_VERSION);
  const currency = safeLiteral(record.currency, 'EVAL_LLM_PRICING.currency', SAFE_CURRENCY);
  const inputPerMillion = price(record.inputPerMillion, 'EVAL_LLM_PRICING.inputPerMillion');
  const outputPerMillion = price(record.outputPerMillion, 'EVAL_LLM_PRICING.outputPerMillion');
  return { version, currency, inputPerMillion, outputPerMillion };
}

function safeLiteral(value: unknown, field: string, pattern: RegExp): string {
  if (typeof value !== 'string' || value.length > 80 || !pattern.test(value)) {
    throw new Error(`${field} must be a safe literal`);
  }
  return value;
}

function price(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${field} must be a finite non-negative number`);
  }
  return value;
}

export function readEndpointAlias(value = process.env.EVAL_LLM_ENDPOINT_ALIAS): string {
  if (value === undefined) return DEFAULT_ENDPOINT_ALIAS;
  const alias = value.trim();
  if (alias.length > 80 || !SAFE_ALIAS.test(alias)) throw new Error('EVAL_LLM_ENDPOINT_ALIAS must be a safe literal');
  return alias;
}

export function gitMetadata(cwd: string): EvaluationRunMetadata['git'] {
  const options = {
    cwd,
    encoding: 'utf8' as const,
    timeout: 15_000,
    windowsHide: true,
    maxBuffer: MAX_GIT_STATUS_BYTES,
    stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'],
  };
  const root = spawnSync('git', ['rev-parse', '--show-toplevel'], options);
  if (root.error !== undefined || root.status !== 0) return { revision: null, dirty: null };
  const head = spawnSync('git', ['rev-parse', 'HEAD'], options);
  const status = spawnSync('git', ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'], options);
  const revision = head.status === 0 ? head.stdout.trim() : '';
  return {
    revision: /^[a-f0-9]{40}$/u.test(revision) ? revision : null,
    dirty: status.error === undefined && status.status === 0 ? status.stdout.length > 0 : null,
  };
}

export function evaluationMetadata(options: PricingOptions & { readonly modelId: string }): {
  readonly pricing: EvaluationPricing | null;
  readonly metadata: Omit<EvaluationRunMetadata, 'finishedAt'>;
  readonly finish: () => EvaluationRunMetadata;
} {
  if (
    !SAFE_MODEL.test(options.modelId) ||
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/u.test(options.modelId) ||
    options.modelId.includes('://') ||
    options.modelId.includes('\\') ||
    /^[A-Za-z]:\//u.test(options.modelId)
  )
    throw new Error('Invalid evaluation model identifier');
  const pricing = readPricing(options);
  const endpointAlias = readEndpointAlias(options.endpointAlias);
  const startedAt = (options.now ?? (() => new Date().toISOString()))();
  const runId = (options.random ?? randomUUID)();
  const revision = (options.git ?? (() => gitMetadata(options.cwd ?? process.cwd())))();
  const metadata: Omit<EvaluationRunMetadata, 'finishedAt'> = {
    schema: 'dsh-evaluation-metadata-v1',
    runId,
    modelId: options.modelId,
    endpointAlias,
    startedAt,
    git: { revision: revision.revision, dirty: revision.revision === null ? null : revision.dirty },
  };
  return {
    pricing,
    metadata,
    finish: () => ({ ...metadata, finishedAt: (options.now ?? (() => new Date().toISOString()))() }),
  };
}

export function sanitizeReportText(text: string, privateRoot: string, secrets: readonly string[] = []): string {
  const root = resolve(privateRoot);
  let output = text.replace(
    /(?<![A-Za-z0-9:/])(?:[A-Za-z]:[\\/]|\\\\|file:\/\/\/?|\/(?:[^\s"'`|/]+\/)*[^\s"'`|]+)[^\r\n"'`|]*/giu,
    (value) => redactPath(value, root),
  );
  output = output.replace(/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, '<email>');
  const ordered = [...new Set(secrets.filter((secret) => secret.trim().length > 0))].sort((first, second) => second.length - first.length);
  for (const secret of ordered) {
    output = output.split(secret).join('<redacted>');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) output = output.split(encoded).join('<redacted>');
  }
  return output;
}

export function sanitizeJsonReport(text: string, privateRoot: string, secrets: readonly string[] = []): string {
  const sanitize = (value: unknown): unknown => {
    if (typeof value === 'string') return sanitizeReportText(value, privateRoot, secrets);
    if (Array.isArray(value)) return value.map(sanitize);
    if (value !== null && typeof value === 'object') {
      const entries = Object.entries(value).map(
        ([key, entry]) => [sanitizeReportText(key, privateRoot, secrets), sanitize(entry)] as const,
      );
      if (new Set(entries.map(([key]) => key)).size !== entries.length) throw new Error('Report keys collide after sanitization');
      return Object.fromEntries(entries);
    }
    return value;
  };
  return JSON.stringify(sanitize(JSON.parse(text)), null, 2) + '\n';
}

function redactPath(value: string, root: string): string {
  const trimmed = value.replace(/[),.;:!?]+$/gu, '');
  const suffix = value.slice(trimmed.length);
  if (trimmed.toLowerCase().startsWith(root.toLowerCase())) {
    const within = trimmed.slice(root.length);
    if (/^(?:[\\/]|$)/u.test(within)) return '<workspace>' + (within.replaceAll('\\', '/') || '/') + suffix;
  }
  if (trimmed === '/' || trimmed === '\\') return trimmed + suffix;
  return /^(?:[A-Za-z]:[\\/]|\\\\|\/|file:\/\/)/iu.test(trimmed) ? '<private-path>' + suffix : value;
}

export function workspaceRelativePath(path: string, root: string): string {
  const base = resolve(root);
  if (process.platform !== 'win32' && /^(?:[A-Za-z]:[\\/]|\\\\)/u.test(path)) return '<outside-workspace>';
  const full = isAbsolute(path) ? resolve(path) : resolve(base, path);
  const within = relative(base, full);
  if (within === '') return '.';
  if (!isAbsolute(within) && within !== '..' && !within.startsWith('..' + sep)) {
    return within.replaceAll('\\', '/');
  }
  return '<outside-workspace>';
}
