import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const BOOTSTRAP = join(ROOT, 'scripts/bootstrap-dependency-pnpm.ts');
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { packageManager: string };
const WINDOWS_X64 = process.platform === 'win32' && process.arch === 'x64';

function invoke(cwd: string, env: NodeJS.ProcessEnv, args: readonly string[]) {
  return spawnSync(process.execPath, [BOOTSTRAP, ...args], { cwd, env, encoding: 'utf8', timeout: 30_000, windowsHide: true });
}

test.describe('依赖通道 pnpm 引导', { platforms: ['node'], tags: ['governance'] }, () => {
  test('拒绝缺失或越界 runner 目录、错误包管理器版本、缺失参数与复用目标', () => {
    test.skip(!WINDOWS_X64, '引导只在 Windows x64 runner 支持真实下载');
    const fixture = mkdtempSync(join(tmpdir(), 'dsh-pnpm-bootstrap-reject-'));
    const runnerTemp = join(fixture, 'runner-temp');
    const project = join(fixture, 'project');
    const outside = join(fixture, 'outside');
    try {
      for (const directory of [runnerTemp, project, outside]) mkdirSync(directory);
      writeFileSync(join(project, 'package.json'), JSON.stringify({ packageManager: MANIFEST.packageManager }));
      const sentinel = join(outside, 'pnpm.exe');
      writeFileSync(sentinel, 'keep-outside');
      const missingTemp = { ...process.env };
      delete missingTemp.RUNNER_TEMP;
      const missing = invoke(project, missingTemp, ['--destination', join(runnerTemp, 'pnpm')]);
      expect(missing.status).toBe(1);
      expect(missing.stdout).toBe('');
      expect(readdirSync(runnerTemp)).toEqual([]);
      const escaped = invoke(project, { ...process.env, RUNNER_TEMP: runnerTemp }, ['--destination', join(outside, 'pnpm')]);
      expect(escaped.status).toBe(1);
      expect(escaped.stdout).toBe('');
      expect(readFileSync(sentinel, 'utf8')).toBe('keep-outside');
      expect(readdirSync(runnerTemp)).toEqual([]);
      const missingProject = invoke(outside, { ...process.env, RUNNER_TEMP: runnerTemp }, ['--destination', join(runnerTemp, 'pnpm')]);
      expect(missingProject.status).toBe(1);
      expect(missingProject.stdout).toBe('');
      expect(readdirSync(runnerTemp)).toEqual([]);
      writeFileSync(join(project, 'package.json'), JSON.stringify({ packageManager: 'pnpm@12.31.1' }));
      const wrong = invoke(project, { ...process.env, RUNNER_TEMP: runnerTemp }, ['--destination', join(runnerTemp, 'pnpm')]);
      expect(wrong.status).toBe(1);
      expect(wrong.stdout).toBe('');
      expect(wrong.stderr).toContain('packageManager');
      expect(readdirSync(runnerTemp)).toEqual([]);
      writeFileSync(join(project, 'package.json'), JSON.stringify({ packageManager: MANIFEST.packageManager }));
      for (const args of [[], ['--destination'], ['--destination', join(runnerTemp, 'a'), 'extra']]) {
        const malformed = invoke(project, { ...process.env, RUNNER_TEMP: runnerTemp }, args);
        expect(malformed.status).toBe(1);
        expect(malformed.stdout).toBe('');
      }
      const existing = join(runnerTemp, 'existing');
      mkdirSync(existing);
      writeFileSync(join(existing, 'pnpm.exe'), 'keep-existing');
      const reused = invoke(project, { ...process.env, RUNNER_TEMP: runnerTemp }, ['--destination', existing]);
      expect(reused.status).toBe(1);
      expect(reused.stdout).toBe('');
      expect(readFileSync(join(existing, 'pnpm.exe'), 'utf8')).toBe('keep-existing');
      expect(readdirSync(runnerTemp)).toEqual(['existing']);
      expect(existsSync(join(runnerTemp, 'dependency-channels-pnpm'))).toBe(false);
    } finally {
      rmSync(fixture, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    }
  });

  test('非 Windows x64 在任何下载或目录写入前明确拒绝', () => {
    test.skip(WINDOWS_X64, '本机就是受支持的 Windows x64，拒绝平台分支由源码与工作流约束核对');
    const fixture = mkdtempSync(join(tmpdir(), 'dsh-pnpm-bootstrap-platform-'));
    try {
      const result = invoke(ROOT, { ...process.env, RUNNER_TEMP: fixture }, ['--destination', join(fixture, 'pnpm')]);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Windows x64');
      expect(readdirSync(fixture)).toEqual([]);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  test('引导脚本只接受 Windows x64、核对项目 packageManager、固定官方归档完整性并隔离 npm 缓存', () => {
    const source = readFileSync(BOOTSTRAP, 'utf8');
    const workflow = readFileSync(join(ROOT, '.github/workflows/dependency-channels.yml'), 'utf8');
    expect(source).toContain("process.platform !== 'win32' || process.arch !== 'x64'");
    expect(source).toContain('https://registry.npmjs.org/@pnpm/exe.win32-x64/-/exe.win32-x64-${PNPM_VERSION}.tgz');
    expect(source).toContain('sha512-Nhj88NukbtfxL4tkH7S050ALVyNWASRIUnWaWccd4QRcDEansWbirYajrm/FeZt+VLz4gmi9lUGNi78wl0vT6Q==');
    expect(source).toContain('sha512-QsatpSGm2vzV9oJ6nhYI0u0pEwvVgm1662pglMtujj6R7ThDc7DBbP37mV99b0uoRxCSiNMq5E0zipHFerm74Q==');
    expect(source).toContain('manifest.packageManager !== expected');
    expect(source).toContain("npm_config_manage_package_manager_versions: 'false'");
    expect(source).not.toContain('npm install');
    expect(isAbsolute(BOOTSTRAP)).toBe(true);
    expect(relative(ROOT, BOOTSTRAP)).not.toMatch(/^\.\./u);
    expect(workflow).toContain('node scripts/bootstrap-dependency-pnpm.ts --destination');
  });
});
