import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

interface Event {
  id: string;
  event: string;
  pid: number;
  at: number;
}

interface Report {
  changed: boolean;
  dirty: boolean;
  logDir?: string;
  inputDigest: { started: string; finished: string };
  checks: Array<{ id: string; outcome: string; script: string }>;
}

const root = resolve(import.meta.dirname, '..');
const verifier = resolve(root, 'scripts/verification.ts');
const required = readFileSync(resolve(root, '.node-version'), 'utf8').trim();
const node = process.execPath;
const nodeDirectory = dirname(node);
const originalPath = process.env.PATH ?? '';
const repoManifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { packageManager: string };

function pnpmScript(): string {
  const configured = process.env.npm_execpath?.trim();
  if (configured && existsSync(configured) && (/\.[cm]?js$/iu.test(configured) || /\.exe$/iu.test(configured))) return resolve(configured);
  const candidates = [
    join(nodeDirectory, 'node_modules', 'corepack', 'dist', 'pnpm.js'),
    resolve(nodeDirectory, '..', 'lib', 'node_modules', 'corepack', 'dist', 'pnpm.js'),
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  for (const directory of originalPath.split(delimiter)) {
    for (const name of process.platform === 'win32' ? ['pnpm.cmd', 'pnpm.exe', 'pnpm'] : ['pnpm']) {
      if (!existsSync(join(directory, name))) continue;
      for (const entry of ['node_modules/corepack/dist/pnpm.js', 'node_modules/pnpm/bin/pnpm.mjs', 'node_modules/pnpm/bin/pnpm.cjs'])
        if (existsSync(join(directory, entry))) return join(directory, entry);
    }
  }
  throw new Error('Unable to locate pnpm JavaScript entry for verification fixture');
}

const pnpm = pnpmScript();

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-local-verification-'));
  const stateDirectory = mkdtempSync(join(tmpdir(), 'dsh-local-events-'));
  const state = join(stateDirectory, 'events.jsonl');
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'fixture'), { recursive: true });
  writeFileSync(join(dir, '.node-version'), required + '\n');
  writeFileSync(join(dir, '.gitignore'), 'node_modules\n.e2e\ndist\npnpm-lock.yaml\n');
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'local-fixture', type: 'module', packageManager: repoManifest.packageManager }),
  );
  const jobs: Record<string, { duration: number; exit: number }> = {};
  const writeJob = (script: string, duration: number, exit: number) => {
    const body =
      "import { appendFileSync } from 'node:fs';\n" +
      'const job = ' +
      JSON.stringify(script) +
      ';\n' +
      'const state = ' +
      JSON.stringify(state) +
      ';\n' +
      'const duration = ' +
      String(duration) +
      ';\n' +
      'const exitCode = ' +
      String(exit) +
      ';\n' +
      "appendFileSync(state, JSON.stringify({ id: job, event: 'start', pid: process.pid, at: Date.now() }) + '\\n');\n" +
      'await new Promise((resolveDelay) => setTimeout(resolveDelay, duration));\n' +
      "appendFileSync(state, JSON.stringify({ id: job, event: 'end', pid: process.pid, at: Date.now() }) + '\\n');\n" +
      'process.exitCode = exitCode;\n';
    writeFileSync(join(dir, 'scripts', script.replaceAll(':', '-') + '.mjs'), body);
    jobs[script] = { duration, exit };
  };
  for (const [script, duration, exit] of [
    ['check:ael', 250, 0],
    ['check:types', 800, 0],
    ['check:tla', 800, 0],
    ['lint', 250, 0],
    ['format:check', 250, 0],
    ['build', 350, 0],
    ['check:dshq', 250, 0],
    ['check:standards', 150, 7],
    ['check:comments', 0, 0],
  ] as const) {
    writeJob(script, duration, exit);
  }
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  manifest.scripts = Object.fromEntries(
    Object.entries(jobs).map(([script]) => [script, 'node scripts/' + script.replaceAll(':', '-') + '.mjs']),
  );
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  let logSequence = 0;
  const run = (pairs: string[], env: NodeJS.ProcessEnv = {}, timeout = 30_000) => {
    rmSync(state, { force: true });
    const logDir = join(stateDirectory, 'verification-logs', String(++logSequence));
    const result = spawnSync(node, [verifier, 'local', ...pairs], {
      cwd: dir,
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      env: {
        PATH: nodeDirectory + delimiter + originalPath,
        SystemRoot: process.env.SystemRoot,
        USERPROFILE: process.env.USERPROFILE,
        HOME: process.env.HOME,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
        APPDATA: process.env.APPDATA,
        npm_execpath: pnpm,
        DSH_VERIFICATION_LOG_DIR: logDir,
        ...env,
      },
    });
    const events: Event[] = existsSync(state)
      ? readFileSync(state, 'utf8')
          .trim()
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line) as Event)
      : [];
    const reportFile = join(logDir, 'report.txt');
    const rawReport = existsSync(reportFile)
      ? readFileSync(reportFile, 'utf8')
      : (result.stdout.split('\n').find((value) => value.startsWith('verification-local-v1 ')) ?? '');
    const line = rawReport.startsWith('verification-local-v1 ') ? rawReport.trim() : '';
    return {
      ...result,
      events,
      state,
      logDir,
      report: line ? (JSON.parse(line.slice('verification-local-v1 '.length)) as Report) : undefined,
    };
  };
  const cleanup = () => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stateDirectory, { recursive: true, force: true });
  };
  return { dir, run, git, cleanup, state, stateDirectory };
}

test.describe('本地验证输出体积约束', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('默认屏幕只输出单行摘要，原始输出与报告写入专属日志目录，verbose 模式仍保留完整 JSON', () => {
    const { run, cleanup } = fixture();
    try {
      const failure = run(['standards=check:standards', 'types=check:types']);
      expect(failure.status).toBe(7);
      const lines = failure.stdout.trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('本地验证失败');
      expect(lines[0]).toContain('修法');
      expect(lines[0].length).toBeLessThan(600);
      const dirValue = failure.report?.logDir ?? '';
      expect(dirValue).not.toBe('');
      const logFiles = dirValue ? readFileSync(join(dirValue, 'report.txt'), 'utf8') : '';
      expect(logFiles).toContain('verification-local-v1 ');
      expect(existsSync(join(dirValue, '01-check-standards.log')) || existsSync(join(dirValue, '00-check-standards.log'))).toBe(true);

      const verbose = run(['types=check:types'], { DSH_VERIFICATION_VERBOSE: '1' });
      expect(verbose.status).toBe(0);
      expect(verbose.stdout).toContain('verification-local-v1 ');
      expect(verbose.report?.checks.map((item) => item.outcome)).toEqual(['success']);
    } finally {
      cleanup();
    }
  });
});

function maxConcurrency(events: Event[]): number {
  const sorted = [...events].sort((left, right) => {
    if (left.at !== right.at) return left.at - right.at;
    const leftOrder = left.event === 'end' ? 0 : 1;
    const rightOrder = right.event === 'end' ? 0 : 1;
    return leftOrder - rightOrder;
  });
  let active = 0;
  let peak = 0;
  for (const event of sorted) {
    active += event.event === 'start' ? 1 : -1;
    peak = Math.max(peak, active);
  }
  return peak;
}

function alive(pid: number): boolean {
  const probe = spawnSync(
    node,
    ['-e', 'try { process.kill(Number(process.argv[1]), 0); process.exit(0); } catch { process.exit(1); }', String(pid)],
    { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
  );
  return probe.status === 0;
}

async function waitForStart(state: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(state) && readFileSync(state, 'utf8').includes('"event":"start"')) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
  }
  throw new Error('Timed out waiting for fixture job start: ' + state);
}

test.describe('本地验证调度', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('默认并发上限为 2，compile 等待先行检查，package 等待 compile，结果按输入顺序登记', () => {
    const { run, cleanup } = fixture();
    try {
      const result = run([
        'compile=build',
        'package=check:dshq',
        'contracts=check:ael',
        'types=check:types',
        'models=check:tla',
        'lint=lint',
        'prettier=format:check',
      ]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.report?.checks.map((item) => item.id)).toEqual([
        'compile',
        'package',
        'contracts',
        'types',
        'models',
        'lint',
        'prettier',
      ]);
      expect(result.report?.checks.every((item) => item.outcome === 'success')).toBe(true);
      expect(result.report?.changed).toBe(false);
      expect(result.report?.inputDigest.started).toBe(result.report?.inputDigest.finished);
      expect(result.events.filter((event) => event.event === 'start')).toHaveLength(7);
      expect(maxConcurrency(result.events)).toBe(2);
      const startAt = (id: string) => result.events.find((event) => event.id === id && event.event === 'start')?.at;
      const endAt = (id: string) => result.events.find((event) => event.id === id && event.event === 'end')?.at;
      for (const id of ['check:ael', 'check:types', 'check:tla', 'lint', 'format:check']) {
        expect(startAt('build'), id).toBeGreaterThanOrEqual(endAt(id) ?? Number.POSITIVE_INFINITY);
      }
      expect(startAt('check:dshq')).toBeGreaterThanOrEqual(endAt('build') ?? Number.POSITIVE_INFINITY);
    } finally {
      cleanup();
    }
  });

  test('非法并发、重复脚本、错误绑定与配置循环在启动前拒绝且不运行检查', () => {
    const { run, cleanup } = fixture();
    try {
      const commands = ['contracts=check:ael', 'types=check:types', 'models=check:tla'];
      const invalid: Array<[string, NodeJS.ProcessEnv]> = [
        ['concurrency 0', { DSH_VERIFICATION_CONCURRENCY: '0' }],
        ['concurrency 1.5', { DSH_VERIFICATION_CONCURRENCY: '1.5' }],
        ['concurrency 999', { DSH_VERIFICATION_CONCURRENCY: '999' }],
        ['concurrency conflict', { DSH_VERIFICATION_CONCURRENCY: '2', DSH_VERIFICATION_CONFIG: JSON.stringify({ concurrency: 2 }) }],
        ['timeout 0', { DSH_VERIFICATION_CONFIG: JSON.stringify({ timeoutMs: 0 }) }],
        ['unknown field', { DSH_VERIFICATION_CONFIG: JSON.stringify({ concurrency: 2, extra: true }) }],
        ['invalid config', { DSH_VERIFICATION_CONFIG: '[]' }],
        ['self dependency', { DSH_VERIFICATION_CONFIG: JSON.stringify({ dependencies: { types: ['types'] } }) }],
        ['duplicate dependency', { DSH_VERIFICATION_CONFIG: JSON.stringify({ dependencies: { types: ['models', 'models'] } }) }],
        ['cycle', { DSH_VERIFICATION_CONFIG: JSON.stringify({ dependencies: { types: ['models'], models: ['types'] } }) }],
      ];
      for (const [label, env] of invalid) {
        const result = run(commands, env);
        expect(result.status, label).not.toBe(0);
        expect(result.events, label).toHaveLength(0);
        expect(result.report?.checks, label).toHaveLength(commands.length);
        expect(
          result.report?.checks.every((item) => item.outcome === 'cancelled'),
          label,
        ).toBe(true);
      }
      const unselected = run(['types=check:types'], {
        DSH_VERIFICATION_CONFIG: JSON.stringify({ dependencies: { types: ['contracts'] } }),
      });
      expect(unselected.status).not.toBe(0);
      expect(unselected.stderr).toContain('Dependency is not selected: contracts');
      expect(unselected.events).toHaveLength(0);
      expect(unselected.report?.checks).toHaveLength(1);
      const unknownOwner = run(['types=check:types'], { DSH_VERIFICATION_CONFIG: JSON.stringify({ dependencies: { vet: ['types'] } }) });
      expect(unknownOwner.status).not.toBe(0);
      expect(unknownOwner.stderr).toContain('Dependency owner is not selected: vet');
      expect(unknownOwner.events).toHaveLength(0);
      for (const [label, pairs, message] of [
        ['duplicate script', ['contracts=check:ael', 'types=check:ael'], 'Duplicate local script'],
        ['unknown script', ['contracts=format'], 'Unknown local script: format'],
        ['unknown id', ['nope=check:ael'], 'Invalid verification outcome'],
        ['misbound compile', ['compile=check:types'], 'compile must bind exactly to build'],
        ['misbound package', ['package=check:types'], 'package must bind exactly to check:dshq'],
        ['unbound build', ['build=build'], 'compile must bind exactly to build'],
        ['unbound dshq', ['vet=check:dshq'], 'package must bind exactly to check:dshq'],
        ['package without compile', ['package=check:dshq'], 'package requires compile'],
        ['missing pnpm', ['types=check:types'], 'Run through pnpm'],
      ] as const) {
        const env = label === 'missing pnpm' ? { npm_execpath: '' } : {};
        const result = run([...pairs], env);
        expect(result.status, label).not.toBe(0);
        expect(result.stderr, label).toContain(message);
        expect(result.events, label).toHaveLength(0);
      }
    } finally {
      cleanup();
    }
  });

  test('首个失败取消同批运行检查、跳过依赖下游并释放子进程', () => {
    const { run, cleanup } = fixture();
    try {
      const result = run(['compile=build', 'package=check:dshq', 'standards=check:standards', 'types=check:types', 'models=check:tla'], {
        DSH_VERIFICATION_CONFIG: JSON.stringify({ concurrency: 3 }),
      });
      expect(result.status).toBe(7);
      const byId = Object.fromEntries(result.report?.checks.map((item) => [item.id, item.outcome]) ?? []);
      expect(byId).toEqual({ compile: 'cancelled', package: 'cancelled', standards: 'failure', types: 'cancelled', models: 'cancelled' });
      expect(result.report?.checks).toHaveLength(5);
      const starts = result.events.filter((event) => event.event === 'start');
      expect(starts).toHaveLength(3);
      for (const event of starts) expect(alive(event.pid), 'pid ' + event.pid).toBe(false);
    } finally {
      cleanup();
    }
  });

  test('超时、SIGTERM 与工作树输入漂移产生可复核失败证据', async () => {
    const { dir, run, git, cleanup, state, stateDirectory } = fixture();
    try {
      const timeout = run(['types=check:types'], { DSH_VERIFICATION_CONFIG: JSON.stringify({ concurrency: 1, timeoutMs: 100 }) });
      expect(timeout.status).toBe(1);
      expect(timeout.report?.checks.map((item) => item.outcome)).toEqual(['failure']);
      expect(timeout.stdout).toContain('Timed out after 100ms');
      for (const event of timeout.events.filter((item) => item.event === 'start')) expect(alive(event.pid)).toBe(false);
      if (process.platform !== 'win32') {
        rmSync(state, { force: true });
        const child = spawn(node, [verifier, 'local', 'types=check:types', 'models=check:tla'], {
          cwd: dir,
          windowsHide: true,
          detached: true,
          env: {
            PATH: nodeDirectory + delimiter + originalPath,
            SystemRoot: process.env.SystemRoot,
            USERPROFILE: process.env.USERPROFILE,
            HOME: process.env.HOME,
            LOCALAPPDATA: process.env.LOCALAPPDATA,
            APPDATA: process.env.APPDATA,
            npm_execpath: pnpm,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
          stdout += chunk;
        });
        child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
          stderr += chunk;
        });
        await waitForStart(state);
        child.kill('SIGTERM');
        const [code] = await once(child, 'close');
        expect(code).toBe(143);
        const reportDirs = readdirSync(stateDirectory);
        const candidate = reportDirs
          .map((entry) => join(stateDirectory, entry, 'report.txt'))
          .filter((entry) => existsSync(entry))
          .at(-1);
        const raw = candidate !== undefined ? readFileSync(candidate, 'utf8') : '';
        const line = raw.startsWith('verification-local-v1 ') ? raw.trim() : '';
        expect(line, `stdout=${stdout} reportDir=${reportDirs.join(',')}`).not.toBe('');
        const report = JSON.parse(line.slice('verification-local-v1 '.length)) as Report;
        expect(report.checks.map((item) => item.outcome)).toEqual(['cancelled', 'cancelled']);
        expect(report.changed).toBe(false);
        expect(stderr).not.toContain('Workspace inputs changed');
        const events = existsSync(state)
          ? readFileSync(state, 'utf8')
              .trim()
              .split('\n')
              .filter((entry) => entry !== '')
              .map((entry) => JSON.parse(entry) as Event)
          : [];
        for (const event of events.filter((item) => item.event === 'start')) expect(alive(event.pid)).toBe(false);
      }
      const packageJson = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
      packageJson.scripts['check:ael'] = 'node scripts/mutate.mjs';
      writeFileSync(join(dir, 'package.json'), JSON.stringify(packageJson));
      writeFileSync(
        join(dir, 'scripts', 'mutate.mjs'),
        "import { writeFileSync } from 'node:fs';\nwriteFileSync('fixture/during-check.txt', 'changed');\n",
      );
      const drift = run(['contracts=check:ael']);
      expect(drift.status).not.toBe(0);
      expect(drift.report?.changed).toBe(true);
      expect(drift.report?.inputDigest.started).not.toBe(drift.report?.inputDigest.finished);
      expect(drift.stdout).toContain('Workspace inputs changed');
      expect(git('status', '--porcelain', '--untracked-files=all')).toContain('fixture/during-check.txt');
    } finally {
      cleanup();
    }
  });
});
