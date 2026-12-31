import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-tools';
import type { CallAnnotation } from './callAnnotationTypes.ts';

export type { CallAnnotation, CallAnnotationSlotProps } from './callAnnotationTypes.ts';
export { CALL_ANNOTATION_PATH } from './callAnnotationTypes.ts';

interface CallState {
  readonly capability: 'search' | 'fetch';
  readonly providers: string[];
  cacheHits: number;
}

interface RootAggregate {
  sources: number;
  searches: number;
  fetches: number;
  cacheHits: number;
  http200: number;
  failed: number;
  blocked: number;
  providers: string[];
  completed: number;
}

export interface CallAnnotationTracker {
  noteSource(provider: string): void;
  noteCache(): void;
  read(callId: unknown): CallAnnotation | undefined;
  clear(): void;
}

const MAX_CALL_ANNOTATIONS = 512;
export const sharedCallAnnotations = { current: undefined as CallAnnotationTracker | undefined };
const CALL_ID = /^[A-Za-z0-9_.:-]{1,192}$/u;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function errorCode(result: Record<string, unknown>): string {
  const error = record(result.error);
  const info = record(error?.info);
  if (typeof info?.code === 'string') return info.code;
  return typeof error?.code === 'string' ? error.code : '';
}

function annotationSummary(state: CallState, result: unknown, enteredPlugin: boolean): CallAnnotation {
  const entry = record(result);
  const value = record(entry?.value);
  const sources = state.capability === 'search' && Array.isArray(value?.sources) ? value.sources.length : undefined;
  const statusCode = state.capability === 'fetch' && typeof value?.statusCode === 'number' ? value.statusCode : undefined;
  const code = errorCode(entry ?? {});
  const blocked = /WEB_(?:PRIVATE_URL|INVALID_URL|BLOCKED_URL|ABORTED)/u.test(code) || code.startsWith('AUTO_REVIEW_');
  const rejected = statusCode !== undefined && (statusCode < 200 || statusCode >= 300);
  const providers = [...new Set(state.providers)].slice(0, 8);
  return {
    version: 1,
    capability: state.capability,
    outcome: !enteredPlugin || entry?.isError === true || blocked || rejected ? 'failed' : sources === 0 ? 'empty' : 'succeeded',
    ...(blocked ? { blocked: true } : {}),
    cached: state.cacheHits > 0,
    ...(sources === undefined ? {} : { sources }),
    ...(statusCode === undefined ? {} : { statusCode }),
    providers,
    fallbacks: Math.max(0, providers.length - 1),
  };
}

export function createCallAnnotationTracker(ctx: Context): CallAnnotationTracker {
  const storage = new AsyncLocalStorage<{ state: CallState; rootCallId: string }>();
  const scopes = new Map<string, { state: CallState; rootCallId: string }>();
  const entries = new Map<string, CallAnnotation>();
  const roots = new Map<string, RootAggregate>();
  const evict = <T>(map: Map<string, T>): void => {
    while (map.size > MAX_CALL_ANNOTATIONS) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };
  const remember = (callId: string, value: CallAnnotation): void => {
    if (!CALL_ID.test(callId)) return;
    entries.delete(callId);
    entries.set(callId, value);
    evict(entries);
  };
  if (typeof ctx.on === 'function') {
    ctx.on('tools/execute', (exec, next) => {
      if (exec.name !== 'web_search' && exec.name !== 'web_fetch') return next();
      const callId = String(exec.callId);
      const rootCallId = typeof exec.rootCallId === 'string' && exec.rootCallId !== '' ? exec.rootCallId : callId;
      if (!CALL_ID.test(callId) || !CALL_ID.test(rootCallId)) return next();
      const frame = {
        state: { capability: exec.name === 'web_search' ? ('search' as const) : ('fetch' as const), providers: [], cacheHits: 0 },
        rootCallId,
      };
      scopes.set(callId, frame);
      evict(scopes);
      return storage.run(frame, next);
    });
    ctx.on('tools/result', (exec, result) => {
      if (exec.name !== 'web_search' && exec.name !== 'web_fetch') return;
      const callId = String(exec.callId);
      const frame = scopes.get(callId) ?? storage.getStore();
      scopes.delete(callId);
      const summary = annotationSummary(
        frame?.state ?? { capability: exec.name === 'web_search' ? 'search' : 'fetch', providers: [], cacheHits: 0 },
        result,
        frame !== undefined,
      );
      remember(callId, summary);
      const rootCallId = frame?.rootCallId ?? (typeof exec.rootCallId === 'string' && exec.rootCallId !== '' ? exec.rootCallId : callId);
      if (rootCallId !== '' && rootCallId !== callId && CALL_ID.test(rootCallId)) {
        const aggregate = roots.get(rootCallId) ?? {
          sources: 0,
          searches: 0,
          fetches: 0,
          cacheHits: 0,
          http200: 0,
          failed: 0,
          blocked: 0,
          providers: [],
          completed: 0,
        };
        roots.delete(rootCallId);
        roots.set(rootCallId, aggregate);
        evict(roots);
        aggregate.completed += 1;
        if (summary.capability === 'search') aggregate.searches += 1;
        else aggregate.fetches += 1;
        aggregate.sources += summary.sources ?? 0;
        aggregate.cacheHits += summary.cached ? 1 : 0;
        if (summary.statusCode !== undefined && summary.statusCode >= 200 && summary.statusCode < 300) {
          aggregate.http200 += 1;
        }
        if (summary.outcome === 'failed') aggregate.failed += 1;
        if (summary.blocked || summary.statusCode === 403) aggregate.blocked += 1;
        for (const provider of summary.providers) {
          if (!aggregate.providers.includes(provider) && aggregate.providers.length < 8) aggregate.providers.push(provider);
        }
      }
    });
  }
  return {
    noteSource(provider) {
      const state = storage.getStore()?.state;
      const name = provider.trim().slice(0, 64);
      if (state !== undefined && name !== '' && state.providers.length < 32 && !state.providers.includes(name)) {
        state.providers.push(name);
      }
    },
    noteCache() {
      const frame = storage.getStore();
      if (frame !== undefined) frame.state.cacheHits++;
    },
    read(callId) {
      if (typeof callId !== 'string' || !CALL_ID.test(callId)) return undefined;
      const own = entries.get(callId);
      if (own !== undefined) return own;
      const aggregate = roots.get(callId);
      if (aggregate === undefined || aggregate.completed === 0) return undefined;
      const capability: 'search' | 'fetch' = aggregate.searches >= aggregate.fetches ? 'search' : 'fetch';
      return {
        version: 1,
        capability,
        outcome:
          aggregate.failed >= aggregate.completed
            ? 'failed'
            : aggregate.searches > 0 && aggregate.sources === 0 && aggregate.http200 === 0
              ? 'empty'
              : 'succeeded',
        cached: aggregate.cacheHits > 0,
        searches: aggregate.searches,
        fetches: aggregate.fetches,
        ...(aggregate.sources > 0 || aggregate.searches > 0 ? { sources: aggregate.sources } : {}),
        ...(aggregate.http200 > 0 ? { statusCode: 200 } : {}),
        ...(aggregate.blocked > 0 && aggregate.http200 === 0 ? { blocked: true } : {}),
        providers: [...aggregate.providers],
        fallbacks: 0,
      };
    },
    clear() {
      entries.clear();
      scopes.clear();
      roots.clear();
    },
  };
}
