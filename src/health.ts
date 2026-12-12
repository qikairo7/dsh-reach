import type { Context } from '@deepseek-ai/cordis';
import { createProbe, type SearchHealthOptions } from './probe.ts';
import { registerHealthRoute, registerManagementRoutes, type ManagementRoutesOptions } from './routes.ts';

export type { ManagementRoutesOptions, SearchHealthOptions };

export function registerProviderManagementRoutes(ctx: Context, options: ManagementRoutesOptions): void {
  registerManagementRoutes(ctx, options);
}

export function registerSearchHealthRoute(ctx: Context, options: SearchHealthOptions & { readonly now?: () => number }): void {
  registerHealthRoute(ctx, { probe: createProbe(options), now: options.now });
}
