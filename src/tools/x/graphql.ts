import { readFileSync } from 'node:fs';
import { upstreamChanged } from './errors.ts';

const GRAPHQL_BASE = 'https://x.com/i/api/graphql';
const REGISTRY_URL = new URL('./static/graphql.json', import.meta.url);

interface GraphqlOperationMeta {
  readonly queryId: string;
  readonly operationType: string;
  readonly featureSwitches: readonly string[];
  readonly fieldToggles: readonly string[];
}

interface GraphqlRegistry {
  readonly generatedAt: string;
  readonly frontendSha: string;
  readonly operations: Readonly<Record<string, GraphqlOperationMeta>>;
  readonly featureDefaults: Readonly<Record<string, boolean>>;
}

interface GraphqlRequestBody {
  variables: Record<string, unknown>;
  features?: Record<string, boolean>;
  fieldToggles?: Record<string, boolean> | null;
  queryId?: string;
}

let cached: GraphqlRegistry | null = null;

function registry(): GraphqlRegistry {
  if (!cached) {
    const parsed: GraphqlRegistry = JSON.parse(readFileSync(REGISTRY_URL, 'utf8'));
    cached = parsed;
  }
  return cached;
}

const BROWSER_FIELD_TOGGLES: Record<string, Record<string, boolean> | null> = { SearchTimeline: null };

export class GraphQLOperation {
  declare name: string;
  declare meta: GraphqlOperationMeta;

  constructor(name: string) {
    const op = registry().operations[name];
    if (!op) throw upstreamChanged(`GraphQL 注册表里没有操作 ${name}`);
    this.name = name;
    this.meta = op;
  }

  path(): string {
    return `/i/api/graphql/${this.meta.queryId}/${this.name}`;
  }

  url(): string {
    return `${GRAPHQL_BASE}/${this.meta.queryId}/${this.name}`;
  }

  features(): Record<string, boolean> {
    const defaults = registry().featureDefaults;
    const out: Record<string, boolean> = {};
    for (const key of this.meta.featureSwitches) out[key] = defaults[key] ?? false;
    return out;
  }

  fieldToggles(): Record<string, boolean> | null {
    if (this.name in BROWSER_FIELD_TOGGLES) return BROWSER_FIELD_TOGGLES[this.name];
    const defaults = registry().featureDefaults;
    const out: Record<string, boolean> = {};
    for (const key of this.meta.fieldToggles) out[key] = defaults[key] ?? false;
    return out;
  }

  jsonBody(variables: Record<string, unknown>): GraphqlRequestBody {
    const body: GraphqlRequestBody = { variables };
    const features = this.features();
    if (Object.keys(features).length) body.features = features;
    const toggles = this.fieldToggles();
    if (toggles && Object.keys(toggles).length) body.fieldToggles = toggles;
    body.queryId = this.meta.queryId;
    return body;
  }
}
