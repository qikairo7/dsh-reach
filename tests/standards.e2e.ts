import { expectThrows } from './support/assert-throws.ts';
import { expect, test } from 'e2e';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { decodedMappings, TraceMap } from '@jridgewell/trace-mapping';
import { classifyPullPaths, classifyPullFilesJson, isRedLinePath } from '../scripts/green-zone.ts';
import { isAllowedRepoFile, sourceBoundaryProblems, standardsProblems } from '../scripts/check-standards.ts';
import { collectCommentProblems, scriptCommentProblems, yamlCommentProblems } from '../scripts/check-no-comments.ts';
import { artifactProblems, compareTrees, browserArtifactProblems, SIZE_BUDGET } from '../scripts/check-build.ts';
import { collectCoverageSummary, isCoverageTrackedSource } from '../scripts/check-coverage.ts';

const root = resolve(import.meta.dirname, '..');

test.describe('工程标准与仓库白名单', { platforms: ['node'], tags: ['standards'] }, () => {
  test('当前仓库通过白名单、架构边界、0 注释和体积护栏', { tags: ['smoke'] }, () => {
    expect(standardsProblems(root)).toEqual([]);
    expect(collectCommentProblems(root)).toEqual([]);
  });

  test('仓库白名单拒绝已删除的旧门禁与文档目录', () => {
    for (const bad of [
      'docs/GUIDE.md',
      'references/a.md',
      'proofs/A.lean',
      'patches/x.patch',
      'e2e/contracts/x.ts',
      'scripts/gates-lib.ts',
      'config/tools.ts',
      '.github/workflows/ui-smoke.yml',
      '.github/workflows/e2e-live.yml',
      '.github/workflows/deploy-pages.yml',
    ]) {
      expect(isAllowedRepoFile(bad)).toBe(false);
    }
    for (const good of [
      'src/index.ts',
      'tests/safety.e2e.ts',
      'e2e.config.ts',
      'tsconfig.client.json',
      'AGENTS.md',
      'README.md',
      'README.en.md',
      'CONTRIBUTING.md',
      '.ael/spec.k',
      '.github/workflows/check.yml',
      '.github/workflows/eval-llm.yml',
    ]) {
      expect(isAllowedRepoFile(good)).toBe(true);
    }
  });

  test('AST 源码边界检查能抓到越界 import、child_process、eval 与注释', () => {
    const badSource =
      "import { execSync } from 'node:child_process';\nimport { x } from '../scripts/foo.ts';\n// secret comment\nexport function f(){ eval('1+1'); return x; }\n";
    const problems = sourceBoundaryProblems('src/bad.ts', badSource);
    expect(problems.some((p) => p.includes('child_process'))).toBe(true);
    expect(problems.some((p) => p.includes('scripts'))).toBe(true);
    expect(problems.some((p) => p.includes('eval'))).toBe(true);
    expect(scriptCommentProblems('src/bad.ts', badSource).length).toBe(1);
    expect(scriptCommentProblems('src/good.ts', '#!/usr/bin/env node\nexport const ok = 1; // url http://example.com\n').length).toBe(1);
    expect(scriptCommentProblems('src/good2.ts', '#!/usr/bin/env node\nexport const ok = 1;\n')).toEqual([]);
    expect(yamlCommentProblems('a.yml', 'name: ok # trailing comment\nurl: "https://a.com/#anchor"\n').length).toBe(1);
  });

  test('体积与产物树预算对超预算和缺产物 fail closed', () => {
    const budget = SIZE_BUDGET;
    const good = new Map([
      ['dist/client.js', { raw: 150_000, gzip: 40_000 }],
      ['dist/index.js', { raw: 20_000, gzip: 5_000 }],
    ]);
    expect(artifactProblems(good).problems).toEqual([]);
    const over = new Map(good);
    over.set('dist/client.js', { raw: 150_000, gzip: budget.clientGzip + 1 });
    expect(artifactProblems(over).problems.some((p) => p.includes('client budget'))).toBe(true);
    expect(compareTrees({ sources: ['index.ts'], outputs: ['index.js', 'stale.js'] }).length).toBe(1);
    expect(browserArtifactProblems('window.__ModuleLoader__.load({})')).toEqual([]);
    expect(browserArtifactProblems('console.log(1)').length).toBeGreaterThan(0);
    expect(isCoverageTrackedSource('src/host.ts')).toBe(true);
    expect(isCoverageTrackedSource('src/client/page.ts')).toBe(false);
    expect(isCoverageTrackedSource('src/index.ts')).toBe(false);
  });
});

test.describe('绿区 PR 自动合并分类器', { platforms: ['node'], tags: ['standards', 'green-zone'] }, () => {
  test('触碰计费、凭据、出网、工作流、锁文件、AEL、发布脚本一律判为红线', { tags: ['smoke'] }, () => {
    const redSamples = [
      'src/freeBudget.ts',
      'src/quota.ts',
      'src/quotaStore.ts',
      'src/credentials.ts',
      'src/keyring.ts',
      'src/http.ts',
      'src/host.ts',
      'src/cloudPolicy.ts',
      'src/index.ts',
      'src/settings.ts',
      'src/providers/tavily.ts',
      '.github/workflows/check.yml',
      '.github/workflows/green-zone.yml',
      '.ael/intent.k',
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'config/coverage.ts',
      'scripts/publish-release.ts',
      'scripts/green-zone.ts',
      'scripts/verify-dshq.ts',
      'AGENTS.md',
    ];
    for (const file of redSamples) {
      const decision = classifyPullPaths([file]);
      expect(isRedLinePath(file)).toBe(true);
      expect(decision.eligible).toBe(false);
      expect(decision.redLinePaths).toContain(file);
    }
  });

  test('纯非红线模块与其测试组合判为绿区；混入任意一个红线立即转红线', () => {
    const green = ['src/searchResults.ts', 'src/officialDocs.ts', 'tests/safety.e2e.ts', 'README.md'];
    expect(classifyPullPaths(green).eligible).toBe(true);
    expect(classifyPullPaths([]).eligible).toBe(false);
    expect(classifyPullPaths([...green, 'src/cloudPolicy.ts']).eligible).toBe(false);
    expect(classifyPullFilesJson(JSON.stringify(green)).eligible).toBe(true);
    expectThrows(() => classifyPullFilesJson('{"bad":1}'));
  });
});

test.describe('E2E 覆盖率合并口径', { platforms: ['node'], tags: ['standards'] }, () => {
  test('不同运行时分支偏移与顺序错位时按源码锚点对齐且分母不膨胀', async () => {
    const relTs = 'src/officialDocs.ts';
    const absTs = join(root, relTs);
    const srcText = readFileSync(absTs, 'utf8');
    const requireModule = createRequire(import.meta.url);
    const tsFile = join(dirname(requireModule.resolve('e2e')), 'config', 'typescript.js');
    const tsModule = (await import(pathToFileURL(tsFile).href)) as {
      compileTypeScript: (file: string, source: string, kind: { lang: string; format: string }, options: Record<string, unknown>) => string;
    };
    const tsconfig = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')) as {
      compilerOptions?: Record<string, unknown>;
    };
    const withInline = tsModule.compileTypeScript(absTs, srcText, { lang: 'ts', format: 'module' }, tsconfig.compilerOptions ?? {});
    const marker = '\n//# sourceMappingURL=data:application/json;base64,';
    const markerIndex = withInline.lastIndexOf(marker);
    expect(markerIndex > 0).toBe(true);
    const tsCode = withInline.slice(0, markerIndex);
    const tsMap = JSON.parse(Buffer.from(withInline.slice(markerIndex + marker.length).trim(), 'base64').toString('utf8')) as object;

    const distCode = readFileSync(join(root, 'dist/officialDocs.js'), 'utf8');
    const distMap = JSON.parse(readFileSync(join(root, 'dist/officialDocs.js.map'), 'utf8')) as object;

    const spansOf = (code: string, mapJson: object) => {
      const genLineOffsets = [0];
      const srcLineOffsets = [0];
      for (let i = 0; i < code.length; i += 1) if (code.charCodeAt(i) === 10) genLineOffsets.push(i + 1);
      for (let i = 0; i < srcText.length; i += 1) if (srcText.charCodeAt(i) === 10) srcLineOffsets.push(i + 1);
      const decoded = decodedMappings(new TraceMap(mapJson as ConstructorParameters<typeof TraceMap>[0]));
      const segs: Array<{ gen: number; orig: number }> = [];
      for (let line = 0; line < decoded.length; line += 1) {
        for (const seg of decoded[line] ?? []) {
          if (seg.length < 4 || seg[1] !== 0) continue;
          segs.push({
            gen: (genLineOffsets[line] ?? 0) + (seg[0] ?? 0),
            orig: (srcLineOffsets[seg[2] ?? 0] ?? 0) + (seg[3] ?? 0),
          });
        }
      }
      segs.sort((a, b) => a.gen - b.gen);
      const unique = segs.filter((s, i) => i === 0 || s.gen > (segs[i - 1]?.gen ?? -1));
      return unique.map((s, i) => ({
        ...s,
        end: i + 1 < unique.length ? (unique[i + 1]?.gen ?? code.length) : code.length,
      }));
    };

    const tsSpans = spansOf(tsCode, tsMap);
    const distByOrig = new Map(spansOf(distCode, distMap).map((s) => [s.orig, s]));
    const rawLines = srcText.split(/\r?\n/u);
    const lineOfOrig = (offset: number): string => rawLines[srcText.slice(0, offset).split('\n').length - 1] ?? '';
    const seenOrig = new Set<number>();
    const shared = tsSpans.filter((s) => {
      if (s.end - s.gen < 12 || seenOrig.has(s.orig) || !distByOrig.has(s.orig)) return false;
      if (/^(?:import|export\s+type|type|interface)\b/u.test(lineOfOrig(s.orig).trim())) return false;
      seenOrig.add(s.orig);
      return true;
    });
    expect(shared.length).toBeGreaterThan(20);
    const twelve = shared.slice(0, 12);
    const distOnlyExtra = shared.slice(12, 16);
    const pairs = twelve.map((ts) => ({ ts, dist: distByOrig.get(ts.orig) as { gen: number; end: number } }));

    const outer = mkdtempSync(join(tmpdir(), 'dsh-reach-cov-e2e-'));
    try {
      const tsUrl = pathToFileURL(absTs).href;
      const distUrl = pathToFileURL(join(root, 'dist/officialDocs.js')).href;
      const rootFnRange = pairs[0] ?? { ts: { gen: 0, end: 20 }, dist: { gen: 0, end: 20 } };
      const scriptOf = (
        url: string,
        fnName: string,
        items: ReadonlyArray<{ gen: number; end: number }>,
        count: number,
        totalLength: number,
      ) => ({
        url,
        functions: [
          {
            functionName: fnName,
            ranges: [
              {
                startOffset: url === tsUrl ? rootFnRange.ts.gen : rootFnRange.dist.gen,
                endOffset: url === tsUrl ? rootFnRange.ts.end : rootFnRange.dist.end,
                count: 1,
              },
              ...items.map((item) => ({
                startOffset: item.gen,
                endOffset: Math.min(totalLength, item.end - item.gen >= 4 ? item.end : item.gen + 4),
                count,
              })),
            ],
          },
        ],
      });

      const writeCov = (name: string, scripts: unknown[]) => {
        const dir = join(outer, name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'coverage.json'), JSON.stringify({ result: scripts }));
        return dir;
      };

      const tsOnlyScripts = [
        scriptOf(
          tsUrl,
          'tsRun',
          twelve.map((s) => ({ gen: s.gen, end: s.end })),
          1,
          tsCode.length,
        ),
      ];
      const tsOnly = await collectCoverageSummary(root, writeCov('ts-only', tsOnlyScripts));
      expect(tsOnly.summary[relTs]?.branches.total).toBe(12);
      expect(tsOnly.summary[relTs]?.branches.covered).toBe(12);

      const firstHalfTs = scriptOf(
        tsUrl,
        'tsA',
        twelve.slice(0, 6).map((s) => ({ gen: s.gen, end: s.end })),
        1,
        tsCode.length,
      );
      const secondHalfTsZero = scriptOf(
        tsUrl,
        'tsB',
        twelve.slice(6, 12).map((s) => ({ gen: s.gen, end: s.end })),
        0,
        tsCode.length,
      );
      const partialTs = await collectCoverageSummary(root, writeCov('partial-ts', [firstHalfTs, secondHalfTsZero]));
      expect(partialTs.summary[relTs]?.branches.total).toBe(12);
      expect(partialTs.summary[relTs]?.branches.covered).toBe(6);

      const distItems = [
        ...pairs
          .slice(6, 12)
          .map((p) => p.dist)
          .reverse(),
        ...distOnlyExtra.map((s) => ({ gen: distByOrig.get(s.orig)?.gen ?? 0, end: distByOrig.get(s.orig)?.end ?? 0 })),
      ];
      const distScript = scriptOf(distUrl, 'distFn', distItems, 1, distCode.length);
      const combined = await collectCoverageSummary(root, writeCov('combined', [firstHalfTs, secondHalfTsZero, distScript]));
      expect(combined.summary[relTs]?.branches.total).toBe(12);
      expect(combined.summary[relTs]?.branches.covered).toBe(12);

      const distOnly = await collectCoverageSummary(root, writeCov('dist-only', [distScript]));
      expect(distOnly.summary[relTs]?.branches.covered).toBeLessThanOrEqual(distItems.length);
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });
});
