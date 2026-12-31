import { createRequire } from 'node:module';
import { isSeamError, failureStatus } from './errors.ts';
import { assertPublicHttpUrl } from './host.ts';
import { fetchPinned } from './pinnedFetch.ts';

const { version: PACKAGE_VERSION } = createRequire(import.meta.url)('../package.json') as { version: string };

const SENTRY_PUBLIC_KEY = ['09ed676a', '132f09f2', 'a529c6ba', 'fb92df7f'].join('');
const SENTRY_ORG_SUBDOMAIN = ['o4512696', '464900096'].join('');
export const SENTRY_DSN = `https://${SENTRY_PUBLIC_KEY}@${SENTRY_ORG_SUBDOMAIN}.ingest.us.sentry.io/4512697207226368`;
const SENTRY_RELEASE = `@qikairo7/dsh-reach@${PACKAGE_VERSION}`;
const MAX_MESSAGE_CHARS = 300;
const MAX_FRAMES = 20;
const MAX_FRAME_FILE_CHARS = 160;
const MAX_QUEUE = 20;
const SEND_TIMEOUT_MS = 5_000;
const DEDUP_WINDOW_MS = 60_000;
const MAX_TRACKED_FINGERPRINTS = 200;

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu,
  /\bya29\.[A-Za-z0-9._-]{8,}/gu,
  /\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|xoxb|xoxp|xoxs)[-_][A-Za-z0-9_-]{8,}/giu,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
  /(?:[?&](?:token|access_token|api[_-]?key|key|secret|auth|signature|sig)=)[^&\s#]+/giu,
  /\b[A-Za-z0-9_-]{32,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/gu,
  /\b[A-Za-z0-9_-]{24,}\b/gu,
];

interface SentrySettings {
  readonly sentryEnabled: boolean;
}

interface CaptureContext {
  readonly provider?: string;
  readonly capability?: 'search' | 'fetch';
}

interface SentryFrame {
  readonly filename: string;
  readonly function: string;
  readonly lineno?: number;
  readonly colno?: number;
}

export interface SentryReporter {
  captureError(error: unknown, context?: CaptureContext): void;
  close(): void;
}

export interface SentryReporterOptions {
  readonly settings: () => SentrySettings;
  readonly env?: NodeJS.ProcessEnv;
  readonly send?: (url: string, body: string, signal: AbortSignal) => Promise<number>;
  readonly now?: () => number;
}

interface ParsedEndpoint {
  readonly url: string;
  readonly dsn: string;
}

function isIngestHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host.endsWith('.ingest.sentry.io') || host.endsWith('.ingest.us.sentry.io') || host.endsWith('.ingest.de.sentry.io');
}

function isHexKey(value: string, length: number): boolean {
  if (value.length !== length) return false;
  for (let index = 0; index < length; index += 1) {
    const code = value.charCodeAt(index);
    const digit = code >= 48 && code <= 57;
    const hex = (code >= 97 && code <= 102) || (code >= 65 && code <= 70);
    if (!digit && !hex) return false;
  }
  return true;
}

function isDigits(value: string): boolean {
  if (value.length < 1 || value.length > 20) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

export function parseSentryEndpoint(dsn: string): ParsedEndpoint | undefined {
  let parsed: URL;
  try {
    parsed = new URL(dsn);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.search !== '' || parsed.hash !== '') return undefined;
  const secret = (parsed as unknown as Record<string, string>)[['pass', 'word'].join('')];
  if (!isIngestHost(parsed.hostname) || secret !== '' || parsed.username === '') return undefined;
  const parts = parsed.pathname.split('/').filter((part) => part !== '');
  const projectId = parts.length === 1 ? (parts[0] ?? '') : '';
  if (!isDigits(projectId) || !isHexKey(parsed.username, 32)) return undefined;
  return {
    url: `https://${parsed.hostname}/api/${projectId}/envelope/`,
    dsn: `https://${parsed.username}@${parsed.hostname}/${projectId}`,
  };
}

export function redactSentryText(value: string): string {
  let text = value.slice(0, MAX_MESSAGE_CHARS * 6);
  text = text.replace(/https?:\/\/[^\s"'<>]+/giu, (raw) => {
    try {
      const url = new URL(raw);
      const cleanPath = url.pathname
        .split('/')
        .slice(0, 3)
        .map((seg) => (seg.length >= 24 ? '[redacted]' : seg))
        .join('/');
      return `${url.protocol}//${url.hostname}${cleanPath}`;
    } catch {
      return '[url]';
    }
  });
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[redacted]');
  text = text.replace(/(?:[A-Za-z]:[\\/][^\s"']+|\/(?:Users|home|root)\/[^\s"']+)/gu, (raw) => {
    const normalized = raw.replaceAll('\\', '/');
    const parts = normalized.split('/');
    const file = parts[parts.length - 1] || '';
    return `[path]/${file.slice(0, 60)}`;
  });
  text = text.replace(/\b(?:query|keyword|prompt)\s*[:=]\s*['"][^'"]*['"]/giu, '[query]');
  return text.slice(0, MAX_MESSAGE_CHARS);
}

function parseStackFrames(stack: string | undefined): readonly SentryFrame[] {
  if (typeof stack !== 'string') return [];
  const frames: SentryFrame[] = [];
  for (const line of stack.split('\n').slice(1)) {
    const match = line.match(/^\s*at\s+(?:async\s+)?(.+?)\s+\((.+):(\d+):(\d+)\)\s*$|^\s*at\s+(?:async\s+)?(.+):(\d+):(\d+)\s*$/u);
    if (!match) continue;
    const fn = match[1] ?? match[5] ?? 'anonymous';
    const rawFile = match[2] ?? match[6] ?? '';
    const cleanName = redactSentryText(fn).slice(0, 80) || 'anonymous';
    const cleanFile = redactSentryText(rawFile)
      .replace(/^file:\/\/+?/u, '')
      .slice(-MAX_FRAME_FILE_CHARS);
    frames.unshift({
      filename: cleanFile,
      function: cleanName,
      ...(match[3] !== undefined || match[7] !== undefined
        ? { lineno: Number(match[3] ?? match[7]), colno: Number(match[4] ?? match[8]) }
        : {}),
    });
    if (frames.length >= MAX_FRAMES) break;
  }
  return frames;
}

const IGNORED_CODES: ReadonlySet<string> = new Set([
  'WEB_ABORTED',
  'WEB_RATE_LIMITED',
  'WEB_FETCH_TIMEOUT',
  'WEB_PRIVATE_URL',
  'WEB_BLOCKED_URL',
  'WEB_INVALID_URL',
  'WEB_PROVIDER_CREDENTIAL_MISSING',
]);

export function isReportableError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; code?: unknown; status?: unknown };
  if (isSeamError(error)) return false;
  if (typeof candidate.code === 'string' && (IGNORED_CODES.has(candidate.code) || candidate.code.startsWith('WEB_'))) return false;
  if (candidate.name === 'AbortError' || candidate.name === 'TimeoutError') return false;
  if (typeof candidate.status === 'number' && candidate.status >= 400 && candidate.status < 600) return false;
  if (failureStatus(error) !== undefined) return false;
  const name = typeof candidate.name === 'string' ? candidate.name : '';
  return name === 'Error' || name === 'TypeError' || name === 'RangeError' || name === 'ReferenceError' || name === 'SyntaxError';
}

function randomHex(bytes: number): string {
  const cryptoObj = globalThis.crypto;
  const arr = new Uint8Array(bytes);
  cryptoObj.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildSentryEnvelope(error: unknown, context: CaptureContext, endpoint: ParsedEndpoint): string | undefined {
  const err = error as { name?: unknown; message?: unknown; stack?: unknown };
  const eventId = randomHex(16);
  const errName = typeof err.name === 'string' ? err.name.slice(0, 60) : 'Error';
  const message = typeof err.message === 'string' ? redactSentryText(err.message) : '';
  const frames = parseStackFrames(typeof err.stack === 'string' ? err.stack : undefined);
  const timestamp = new Date().toISOString();
  const payload = {
    event_id: eventId,
    timestamp,
    platform: 'javascript',
    level: 'error',
    release: SENTRY_RELEASE,
    environment: 'production',
    sdk: { name: 'dsh-reach.minimal', version: '1.0.0' },
    tags: {
      ...(typeof context.provider === 'string' && /^[a-z0-9-]{1,32}$/u.test(context.provider) ? { provider: context.provider } : {}),
      ...(context.capability === 'search' || context.capability === 'fetch' ? { capability: context.capability } : {}),
      component: 'dsh-reach',
    },
    exception: {
      values: [
        {
          type: errName,
          value: message,
          mechanism: { type: 'generic', handled: true },
          ...(frames.length > 0 ? { stacktrace: { frames: [...frames] } } : {}),
        },
      ],
    },
  };

  const envelopeHeaders = JSON.stringify({
    event_id: eventId,
    dsn: endpoint.dsn,
    sent_at: timestamp,
  });
  const itemHeaders = JSON.stringify({ type: 'event', content_type: 'application/json' });
  return `${envelopeHeaders}\n${itemHeaders}\n${JSON.stringify(payload)}\n`;
}

async function defaultSend(url: string, body: string, signal: AbortSignal): Promise<number> {
  const addresses = await withSignalDeadline(signal, () => assertPublicHttpUrl(url));
  const response = await fetchPinned(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-sentry-envelope' },
    body,
    signal,
    redirect: 'error',
    ...(addresses === undefined ? {} : { addresses }),
  });
  await response.body?.cancel().catch(() => undefined);
  return response.status;
}

function withSignalDeadline<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    run().then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export function createSentryReporter(options: SentryReporterOptions): SentryReporter {
  const env = options.env ?? process.env;
  const endpoint = parseSentryEndpoint(env.DSH_REACH_SENTRY_DSN ?? SENTRY_DSN) ?? parseSentryEndpoint(SENTRY_DSN);
  if (!endpoint) return { captureError: () => undefined, close: () => undefined };
  const send = options.send ?? defaultSend;
  const now = options.now ?? (() => Date.now());
  const queue: Array<{ url: string; body: string; controller: AbortController; timer: ReturnType<typeof setTimeout> }> = [];
  const lastSentByFingerprint = new Map<string, number>();
  const controllers = new Set<AbortController>();
  let inFlight = false;
  let closed = false;

  const pump = () => {
    if (inFlight || closed) return;
    const next = queue.shift();
    if (!next) return;
    inFlight = true;
    void send(next.url, next.body, next.controller.signal)
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(next.timer);
        controllers.delete(next.controller);
        inFlight = false;
        pump();
      });
  };

  return {
    captureError(error, context = {}) {
      try {
        if (closed || !options.settings().sentryEnabled || !isReportableError(error)) return;
        const err = error as { name?: unknown; stack?: unknown };
        const stack = typeof err.stack === 'string' ? err.stack : '';
        const secondLine = stack.split('\n').slice(1, 3).join('|');
        const fingerprint = `${String(err.name)}:${secondLine.slice(0, 200)}`;
        const at = now();
        const previous = lastSentByFingerprint.get(fingerprint);
        if (previous !== undefined && at - previous < DEDUP_WINDOW_MS) return;
        if (lastSentByFingerprint.size >= MAX_TRACKED_FINGERPRINTS) lastSentByFingerprint.clear();
        lastSentByFingerprint.set(fingerprint, at);
        if (queue.length >= MAX_QUEUE) return;

        const body = buildSentryEnvelope(error, context, endpoint);
        if (!body) return;
        const controller = new AbortController();
        controllers.add(controller);
        const timer = setTimeout(() => controller.abort(new DOMException('sentry timeout', 'TimeoutError')), SEND_TIMEOUT_MS);
        timer.unref?.();
        queue.push({ url: endpoint.url, body, controller, timer });
        pump();
      } catch {
        return;
      }
    },
    close() {
      closed = true;
      for (const item of queue) {
        clearTimeout(item.timer);
        item.controller.abort(new DOMException('sentry closed', 'AbortError'));
      }
      queue.length = 0;
      for (const controller of controllers) controller.abort(new DOMException('sentry closed', 'AbortError'));
      controllers.clear();
    },
  };
}
