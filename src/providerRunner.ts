import { canFallbackFailure, FAILURE_CLASSES, errorMessage, failureStatus, internalErrorMark, webError } from './errors.ts';
import type { Clock } from './deadline.ts';
import { attemptsAfterSkip, canAttempt } from './attemptPolicy.ts';
import { providerSettings } from './settings.ts';

type Capability = 'search' | 'fetch';

type CapabilityCall<Request, Result> = (request: Request, signal?: AbortSignal) => Promise<Result>;

interface RunnerProvider<Request, Result> {
  available(): boolean;
  ready(): Promise<boolean>;
  search?: CapabilityCall<Request, Result>;
  searchWithDomains?: (request: Request, domains: string[], signal?: AbortSignal) => Promise<Result>;
  fetch?: CapabilityCall<Request, Result>;
}

export interface AttemptOptions {
  readonly domains?: readonly string[];
}

export interface AttemptContext<Request> {
  readonly provider: string;
  readonly capability: Capability;
  readonly request: Request;
  readonly signal?: AbortSignal;
  readonly settings: object;
}

export interface AttemptPermit {
  readonly source: string;
  readonly state?: object;
}

export interface ProviderSkipDetails {
  readonly code: string;
  readonly message: string;
  readonly status?: number;
  readonly retryAfterMs?: number;
}

export type ProviderSkipFailure =
  (ProviderSkipDetails & { readonly attempted?: false }) | (ProviderSkipDetails & { readonly attempted: true });

export type AttemptGuardDecision<Request> =
  { readonly permit: AttemptPermit; readonly request?: Request } | { readonly skip: string; readonly failure?: ProviderSkipFailure };

export interface AttemptGuard<Request, Result> {
  begin(context: AttemptContext<Request>): Promise<AttemptGuardDecision<Request>>;
  commit?(permit: AttemptPermit, result: Result, context: AttemptContext<Request>): Promise<Result> | Result;
  fail?(permit: AttemptPermit, error: unknown, context: AttemptContext<Request>): Promise<void> | void;
}

interface BreakerState {
  failures: number;
  blockedUntil?: number;
  reference?: string;
  stamp?: number;
}

export interface RunnerSettings {
  fallbackFailureClasses: readonly string[];
  breakerCooldownMs: number;
  breakerFailureThreshold: number;
}

type DebugSink = (message: string, details: { capability: Capability; tried: string[]; answered: Array<string | undefined> }) => void;

type Inspection<Request, Result> =
  { provider: RunnerProvider<Request, Result>; reason?: string } | { provider?: undefined; reason: string };

interface WeakPolicy<Result> {
  isWeak(result: Result): boolean;
  maxFallbacks: number;
}

interface RunOptions<Request, Result> {
  capability: Capability;
  order: readonly string[];
  request: Request;
  signal?: AbortSignal;
  weak?: WeakPolicy<Result>;
  deadlineSignal?: AbortSignal;
  maxAttempts?: number;
}

export function providerCapabilityEnabled(settings: object, name: string, capability: Capability): boolean {
  const section = providerSettings(settings, name);
  const capabilitySetting = capability === 'search' ? 'searchEnabled' : 'fetchEnabled';
  return section?.enabled !== false && section?.[capabilitySetting] !== false;
}

function allowedFailureClasses(settings: RunnerSettings): Set<string> {
  return new Set(settings.fallbackFailureClasses ?? FAILURE_CLASSES);
}

function cooldownUntil(settings: RunnerSettings, now: number): number {
  return now + (settings.breakerCooldownMs ?? 300_000);
}

function credentialReference(settings: RunnerSettings, name: string): string | undefined {
  const reference = providerSettings(settings, name)?.apiKeyEnv;
  return typeof reference === 'string' && reference.trim().length > 0 ? reference.trim() : undefined;
}

function methodFor<Request, Result>(
  provider: RunnerProvider<Request, Result>,
  capability: Capability,
  options?: AttemptOptions,
): CapabilityCall<Request, Result> | undefined {
  if (options?.domains !== undefined) {
    const domainCall = capability === 'search' ? provider.searchWithDomains : undefined;
    if (typeof domainCall !== 'function') return undefined;
    const domains = [...options.domains];
    return (request, signal) => domainCall.call(provider, request, domains, signal);
  }
  const call = provider[capability];
  return typeof call === 'function' ? (request, signal) => call.call(provider, request, signal) : undefined;
}

export class ProviderHealth {
  declare state: Map<string, BreakerState>;
  declare stamp: number;
  declare clock: Clock;

  constructor(clock: Clock) {
    this.state = new Map();
    this.stamp = 0;
    this.clock = clock;
  }

  blocked(name: string, reference: string | undefined): boolean {
    const state = this.state.get(name);
    if (state?.blockedUntil === undefined) return false;
    if (state.reference !== undefined && reference !== state.reference) {
      this.state.delete(name);
      return false;
    }
    if (this.clock() >= state.blockedUntil) {
      this.state.delete(name);
      return false;
    }
    return true;
  }

  failure(name: string, settings: RunnerSettings, reference: string | undefined): void {
    const state = this.state.get(name) ?? { failures: 0 };
    state.failures += 1;
    const threshold = settings.breakerFailureThreshold ?? 3;
    if (state.failures >= threshold) {
      state.blockedUntil = cooldownUntil(settings, this.clock());
      state.reference = reference;
      state.failures = 0;
    }
    this.stamp += 1;
    state.stamp = this.stamp;
    this.state.set(name, state);
  }

  exhausted(name: string, settings: RunnerSettings, reference: string | undefined): void {
    this.stamp += 1;
    this.state.set(name, { failures: 0, blockedUntil: cooldownUntil(settings, this.clock()), reference, stamp: this.stamp });
  }

  success(name: string, since: number): void {
    const state = this.state.get(name);
    if (state !== undefined && (state.stamp ?? 0) > since) return;
    this.state.delete(name);
  }
}

export class ProviderSkipError extends Error {
  declare reason: string;
  declare failure: ProviderSkipFailure | undefined;

  constructor(reason: string, failure?: ProviderSkipFailure) {
    super(reason);
    this.name = 'ProviderSkipError';
    this.reason = reason;
    this.failure = failure;
  }

  get status(): number | undefined {
    return this.failure?.status;
  }

  get retryAfterMs(): number | undefined {
    return this.failure?.retryAfterMs;
  }
}

export class ProviderRunner<Request, Result> {
  declare settings: () => RunnerSettings;
  declare providers: Record<string, RunnerProvider<Request, Result>>;
  declare health: ProviderHealth;
  declare debug: DebugSink | undefined;
  declare guards: readonly AttemptGuard<Request, Result>[];

  constructor({
    settings,
    providers,
    debug,
    clock,
    guards = [],
  }: {
    settings: () => RunnerSettings;
    providers: Record<string, RunnerProvider<Request, Result>>;
    debug?: unknown;
    clock: Clock;
    guards?: readonly AttemptGuard<Request, Result>[];
  }) {
    this.settings = settings;
    this.providers = providers;
    this.health = new ProviderHealth(clock);
    this.debug = typeof debug === 'function' ? (debug as DebugSink) : undefined;
    this.guards = guards;
  }

  recordTrail(capability: Capability, tried: string[], answered: Array<string | undefined>): void {
    this.debug?.('provider trail', { capability, tried, answered });
  }

  candidates(capability: Capability, order?: readonly string[]): string[] {
    const settings = this.settings();
    const names: readonly string[] = order ?? Object.keys(this.providers);
    return names.filter((name) => {
      const provider = this.providers[name];
      return provider !== undefined && typeof provider[capability] === 'function' && providerCapabilityEnabled(settings, name, capability);
    });
  }

  available(capability: Capability, order?: readonly string[]): boolean {
    return this.candidates(capability, order).some((name) => this.providers[name].available());
  }

  async ready(capability: Capability, order?: readonly string[]): Promise<boolean> {
    for (const name of this.candidates(capability, order)) {
      try {
        if (await this.providers[name].ready()) return true;
      } catch {}
    }
    return false;
  }

  async inspect(name: string, capability: Capability, options?: AttemptOptions): Promise<Inspection<Request, Result>> {
    const settings = this.settings();
    const provider = this.providers[name];
    if (provider === undefined || methodFor(provider, capability, options) === undefined) {
      return { reason: `${name}: unavailable` };
    }
    if (!providerCapabilityEnabled(settings, name, capability)) {
      return { reason: providerSettings(settings, name)?.enabled === false ? `${name}: disabled` : `${name}: capability disabled` };
    }
    if (this.health.blocked(name, credentialReference(settings, name))) return { reason: `${name}: cooling down` };
    if (!provider.available()) return { reason: `${name}: unavailable` };
    try {
      if (!(await provider.ready())) return { reason: `${name}: credential missing` };
    } catch {
      return { reason: `${name}: readiness check failed` };
    }
    return { provider };
  }

  async attempt(name: string, capability: Capability, request: Request, signal?: AbortSignal, options?: AttemptOptions): Promise<Result> {
    const settings = this.settings();
    const allowed = allowedFailureClasses(settings);
    const since = this.health.stamp;
    const { provider, reason } = await this.inspect(name, capability, options);
    const call = provider === undefined ? undefined : methodFor(provider, capability, options);
    if (call === undefined) throw new ProviderSkipError(reason ?? `${name}: unavailable`);
    let guardedRequest = request;
    const context: AttemptContext<Request> = { provider: name, capability, request, signal, settings };
    const acquired: Array<{ guard: AttemptGuard<Request, Result>; permit: AttemptPermit }> = [];
    try {
      for (const guard of this.guards) {
        const decision = await guard.begin({ ...context, request: guardedRequest });
        if ('skip' in decision) throw new ProviderSkipError(`${name}: ${decision.skip}`, decision.failure);
        acquired.push({ guard, permit: decision.permit });
        if (decision.request !== undefined) guardedRequest = decision.request;
      }
      let result = await call(guardedRequest, signal);
      for (const { guard, permit } of [...acquired].reverse()) {
        if (guard.commit !== undefined) result = await guard.commit(permit, result, { ...context, request: guardedRequest });
      }
      this.health.success(name, since);
      return result;
    } catch (error) {
      for (const { guard, permit } of [...acquired].reverse()) {
        try {
          await guard.fail?.(permit, error, { ...context, request: guardedRequest });
        } catch (cleanupError) {
          this.debug?.('provider guard cleanup failed', {
            capability,
            tried: [name],
            answered: [errorMessage(cleanupError)],
          });
        }
      }
      const attemptedFailure = error instanceof ProviderSkipError && error.failure?.attempted === true ? error.failure : undefined;
      if (error instanceof ProviderSkipError && attemptedFailure === undefined) throw error;
      const failure = attemptedFailure ?? error;
      if (!canFallbackFailure(failure, allowed)) throw error;
      const source = internalErrorMark(error)?.source;
      const targetSpecific = source === 'fetch-target-access' || source === 'fetch-target-dynamic' || source === 'fetch-target-content';
      if (attemptedFailure !== undefined || capability !== 'fetch' || !targetSpecific) {
        const reference = credentialReference(settings, name);
        const status = failureStatus(failure);
        if (status === 404 || status === 410) {
          this.debug?.('provider target not found', { capability, tried: [name], answered: [errorMessage(error)] });
        } else if (status === 402) {
          this.health.exhausted(name, settings, reference);
        } else {
          this.health.failure(name, settings, reference);
        }
      }
      throw error;
    }
  }

  async run({ capability, order, request, signal, weak, deadlineSignal, maxAttempts }: RunOptions<Request, Result>): Promise<Result> {
    const allowed = allowedFailureClasses(this.settings());
    const attempts: string[] = [];
    const tried: string[] = [];
    let eligible = 0;
    let weakName: string | undefined;
    let weakResult: Result | undefined;
    let weakFallbacks = 0;
    let realAttempts = 0;
    let calledFailure = false;
    for (const name of order) {
      const chasing = weakResult !== undefined;
      if (weakResult !== undefined && (weak === undefined || weakFallbacks >= weak.maxFallbacks)) {
        this.recordTrail(capability, tried, [weakName]);
        return weakResult;
      }
      if (maxAttempts !== undefined && !canAttempt(realAttempts, maxAttempts)) break;
      try {
        const result = await this.attempt(name, capability, request, signal);
        realAttempts += 1;
        tried.push(name);
        if (weak === undefined || !weak.isWeak(result)) {
          this.recordTrail(capability, tried, [name]);
          return result;
        }
        weakName = name;
        weakResult = result;
        if (chasing) weakFallbacks += 1;
      } catch (error) {
        if (error instanceof ProviderSkipError) {
          attempts.push(error.reason);
          const dispatched = error.failure?.attempted === true;
          realAttempts = attemptsAfterSkip(realAttempts, dispatched);
          if (dispatched) calledFailure = true;
          continue;
        }
        realAttempts += 1;
        if (!canFallbackFailure(error, allowed)) {
          tried.push(name);
          this.recordTrail(capability, tried, []);
          throw error;
        }
        tried.push(name);
        eligible += 1;
        attempts.push(`${name}: ${errorMessage(error)}`);
        if (deadlineSignal?.aborted === true) {
          if (weakResult !== undefined) {
            this.recordTrail(capability, tried, [weakName]);
            return weakResult;
          }
          throw error;
        }
        if (chasing) weakFallbacks += 1;
      }
    }
    if (weakResult !== undefined) {
      this.recordTrail(capability, tried, [weakName]);
      return weakResult;
    }
    this.recordTrail(capability, tried, []);
    throw webError(
      `All ${capability} providers failed (${attempts.length > 0 ? attempts.join('; ') : 'no providers configured'})`,
      eligible === 0 && !calledFailure ? 'WEB_PROVIDER_UNAVAILABLE' : 'WEB_PROVIDER_ERROR',
    );
  }
}
