import { gunzipSync } from 'node:zlib';
import { errorMessage } from './errors.ts';
import { ProviderRequestError, sanitizedRequestError } from './httpErrors.ts';

export function isHTTPURL(value: unknown): boolean {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export const MAX_RESPONSE_BODY_BYTES = 10_000_000;

function charsetFromContentType(contentType: string): string | undefined {
  const match = /(?:^|;)\s*charset\s*=\s*"?([^";\s]+)"?/iu.exec(contentType);
  return match?.[1]?.trim().toLowerCase();
}

function decodeBody(bytes: Uint8Array, contentType: string, htmlCharset?: (prefix: string) => string | undefined): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  const charset = charsetFromContentType(contentType);
  try {
    if (charset) return new TextDecoder(charset).decode(bytes);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  const declared = htmlCharset?.(Buffer.from(bytes.subarray(0, 1024)).toString('latin1'));
  return new TextDecoder(declared).decode(bytes);
}

interface ReadableResponse {
  headers: Headers;
  status: number;
  body: ReadableStream<Uint8Array> | null;
  text?: () => Promise<string>;
}

interface ReadResponseTextOptions {
  onBodyRead?: (bytes: number) => void;
  htmlCharset?: (prefix: string) => string | undefined;
  maxBytes?: number;
  signal?: AbortSignal;
  timeoutSignal?: AbortSignal;
  provider?: string;
  operation?: string;
  timeoutMs?: number;
  timeoutCode?: string;
  tooLargeCode?: string;
  redact?: boolean;
}

export async function readResponseText(response: ReadableResponse, options: ReadResponseTextOptions = {}): Promise<string> {
  const {
    maxBytes = MAX_RESPONSE_BODY_BYTES,
    signal,
    timeoutSignal,
    provider = 'provider',
    operation = 'request',
    timeoutMs,
    timeoutCode = 'WEB_PROVIDER_ERROR',
    tooLargeCode = 'WEB_PROVIDER_ERROR',
    redact = false,
  } = options;

  let contentLength = NaN;
  try {
    contentLength = Number(response.headers?.get?.('content-length') ?? NaN);
  } catch (error) {
    if (!redact) throw error;
    throw sanitizedRequestError({ provider, operation, error, timeoutMs, timeoutCode, readFailure: true });
  }
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ProviderRequestError(`${provider} ${operation} response exceeded ${maxBytes} bytes`, {
      provider,
      operation,
      status: response.status,
      code: tooLargeCode,
    });
  }
  if (response.body === null || response.body === undefined) {
    if (typeof response.text !== 'function') return '';
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (!redact) throw error;
      if (signal?.aborted === true) {
        throw sanitizedRequestError({ provider, operation, error: signal.reason ?? error, aborted: true });
      }
      if (timeoutSignal?.aborted === true) {
        throw sanitizedRequestError({ provider, operation, error, timedOut: true, timeoutMs, timeoutCode });
      }
      throw sanitizedRequestError({ provider, operation, error, readFailure: true });
    }
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new ProviderRequestError(`${provider} ${operation} response exceeded ${maxBytes} bytes`, {
        provider,
        operation,
        status: response.status,
        code: tooLargeCode,
      });
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ProviderRequestError(`${provider} ${operation} response exceeded ${maxBytes} bytes`, {
          provider,
          operation,
          status: response.status,
          code: tooLargeCode,
        });
      }
      chunks.push(value);
    }
  } catch (error) {
    if (signal?.aborted === true) {
      const reason = signal.reason ?? error;
      if (redact) throw sanitizedRequestError({ provider, operation, error: reason, aborted: true });
      throw new ProviderRequestError(`${provider} ${operation} aborted`, {
        provider,
        operation,
        code: 'WEB_ABORTED',
        cause: reason,
      });
    }
    if (timeoutSignal?.aborted === true) {
      if (redact) throw sanitizedRequestError({ provider, operation, error, timedOut: true, timeoutMs, timeoutCode });
      const suffix = timeoutMs === undefined ? '' : ` after ${timeoutMs} ms`;
      throw new ProviderRequestError(`${provider} ${operation} timed out${suffix}`, {
        provider,
        operation,
        code: timeoutCode,
        cause: error,
      });
    }
    if (error instanceof ProviderRequestError) throw error;
    if (redact) throw sanitizedRequestError({ provider, operation, error, readFailure: true });
    throw new ProviderRequestError(`${provider} ${operation} response read failed: ${errorMessage(error)}`, {
      provider,
      operation,
      cause: error,
    });
  }

  options.onBodyRead?.(total);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let contentType = '';
  try {
    contentType = response.headers.get('content-type') ?? '';
  } catch (error) {
    if (!redact) throw error;
    throw sanitizedRequestError({ provider, operation, error, readFailure: true });
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b && /^(?:x-)?gzip$/iu.test(response.headers.get('content-encoding')?.trim() ?? '')) {
    let decoded;
    try {
      decoded = gunzipSync(bytes, { maxOutputLength: maxBytes });
    } catch (error) {
      const tooLarge = error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE';
      throw new ProviderRequestError(tooLarge ? `${provider} ${operation} response exceeded ${maxBytes} bytes` : 'Invalid gzip response', {
        provider,
        operation,
        status: response.status,
        code: tooLarge ? tooLargeCode : 'WEB_INVALID_RESPONSE',
      });
    }
    return decodeBody(decoded, contentType, options.htmlCharset);
  }
  return decodeBody(bytes, contentType, options.htmlCharset);
}

export function parseRetryAfterMs(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(String(value));
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

export function safeRetryAfterMs(response: Response): number | undefined {
  try {
    const ms = parseRetryAfterMs(response.headers.get('retry-after'));
    return ms !== undefined && Number.isFinite(ms) && ms > 0 ? ms : undefined;
  } catch {
    return undefined;
  }
}

export function responseHeadersOf(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  return headers;
}
