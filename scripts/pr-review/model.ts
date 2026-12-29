export interface PullRequestInfo {
  readonly draft?: boolean;
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly headSha: string;
  readonly baseSha: string;
  readonly changedFiles?: number;
  readonly baseRef: string;
  readonly headRef: string;
  readonly headRepo: string;
  readonly author: string;
  readonly state: string;
  readonly mergeableState: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface FileChange {
  readonly filename: string;
  readonly previousFilename?: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly patch: string;
}

export interface TestResultItem {
  readonly titlePath: readonly string[];
  readonly key: string;
  readonly status: string;
  readonly target: string;
  readonly selected: boolean;
  readonly durationMs: number;
}

export interface CoverageMetric {
  readonly pct: number;
  readonly covered: number;
  readonly total: number;
}

export interface CoverageData {
  readonly lines: CoverageMetric;
  readonly branches: CoverageMetric;
  readonly functions: CoverageMetric;
}

export interface EvidenceItem {
  readonly name: string;
  readonly title: string;
  readonly screenshot: string;
  readonly requestCount: number | null;
  readonly modelRequestCount: number | null;
  readonly hosts: readonly string[];
}

export interface E2eSnapshot {
  readonly label: string;
  readonly runId: number | null;
  readonly runAttempt: number;
  readonly runUrl: string;
  readonly headSha: string;
  readonly createdAt: string;
  readonly note: string;
  readonly summary: {
    readonly selected: number;
    readonly executed: number;
    readonly passed: number;
    readonly failed: number;
    readonly skipped: number;
  } | null;
  readonly results: readonly TestResultItem[];
  readonly coverage: CoverageData | null;
  readonly evidence: readonly EvidenceItem[];
  readonly imagesDir: string;
}

export interface CollisionItem {
  readonly number: number;
  readonly title: string;
  readonly author: string;
  readonly url: string;
  readonly mergeableState: string;
  readonly overlapFiles: readonly string[];
  readonly hotFiles: readonly string[];
}

export interface CollisionData {
  readonly totalOpenPrs: number;
  readonly checkedCount: number;
  readonly truncated: boolean;
  readonly items: readonly CollisionItem[];
}

export interface CheckRunItem {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string;
  readonly url: string;
}

export interface RenderContext {
  readonly repo: string;
  readonly pr: PullRequestInfo;
  readonly files: readonly FileChange[];
  readonly commits: readonly string[];
  readonly isRedLinePath: (filePath: string) => boolean;
  readonly head: E2eSnapshot;
  readonly main: E2eSnapshot;
  readonly collision: CollisionData;
  readonly checks: readonly CheckRunItem[];
  readonly runUrl: string;
}
