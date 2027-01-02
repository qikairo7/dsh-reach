import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { terminateProcess } from './dev-runtime.ts';
import { spawnManagedProcess } from './windows-job-process.ts';

type RecordValue = Record<string, unknown>;

export type StagedLintResult =
  | { readonly kind: 'pass' }
  | { readonly kind: 'violations'; readonly rules: readonly string[]; readonly positions: readonly string[] }
  | { readonly kind: 'failure'; readonly reason: 'config' | 'spawn' | 'timeout' | 'invalid-output' | 'exit-code' };

const require = createRequire(import.meta.url);
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const NATIVE_PLUGINS = new Set([
  'typescript',
  'import',
  'unicorn',
  'react',
  'jsx-a11y',
  'nextjs',
  'vue',
  'oxc',
  'node',
  'promise',
  'jsdoc',
  'jest',
  'vitest',
]);
const NATIVE_RULE_NAMESPACES = new Set(['eslint', ...NATIVE_PLUGINS]);
const RULE_CODE = /^[a-z0-9][a-z0-9-]*\([a-z0-9][a-z0-9-]*\)$/u;

const isRecord = (value: unknown): value is RecordValue => typeof value === 'object' && value !== null && !Array.isArray(value);

function nativeRules(value: unknown): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => {
      const separator = name.indexOf('/');
      return separator < 0 || NATIVE_RULE_NAMESPACES.has(name.slice(0, separator));
    }),
  );
}

function nativePlugins(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.filter((name): name is string => typeof name === 'string' && NATIVE_PLUGINS.has(name));
}

function nativeLayer(value: RecordValue): RecordValue {
  const layer: RecordValue = { ...value };
  delete layer.jsPlugins;
  if ('plugins' in layer) layer.plugins = nativePlugins(layer.plugins);
  if ('rules' in layer) layer.rules = nativeRules(layer.rules);
  return layer;
}

function nativeConfig(source: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || 'extends' in parsed) return undefined;
  const config = nativeLayer(parsed);
  delete config.$schema;
  if (Array.isArray(config.overrides)) {
    config.overrides = config.overrides.map((entry) => (isRecord(entry) ? nativeLayer(entry) : entry));
  }
  return JSON.stringify(config);
}

const pathKey = (path: string): string => (process.platform === 'win32' ? path.toLowerCase() : path);

function expectedFiles(snapshot: string, files: readonly string[]): Map<string, string> | undefined {
  const expected = new Map<string, string>();
  for (const file of files) {
    const absolute = resolve(snapshot, file);
    const rel = relative(snapshot, absolute).replaceAll('\\', '/');
    if (!rel || rel.startsWith('../') || isAbsolute(rel)) return undefined;
    expected.set(pathKey(rel), rel);
  }
  return expected.size === 0 ? undefined : expected;
}

function printable(value: string): string {
  return [...value]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 ? '?' : character;
    })
    .join('')
    .slice(0, 180);
}

function safePosition(snapshot: string, expected: ReadonlyMap<string, string>, diagnostic: RecordValue): string | undefined {
  if (typeof diagnostic.filename !== 'string') return undefined;
  const raw = diagnostic.filename.replaceAll('\\', '/');
  const absolute = isAbsolute(raw) ? resolve(raw) : resolve(snapshot, raw.replace(/^\.\//u, ''));
  const rel = relative(snapshot, absolute).replaceAll('\\', '/');
  const file = expected.get(pathKey(rel));
  if (file === undefined) return undefined;
  const label = Array.isArray(diagnostic.labels) && isRecord(diagnostic.labels[0]) ? diagnostic.labels[0] : undefined;
  const span = label !== undefined && isRecord(label.span) ? label.span : undefined;
  const line = span !== undefined && Number.isInteger(span.line) && Number(span.line) > 0 ? String(span.line) : '';
  const column = span !== undefined && Number.isInteger(span.column) && Number(span.column) > 0 ? String(span.column) : '';
  const shown = printable(file);
  return column ? `${shown}:${line}:${column}` : line ? `${shown}:${line}` : shown;
}

function runOxlint(snapshot: string, config: string, expected: ReadonlyMap<string, string>): Promise<StagedLintResult> {
  const bin = join(dirname(require.resolve('oxlint/package.json')), 'bin/oxlint');
  const args = [
    bin,
    '--config',
    config,
    '--format',
    'json',
    '--deny-warnings',
    '--disable-nested-config',
    '--',
    ...Array.from(expected.values(), (file) => resolve(snapshot, file)),
  ];
  return new Promise((settle) => {
    let child;
    try {
      child = spawnManagedProcess(process.execPath, args, {
        cwd: snapshot,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch {
      settle({ kind: 'failure', reason: 'spawn' });
      return;
    }
    let stdout = '';
    let bytes = 0;
    let stderrSeen = false;
    let settled = false;
    const stop = (): void => {
      try {
        terminateProcess(child, 'SIGKILL', true);
      } catch {
        void 0;
      }
    };
    const timer = setTimeout(() => {
      stop();
      finish({ kind: 'failure', reason: 'timeout' });
    }, TIMEOUT_MS);
    const finish = (result: StagedLintResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stdout = '';
      settle(result);
    };
    child.stdout?.on('data', (chunk: Buffer | string) => {
      const value = String(chunk);
      bytes += Buffer.byteLength(value);
      if (bytes > MAX_OUTPUT_BYTES) {
        stop();
        finish({ kind: 'failure', reason: 'invalid-output' });
        return;
      }
      stdout += value;
    });
    child.stderr?.on('data', () => {
      stderrSeen = true;
    });
    child.once('error', () => finish({ kind: 'failure', reason: 'spawn' }));
    child.once('close', (code, signal) => {
      if (settled) return;
      if (signal !== null || stderrSeen) {
        finish({ kind: 'failure', reason: signal !== null ? 'spawn' : 'invalid-output' });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        finish({ kind: 'failure', reason: 'invalid-output' });
        return;
      }
      if (!isRecord(parsed) || !Array.isArray(parsed.diagnostics) || parsed.number_of_files !== expected.size) {
        finish({ kind: 'failure', reason: 'invalid-output' });
        return;
      }
      const rules = new Set<string>();
      const positions = new Set<string>();
      for (const item of parsed.diagnostics) {
        if (!isRecord(item) || typeof item.code !== 'string' || !RULE_CODE.test(item.code) || typeof item.severity !== 'string') {
          finish({ kind: 'failure', reason: 'invalid-output' });
          return;
        }
        rules.add(item.code);
        const position = safePosition(snapshot, expected, item);
        if (position !== undefined) positions.add(position);
      }
      if (code === 0 && parsed.diagnostics.length === 0) {
        finish({ kind: 'pass' });
        return;
      }
      if (code === 1 && parsed.diagnostics.length > 0) {
        finish({ kind: 'violations', rules: [...rules].sort(), positions: [...positions].sort() });
        return;
      }
      finish({ kind: 'failure', reason: code === null || code === 1 ? 'invalid-output' : 'exit-code' });
    });
  });
}

export function stagedLintFinding(outcome: Exclude<StagedLintResult, { readonly kind: 'pass' }>): { message: string; fix: string } {
  if (outcome.kind === 'failure') {
    return {
      message: `暂存 Oxlint 原生快检未完成（${outcome.reason}），已拒绝提交`,
      fix: '修复本机 Oxlint 运行环境或暂存输入后重试；交付前继续运行完整 pnpm lint',
    };
  }
  const rules = outcome.rules.slice(0, 8).join('、') + (outcome.rules.length > 8 ? ' 等' : '');
  const where = outcome.positions.slice(0, 5).join('、') + (outcome.positions.length > 5 ? ' 等' : '');
  return {
    message: `暂存的 TypeScript/JS 文件未通过项目 Oxlint 原生规则快检（${rules}${where ? `；位置：${where}` : ''}）`,
    fix: '修复暂存内容中的原生 lint 违规，确认无误后重新 git add；不要用 --fix 覆盖未暂存修改；交付前继续运行完整 pnpm lint',
  };
}

export async function checkStagedLintSnapshot(
  snapshot: string,
  files: readonly string[],
  trustedConfigSource: string,
): Promise<StagedLintResult> {
  const configSource = nativeConfig(trustedConfigSource);
  if (configSource === undefined) return { kind: 'failure', reason: 'config' };
  const expected = expectedFiles(snapshot, files);
  if (expected === undefined) return { kind: 'failure', reason: 'config' };
  const directory = mkdtempSync(join(tmpdir(), 'dsh-staged-oxlint-'));
  try {
    const config = join(directory, 'oxlint-native.json');
    writeFileSync(config, configSource, 'utf8');
    return await runOxlint(snapshot, config, expected);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
