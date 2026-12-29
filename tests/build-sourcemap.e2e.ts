import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { test } from 'e2e';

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

test('dist 构建产物通过 sourcemap 反向定位到当前源码', { platforms: ['node'], tags: ['standards', 'smoke'] }, () => {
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
    for (const [index, source] of map.sources.entries()) {
      assert.equal(typeof source, 'string', `${label} sourcemap 源码路径`);
      if (typeof source !== 'string') continue;
      const absoluteSource = sourcePath(artifactPath, source);
      const relativeSource = sourceLabel(artifactPath, source);
      assert.ok(existsSync(absoluteSource), `${label} 的源码不存在：${relativeSource}`);
      assert.ok(relativeSource.startsWith('src/') && relativeSource.endsWith('.ts'), `${label} 的源码越界：${relativeSource}`);
      if (map.sourcesContent !== undefined) {
        assert.equal(map.sourcesContent.at(index), sourceText(absoluteSource), `${label} 内嵌源码与当前文件不一致：${relativeSource}`);
      }
    }

    const tracer = new SourceMap({ ...map, sourcesContent: map.sourcesContent ?? [] });
    const anchoredSources = new Set<string>();
    const generatedLines = generated.split(/\r?\n/u);
    for (const [lineIndex, line] of generatedLines.entries()) {
      const firstContent = /\S/u.exec(line);
      if (firstContent === null || line.trimStart().startsWith('//# sourceMappingURL=')) continue;
      const position = tracer.findEntry(lineIndex, firstContent.index);
      if (!('originalSource' in position) || position.generatedLine !== lineIndex) continue;
      const originalLine = sourceText(sourcePath(artifactPath, position.originalSource)).split(/\r?\n/u).at(position.originalLine) ?? '';
      const location = `${label}:${lineIndex + 1}:${firstContent.index} -> ${sourceLabel(artifactPath, position.originalSource)}:${position.originalLine + 1}:${position.originalColumn}`;
      assert.ok(originalLine.trim().length > 0, `${location} 定位到空源码行`);
      assert.ok(position.originalColumn <= originalLine.length, `${location} 原始列超出源码行`);
      anchoredSources.add(position.originalSource);
    }
    assert.ok(anchoredSources.size > 0, `${label} 没有可用的源码锚点`);
    for (const source of map.sources) {
      assert.ok(typeof source === 'string' && anchoredSources.has(source), `${label} 的源码没有可执行锚点：${source}`);
    }
  }
});
