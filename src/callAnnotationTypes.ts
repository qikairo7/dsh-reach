export interface CallAnnotation {
  readonly version: 1;
  readonly capability: 'search' | 'fetch';
  readonly outcome: 'succeeded' | 'empty' | 'failed';
  readonly blocked?: boolean;
  readonly searches?: number;
  readonly fetches?: number;
  readonly cached: boolean;
  readonly sources?: number;
  readonly statusCode?: number;
  readonly providers: readonly string[];
  readonly fallbacks: number;
}

export interface CallAnnotationSlotProps {
  readonly callId: string;
  readonly toolName: string;
}

export const CALL_ANNOTATION_PATH = '/api/dsh-reach/call-annotation';
