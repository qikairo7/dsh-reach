import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import semver from 'semver';

test.describe('宿主安装契约', { platforms: ['node'], tags: ['integration', 'contract'] }, () => {
  test('Cordis 预发布兼容只补入已核验的 alpha.3', () => {
    const range = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')).peerDependencies['@deepseek-ai/cordis'];
    for (const version of ['4.3.0', '4.3.1-alpha.1', '4.3.1-alpha.3']) expect(semver.satisfies(version, range)).toBe(true);
    for (const version of ['4.3.1-alpha.2', '4.3.1-alpha.4']) expect(semver.satisfies(version, range)).toBe(false);
  });
});
