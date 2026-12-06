export const UPSTREAM_CHANGED_HINT = 'X 上游已变，等待移植更新';

interface XSearchErrorOptions {
  cause?: unknown;
}

export class XSearchError extends Error {
  declare code: string;

  constructor(message: string, code = 'X_ERROR', options: XSearchErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'XSearchError';
    this.code = code;
  }
}

export function upstreamChanged(detail?: string, cause?: unknown): XSearchError {
  const suffix = detail === undefined || detail === '' ? '' : `：${detail}`;
  return new XSearchError(`${UPSTREAM_CHANGED_HINT}${suffix}`, 'X_UPSTREAM_CHANGED', { cause });
}
