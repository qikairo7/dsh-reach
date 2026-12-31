import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { makeFixture, readVerification, runWrapper, writeProbeTest } from './support/e2e-fixture.ts';

test('覆盖率门槛运行时没有采集样本则失败，不生成可放行证据', { platforms: ['node'] }, () => {
  const fixture = makeFixture();
  try {
    writeProbeTest(fixture.root, 'zero-coverage', 'expect(true).toBe(true);');
    writeFileSync(
      join(fixture.root, 'zero-coverage.mjs'),
      "import fs from 'node:fs';\n" +
        "import { syncBuiltinESMExports } from 'node:module';\n" +
        'const readdir = fs.readdirSync;\n' +
        'fs.readdirSync = (path, ...args) => String(path).replaceAll("\\\\", "/").endsWith(".e2e/coverage") ? [] : readdir(path, ...args);\n' +
        'syncBuiltinESMExports();\n',
    );
    const output = join(fixture.root, '.e2e/run');
    const result = runWrapper(fixture.root, output, [], { NODE_OPTIONS: '--import ./zero-coverage.mjs' });
    expect(result.code, result.stderr).toBe(1);
    expect(result.error).toBeUndefined();
    expect(result.stderr).toContain('覆盖率采集未获得有效样本');
    expect(readVerification(output)).toMatchObject({ coverage: true, coverageGate: true, unchanged: true, exitCode: 1 });
    mkdirSync(join(fixture.root, '.e2e'), { recursive: true });
  } finally {
    fixture.dispose();
  }
});
