import type { Context } from '@deepseek-ai/cordis';
import { createProbe, type SearchHealthOptions } from './probe.ts';
import { registerHealthRoute, type ManagementRoutesOptions } from './routes.ts';

export type { ManagementRoutesOptions, SearchHealthOptions };

export function registerSearchHealthRoute(ctx: Context, options: SearchHealthOptions & { readonly now?: () => number }): void {
  registerHealthRoute(ctx, { probe: createProbe(options), now: options.now });
}
