import { readFileSync, writeFileSync } from 'node:fs';
import { format } from 'prettier';
import { COVERAGE_THRESHOLDS } from '../config/coverage.ts';
import { MAX_FILE_LINES } from './check-standards.ts';

const file = 'docs/engineering.md';
const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const title = '## 当前门槛';
const parts = source.split('\n' + title + '\n');
if (parts.length !== 2) throw new Error('Missing or ambiguous engineering reference heading');
const row = (name: string, goal: { lines: number; branches: number; functions?: number }) =>
  '| ' +
  name +
  ' | ' +
  goal.lines +
  '% | ' +
  goal.branches +
  '% | ' +
  (goal.functions === undefined ? '不单设' : goal.functions + '%') +
  ' |';
const { global: server, entry, client, critical } = COVERAGE_THRESHOLDS;
const next = await format(
  [
    parts[0],
    title,
    '',
    '每个手写代码文件最多 ' + MAX_FILE_LINES + ' 行。第 ' + (MAX_FILE_LINES + 1) + ' 行会被 `pnpm check:standards` 拒绝。',
    '',
    '下表由 `pnpm docs:generate` 从工程检查脚本和覆盖率配置生成。三个范围分别统计，单个关键模块还要通过对应的门槛。',
    '',
    '| 范围 | 行 | 分支 | 函数 |',
    '| --- | ---: | ---: | ---: |',
    row('服务端', server),
    row('插件入口', entry),
    row('客户端', client),
    ...Object.entries(critical).map(([name, target]) => row('`' + name + '`', target)),
  ].join('\n'),
  { parser: 'markdown' },
);
if (process.argv[2] === '--write') writeFileSync(file, next);
else if (source !== next) throw new Error('Engineering reference drift. Run pnpm docs:generate.');
