import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { test } from 'e2e';
import { eachMapping, TraceMap } from '@jridgewell/trace-mapping';

interface SourceMapPayload {
  version: number;
  file: string;
  sources: (string | null)[];
  sourcesContent?: (string | null)[];
  names: string[];
  mappings: string;
  sourceRoot: string;
}

const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'dist');

function sourcePath(artifact: string, source: string): string {
  return resolve(dirname(artifact), source);
}

function sourceLabel(artifact: string, source: string): string {
  return relative(root, sourcePath(artifact, source)).replaceAll('\\', '/');
}

function ensureFreshBuild(): void {
  const mapPath = join(dist, 'index.js.map');
  if (!existsSync(mapPath) || !existsSync(join(dist, 'index.js')) || !existsSync(join(dist, 'client.js'))) {
    runBuild();
    return;
  }
  const maps = readdirSync(dist, { recursive: true, encoding: 'utf8' }).filter(
    (file) => file.endsWith('.js.map') && file.replaceAll('\\', '/') !== 'client.js.map',
  );
  for (const mapFile of maps) {
    const fullMap = join(dist, mapFile);
    const parsed = JSON.parse(readFileSync(fullMap, 'utf8')) as { sources?: string[]; sourcesContent?: (string | null)[] };
    if (!Array.isArray(parsed.sourcesContent)) {
      runBuild();
      return;
    }
    for (const [index, source] of (parsed.sources ?? []).entries()) {
      const resolved = sourcePath(fullMap, source);
      if (!existsSync(resolved) || parsed.sourcesContent[index] !== readFileSync(resolved, 'utf8')) {
        runBuild();
        return;
      }
    }
  }
}

function runBuild(): void {
  const result = spawnSync(process.execPath, [join(root, 'scripts', 'dev-runtime.ts'), 'pnpm', 'run', 'build'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
  });
  assert.equal(result.status, 0, 'expected automatic build before sourcemap verification to succeed: ' + result.stdout + result.stderr);
}

test('dist 构建产物通过 sourcemap 反向定位到当前源码', { platforms: ['node'], tags: ['standards'] }, () => {
  ensureFreshBuild();
  const artifacts = readdirSync(dist, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.js'))
    .sort();
  assert.ok(artifacts.length > 0, 'dist 中应存在 JavaScript 构建产物');
  const sourceCache = new Map<string, string>();
  const sourceText = (file: string): string => {
    const cached = sourceCache.get(file);
    if (cached !== undefined) return cached;
    const contents = readFileSync(file, 'utf8');
    sourceCache.set(file, contents);
    return contents;
  };

  for (const artifact of artifacts) {
    const artifactPath = join(dist, artifact);
    const mapName = `${basename(artifact)}.map`;
    const mapPath = join(dirname(artifactPath), mapName);
    const label = `dist/${artifact}`;
    assert.ok(existsSync(mapPath), `${label} 缺少 sourcemap`);
    const generated = readFileSync(artifactPath, 'utf8');
    assert.ok(generated.trimEnd().endsWith(`//# sourceMappingURL=${mapName}`), `${label} 未引用同目录 sourcemap`);

    const map: SourceMapPayload = JSON.parse(readFileSync(mapPath, 'utf8'));
    assert.equal(map.version, 3, `${label} sourcemap 版本`);
    assert.equal(map.file, basename(artifact), `${label} sourcemap 文件名`);
    assert.ok(map.sources.length > 0, `${label} sourcemap 应声明源码`);
    if (artifact !== 'client.js') {
      assert.ok(Array.isArray(map.sourcesContent), `${label} Node sourcemap 应内嵌源码`);
      assert.equal(map.sourcesContent.length, map.sources.length, `${label} Node sourcemap 源码数量`);
    }
    assert.ok(
      map.sources.every((source) => typeof source === 'string'),
      `${label} sourcemap 源码路径`,
    );
    for (const [index, source] of map.sources.entries()) {
      const absoluteSource = sourcePath(artifactPath, source);
      const relativeSource = sourceLabel(artifactPath, source);
      assert.ok(existsSync(absoluteSource), `${label} 的源码不存在：${relativeSource}`);
      assert.ok(relativeSource.startsWith('src/') && relativeSource.endsWith('.ts'), `${label} 的源码越界：${relativeSource}`);
      if (map.sourcesContent !== undefined) {
        assert.equal(map.sourcesContent.at(index), sourceText(absoluteSource), `${label} 内嵌源码与当前文件不一致：${relativeSource}`);
      }
    }

    const anchoredSources = new Set<string>();
    eachMapping(new TraceMap({ ...map, version: 3 as const, sourcesContent: map.sourcesContent ?? [] }), (mapping) => {
      const source = mapping.source;
      const originalLineNumber = mapping.originalLine;
      const originalColumn = mapping.originalColumn;
      if (source === null || originalLineNumber === null || originalColumn === null) return;
      const relativeOriginal = relative(root, sourcePath(artifactPath, source)).replaceAll('\\', '/');
      if (!relativeOriginal.startsWith('src/')) return;
      const originalLine =
        sourceText(sourcePath(artifactPath, source))
          .split(/\r?\n/u)
          .at(originalLineNumber - 1) ?? '';
      const location = `${label}:${mapping.generatedLine}:${mapping.generatedColumn} -> ${relativeOriginal}:${originalLineNumber}`;
      assert.ok(originalLine.trim().length > 0, `${location} 定位到空源码行`);
      assert.ok(originalColumn <= originalLine.length, `${location} 原始列超出源码行`);
      anchoredSources.add(relativeOriginal);
    });
    assert.ok(anchoredSources.size > 0, `${label} 没有可用的源码锚点`);
    for (const source of map.sources) {
      const normalized = typeof source === 'string' ? relative(root, sourcePath(artifactPath, source)).replaceAll('\\', '/') : '';
      assert.ok(anchoredSources.has(normalized), `${label} 的源码没有可执行锚点：${source}`);
    }
  }
});
