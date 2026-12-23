export interface ChangedFile {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  countsKnown?: false;
  patch?: string;
  comparison?: { base: string; text: string; paired: boolean };
}

export interface Snapshot {
  repo: string;
  number: number;
  sha: string;
  base: string;
  runId: number;
  attempt: number;
  files: ChangedFile[];
  total: number;
  title: string;
  body: string;
  target: string;
  checks: string;
  conclusion: string;
  local?: boolean;
  startedAt?: number;
  pageBytes?: number;
  htmlLimits?: Partial<Record<keyof typeof pageNames, number>>;
}

export const MAX_DESKTOP_PIXELS = 16_777_216;

export interface Images {
  tile?: boolean;
  beforePath?: string;
  afterPath?: string;
  before: string;
  after: string;
  width: number;
  height: number;
}

export interface Overlap {
  number: number;
  sha: string;
  paths: string[];
  domains: string[];
  lines: string[];
}

export type ReadApi = (path: string) => unknown;

export const pageNames = {
  visual: 'Visual Diff',
  behavior: 'Behavior Diff',
  tour: 'Code Tour',
  collision: 'PR Collision Detector',
} as const;

export type PageName = (typeof pageNames)[keyof typeof pageNames];
export type ArtifactName = 'Review Summary' | PageName;
