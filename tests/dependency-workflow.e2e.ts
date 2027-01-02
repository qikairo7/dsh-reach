import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const WORKFLOW = '.github/workflows/dependency-channels.yml';

function copy(relative: string): void {
  cpSync(join(ROOT, relative), join(copyRoot, relative), { recursive: true });
}

let copyRoot = '';

function check(workflow: string): { status: number | null; output: string } {
  writeFileSync(join(copyRoot, WORKFLOW), workflow);
  const result = spawnSync(process.execPath, [join(copyRoot, 'scripts/topology.ts'), '--check'], {
    cwd: copyRoot,
    encoding: 'utf8',
    timeout: 45_000,
    windowsHide: true,
  });
  return { status: result.status, output: (result.stdout + result.stderr).trim() };
}

test.describe('依赖通道工作流约束', { platforms: ['node'], tags: ['governance'] }, () => {
  test('拒绝重新引入 pnpm/setup、包缓存、非 Windows runner 与失效的输出绑定', { timeout: 90_000 }, () => {
    const cacheRoot = join(ROOT, '.e2e');
    mkdirSync(cacheRoot, { recursive: true });
    const fixture = mkdtempSync(join(cacheRoot, 'dependency-workflow-'));
    copyRoot = fixture;
    try {
      for (const file of ['scripts/topology.ts', 'package.json', 'config/cordis.patch.yml', 'src']) copy(file);
      mkdirSync(join(fixture, '.github/workflows'), { recursive: true });
      cpSync(join(ROOT, '.github/workflows'), join(fixture, '.github/workflows'), { recursive: true });
      const original = readFileSync(join(ROOT, WORKFLOW), 'utf8');
      const baseline = check(original);
      expect(baseline.status, baseline.output).toBe(0);
      const setupNode = '      - name: Setup Node.js without package cache\n';
      const cases: Array<[string, string, string]> = [
        [
          'pnpm/setup',
          original.replace(setupNode, '      - uses: pnpm/setup@731dfb1a19f3510e1c4c3e4d6e4f7c7e2f5e6a7b\n' + setupNode),
          'dependency-pnpm-setup',
        ],
        [
          'actions/cache',
          original.replace(setupNode, '      - uses: actions/cache@27d5ce7f107f027bc2b502dc2f0e8b3e3f2c8f0b\n' + setupNode),
          'dependency-cache-action',
        ],
        ['removed package-manager-cache false', original.replace('          package-manager-cache: false\n', ''), 'dependency-node-cache'],
        [
          'explicit package cache',
          original.replace('          package-manager-cache: false\n', '          cache: pnpm\n'),
          'dependency-node-cache',
        ],
        [
          'implicit package cache',
          original.replace('          package-manager-cache: false\n', '          package-manager-cache: true\n'),
          'dependency-node-cache',
        ],
        ['ubuntu runner', original.replace('    runs-on: windows-latest\n', '    runs-on: ubuntu-latest\n'), 'dependency-runner-invalid'],
        [
          'runner matrix',
          original.replace('    runs-on: windows-latest\n', '    runs-on: [windows-latest, ubuntu-latest]\n'),
          'dependency-runner-invalid',
        ],
        [
          'no bootstrap destination',
          original.replace(" --destination (Join-Path $env:RUNNER_TEMP 'dependency-channels-pnpm')", ''),
          'dependency-pnpm-binding',
        ],
        [
          'missing bootstrap exit guard',
          original.replace('          if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n', ''),
          'dependency-pnpm-binding',
        ],
        ['wrong step output', original.replace('"pnpm-bin=$pnpm"', '"pnpm-bin=${{ env.PNPM_BIN }}"'), 'dependency-pnpm-binding'],
        ['wrong output key', original.replace('"pnpm-bin=$pnpm"', '"pnpm=$pnpm"'), 'dependency-pnpm-binding'],
        ['wrong step id', original.replace('        id: pnpm\n', '        id: bootstrap\n'), 'dependency-pnpm-binding'],
        ['missing bootstrap id', original.replace('        id: pnpm\n', ''), 'dependency-bootstrap-missing'],
        [
          'audit uses host PNPM_BIN',
          original.replace('          PNPM_BIN: ${{ steps.pnpm.outputs.pnpm-bin }}\n', '          PNPM_BIN: ${{ env.PNPM_BIN }}\n'),
          'dependency-pnpm-binding',
        ],
        [
          'bootstrap removed',
          original.replace(/      - name: Bootstrap verified pnpm in runner temp[\s\S]*?      - name: Audit/u, '      - name: Audit'),
          'dependency-bootstrap-missing',
        ],
      ];
      for (const [name, mutation, expected] of cases) {
        expect(mutation, name + ' mutation did not change workflow').not.toBe(original);
        const result = check(mutation);
        expect(result.status, name + ': ' + result.output).toBe(1);
        expect(result.output, name).toContain(expected);
      }
      expect(check(original).status).toBe(0);
    } finally {
      rmSync(fixture, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  });
});
