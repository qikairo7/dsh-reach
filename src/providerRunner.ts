import { FAILURE_CLASSES, classifyFailure, errorMessage, failureStatus, isRecoverable, webError } from './errors.ts';
import type { Clock } from './deadline.ts';
import { providerSettings } from './settings.ts';

type Capability = 'search' | 'fetch';

type CapabilityCall<Request, Result> = (request: Request, signal?: AbortSignal) => Promise<Result>;

interface RunnerProvider<Request, Result> {
  available(): boolean;
  ready(): Promise<boolean>;
  search?: CapabilityCall<Request, Result>;
  fetch?: CapabilityCall<Request, Result>;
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
  isFree(name: string): boolean;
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

  constructor(reason: string) {
    super(reason);
    this.name = 'ProviderSkipError';
    this.reason = reason;
  }
}

export class ProviderRunner<Request, Result> {
  declare settings: () => RunnerSettings;
  declare providers: Record<string, RunnerProvider<Request, Result>>;
  declare health: ProviderHealth;
  declare debug: DebugSink | undefined;

  constructor({
    settings,
    providers,
    debug,
    clock,
  }: {
    settings: () => RunnerSettings;
    providers: Record<string, RunnerProvider<Request, Result>>;
    debug?: unknown;
    clock: Clock;
  }) {
    this.settings = settings;
    this.providers = providers;
    this.health = new ProviderHealth(clock);
    this.debug = typeof debug === 'function' ? (debug as DebugSink) : undefined;
  }

  recordTrail(capability: Capability, tried: string[], answered: Array<string | undefined>): void {
    this.debug?.('provider trail', { capability, tried, answered });
  }

  candidates(capability: Capability, order?: readonly string[]): string[] {
    const settings = this.settings();
    const names: readonly string[] = order ?? Object.keys(this.providers);
    return names.filter((name) => {
      const provider = this.providers[name];
      const section = providerSettings(settings, name);
      const capabilityEnabled = capability === 'search' ? section?.searchEnabled !== false : section?.fetchEnabled !== false;
      return provider !== undefined && typeof provider[capability] === 'function' && section?.enabled !== false && capabilityEnabled;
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

  async inspect(name: string, capability: Capability): Promise<Inspection<Request, Result>> {
    const settings = this.settings();
    const provider = this.providers[name];
    if (provider === undefined || typeof provider[capability] !== 'function') {
      return { reason: `${name}: unavailable` };
    }
    if (providerSettings(settings, name)?.enabled === false) {
      return { reason: `${name}: disabled` };
    }
    const capabilitySetting = capability === 'search' ? 'searchEnabled' : 'fetchEnabled';
    if (providerSettings(settings, name)?.[capabilitySetting] === false) {
      return { reason: `${name}: capability disabled` };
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

  async attempt(name: string, capability: Capability, request: Request, signal?: AbortSignal): Promise<Result> {
    const settings = this.settings();
    const allowed = allowedFailureClasses(settings);
    const since = this.health.stamp;
    const { provider, reason } = await this.inspect(name, capability);
    if (provider === undefined) throw new ProviderSkipError(reason);
    try {
      const result = await provider[capability]!(request, signal);
      this.health.success(name, since);
      return result;
    } catch (error) {
      if (!isRecoverable(error) || !allowed.has(classifyFailure(error))) throw error;
      const reference = credentialReference(settings, name);
      if (failureStatus(error) === 402) this.health.exhausted(name, settings, reference);
      else this.health.failure(name, settings, reference);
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
    for (const name of order) {
      const chasing = weakResult !== undefined;
      if (weakResult !== undefined && (weak === undefined || !weak.isFree(name) || weakFallbacks >= weak.maxFallbacks)) {
        this.recordTrail(capability, tried, [weakName]);
        return weakResult;
      }
      if (maxAttempts !== undefined && realAttempts >= maxAttempts) break;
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
          continue;
        }
        realAttempts += 1;
        if (!isRecoverable(error) || !allowed.has(classifyFailure(error))) {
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
      eligible === 0 ? 'WEB_PROVIDER_UNAVAILABLE' : 'WEB_PROVIDER_ERROR',
    );
  }
}
