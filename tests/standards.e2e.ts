import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, test } from 'e2e';
import { artifactProblems, SIZE_BUDGET } from '../scripts/check-build.ts';
import { isCoverageTrackedSource } from '../scripts/check-coverage.ts';

const root = join(import.meta.dirname, '..');

function workspace(run: (cwd: string) => void) {
  const cwd = mkdtempSync(join(tmpdir(), 'reach-standards-'));
  try {
    run(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function put(cwd: string, path: string, contents: string) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function cli(cwd: string, script: string, status: 0 | 1, args: string[] = []) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  if (result.error) throw result.error;
  expect(result.status, [script, result.stdout, result.stderr].join('\n')).toBe(status);
  return status === 0 ? result.stdout.trim() : result.stderr.trim();
}

function scannerRepo(cwd: string, script: string) {
  mkdirSync(join(cwd, 'scripts'));
  copyFileSync(join(root, script), join(cwd, script));
  symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'junction');
  put(cwd, 'package.json', '{"type":"module"}');
  put(cwd, 'e2e.config.ts', "export default { tests: 'tests/**/*.e2e.ts' };");
  put(cwd, '.gitignore', 'node_modules/\n');
  git(cwd, 'init', '--quiet');
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  if (result.error) throw result.error;
  expect(result.status, [result.stdout, result.stderr].join('\n')).toBe(0);
}

const badSource =
  "import { execSync } from 'node:child_process';\nimport { x } from '../scripts/foo.ts';\n// secret comment\nexport function f(){ eval('1+1'); return x; }\n";

test.describe('仓库检查命令', { platforms: ['node'], tags: ['standards', 'smoke'] }, () => {
  test('测试扩展名不能掩盖对内部算法的直接调用，允许宿主入口和普通示例文本', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(
        cwd,
        'tests/host.e2e.ts',
        "import { apply } from '../src/index.ts'; import type { Settings } from '../src/settings.ts'; const example = '../src/intent.ts'; void (null as Settings | null);",
      );
      expect(cli(cwd, script, 0)).toContain('check-standards: passed');
      put(cwd, 'tests/detail.e2e.ts', "import { classifyIntent as run } from '../src/intent.ts'; run('news');");
      put(cwd, 'tests/other.e2e.ts', "import test from 'node:test';");
      const errors = cli(cwd, script, 1);
      expect(errors).toContain('tests/detail.e2e.ts');
      expect(errors).toContain('tests/other.e2e.ts');
    });
  });
  test('检查静态导入、动态导入和 require 的内部实现绕行', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, 'tests/quality.e2e.ts', "import { QualityEngine } from '../src/quality.ts'; void QualityEngine;");
      put(cwd, 'tests/provider.e2e.ts', "import { AnySearchProvider } from '../src/providers/anysearch.ts'; void AnySearchProvider;");
      put(cwd, 'tests/factory.e2e.ts', "import { createProviders } from '../src/index.ts'; void createProviders;");
      put(cwd, 'tests/draft.e2e.ts', "void import('../src/client/draft.ts');");
      put(cwd, 'tests/script.e2e.ts', "import { assess } from '../scripts/green-zone.ts'; void assess;");
      put(cwd, 'tests/release.e2e.ts', "const release = require('../scripts/verify-published.ts'); void release;");
      const errors = cli(cwd, script, 1);
      expect(errors).toContain('tests/quality.e2e.ts');
      expect(errors).toContain('tests/provider.e2e.ts');
      expect(errors).toContain('tests/factory.e2e.ts');
      expect(errors).toContain('tests/draft.e2e.ts');
      expect(errors).toContain('tests/script.e2e.ts');
      expect(errors).toContain('tests/release.e2e.ts');
    });
  });
  test('插件入口只允许显式命名导入', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, 'tests/plugin.e2e.ts', "import * as plugin from '../src/index.ts'; void plugin.apply;");
      expect(cli(cwd, script, 1)).toContain('插件入口测试仅允许显式命名导入');
      put(cwd, 'tests/plugin.e2e.ts', "import { apply, name } from '../src/index.ts'; void { apply, name };");
      expect(cli(cwd, script, 0)).toContain('check-standards: passed');
    });
  });
  test('当前仓库符合白名单、源码边界和零注释要求', () => {
    expect(cli(root, 'scripts/check-standards.ts', 0)).toContain('check-standards: passed');
    expect(cli(root, 'scripts/check-no-comments.ts', 0)).toContain('check-no-comments: passed (0 comments)');
  });

  test('接受可发现的 E2E 与辅助文件，逐项报告错误路径和运行时代码越界', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      for (const path of ['tests/route.e2e.ts', 'tests/support/route.ts', 'tests/nested/route.e2e.ts']) put(cwd, path, 'export {};');
      expect(cli(cwd, script, 0)).toContain('check-standards: passed');
      const rejected = ['src/route.test.ts', 'tests/route.spec.ts', 'tests/route.e2e.js', 'scripts/route.e2e.ts'];
      for (const path of rejected) put(cwd, path, 'export {};');
      put(cwd, 'src/bad.ts', badSource);
      git(cwd, 'add', '.');
      const errors = cli(cwd, script, 1).split(/\r?\n/u);
      expect(errors).toHaveLength(1 + rejected.length + 3);
      for (const path of rejected) expect(errors).toContain('仓库白名单外文件：' + path);
      expect(errors).toContain('src/bad.ts 运行时源码禁止直接引入 node:child_process');
      expect(errors).toContain('src/bad.ts 运行时代码不得依赖测试或门禁脚本：../scripts/foo.ts');
      expect(errors).toContain('src/bad.ts 禁止调用 eval');
    });
  });
  test('测试辅助模块不能绕过公开入口导入实现', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(
        cwd,
        'tests/entry.e2e.ts',
        "import './support/helper.ts'; import './support/fixture.mjs'; import './support/reexport.ts'; import './support/dynamic.ts'; import './support/unit.ts';",
      );
      put(cwd, 'tests/support/helper.ts', "import { classifyIntent } from '../../src/intent.ts'; export const run = classifyIntent;");
      put(cwd, 'tests/support/fixture.mjs', "const plugin = require('../../src/providers/tavily.ts'); export default plugin;");
      put(cwd, 'tests/support/reexport.ts', "export { classifyIntent } from '../../src/intent.ts';");
      put(cwd, 'tests/support/dynamic.ts', "void import('../../src/index.ts');");
      put(cwd, 'tests/support/unit.ts', "const runner = require('node:test'); void runner;");
      const errors = cli(cwd, script, 1);
      expect(errors).toContain('tests/support/helper.ts');
      expect(errors).toContain('tests/support/fixture.mjs');
      expect(errors).toContain('tests/support/reexport.ts');
      expect(errors).toContain('tests/support/dynamic.ts');
      expect(errors).toContain('tests/support/unit.ts');
      put(cwd, 'tests/support/reexport.ts', "export type { Config } from '../../src/settings.ts';");
      put(cwd, 'tests/support/dynamic.ts', "void import('node:http');");
      put(cwd, 'tests/support/unit.ts', "const http = require('node:http'); void http;");
      put(cwd, 'tests/support/helper.ts', "import type { Config } from '../../src/settings.ts'; export type Expected = Config;");
      put(cwd, 'tests/support/fixture.mjs', "export default 'fixture';");
      git(cwd, 'add', '.');
      expect(cli(cwd, script, 0)).toContain('check-standards: passed');
    });
  });

  test('按 E2E 入口追踪传递导入、重导出和循环，忽略未加载辅助文件', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, 'src/intent.ts', 'export function classifyIntent() {}');
      put(cwd, 'tests/entry.e2e.ts', "import { value } from './support/bridge.ts'; void value;");
      put(cwd, 'tests/support/bridge.ts', "export { value } from './reexport.ts'; import './cycle.ts';");
      put(cwd, 'tests/support/reexport.ts', "export { classifyIntent } from '../../src/intent.ts';");
      put(cwd, 'tests/support/cycle.ts', "import './bridge.ts';");
      put(cwd, 'tests/support/unreachable.ts', "import { classifyIntent } from '../../src/intent.ts'; void classifyIntent;");
      git(cwd, 'add', '.');
      const errors = cli(cwd, script, 1).split(/\r?\n/u).slice(1);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('tests/support/reexport.ts');
      put(cwd, 'tests/entry.e2e.ts', 'export {};');
      expect(cli(cwd, script, 0)).toContain('check-standards: passed');
    });
  });

  test('所有测试源码都禁止单元测试框架，未加载辅助文件也纳入扫描', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, 'tests/entry.e2e.ts', 'export {};');
      const cases = [
        ['tests/support/static-value.ts', "import { test } from 'node:test'; void test;"],
        ['tests/support/dynamic.ts', "void import('vitest');"],
        ['tests/support/required.cts', "const runner = require('jest'); void runner;"],
        ['tests/support/global.mjs', "import { describe } from '@jest/globals'; void describe;"],
        ['tests/support/reporter.js', "import { reporters } from 'node:test/reporters'; void reporters;"],
        ['tests/support/mocha.ts', "import { it } from 'mocha'; void it;"],
        ['tests/support/mixed.ts', "import { type TestContext, test } from 'node:test'; export type Context = TestContext; void test;"],
        ['tests/support/side-effect.ts', "import 'node:test';"],
        ['tests/support/re-export.ts', "export { test } from 'node:test';"],
      ] as const;
      const typeOnlyCases = [
        ['tests/support/static.ts', "import type { TestContext } from 'node:test'; export type Context = TestContext;"],
        ['tests/support/inline.ts', "import { type TestContext } from 'node:test'; export type Context = TestContext;"],
        ['tests/support/type-export.ts', "export type { TestContext } from 'node:test';"],
      ] as const;
      for (const [path, source] of cases) put(cwd, path, source);
      for (const [path, source] of typeOnlyCases) put(cwd, path, source);
      git(cwd, 'add', '.');
      const errors = cli(cwd, script, 1);
      for (const [path] of cases) expect(errors).toContain(path + ' 测试必须由项目 E2E 入口执行：');
      for (const [path] of typeOnlyCases) expect(errors).not.toContain(path);
      put(cwd, 'tests/support/static-value.ts', "import type { TestContext } from 'node:test'; export type Context = TestContext;");
      put(cwd, 'tests/support/dynamic.ts', "void import('node:http');");
      put(cwd, 'tests/support/required.cts', "const runner = require('node:assert/strict'); void runner;");
      put(cwd, 'tests/support/global.mjs', "import { basename } from 'node:path'; void basename;");
      put(cwd, 'tests/support/reporter.js', "import { parse } from 'node:path'; void parse;");
      put(cwd, 'tests/support/mocha.ts', "import { basename } from 'node:path'; void basename;");
      put(cwd, 'tests/support/mixed.ts', "import type { TestContext } from 'node:test'; export type Context = TestContext;");
      put(cwd, 'tests/support/side-effect.ts', "import 'node:path';");
      put(cwd, 'tests/support/re-export.ts', "export { basename } from 'node:path';");
      expect(cli(cwd, script, 0)).toContain('check-standards: passed');
    });
  });

  test('根布局只约束 Git 跟踪路径，忽略数据和用户文件不参与布局判断', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, '.gitignore', 'node_modules/\nignored-data/\n');
      put(cwd, 'ignored-data/note.txt', 'local data');
      put(cwd, 'notes.txt', 'local data');
      git(cwd, 'add', '.');
      expect(cli(cwd, script, 0)).toContain('check-standards: passed');
      put(cwd, 'unlisted/file.ts', 'export {};');
      git(cwd, 'add', 'unlisted/file.ts');
      put(cwd, 'references/old.ts', 'export {};');
      git(cwd, 'add', 'references/old.ts');
      const errors = cli(cwd, script, 1);
      expect(errors).toContain('仓库白名单外根目录或文件：unlisted');
      expect(errors).toContain('仓库白名单外根目录或文件：references');
      expect(errors).toContain('仓库白名单外目录或文件仍存在：references');
      expect(errors).not.toContain('notes.txt');
      expect(errors).not.toContain('ignored-data');
    });
  });

  test('按文件和行号报告脚本、工作区及宿主 YAML 注释，忽略解释器声明和引号内的井号', () => {
    workspace((cwd) => {
      const script = 'scripts/check-no-comments.ts';
      scannerRepo(cwd, script);
      put(cwd, 'e2e.config.ts', 'export default {};');
      put(cwd, 'src/good2.ts', '#!/usr/bin/env node\nexport const ok = 1;\n');
      const paths = ['pnpm-workspace.yaml', 'tests/support/e2e-host.patch.yml', 'config/cordis.patch.yml'];
      for (const path of paths) put(cwd, path, 'label: "# literal"\nenabled: true\n');
      expect(cli(cwd, script, 0)).toContain('passed (0 comments)');
      for (const path of paths) put(cwd, path, 'label: "# literal"\nenabled: true # comment\n');
      put(cwd, '.github/workflows/check.yml', 'name: ok # trailing comment\nurl: "https://a.com/#anchor"\n');
      put(cwd, 'src/good.ts', '#!/usr/bin/env node\nexport const ok = 1; // url http://example.com\n');
      put(cwd, 'src/bad.ts', badSource);
      const [header, ...errors] = cli(cwd, script, 1).split(/\r?\n/u);
      expect(header).toBe('0 注释检查失败（6 处）：');
      expect(errors.map((line) => line.split(' ')[0]).sort()).toEqual(
        [...paths.map((path) => path + ':2'), '.github/workflows/check.yml:1', 'src/good.ts:2', 'src/bad.ts:3'].sort(),
      );
    });
  });
});

test.describe('PR 自动合并命令', { platforms: ['node'], tags: ['standards', 'green-zone'] }, () => {
  const script = join(root, 'scripts/green-zone.ts');
  function decision(cwd: string, files: string[]): unknown {
    put(cwd, 'files.json', JSON.stringify(files));
    return JSON.parse(cli(cwd, script, 0, ['files.json']));
  }

  test('每个红线文件单独提交都需要人工审查', { tags: ['smoke'] }, () => {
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
    workspace((cwd) => {
      for (const file of redSamples) {
        expect(decision(cwd, [file]), file).toMatchObject({ eligible: false, redLinePaths: [file], e2e: 'full' });
      }
    });
  });

  test('开发指令变更需要人工审查，历史评测素材可自动合并', { tags: ['smoke'] }, () => {
    workspace((cwd) => {
      const rules = ['AGENTS.md', 'src/AGENTS.md', './AGENTS.override.md', 'tests\\AGENTS.override.md', '.agents/skills/demo/SKILL.md'];
      for (const path of rules) expect(decision(cwd, ['README.md', path]), path).toMatchObject({ eligible: false, e2e: 'full' });
      expect(decision(cwd, ['tests/agent-eval/agents/codex-baseline.md', 'tests/agent-eval/skills/ego-browser.json'])).toMatchObject({
        eligible: true,
        redLinePaths: [],
      });
    });
  });

  test('空列表与错误输入由公开命令拒绝，不产生自动合并决定', () => {
    workspace((cwd) => {
      expect(decision(cwd, [])).toMatchObject({ eligible: false, e2e: 'full', redLinePaths: [] });
      put(cwd, 'files.json', '{"bad":1}');
      expect(cli(cwd, script, 1, ['files.json'])).toContain('输入必须是字符串数组 JSON');
    });
  });
});

function clientAtGzipSize(loader: string, target: number) {
  const bytes = Buffer.alloc(110_000);
  let state = 12345;
  for (let i = 0; i < bytes.length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes[i] = state >>> 24;
  }
  const data = bytes.toString('base64');
  for (let padding = 0; padding < 12; padding += 1) {
    let lo = 0;
    let hi = data.length;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const client = (loader + ' '.repeat(padding) + '"' + data.slice(0, mid) + '";').padEnd(150_000);
      const size = gzipSync(client, { level: 9 }).length;
      if (size === target) return client;
      if (size < target) lo = mid + 1;
      else hi = mid - 1;
    }
  }
  throw new Error('无法生成指定 gzip 字节数的客户端产物 ' + target);
}

test.describe('构建检查命令', { platforms: ['node'], tags: ['standards'] }, () => {
  test('覆盖率只跟踪运行时源码，入口和客户端源码不进入分母', () => {
    expect(isCoverageTrackedSource('src/host.ts')).toBe(true);
    expect(isCoverageTrackedSource('src/client/page.ts')).toBe(false);
    expect(isCoverageTrackedSource('src/index.ts')).toBe(false);
  });

  test('检查插件入口、浏览器加载器、产物对应关系和 gzip 预算', () => {
    workspace((cwd) => {
      const script = join(root, 'scripts/check-build.ts');
      const loader = 'window.__ModuleLoader__.load({});';
      const entry = 'export const name = "demo", inject = []; export function apply() {}';
      put(cwd, 'package.json', '{"type":"module"}');
      put(cwd, 'src/index.ts', entry);
      put(cwd, 'dist/index.js', entry.padEnd(20_000));
      put(cwd, 'dist/client.js', clientAtGzipSize(loader, 40_000));
      expect(cli(cwd, script, 0)).toBe('check-build: passed');
      put(cwd, 'dist/client.js', clientAtGzipSize(loader, 100_001));
      expect(cli(cwd, script, 1)).toContain('dist/client.js gzip is 100001 bytes, above the 100000-byte client budget');
      put(cwd, 'dist/client.js', 'console.log(1)');
      const browser = cli(cwd, script, 1);
      expect(browser).toContain('client.js 没有调到 window.__ModuleLoader__.load');
      expect(browser).toContain('client.js 没有执行 .load(...)');
      put(cwd, 'dist/client.js', loader);
      put(cwd, 'dist/stale.js', 'export {};');
      expect(cli(cwd, script, 1).split(/\r?\n/u)).toEqual(['check-build failed:', 'dist/stale.js 没有对应 src 源码']);
      put(cwd, 'src/missing.ts', 'export {};');
      expect(cli(cwd, script, 1)).toContain('src/missing.ts 缺少对应 dist 产物');
    });
  });

  test('客户端 gzip、单模块 raw 和总 raw 预算分别独立拦截', () => {
    const unitRaw = SIZE_BUDGET.totalRaw / 10;
    const good = new Map([
      ['dist/client.js', { raw: unitRaw, gzip: SIZE_BUDGET.clientGzip }],
      ['dist/index.js', { raw: unitRaw, gzip: 5_000 }],
      ...Array.from({ length: 8 }, (_, index) => [`dist/module-${index}.js`, { raw: unitRaw, gzip: 5_000 }] as const),
    ]);
    expect(artifactProblems(good)).toEqual({ problems: [], totalRaw: SIZE_BUDGET.totalRaw });
    const clientGzipAtBudget = new Map(good);
    clientGzipAtBudget.set('dist/client.js', { raw: unitRaw, gzip: SIZE_BUDGET.clientGzip });
    expect(artifactProblems(clientGzipAtBudget).problems).toEqual([]);
    const moduleRawAtBudget = new Map(good);
    moduleRawAtBudget.set('dist/client.js', { raw: SIZE_BUDGET.moduleRaw, gzip: SIZE_BUDGET.clientGzip });
    moduleRawAtBudget.set('dist/module-0.js', { raw: unitRaw - (SIZE_BUDGET.moduleRaw - unitRaw), gzip: 5_000 });
    expect(artifactProblems(moduleRawAtBudget)).toEqual({ problems: [], totalRaw: SIZE_BUDGET.totalRaw });
    const clientGzip = new Map(good);
    clientGzip.set('dist/client.js', { raw: unitRaw, gzip: SIZE_BUDGET.clientGzip + 1 });
    expect(artifactProblems(clientGzip).problems).toEqual([
      `dist/client.js gzip is ${SIZE_BUDGET.clientGzip + 1} bytes, above the ${SIZE_BUDGET.clientGzip}-byte client budget`,
    ]);
    const moduleRaw = new Map(good);
    const moduleOverhead = SIZE_BUDGET.moduleRaw - unitRaw + 1;
    moduleRaw.set('dist/client.js', { raw: unitRaw + moduleOverhead, gzip: SIZE_BUDGET.clientGzip });
    moduleRaw.set('dist/module-0.js', { raw: unitRaw - moduleOverhead, gzip: 5_000 });
    expect(artifactProblems(moduleRaw).problems).toEqual([
      `dist/client.js is ${SIZE_BUDGET.moduleRaw + 1} bytes, above the ${SIZE_BUDGET.moduleRaw}-byte module budget`,
    ]);
    const totalRaw = new Map(good);
    totalRaw.set('dist/module-0.js', { raw: unitRaw + 1, gzip: 5_000 });
    expect(artifactProblems(totalRaw).problems).toEqual([
      `dist total is ${SIZE_BUDGET.totalRaw + 1} bytes, above the ${SIZE_BUDGET.totalRaw}-byte output budget`,
    ]);
  });
});
