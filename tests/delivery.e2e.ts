import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { expect, test } from 'e2e';

test.describe('受保护主线交付', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('仓库元信息单独变更或混入其他路径均无自动合并授权', () => {
    function plan(...paths: string[]) {
      return JSON.parse(
        execFileSync(process.execPath, [resolve(import.meta.dirname, '../scripts/green-zone.ts')], {
          encoding: 'utf8',
          env: { ...process.env, PR_FILES_JSON: JSON.stringify(paths) },
        }),
      );
    }
    const metadata = '.github/repo-metadata.md';
    expect(plan()).toMatchObject({ eligible: false, e2e: 'incremental', redLinePaths: [] });
    expect(plan(metadata)).toMatchObject({ eligible: false, e2e: 'incremental', redLinePaths: [metadata] });
    expect(plan('README.md')).toMatchObject({ eligible: true, e2e: 'logic' });
    expect(plan('src/searchResults.ts')).toMatchObject({ eligible: true, e2e: 'incremental' });
    for (const other of [
      'src/credentials.ts',
      'src/searchResults.ts',
      'scripts/main-gate.ts',
      '.github/workflows/wiki.yml',
      'config/review-history.json',
    ]) {
      expect(plan(metadata, other)).toMatchObject({ eligible: false, e2e: 'incremental' });
    }
  });

  test('只有当前主线的三项最新复验都成功才解除冻结，缺失与失败分别处理', () => {
    const sha = 'e'.repeat(40);
    const rows = ['check', 'e2e-agent', 'wiki'].map((name, id) => ({
      path: '.github/workflows/' + name + '.yml',
      id: id + 10,
      run_attempt: 1,
      head_branch: 'main',
      head_sha: sha,
      event: 'push',
      status: 'completed',
      conclusion: 'success',
    }));
    function assess(runs: object[]) {
      return JSON.parse(
        execFileSync(process.execPath, [resolve(import.meta.dirname, '../scripts/main-gate.ts'), 'assess', sha], {
          input: JSON.stringify(runs),
          encoding: 'utf8',
        }),
      );
    }
    const other = rows.slice(0, 2);
    const wiki = rows[2];
    expect(assess(rows)).toMatchObject({ state: 'ready', missing: [] });
    expect(assess([...other, { ...wiki, head_sha: 'f'.repeat(40) }, { ...wiki, event: 'pull_request' }])).toMatchObject({
      state: 'waiting',
      missing: ['wiki.yml'],
    });
    expect(assess([...rows, { ...wiki, id: 20, status: 'in_progress', conclusion: null }])).toMatchObject({
      state: 'waiting',
      missing: [],
    });
    expect(assess([...rows, { ...wiki, run_attempt: 2, conclusion: 'failure' }])).toMatchObject({ state: 'failed', missing: [] });
    expect(assess([...rows, { ...wiki, id: 22, conclusion: 'cancelled' }])).toMatchObject({ state: 'waiting', missing: ['wiki.yml'] });
    expect(assess([...rows, { ...wiki, id: 24, event: 'workflow_dispatch', conclusion: 'failure' }])).toMatchObject({
      state: 'failed',
      missing: [],
    });
  });
});

test.describe('普通文件中的敏感变更', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('普通源码增加或移除出网行为均升级审查，纯文本变更仍按常规流程交付', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'delivery-risk-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      git('init', '-q');
      mkdirSync(join(cwd, 'src'));
      const file = 'src/content.ts';
      writeFileSync(join(cwd, 'files.json'), JSON.stringify([file]));
      function snapshot(text: string) {
        writeFileSync(join(cwd, file), text);
        git('add', file);
        git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'test');
        return git('rev-parse', 'HEAD');
      }
      function classify(base: string, head: string) {
        return JSON.parse(
          execFileSync(process.execPath, [resolve(import.meta.dirname, '../scripts/green-zone.ts'), 'files.json', base, head], {
            encoding: 'utf8',
            cwd,
          }),
        );
      }
      const first = snapshot("export const text='a';");
      const second = snapshot("export const text='b';");
      const third = snapshot('export const text=fetch(url);');
      const fourth = snapshot("export const text='c';");
      const fifth = snapshot("export const factory = await import('node:module');");
      const explain = (...refs: string[]) =>
        spawnSync(process.execPath, [resolve(import.meta.dirname, '../scripts/green-zone.ts'), 'files.json', '--explain', ...refs], {
          cwd,
          encoding: 'utf8',
          timeout: 10_000,
          windowsHide: true,
        });
      for (const refs of [[], [second], ['invalid', third]]) {
        const incomplete = explain(...refs);
        expect(incomplete.status).toBe(1);
        expect(incomplete.stdout).toBe('');
        expect(incomplete.stderr).toContain('SHA');
      }
      expect(explain(second, third).stdout).toContain('安全审查');
      expect(classify(first, second)).toMatchObject({ eligible: true, e2e: 'incremental', redLinePaths: [] });
      for (const [base, head] of [
        [second, third],
        [third, fourth],
        [fourth, fifth],
      ])
        expect(classify(base, head)).toMatchObject({ eligible: false, e2e: 'incremental', redLinePaths: [file] });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

test.describe('界面排版交付', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('样式表只调整字号仍需人工批准，非法字号和额外样式也不能自动合并', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'delivery-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      git('init', '-q');
      mkdirSync(join(cwd, 'src/client'), { recursive: true });
      const file = 'src/client/style.ts';
      function snapshot(line: string) {
        writeFileSync(
          join(cwd, file),
          'export const style = ' + String.fromCharCode(96) + '\n.page {\n  ' + line + '\n}\n' + String.fromCharCode(96) + ';\n',
        );
        git('add', file);
        git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'test');
        return git('rev-parse', 'HEAD');
      }
      const base = snapshot('font-size: 14px;');
      writeFileSync(join(cwd, 'files.json'), JSON.stringify([file]));
      function classify(line: string) {
        const head = snapshot(line);
        return JSON.parse(
          execFileSync(process.execPath, [resolve(import.meta.dirname, '../scripts/green-zone.ts'), 'files.json', base, head], {
            encoding: 'utf8',
            cwd,
          }),
        );
      }
      expect(classify('font-size: 15px;')).toMatchObject({ eligible: false, e2e: 'incremental', redLinePaths: [file] });
      expect(classify('font-size: 0px;').eligible).toBe(false);
      expect(classify('font-size: 16px; display: none;').eligible).toBe(false);
      expect(classify('font-size: 16px;\n  line-height: 1.6;').eligible).toBe(false);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
