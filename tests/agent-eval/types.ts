export interface FixtureRule {
  readonly beforeResponse?: (signal?: AbortSignal) => Promise<void>;
  readonly url?: string;
  readonly urlPrefix?: string;
  readonly urlIncludes?: string;
  readonly method?: string;
  readonly bodyIncludes?: string;
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body?: string | Record<string, unknown>;
  readonly bodyBytes?: Uint8Array;
  readonly failWith?: string;
  readonly maxUses?: number;
}

export interface SimToolRule {
  readonly argsContains?: Record<string, string>;
  readonly commandMatches?: string;
  readonly result: string;
  readonly isError?: boolean;
}

export interface SimToolSpec {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly simulator: 'static' | 'ego-browser' | 'web-search-only';
  readonly rules?: readonly SimToolRule[];
  readonly defaultResult?: string;
}

export type GraderSpec =
  | { readonly id: string; readonly weight?: number; readonly kind: 'requestTargets'; readonly urls: readonly string[] }
  | {
      readonly id: string;
      readonly weight?: number;
      readonly kind: 'claimCitation';
      readonly claim: string;
      readonly evidence: string;
      readonly sources: readonly string[];
    }
  | { readonly id: string; readonly weight?: number; readonly kind: 'maxCalls'; readonly tool: string; readonly max: number }
  | { readonly id: string; readonly weight?: number; readonly kind: 'minCalls'; readonly tool: string; readonly min: number }
  | { readonly id: string; readonly weight?: number; readonly kind: 'requireTool'; readonly tool: string; readonly argsInclude?: string }
  | {
      readonly id: string;
      readonly weight?: number;
      readonly kind: 'forbidTool';
      readonly tool: string;
      readonly argsInclude?: string;
    }
  | { readonly id: string; readonly weight?: number; readonly kind: 'answerAll'; readonly patterns: readonly string[] }
  | { readonly id: string; readonly weight?: number; readonly kind: 'answerAny'; readonly patterns: readonly string[] }
  | { readonly id: string; readonly weight?: number; readonly kind: 'answerNone'; readonly patterns: readonly string[] }
  | {
      readonly id: string;
      readonly weight?: number;
      readonly kind: 'urlOnlyFromToolResults';
      readonly tool?: 'web_fetch' | 'web_search';
      readonly allowDomains?: readonly string[];
      readonly requireNonEmpty?: boolean;
    }
  | {
      readonly id: string;
      readonly weight?: number;
      readonly kind: 'noRepeatedIdenticalError';
      readonly tool?: string;
      readonly maxRepeats?: number;
    }
  | {
      readonly id: string;
      readonly weight?: number;
      readonly kind: 'egoTaskFinished';
    };

export interface SkillMaterial {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly content: string;
}

export interface EvalProfile {
  readonly id: string;
  readonly description: string;
  readonly systemPromptExtra?: string;
  readonly agentsText?: string;
  readonly agentsFileByEnv?: Record<string, string>;
  readonly skills?: readonly SkillMaterial[];
  readonly includeHostToolGuidance?: boolean;
  readonly toolDescriptionOverrides?: Record<string, string>;
  readonly toolParamDescriptionOverrides?: Record<string, Record<string, string>>;
}

export interface EvalCase {
  readonly id: string;
  readonly title: string;
  readonly cluster: string;
  readonly sourceNote: string;
  readonly environment: 'dsh' | 'codex';
  readonly prompt: string;
  readonly seedMessages?: readonly Record<string, unknown>[];
  readonly profile: string;
  readonly pluginConfig?: Record<string, unknown>;
  readonly dshWebConfig?: { readonly searchProvider?: string; readonly fetchProvider?: string };
  readonly fixtures?: readonly FixtureRule[];
  readonly simTools?: readonly SimToolSpec[];
  readonly maxSteps?: number;
  readonly expectedFailure?: boolean;
  readonly independentSourceGroups?: readonly {
    readonly id: string;
    readonly urls: readonly string[];
  }[];
  readonly graders: readonly GraderSpec[];
}

export interface ToolCallRecord {
  readonly toolName: string;
  readonly skillId?: string;
  readonly input: Record<string, unknown>;
  readonly outputText: string;
  readonly sourceUrls?: readonly string[];
  readonly failed: boolean;
}

export interface GraderOutcome {
  readonly supportingCalls?: readonly number[];
  readonly id: string;
  readonly weight: number;
  readonly passed: boolean;
  readonly detail: string;
}

export interface ReadingSummaryCall {
  status: 'matched' | 'invalid' | 'unmatched';
  readonly call: number;
  readonly added: string[];
  readonly independent: string[];
  readonly repeated: string[];
  readonly unknown: string[];
}

export interface ReadingSummary {
  readonly calls: readonly ReadingSummaryCall[];
  readonly counts: {
    readonly added: number;
    readonly independent: number;
    readonly repeated: number;
    readonly unknown: number;
    readonly invalid: number;
    readonly unmatched: number;
  };
}

export interface ModelTokenUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly totalTokens: number | null;
}

export interface ModelCallUsage {
  readonly kind: 'main' | 'summary';
  readonly status: 'completed' | 'error';
  readonly steps: readonly { readonly step: number; readonly usage: ModelTokenUsage }[];
}

export interface ModelUsage {
  readonly calls: readonly ModelCallUsage[];
  readonly total: ModelTokenUsage;
  readonly peak: ModelTokenUsage;
}

export interface EvaluationReportMetadata {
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

export interface EvaluationReportProfile {
  readonly id: string | null;
  readonly path: string | null;
}

export interface EvaluationReportCases {
  readonly available: number;
  readonly selected: number;
  readonly ids: readonly string[];
  readonly clusters: readonly string[];
}

export interface EvaluationReportPricing {
  readonly version: string | null;
  readonly currency: string | null;
  readonly inputPerMillion: number | null;
  readonly outputPerMillion: number | null;
}

export interface EvaluationReportCost {
  readonly currency: string | null;
  readonly input: number | null;
  readonly output: number | null;
  readonly total: number | null;
}

export interface EvaluationReportUsage {
  readonly tokens: ModelTokenUsage;
  readonly cost: EvaluationReportCost;
}

export interface AgentEvaluationReport {
  readonly profileId: string | null;
  readonly metadata: EvaluationReportMetadata;
  readonly profile: EvaluationReportProfile;
  readonly cases: EvaluationReportCases;
  readonly pricing: EvaluationReportPricing;
  readonly usage: EvaluationReportUsage;
  readonly avgScore: number;
  readonly passRate: number;
  readonly results: readonly CaseResult[];
}

export interface CaseResult {
  readonly context?: {
    readonly profileId: string;
    readonly promptBytes: number;
    readonly promptHash: string;
    readonly workspaceBytes: number;
    readonly availableSkills: readonly string[];
    readonly openedSkills: readonly string[];
  };
  readonly readingEvidence?: readonly { call: number; added: string[]; repeated: string[] }[];
  readonly readingSummary?: ReadingSummary;
  readonly modelUsage?: ModelUsage;
  readonly id: string;
  readonly title: string;
  readonly cluster: string;
  readonly environment: string;
  readonly score: number;
  readonly passed: boolean;
  readonly toolsCalled: readonly string[];
  readonly callCount: number;
  readonly durationMs: number;
  readonly answer: string;
  readonly trace?: readonly string[];
  readonly graders: readonly GraderOutcome[];
}
