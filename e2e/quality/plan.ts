import { SETTINGS_SPEC } from '../../src/settings.ts';
import { fastSearchLimit } from '../../src/attemptPolicy.ts';

export const modes = ['fast', 'auto', 'quality'];

export function routePlan(route: string, fallbacks: number, publicOnly: boolean) {
  const routed = modes.includes(route);
  const searchMode = routed ? route : 'fast';
  const fetchMode = route === 'quality' ? 'clean' : 'fast';
  const config: Record<string, unknown> = {
    searchMode,
    fetchMode,
    fastMaxFallbacks: fallbacks,
    searchCacheTtlMs: 1,
    fetchCacheTtlMs: 1,
  };
  if (publicOnly) {
    for (const field of SETTINGS_SPEC) if (field.kind === 'string' && field.role === 'credential-ref') config[field.key] = '';
  }
  return { config, provider: routed ? 'auto' : route, searchMode, fetchMode, effectiveFastFallbacks: fastSearchLimit(fallbacks) - 1 };
}
