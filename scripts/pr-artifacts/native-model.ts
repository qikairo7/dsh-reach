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
  pageBytes?: number;
}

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

export type PageName = 'Visual Diff' | 'Behavior Diff' | 'Code Tour' | 'PR Collision Detector';
export type ArtifactName = 'Review Summary' | PageName;

export interface Artifact {
  name: ArtifactName;
  type: 'generic' | 'embedded_html';
  body: string;
}
