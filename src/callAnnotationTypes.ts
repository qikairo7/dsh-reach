export type CallAnnotationStepStatus = 'used' | 'failed' | 'empty' | 'skipped';
export interface CallAnnotationStep {
  readonly provider: string;
  readonly capability: 'search' | 'fetch';
  readonly status: CallAnnotationStepStatus;
  readonly reason?: string;
  readonly httpStatus?: number;
}

export interface CallAnnotation {
  readonly version: 1;
  readonly capability: 'search' | 'fetch';
  readonly outcome: 'succeeded' | 'empty' | 'failed';
  readonly blocked?: boolean;
  readonly reason?: string;
  readonly searches?: number;
  readonly fetches?: number;
  readonly cached: boolean;
  readonly sources?: number;
  readonly statusCode?: number;
  readonly providers: readonly string[];
  readonly fallbacks: number;
  readonly steps?: readonly CallAnnotationStep[];
}

export interface CallAnnotationSlotProps {
  readonly callId: string;
  readonly toolName: string;
}

export const CALL_ANNOTATION_PATH = '/api/dsh-reach/call-annotation';
