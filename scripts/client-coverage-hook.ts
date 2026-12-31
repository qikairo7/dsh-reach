import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

interface CoverageRange {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly count: number;
}

interface FunctionCoverage {
  readonly functionName: string;
  readonly ranges: ReadonlyArray<CoverageRange>;
}

interface ScriptCoverage {
  readonly url: string;
  readonly functions: ReadonlyArray<FunctionCoverage>;
}

interface RawScriptCoverage {
  readonly scriptId?: string;
  readonly functions?: ReadonlyArray<FunctionCoverage>;
}

interface CdpSessionLike {
  readonly sessionId: string;
  readonly detached: boolean;
  readonly connection: CdpConnectionLike;
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface CdpConnectionLike {
  readonly closed: boolean;
  isClosed(): boolean;
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>>;
  session(sessionId: string): CdpSessionLike;
  detachSession(sessionId: string): void;
}

interface TargetInfo {
  readonly targetId?: string;
  readonly type?: string;
  readonly browserContextId?: string;
}

interface CdpMessage {
  readonly sessionId?: string;
  readonly method?: string;
  readonly params?: {
    readonly sessionId?: string;
    readonly targetId?: string;
    readonly scriptId?: string;
    readonly targetInfo?: TargetInfo;
  };
}

interface SessionTrack {
  readonly session: CdpSessionLike;
  readonly connection: CdpConnectionLike;
  targetId?: string;
  browserContextId?: string;
  starting?: Promise<void>;
  sampling?: Promise<void>;
  stopped: boolean;
  readonly sources: Map<string, string>;
  readonly inspected: Set<string>;
}

interface ConnectionProto {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>>;
  session(sessionId: string): CdpSessionLike;
  dispatch(message: CdpMessage): void;
  detachSession(sessionId: string): void;
}

const covDir = process.env.DSH_E2E_CLIENT_COV_DIR;
const root = resolve(process.env.DSH_E2E_REPO_ROOT ?? process.cwd());

if (covDir && process.env.DSH_E2E_COVERAGE === '1' && existsSync(join(root, 'dist', 'client.js'))) {
  mkdirSync(covDir, { recursive: true });
  const clientUrl = pathToFileURL(join(root, 'dist', 'client.js')).href;
  const bundle = readFileSync(join(root, 'dist', 'client.js'), 'utf8')
    .split('//# sourceMappingURL=')[0]
    .trimEnd();
  if (!bundle) throw new Error('Empty client bundle');

  const requireFromWeb = createRequire(join(root, 'node_modules', '@e2e-dev', 'web', 'dist', 'index.js'));
  const cdpPath = requireFromWeb.resolve('@e2e-dev/dom/cdp');
  const { Connection } = (await import(pathToFileURL(cdpPath).href)) as {
    Connection: { prototype: ConnectionProto };
  };

  const tracks = new Map<string, SessionTrack>();
  const pending = new Set<Promise<unknown>>();
  let sequence = 0;
  const trackBackground = <T>(work: Promise<T>) => {
    pending.add(work);
    void work.finally(() => pending.delete(work)).catch(() => undefined);
    return work;
  };

  const inspectScript = async (track: SessionTrack, scriptId: string) => {
    if (track.inspected.has(scriptId)) return;
    track.inspected.add(scriptId);
    try {
      const res = (await track.session.send('Debugger.getScriptSource', { scriptId })) as { scriptSource?: string };
      const source = res.scriptSource ?? '';
      const offset = source.indexOf(bundle);
      if (offset >= 0 && source.lastIndexOf(bundle) === offset) track.sources.set(scriptId, source);
      else track.sources.delete(scriptId);
    } catch {
      track.sources.delete(scriptId);
    }
  };

  const ensureTrack = (session: CdpSessionLike): SessionTrack => {
    let track = tracks.get(session.sessionId);
    if (!track) {
      track = { session, connection: session.connection, stopped: false, sources: new Map(), inspected: new Set() };
      tracks.set(session.sessionId, track);
    }
    return track;
  };

  const startTrack = (track: SessionTrack) => {
    if (track.starting || track.stopped || track.session.detached || track.connection.isClosed()) return;
    track.starting = trackBackground(
      (async () => {
        try {
          await track.session.send('Debugger.enable');
          await track.session.send('Profiler.enable');
          await track.session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
        } catch {}
      })(),
    );
  };

  const sampleTrack = (track: SessionTrack): Promise<void> => {
    if (track.sampling) return track.sampling;
    track.sampling = trackBackground(
      (async () => {
        try {
          startTrack(track);
          await track.starting;
          if (track.session.detached || track.connection.isClosed()) return;
          const cov = (await track.session.send('Profiler.takePreciseCoverage')) as {
            result?: ReadonlyArray<RawScriptCoverage>;
          };
          const byScript = new Map<string, RawScriptCoverage>();
          for (const entry of cov.result ?? []) if (entry.scriptId) byScript.set(entry.scriptId, entry);
          await Promise.all([...byScript.keys()].filter((id) => !track.inspected.has(id)).map((id) => inspectScript(track, id)));
          if (track.sources.size === 0) return;
          const scripts: ScriptCoverage[] = [];
          for (const [scriptId, source] of track.sources) {
            const offset = source.indexOf(bundle);
            const entry = byScript.get(scriptId);
            if (offset < 0 || !entry) continue;
            const functions: FunctionCoverage[] = [];
            for (const fn of entry.functions ?? []) {
              const first = fn.ranges[0];
              if (!first || first.startOffset < offset || first.endOffset > offset + bundle.length) continue;
              functions.push({
                functionName: fn.functionName,
                ranges: fn.ranges.map((r) => ({
                  startOffset: r.startOffset - offset,
                  endOffset: r.endOffset - offset,
                  count: r.count,
                })),
              });
            }
            if (functions.length) scripts.push({ url: clientUrl, functions });
          }
          if (scripts.length === 0) return;
          const name = `browser-${process.pid}-${Date.now()}-${sequence++}.json`;
          writeFileSync(join(covDir, name), JSON.stringify({ result: scripts }), { flag: 'wx' });
        } catch {
        } finally {
          track.sampling = undefined;
        }
      })(),
    );
    return track.sampling;
  };

  const sampleMatching = (predicate: (track: SessionTrack) => boolean) =>
    trackBackground(Promise.allSettled([...tracks.values()].filter(predicate).map((track) => sampleTrack(track))));

  const originalConnectionSend = Connection.prototype.send;
  Connection.prototype.send = function (this: CdpConnectionLike, method: string, params?: Record<string, unknown>, sessionId?: string) {
    if (sessionId && method === 'Page.enable') startTrack(ensureTrack(this.session(sessionId)));
    if (method === 'Target.closeTarget' && typeof params?.targetId === 'string') {
      const id = params.targetId;
      return sampleMatching((track) => track.targetId === id).then(() => originalConnectionSend.call(this, method, params, sessionId));
    }
    if (method === 'Target.disposeBrowserContext' && typeof params?.browserContextId === 'string') {
      const contextId = params.browserContextId;
      return sampleMatching((track) => track.browserContextId === contextId).then(() =>
        originalConnectionSend.call(this, method, params, sessionId),
      );
    }
    if (method === 'Target.detachFromTarget' && typeof params?.sessionId === 'string') {
      const id = params.sessionId;
      return sampleMatching((track) => track.session.sessionId === id).then(() =>
        originalConnectionSend.call(this, method, params, sessionId),
      );
    }
    return originalConnectionSend.call(this, method, params, sessionId);
  };

  const originalDispatch = Connection.prototype.dispatch;
  Connection.prototype.dispatch = function (this: CdpConnectionLike, message: CdpMessage) {
    const params = message.params;
    if (message.method === 'Target.attachedToTarget' && params?.sessionId) {
      const track = ensureTrack(this.session(params.sessionId));
      if (params.targetInfo?.targetId) track.targetId = params.targetInfo.targetId;
      if (params.targetInfo?.browserContextId) track.browserContextId = params.targetInfo.browserContextId;
      if (params.targetInfo?.type === 'page') startTrack(track);
    } else if (message.method === 'Target.targetCreated' && params?.targetInfo) {
      for (const track of tracks.values()) {
        if (track.targetId === params.targetInfo.targetId && params.targetInfo.browserContextId)
          track.browserContextId = params.targetInfo.browserContextId;
      }
    }
    return originalDispatch.call(this, message);
  };

  const originalDetachSession = Connection.prototype.detachSession;
  Connection.prototype.detachSession = function (this: CdpConnectionLike, sessionId: string) {
    const track = tracks.get(sessionId);
    if (track) {
      tracks.delete(sessionId);
      trackBackground(sampleTrack(track));
    }
    return originalDetachSession.call(this, sessionId);
  };

  const originalConnectionSession = Connection.prototype.session;
  Connection.prototype.session = function (this: CdpConnectionLike, sessionId: string) {
    const session = originalConnectionSession.call(this, sessionId);
    if (sessionId !== '') ensureTrack(session);
    return session;
  };

  const timer = setInterval(() => {
    for (const track of tracks.values()) void sampleTrack(track);
  }, 3000);
  timer.unref();
  process.once('beforeExit', () => {
    if (timer) clearInterval(timer);
  });
}
