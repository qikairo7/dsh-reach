import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'e2e';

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
  if (script === 'scripts/check-standards.ts') {
    for (const file of ['scripts/green-zone.ts', 'scripts/source-boundary.ts', 'scripts/rule-docs.ts'])
      copyFileSync(join(root, file), join(cwd, file));
  }
  symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'junction');
  put(cwd, 'package.json', '{"type":"module"}');
  put(cwd, 'e2e.config.ts', "export default { tests: 'tests/**/*.e2e.ts' };");
  put(cwd, '.gitignore', 'node_modules\n');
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
  test('新增文件第 501 行、跨层转出和动态导入均被拒绝', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, 'tests/size.e2e.ts', 'void 0;\r\n'.repeat(500));
      expect(cli(cwd, script, 0)).toContain('passed');
      put(cwd, 'tests/size.e2e.ts', 'void 0;\n'.repeat(500) + 'void 1;');
      put(cwd, 'src/a.ts', "export * from './client/page.ts'; void import('../scripts/gate.ts');");
      const output = cli(cwd, script, 1);
      expect(output).toContain('501 行');
      expect(output).toContain('违反模块依赖方向');
      expect(output).toContain('不得依赖测试或门禁脚本');
      put(cwd, 'src/providers/adapter.ts', "import type { ConfigField } from '../entryConfig.ts';");
      expect(cli(cwd, script, 1)).toContain('src/providers/adapter.ts 违反模块依赖方向 src/entryConfig.ts');
    });
  });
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
        ['tests/support/alias.cts', "import runner = require('node:test'); void runner;"],
        ['tests/support/global.mjs', "import { describe } from '@jest/globals'; void describe;"],
        ['tests/support/reporter.js', "import { reporters } from 'node:test/reporters'; void reporters;"],
        ['tests/support/mocha.ts', "import { it } from 'mocha'; void it;"],
        ['tests/support/mixed.ts', "import { type TestContext, test } from 'node:test'; export type Context = TestContext; void test;"],
        ['tests/support/side-effect.ts', "import 'node:test';"],
        ['tests/support/re-export.ts', "export { test } from 'node:test';"],
      ] as const;
      const typeOnlyCases = [
        ['tests/support/static.ts', "import type { TestContext } from 'node:test'; export type Context = TestContext;"],
        ['tests/support/types.cts', "import type runner = require('node:test'); export type Context = runner.TestContext;"],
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
      put(cwd, 'tests/support/alias.cts', "import runner = require('node:assert/strict'); void runner;");
      put(cwd, 'tests/support/global.mjs', "import { basename } from 'node:path'; void basename;");
      put(cwd, 'tests/support/reporter.js', "import { parse } from 'node:path'; void parse;");
      put(cwd, 'tests/support/mocha.ts', "import { basename } from 'node:path'; void basename;");
      put(cwd, 'tests/support/mixed.ts', "import type { TestContext } from 'node:test'; export type Context = TestContext;");
      put(cwd, 'tests/support/side-effect.ts', "import 'node:path';");
      put(cwd, 'tests/support/re-export.ts', "export { basename } from 'node:path';");
      expect(cli(cwd, script, 0)).toContain('check-standards: passed');
    });
  });

  test('根布局只约束 Git 跟踪路径，忽略数据和用户文件不参与布局判断', { tags: ['docs'] }, () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, '.gitignore', 'node_modules\nignored-data/\n');
      put(cwd, 'ignored-data/note.txt', 'local data');
      put(cwd, 'notes.txt', 'local data');
      put(cwd, 'tests/entry.e2e.ts', 'export {};');
      put(cwd, 'docs/reference/settings.en.md', '# Settings\n\nRead this page when looking up settings in English.\n');
      git(cwd, 'add', '.gitignore', 'e2e.config.ts', 'package.json', '.github/workflows/check.yml', script, 'tests/entry.e2e.ts', 'docs');
      expect(cli(cwd, script, 0)).toContain('check-standards: passed');
      put(cwd, 'unlisted/file.ts', 'export {};');
      const forbidden = ['references', 'proofs', 'patches'];
      for (const name of forbidden) put(cwd, name + '/settings.md', '# Settings\n');
      git(cwd, 'add', 'unlisted/file.ts', ...forbidden);
      const errors = cli(cwd, script, 1);
      expect(errors).toContain('仓库白名单外根目录或文件：unlisted');
      for (const name of forbidden) {
        expect(errors).toContain('仓库白名单外根目录或文件：' + name);
        expect(errors).toContain('仓库白名单外目录或文件仍存在：' + name);
        expect(errors).toContain('仓库白名单外文件：' + name + '/settings.md');
      }
      expect(errors).not.toContain('notes.txt');
      expect(errors).not.toContain('ignored-data');
    });
  });

  test('规则入口只准白名单 AGENTS.md 与 REVIEW.md，忽略目录中的本地规则不误报，平行入口和超规文档带修法拒绝', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, 'tests/entry.e2e.ts', 'export {};');
      put(cwd, 'AGENTS.md', '# 根规则\n\n什么时候读本文：在本仓库修改文件前阅读本文。\n');
      put(cwd, 'REVIEW.md', '# 审查规则\n\n什么时候读本文：审查 PR 时阅读本文。\n');
      put(cwd, 'src/AGENTS.md', '# 服务端规则\n\n什么时候读本文：修改服务端代码时阅读本文。\n');
      put(cwd, 'src/client/AGENTS.md', '# 客户端规则\n\n什么时候读本文：修改客户端代码时阅读本文。\n');
      put(cwd, 'scripts/AGENTS.md', '# 脚本规则\n\n什么时候读本文：修改脚本时阅读本文。\n');
      put(cwd, 'docs/engineering/topic.md', '# 主题\n\n什么时候读本文：配置该主题时阅读本文。\n');
      put(cwd, 'docs/good.md', '# 文档\n\n什么时候读本文：排查问题时阅读本文。\n');
      put(cwd, 'tests/agent-eval/agents/codex-baseline.md', '# AGENTS.md');
      put(cwd, 'tests/agent-eval/skills/source-verify.json', '{}');
      put(cwd, 'docs/skills.md', '# Skills\n\nRead this page when looking up skills.\n');
      put(cwd, '.gitignore', 'node_modules\ntmp/\n.codex/\n.agents/\n.local-skills/\n');
      put(cwd, '.git/info/exclude', 'AGENTS.override.md\n');
      put(cwd, 'tmp/clone/AGENTS.md', 'historical copy');
      put(cwd, '.agents/skills/local/SKILL.md', 'personal local skill ignored by git');
      put(cwd, '.local-skills/demo/SKILL.md', 'personal ignored skill');
      put(cwd, '.codex/config.toml', 'version = 1');
      git(cwd, 'config', '--local', 'core.excludesFile', '.gitignore');
      git(cwd, 'add', '-A');
      expect(cli(cwd, script, 0)).toContain('passed');
      const badPaths = [
        'docs/Agents.OVERRIDE.md',
        'tests/tool/SKILL.md',
        'scripts/.codex/rules/local.rules',
        'AGENTS.override.md',
        'src/nested/AGENTS.override.md',
        'src/.codex/rules/source.rules',
        '.codex/rules/local.rules',
        'src/.cursor/rules/demo.mdc',
        '.github/copilot-instructions.md',
        'CLAUDE.md',
        '.cursorrules',
      ];
      for (const path of badPaths) put(cwd, path, 'fixture');
      git(cwd, 'add', '-f', '--', ...badPaths);
      put(cwd, 'src/nested/AGENTS.md', '# 深层规则\n\n什么时候读本文：测试。\n');
      put(cwd, 'docs/oversize.md', '# 超长\n\n什么时候读本文：测试。\n' + '内容行\n'.repeat(501));
      put(cwd, 'docs/no-intro.md', '# 无说明\n\n正文没有阅读时机。\n');
      put(cwd, 'docs/a/b/c.md', '# 深嵌套\n\n什么时候读本文：测试。\n');
      put(cwd, 'AGENTS.md', '# 根规则\n\n什么时候读本文：测试。\n' + '规则\n'.repeat(81));
      put(cwd, 'REVIEW.md', '# 审查\n\n什么时候读本文：测试。\n' + '规则\n'.repeat(61));
      const errors = cli(cwd, script, 1);
      for (const path of [...badPaths, 'src/nested/AGENTS.md']) {
        expect(errors).toContain(path);
      }
      expect(errors).toContain('平行或废弃的 AI 规则入口');
      expect(errors).toContain('docs/oversize.md');
      expect(errors).toContain('docs/no-intro.md');
      expect(errors).toContain('docs/a/b/c.md');
      expect(errors).toContain('超过 80 行上限');
      expect(errors).toContain('超过 60 行上限');
      expect(errors).toContain('修法：');
      expect(errors).not.toContain('tmp/clone/');
      expect(errors).not.toContain('.agents/skills/local/SKILL.md');
      expect(errors).not.toContain('.local-skills/');
    });
  });

  test('TypeScript 类型查询、导入别名和不同模块扩展名受相同分层检查', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, 'tests/entry.e2e.ts', "import type Tools = require('../src/host.ts');");
      put(cwd, 'src/providers/query.ts', "type Field = import('../settings.ts').Settings;");
      expect(cli(cwd, script, 0)).toContain('passed');
      const invalid = {
        'src/providers/query.ts': "type Entry = import('../entryConfig.ts').ConfigField;",
        'src/loader.mts': "import { spawn } from 'node:child_process';",
        'src/driver.cts': "import child = require('node:child_process');",
        'src/providers/bridge.ts': "import settings = require('../entryConfig.ts');",
        'src/providers/factory.ts': "import loader = require('node:module');",
        'tests/entry.e2e.ts': "import Tools = require('../src/host.ts');",
      };
      for (const [path, source] of Object.entries(invalid)) put(cwd, path, source);
      const errors = cli(cwd, script, 1);
      for (const path of Object.keys(invalid)) expect(errors).toContain(path);
    });
  });

  test('运行时不能用 CommonJS 加载子进程模块或动态拼接模块名', () => {
    workspace((cwd) => {
      const script = 'scripts/check-standards.ts';
      scannerRepo(cwd, script);
      put(cwd, '.github/workflows/check.yml', 'name: check\n');
      put(cwd, 'tests/entry.e2e.ts', 'export {};');
      const loader = "import { createRequire as load } from 'node:module';";
      put(cwd, 'src/metadata.ts', loader + "load(import.meta.url)('../package.json');");
      put(cwd, 'src/client/view.ts', "require('react');");
      expect(cli(cwd, script, 0)).toContain('passed');
      put(cwd, 'src/runtime.ts', "require('child_process');");
      put(cwd, 'src/factory.ts', "export const factory = await import('node:module');");
      put(cwd, 'src/namespace.ts', "import * as loader from 'module'; export { loader };");
      put(cwd, 'src/loader.ts', loader + "load(import.meta.url)('node:' + 'child_process');");
      put(cwd, 'src/indirect.ts', loader + "const read = load(import.meta.url); read('node:child_process');");
      put(cwd, 'src/escape.ts', "const load = require; load('../scripts/private.ts');");
      put(cwd, 'src/providers/reverse.ts', "module.require('../entryConfig.ts');");
      put(cwd, 'tests/hidden.e2e.ts', loader + "const read = load(import.meta.url); read('../src/cacheKey.ts');");
      const errors = cli(cwd, script, 1);
      for (const path of [
        'src/runtime.ts',
        'src/factory.ts',
        'src/namespace.ts',
        'src/loader.ts',
        'src/indirect.ts',
        'src/escape.ts',
        'src/providers/reverse.ts',
        'tests/hidden.e2e.ts',
      ])
        expect(errors).toContain(path);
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

  test('每个红线文件单独提交都需要独立安全审查', { tags: ['smoke'] }, () => {
    const redSamples = [
      'src/freeBudget.ts',
      'src/quota.ts',
      'src/quotaStore.ts',
      'src/credentials.ts',
      'src/keyring.ts',
      'src/http.ts',
      'src/host.ts',
      'src/cloudPolicy.ts',
      'src/cacheKey.ts',
      'src/webGuidance.ts',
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
      'src/AGENTS.md',
      'REVIEW.md',
      '.githooks/pre-commit',
    ];
    workspace((cwd) => {
      for (const file of redSamples) {
        expect(decision(cwd, [file]), file).toMatchObject({ eligible: false, redLinePaths: [file], e2e: 'incremental' });
      }
    });
  });

  test('开发指令变更需要独立安全审查，历史评测素材可自动合并', { tags: ['smoke'] }, () => {
    workspace((cwd) => {
      const rules = [
        'AGENTS.md',
        'src/AGENTS.md',
        'REVIEW.md',
        './AGENTS.override.md',
        'tests\\AGENTS.override.md',
        '.agents/skills/demo/SKILL.md',
        '.codex/rules/development.rules',
        'docs/.cursor/rules/demo.mdc',
      ];
      for (const path of rules) expect(decision(cwd, ['README.md', path]), path).toMatchObject({ eligible: false, e2e: 'incremental' });
      expect(decision(cwd, ['tests/agent-eval/agents/codex-baseline.md', 'tests/agent-eval/skills/source-verify.json'])).toMatchObject({
        eligible: true,
        redLinePaths: [],
      });
    });
  });

  test('空列表与错误输入由公开命令拒绝，不产生自动合并决定', () => {
    workspace((cwd) => {
      expect(decision(cwd, [])).toMatchObject({ eligible: false, e2e: 'incremental', redLinePaths: [] });
      put(cwd, 'files.json', '{"bad":1}');
      expect(cli(cwd, script, 1, ['files.json'])).toContain('输入必须是字符串数组 JSON');
    });
  });
});
