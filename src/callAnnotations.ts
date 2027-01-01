import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-tools';
import { classifyFailure, failureStatus } from './errors.ts';
import type { CallAnnotation, CallAnnotationStep, CallAnnotationStepStatus } from './callAnnotationTypes.ts';

export type { CallAnnotation, CallAnnotationSlotProps } from './callAnnotationTypes.ts';
export { CALL_ANNOTATION_PATH } from './callAnnotationTypes.ts';

type Capability = 'search' | 'fetch';
type AttemptStatus = 'succeeded' | 'empty' | 'failed' | 'skipped';

interface AttemptRecord {
  provider: string;
  capability: Capability;
  status: AttemptStatus;
  reason?: string;
  httpStatus?: number;
}

interface CallState {
  capability: Capability;
  attempts: AttemptRecord[];
  trails: Partial<Record<Capability, { tried: string[]; answered: string[] }>>;
  cacheHits: number;
  cacheProviders: string[];
}

interface RootAggregate {
  sources: number;
  searches: number;
  fetches: number;
  cacheHits: number;
  http200: number;
  failed: number;
  fallbacks: number;
  providers: string[];
  steps: CallAnnotationStep[];
  reason?: string;
  completed: number;
}

export interface CallAnnotationTracker {
  noteAttempt(provider: string, capability: Capability, status: AttemptStatus, meta?: { httpStatus?: number; reason?: string }): void;
  noteTrail(capability: Capability, tried: readonly string[], answered: readonly (string | undefined)[]): void;
  noteCache(providers?: readonly string[]): void;
  lastUsed(): string[];
  read(callId: unknown): CallAnnotation | undefined;
  clear(): void;
}

const MAX_ENTRIES = 512;
const MAX_STEPS = 24;
const MAX_PROVIDERS = 8;
const SAFE_ID = /^[a-z0-9-]{1,32}$/u;
const CALL_ID = /^[A-Za-z0-9_.:-]{1,192}$/u;
const REASON_IDS = new Set(
  'rate-limit quota auth bot-wall network timeout invalid-response empty-result blocked unavailable cooldown aborted provider-error'.split(
    ' ',
  ),
);
export const sharedCallAnnotations: { current: CallAnnotationTracker | undefined } = { current: undefined };

const safeReason = (value: unknown): string => (typeof value === 'string' && REASON_IDS.has(value) ? value : 'provider-error');
const emptyState = (capability: Capability): CallState => ({ capability, attempts: [], trails: {}, cacheHits: 0, cacheProviders: [] });

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const validHttp = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;

function safeIds(values: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (SAFE_ID.test(id) && id !== 'provider' && !out.includes(id) && out.length < MAX_PROVIDERS) out.push(id);
  }
  return out;
}

function failureReason(code: string, fallback?: string): string {
  if (/WEB_(?:PRIVATE_URL|INVALID_URL|BLOCKED_URL)/u.test(code)) return 'blocked';
  if (code === 'WEB_ABORTED') return 'aborted';
  if (code === 'WEB_PROVIDER_CREDENTIAL_MISSING') return 'auth';
  if (code === 'WEB_RATE_LIMITED') return 'rate-limit';
  if (code === 'WEB_FETCH_TIMEOUT') return 'timeout';
  if (code === 'WEB_PROVIDER_UNAVAILABLE') return 'unavailable';
  return fallback ?? 'provider-error';
}

function summarize(state: CallState, result: unknown, entered: boolean): CallAnnotation {
  const entry = asRecord(result);
  const value = asRecord(entry?.value);
  const sources = state.capability === 'search' && Array.isArray(value?.sources) ? value.sources.length : undefined;
  const statusCode = state.capability === 'fetch' ? validHttp(value?.statusCode) : undefined;
  const code = (() => {
    const error = asRecord(entry?.error);
    const info = asRecord(error?.info);
    return String(info?.code ?? error?.code ?? '');
  })();
  const blocked = /WEB_(?:PRIVATE_URL|INVALID_URL|BLOCKED_URL|ABORTED)/u.test(code) || code.startsWith('AUTO_REVIEW_');
  const failed = !entered || entry?.isError === true || blocked || (statusCode !== undefined && (statusCode < 200 || statusCode >= 300));
  const trail = state.trails[state.capability];
  const trailAnswered = trail === undefined ? [] : safeIds(trail.answered);
  const successes = state.attempts
    .filter((item) => item.capability === state.capability && item.status === 'succeeded')
    .map((item) => item.provider);
  const providers = failed
    ? []
    : trailAnswered.length > 0
      ? trailAnswered
      : safeIds(successes).length > 0
        ? safeIds(successes)
        : state.cacheProviders;
  const used = new Set(providers);
  const steps: CallAnnotationStep[] = [];
  for (const item of state.attempts) {
    if (item.capability !== state.capability || steps.length >= MAX_STEPS) continue;
    const status: CallAnnotationStepStatus = item.status === 'succeeded' ? (used.has(item.provider) ? 'used' : 'empty') : item.status;
    steps.push({
      provider: item.provider,
      capability: item.capability,
      status,
      ...(status === 'used' || item.reason === undefined ? {} : { reason: item.reason }),
      ...(item.httpStatus === undefined ? {} : { httpStatus: item.httpStatus }),
    });
  }
  const beforeUsed = new Set<string>();
  for (const step of steps) {
    if (step.status === 'used' && used.has(step.provider)) break;
    if (step.status === 'failed' || step.status === 'empty') beforeUsed.add(step.provider);
  }
  const fallbacks = used.size > 0 ? [...beforeUsed].filter((id) => !used.has(id)).length : 0;
  const reason = blocked
    ? 'blocked'
    : failed
      ? safeReason(failureReason(code, steps.find((step) => step.reason !== undefined)?.reason))
      : undefined;
  return {
    version: 1,
    capability: state.capability,
    outcome: failed ? 'failed' : sources === 0 ? 'empty' : 'succeeded',
    ...(blocked ? { blocked: true } : {}),
    ...(reason === undefined ? {} : { reason }),
    cached: state.cacheHits > 0,
    ...(sources === undefined ? {} : { sources }),
    ...(statusCode === undefined ? {} : { statusCode }),
    providers,
    fallbacks,
    ...(steps.length === 0 ? {} : { steps }),
  };
}

export function createCallAnnotationTracker(ctx: Context): CallAnnotationTracker {
  const storage = new AsyncLocalStorage<{ state: CallState; rootCallId: string }>();
  const scopes = new Map<string, { state: CallState; rootCallId: string }>();
  const entries = new Map<string, CallAnnotation>();
  const roots = new Map<string, RootAggregate>();
  const trim = <T>(map: Map<string, T>): void => {
    while (map.size > MAX_ENTRIES) map.delete(map.keys().next().value as string);
  };
  const current = (): CallState | undefined => storage.getStore()?.state;
  if (typeof ctx.on === 'function') {
    ctx.on('tools/execute', (exec, next) => {
      if (exec.name !== 'web_search' && exec.name !== 'web_fetch') return next();
      const callId = String(exec.callId);
      const rootCallId = typeof exec.rootCallId === 'string' && exec.rootCallId !== '' ? exec.rootCallId : callId;
      if (!CALL_ID.test(callId) || !CALL_ID.test(rootCallId)) return next();
      const frame = {
        state: emptyState(exec.name === 'web_search' ? 'search' : 'fetch'),
        rootCallId,
      };
      scopes.set(callId, frame);
      trim(scopes);
      return storage.run(frame, next);
    });
    ctx.on('tools/result', (exec, result) => {
      if (exec.name !== 'web_search' && exec.name !== 'web_fetch') return;
      const callId = String(exec.callId);
      const scoped = scopes.get(callId);
      const ambient = storage.getStore();
      const frame = scoped ?? (ambient?.rootCallId === callId || ambient?.rootCallId.startsWith(`${callId}:`) ? ambient : undefined);
      scopes.delete(callId);
      const explicitRoot = (exec as { rootCallId?: unknown }).rootCallId;
      const derivedRoot =
        typeof explicitRoot === 'string' && explicitRoot !== '' ? explicitRoot : (frame?.rootCallId ?? callId.split(':')[0] ?? callId);
      const summary = summarize(frame?.state ?? emptyState(exec.name === 'web_search' ? 'search' : 'fetch'), result, frame !== undefined);
      entries.delete(callId);
      if (CALL_ID.test(callId)) entries.set(callId, summary);
      if (derivedRoot !== callId && CALL_ID.test(derivedRoot)) {
        entries.delete(`$agg:${derivedRoot}`);
      }
      trim(entries);
      const rootCallId = derivedRoot;
      if (rootCallId === '' || rootCallId === callId || !CALL_ID.test(rootCallId)) return;
      const agg: RootAggregate = roots.get(rootCallId) ?? {
        sources: 0,
        searches: 0,
        fetches: 0,
        cacheHits: 0,
        http200: 0,
        failed: 0,
        fallbacks: 0,
        providers: [],
        steps: [],
        completed: 0,
      };
      roots.delete(rootCallId);
      roots.set(rootCallId, agg);
      trim(roots);
      agg.completed += 1;
      if (summary.capability === 'search') agg.searches += 1;
      else agg.fetches += 1;
      agg.sources += summary.sources ?? 0;
      agg.cacheHits += summary.cached ? 1 : 0;
      agg.fallbacks += summary.fallbacks;
      if (summary.statusCode !== undefined && summary.statusCode >= 200 && summary.statusCode < 300) agg.http200 += 1;
      if (summary.outcome === 'failed') {
        agg.failed += 1;
        agg.reason ??= summary.reason;
      }
      for (const provider of summary.providers) {
        if (!agg.providers.includes(provider) && agg.providers.length < MAX_PROVIDERS) agg.providers.push(provider);
      }
      for (const step of summary.steps ?? []) if (agg.steps.length < MAX_STEPS) agg.steps.push(step);
    });
  }
  return {
    noteAttempt(provider, capability, status, meta = {}) {
      const state = current();
      const ids = safeIds([provider]);
      if (state === undefined || ids.length === 0 || state.attempts.length >= 64) return;
      const httpStatus = validHttp(meta.httpStatus);
      const reason = meta.reason === undefined || status === 'succeeded' ? undefined : safeReason(meta.reason);
      state.attempts.push({
        provider: ids[0] as string,
        capability,
        status,
        ...(reason === undefined ? {} : { reason }),
        ...(httpStatus === undefined ? {} : { httpStatus }),
      });
    },
    noteTrail(capability, tried, answered) {
      const state = current();
      if (state !== undefined) state.trails[capability] = { tried: safeIds(tried), answered: safeIds(answered) };
    },
    noteCache(providers: readonly string[] = []) {
      const state = current();
      if (state !== undefined) {
        state.cacheHits += 1;
        state.cacheProviders = safeIds(providers);
      }
    },
    lastUsed() {
      const state = current();
      if (state === undefined) return [];
      const trail = state.trails[state.capability];
      if (trail !== undefined) return safeIds(trail.answered);
      return safeIds(
        state.attempts.filter((item) => item.capability === state.capability && item.status === 'succeeded').map((item) => item.provider),
      );
    },
    read(callId) {
      if (typeof callId !== 'string' || !CALL_ID.test(callId)) return undefined;
      const own = entries.get(callId);
      if (own !== undefined) return own;
      const base = callId.split(':')[0];
      if (base !== undefined && base !== callId) {
        const baseOwn = entries.get(base);
        if (baseOwn !== undefined) return baseOwn;
      }
      const agg = roots.get(callId);
      if (agg === undefined || agg.completed === 0) return undefined;
      const failedAll = agg.failed >= agg.completed;
      return {
        version: 1,
        capability: agg.searches >= agg.fetches ? 'search' : 'fetch',
        outcome: failedAll ? 'failed' : agg.searches > 0 && agg.sources === 0 && agg.http200 === 0 ? 'empty' : 'succeeded',
        ...(failedAll && agg.reason !== undefined ? { reason: agg.reason } : {}),
        cached: agg.cacheHits > 0,
        searches: agg.searches,
        fetches: agg.fetches,
        ...(agg.sources > 0 || agg.searches > 0 ? { sources: agg.sources } : {}),
        ...(agg.http200 > 0 ? { statusCode: 200 } : {}),
        providers: failedAll ? [] : [...agg.providers],
        fallbacks: agg.fallbacks,
        ...(agg.steps.length === 0 ? {} : { steps: [...agg.steps] }),
      };
    },
    clear() {
      entries.clear();
      scopes.clear();
      roots.clear();
    },
  };
}

export function classifyAttemptError(error: unknown): { status: AttemptStatus; reason: string; httpStatus?: number } {
  const httpStatus = validHttp(failureStatus(error));
  const code = String(asRecord(error)?.code ?? '');
  const base = { status: 'failed' as const, ...(httpStatus === undefined ? {} : { httpStatus }) };
  if (code === 'WEB_PRIVATE_URL' || code === 'WEB_INVALID_URL' || code === 'WEB_BLOCKED_URL') return { ...base, reason: 'blocked' };
  if (code === 'WEB_ABORTED') return { status: 'failed', reason: 'aborted' };
  if (code === 'WEB_FETCH_TIMEOUT' || httpStatus === 408) return { ...base, reason: 'timeout' };
  const kind = classifyFailure(error);
  return { ...base, reason: kind === 'quota' ? (httpStatus === 429 ? 'rate-limit' : 'quota') : kind === 'transient' ? 'network' : kind };
}
