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
    '源码零注释由 `pnpm check:comments` 硬门禁检查。',
    '',
    'Git 已跟踪及未忽略文件中，后缀符合 `scripts/check-standards.ts` 检查范围的文件（JavaScript/TypeScript 及其 `c`、`m`、`x` 变体，以及 CSS、HTML、Shell、PowerShell、Python、K、YAML、TOML、JSON）最多 ' +
      MAX_FILE_LINES +
      ' 行，按完整物理行计数；第 ' +
      (MAX_FILE_LINES + 1) +
      ' 行会被 `pnpm check:standards` 拒绝，`pnpm-lock.yaml` 与 `tests/web-corpus.json` 除外。具体范围与例外以检查器为准；该门槛与变更 diff 行数无关，接近上限应按职责拆分，禁止压行。',
    '',
    '自动化质量门槛以静态 Lint、类型检查、契约一致性与公开接口/集成行为测试为准，不设行数覆盖率百分比硬门槛，不以覆盖率百分比代替用户行为验证。',
  ].join('\n'),
  { parser: 'markdown' },
);
if (process.argv[2] === '--write') writeFileSync(file, next);
else if (source !== next) throw new Error('Engineering reference drift. Run pnpm docs:generate.');
