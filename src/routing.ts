import { classifyIntent } from './intent.ts';
import type { SearchIntent } from './intent.ts';
import { parseQuerySyntax } from './query.ts';
import type { QuerySyntax } from './query.ts';
import { detectLanguage } from './text.ts';

export interface RoutingFacts {
  readonly intent: SearchIntent;
  readonly preferExa?: boolean;
  readonly language: string | undefined;
  readonly syntax: QuerySyntax;
}

export interface RoutingRequest {
  readonly query: string;
  readonly routing?: RoutingFacts;
}

interface RoutingSettings {
  readonly languageRouting?: boolean;
}

function deriveLanguage(syntax: QuerySyntax, query: string, settings: RoutingSettings): string | undefined {
  if (syntax.lang !== undefined) return syntax.lang.split(',')[0];
  return settings.languageRouting !== false ? detectLanguage(query) : undefined;
}

export function routingFacts(query: string, settings: RoutingSettings, intent: SearchIntent): RoutingFacts {
  const syntax = parseQuerySyntax(query);
  const language = deriveLanguage(syntax, query, settings);
  return { intent, language, syntax };
}

export function resolveRouting(request: RoutingRequest, settings: RoutingSettings, now: number): RoutingFacts {
  const syntax = request.routing?.syntax ?? parseQuerySyntax(request.query);
  const intent = request.routing?.intent ?? classifyIntent(request.query, now);
  const language = request.routing?.language ?? deriveLanguage(syntax, request.query, settings);
  return { intent, syntax, language };
}
