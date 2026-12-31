import { readFileSync, writeFileSync } from 'node:fs';
import { format } from 'prettier';
import { MAX_FILE_LINES } from './check-standards.ts';

const file = 'docs/engineering.md';
const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const title = '## 当前门槛';
const parts = source.split('\n' + title + '\n');
if (parts.length !== 2) throw new Error('Missing or ambiguous engineering reference heading');
const next = await format(
  [
    parts[0],
    title,
    '',
    '每个手写代码文件最多 ' + MAX_FILE_LINES + ' 行。第 ' + (MAX_FILE_LINES + 1) + ' 行会被 `pnpm check:standards` 拒绝。',
    '',
    '自动化质量门槛以静态 Lint、类型检查、契约一致性与公开接口/集成行为测试为准，不设行数覆盖率百分比硬门槛，不以覆盖率百分比代替用户行为验证。',
  ].join('\n'),
  { parser: 'markdown' },
);
if (process.argv[2] === '--write') writeFileSync(file, next);
else if (source !== next) throw new Error('Engineering reference drift. Run pnpm docs:generate.');
