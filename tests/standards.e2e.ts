import { expectThrows } from './support/assert-throws.ts';
import { expect, test } from 'e2e';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { classifyPullPaths, classifyPullFilesJson, isRedLinePath } from '../scripts/green-zone.ts';
import { isAllowedRepoFile, sourceBoundaryProblems, standardsProblems } from '../scripts/check-standards.ts';
import { collectCommentProblems, scriptCommentProblems, yamlCommentProblems } from '../scripts/check-no-comments.ts';
import { artifactProblems, compareTrees, browserArtifactProblems, SIZE_BUDGET } from '../scripts/check-build.ts';
import { isCoverageTrackedSource } from '../scripts/check-coverage.ts';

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

void mkdtempSync;
void mkdirSync;
void writeFileSync;
void rmSync;
void tmpdir;
