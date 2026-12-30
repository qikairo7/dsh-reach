import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const CONTEXT_CLI = resolve(import.meta.dirname, '../scripts/pr-review/independent.ts');
const INSPECT_CLI = resolve(import.meta.dirname, '../scripts/pr-review/cloud-model.ts');
const MAX_REVIEW_INPUT = 210_000;

function write(root: string, path: string, content: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

test.describe('审查输入预算', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('裁剪重复周边上下文但保留每个调用方、实际调用与相邻行', () => {
    const root = mkdtempSync(join(tmpdir(), 'review-input-budget-'));
    try {
      const git = (...args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args],
          {
            cwd: root,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 20_000,
          },
        ).trim();
      const commit = () => {
        git('add', '-A');
        git('commit', '-qm', 'snapshot');
        return git('rev-parse', 'HEAD');
      };
      git('init', '-q', '--template=');
      write(root, 'src/target.ts', 'export const target = (value: string) => value.length;\n');
      for (let index = 0; index < 40; index += 1) {
        write(
          root,
          `src/caller-${index}.ts`,
          [
            "import { target } from './target.ts';",
            `export const result${index} = target('input-${index}');`,
            `export const after${index} = true;`,
            '',
          ].join('\n'),
        );
      }
      write(
        root,
        'src/spaced-caller.ts',
        ["import { target } from './target.ts';", '', '', '', "export const spaced = target('retained-call');", ''].join('\n'),
      );
      const base = commit();
      write(root, 'src/target.ts', 'export const target = (value: string) => value.trim().length;\n');
      const head = commit();
      const original = process.cwd();
      try {
        process.chdir(root);
        const packet = JSON.parse(
          execFileSync(process.execPath, [CONTEXT_CLI, 'context', 'owner/project', '1', base, head], {
            cwd: root,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 30_000,
          }),
        );
        const context = packet.context;
        expect(context).toHaveLength(2);
        for (const entry of context) {
          expect(entry.readOnlyScope).toEqual(['src', 'tests']);
          for (let index = 0; index < 40; index += 1) {
            expect(entry.references).toContain(`src/caller-${index}.ts:1:`);
            expect(entry.references).toContain(`src/caller-${index}.ts-2-`);
            expect(entry.references).toContain(`target('input-${index}')`);
            expect(entry.references).toContain(`export const after${index} = true;`);
          }
          expect(entry.references).toContain("target('retained-call')");
          expect(entry.references).toContain("import { target } from './target.ts';");
          expect(entry.references).toContain("import { target } from './target.ts';");
        }
        expect(JSON.stringify(packet).length).toBeLessThan(MAX_REVIEW_INPUT);
      } finally {
        process.chdir(original);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('保留原字符上限与敏感内容隔离，并区分两类失败', () => {
    const inspect = (text: string) =>
      spawnSync(process.execPath, [INSPECT_CLI], {
        input: text,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000,
      });
    expect(inspect('x'.repeat(MAX_REVIEW_INPUT)).status).toBe(0);
    expect(inspect('x'.repeat(MAX_REVIEW_INPUT + 1)).stderr).toContain('Review input exceeds the 210000-character limit');
    expect(inspect('ghp_' + 'x'.repeat(12)).stderr).toContain('Needs isolated inspection');
    expect(inspect('BEGIN ' + 'RSA PRIVATE KEY').stderr).toContain('Needs isolated inspection');
  });
});
