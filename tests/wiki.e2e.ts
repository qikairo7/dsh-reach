import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

test.describe('GitHub 文档交付', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('检查真实 PR 模板，并区分代码示例和 GitHub 渲染出的分隔线', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wiki-'));
    try {
      const run = (...args: string[]) =>
        spawnSync(process.execPath, ['scripts/check-wiki.ts', ...args], {
          cwd: resolve(import.meta.dirname, '..'),
          encoding: 'utf8',
          timeout: 12000,
        });
      const template = run();
      expect(template.status, template.stderr).toBe(0);
      const proposal = join(dir, 'proposal.md');
      const content = readFileSync('.github/PULL_REQUEST_TEMPLATE.md', 'utf8');
      for (const title of ['问题与预期', '方案与影响', '风险与回退', '审查要求', '验证结果']) {
        writeFileSync(proposal, content.replace('### ' + title, '### 未知章节'));
        expect(run('--pr', proposal).stderr).toContain('missing ' + title);
      }
      const reference = 'https://github.com/qikairo7/dsh-reach/blob/main/docs/configuration';
      const config = '[中文](' + reference + '.md) · [English](' + reference + '.en.md)';
      const write = (page: string, content: string) => writeFileSync(join(dir, page + '.md'), content);
      for (const page of ['Usage', 'Decisions', 'Promotion']) write(page, '### 说明');
      const safety = '### 说明\n\n### 预设出网主机\n\n' + run('--hosts').stdout;
      write('Safety', safety + '- `unexpected.invalid`\n');
      write('Configuration', config);
      write('Home', '[设置](Configuration) [安全](Safety#说明)\n\n~~~md\n## Sample\n---\n~~~');
      expect(run(dir).stderr).toContain('Safety.md');
      write('Safety', safety);
      const usage = ['add', 'why', 'update', 'remove']
        .map(
          (action) =>
            '~~~bash' +
            String.fromCharCode(10) +
            'dsh plugin --profile web ' +
            action +
            ' @qikairo7/dsh-reach' +
            (action === 'update' ? '@latest' : '') +
            String.fromCharCode(10) +
            '~~~',
        )
        .join(String.fromCharCode(10));
      expect(run(dir).stderr).toContain('Usage.md');
      write('Usage', usage.replace('why', 'delete'));
      expect(run(dir).stderr).toContain('Usage.md');
      write('Usage', usage.replace('web add', 'web add --global'));
      expect(run(dir).stderr).toContain('Usage.md');
      write('Usage', usage);
      const ok = run(dir);
      expect(ok.status, ok.stderr).toBe(0);
      for (const bad of [
        '## 设置',
        '设置\n===',
        '* * *',
        '<hr />',
        '[失效](Safety#不存在)',
        '[缺页](NotFound)',
        '[失效](' + reference + '-old.md)',
      ]) {
        write('Home', bad);
        const failed = run(dir);
        expect(failed.status, bad).toBe(1);
        expect(failed.stderr).toContain('Home.md');
      }
      write('Home', '### 使用说明');
      write('Configuration', '~~~md\n' + config + '\n~~~');
      expect(run(dir).status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
