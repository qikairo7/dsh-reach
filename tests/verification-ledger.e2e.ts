import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

interface MissEntry {
  readonly id: unknown;
  readonly source: unknown;
  readonly miss: unknown;
  readonly category: unknown;
  readonly mechanism: unknown;
  readonly verifierFile: unknown;
  readonly testTitle: unknown;
}

const root = resolve(import.meta.dirname, '..');
const ledgerPath = join(root, 'docs', 'verification-misses.json');

const ALLOWED_CATEGORIES = new Set([
  '验证入口环境前提缺失或未真正执行',
  '断言子串或正则过松',
  '手写样例未覆盖等价类与组合',
  '时序只测单向与顺序执行',
  '组合路径缺失',
  '测试与实现同源假设',
]);

function declaredTestTitles(source: string): Set<string> {
  const titles = new Set<string>();
  for (const match of source.matchAll(/\btest(?:\.\w+)?\(\s*(['"])(.*?)\1\s*[,)]/gu)) {
    if (match[2] !== undefined && !match[2].includes('${')) titles.add(match[2]);
  }
  return titles;
}

test.describe('验证漏检台账防腐', { platforms: ['node'], tags: ['verification', 'docs'] }, () => {
  test('每条漏检记录都绑定仓库内真实存在且包含对应测试声明的验证器', () => {
    const sampleTitles = declaredTestTitles('test(\'item 1\', () => {});\ntest("item 10", async () => {});');
    expect(sampleTitles.has('item 1')).toBe(true);
    expect(sampleTitles.has('item')).toBe(false);
    expect(sampleTitles.has('item 100')).toBe(false);
    const raw = JSON.parse(readFileSync(ledgerPath, 'utf8')) as MissEntry[];
    expect(Array.isArray(raw)).toBe(true);
    expect(raw.length).toBeGreaterThanOrEqual(8);
    const seenIds = new Set<string>();
    const problems: string[] = [];
    for (const entry of raw) {
      if (typeof entry.id !== 'string' || entry.id.trim() === '' || seenIds.has(entry.id)) {
        problems.push('id 缺失或重复：' + String(entry.id));
        continue;
      }
      seenIds.add(entry.id);
      for (const field of ['source', 'miss', 'mechanism'] as const) {
        if (typeof entry[field] !== 'string' || (entry[field] as string).trim().length < 10) {
          problems.push(`${entry.id} 字段 ${field} 过短或缺失`);
        }
      }
      if (typeof entry.category !== 'string' || !ALLOWED_CATEGORIES.has(entry.category)) {
        problems.push(`${entry.id} category 不在固定归因分类中：${String(entry.category)}`);
      }
      if (typeof entry.verifierFile !== 'string' || !/^tests\/[a-z0-9-]+\.e2e\.ts$/u.test(entry.verifierFile)) {
        problems.push(`${entry.id} verifierFile 不是合法 tests/*.e2e.ts 路径：${String(entry.verifierFile)}`);
        continue;
      }
      const abs = join(root, entry.verifierFile);
      if (!existsSync(abs)) {
        problems.push(`${entry.id} 引用的验证文件不存在：${entry.verifierFile}`);
        continue;
      }
      const content = readFileSync(abs, 'utf8');
      const titles = declaredTestTitles(content);
      if (typeof entry.testTitle !== 'string' || !titles.has(entry.testTitle)) {
        problems.push(`${entry.id} 在 ${entry.verifierFile} 中找不到测试标题 ${String(entry.testTitle)}`);
      }
      if (!content.includes("from 'e2e'")) {
        problems.push(`${entry.id} 验证文件未使用统一 e2e 框架：${entry.verifierFile}`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
});
