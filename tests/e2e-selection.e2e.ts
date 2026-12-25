import { expect, test } from 'e2e';
import { logicSelectionArgs, type ListedPair } from '../scripts/e2e-selection.ts';
import { expectThrows } from './support/assert-throws.ts';

function selectedPairs(count: number, titleLength = 360): ListedPair[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: 'test',
    file: `tests/example-${index % 20}.e2e.ts`,
    titlePath: ['历史失败回归', `${String(index).padStart(3, '0')} ${'长'.repeat(titleLength)}`],
    target: 'logic',
    disposition: 'run',
  }));
}

test.describe('E2E logic 选择参数', { platforms: ['node'], tags: ['standards', 'smoke'] }, () => {
  test('全套选择按文件传参，避免超长标题正则', () => {
    const pairs = selectedPairs(99);
    const args = logicSelectionArgs(pairs, []);
    expect(args).toHaveLength(20);
    expect(args.every((arg) => arg.startsWith('tests/') && arg.endsWith('.e2e.ts'))).toBe(true);
    expect(args.join(' ').length).toBeLessThan(1_000);
  });

  test('标题或标签筛选保留精确标题匹配', () => {
    const pairs = selectedPairs(2);
    for (const filter of [
      ['--grep', 'keep'],
      ['--tag', 'smoke'],
      ['--changed-since', 'origin/main'],
    ]) {
      const args = logicSelectionArgs(pairs, filter);
      expect(args[0]).toBe('--grep');
      for (const pair of pairs) {
        const pattern = new RegExp(args[1] ?? '');
        expect(pattern.test((pair.titlePath ?? []).join(' '))).toBe(true);
        expect(pattern.test(`${(pair.titlePath ?? []).join(' ')} extra`)).toBe(false);
      }
    }
    const positionalArgs = logicSelectionArgs(pairs, ['tests/example-0.e2e.ts']);
    expect(positionalArgs[0]).toBe('--grep');
    expect(new RegExp(positionalArgs[1] ?? '').test((pairs[0]?.titlePath ?? []).join(' '))).toBe(true);
  });

  test('超长文件列表明确失败而不静默漏跑', () => {
    const pairs = Array.from({ length: 4_000 }, (_, index) => ({
      file: `tests/example-${String(index).padStart(4, '0')}.e2e.ts`,
      titlePath: ['选择预算', String(index)],
    }));
    expectThrows(() => logicSelectionArgs(pairs, [], false, 'win32'), 'too long for a Windows child process');
  });

  test('决策筛选后保留精确标题匹配', () => {
    const pairs = selectedPairs(4);
    const args = logicSelectionArgs(pairs, [], true);
    expect(args[0]).toBe('--grep');
    const pattern = new RegExp(args[1] ?? '');
    for (const pair of pairs) {
      expect(pattern.test((pair.titlePath ?? []).join(' '))).toBe(true);
    }
    expectThrows(() => logicSelectionArgs(selectedPairs(200, 100), [], true, 'win32'), 'too long for a Windows child process');
  });

  test('非 Windows 平台不应用 Windows 命令长度预算', () => {
    const pairs = selectedPairs(40);
    const args = logicSelectionArgs(pairs, [], true, 'linux');
    expect(args[0]).toBe('--grep');
    const pattern = new RegExp(args[1] ?? '');
    for (const pair of pairs) {
      expect(pattern.test((pair.titlePath ?? []).join(' '))).toBe(true);
    }
    expectThrows(() => logicSelectionArgs(pairs, [], true, 'win32'), 'too long for a Windows child process');
  });
});
