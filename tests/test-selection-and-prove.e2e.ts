import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { test } from 'e2e';

const sourceRoot = resolve(import.meta.dirname, '..');
const selectionScript = join(sourceRoot, 'scripts/test-selection.ts');
const proveScript = join(sourceRoot, 'scripts/prove-fix.ts');

function runCli(script: string, cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    env: {
      ...process.env,
      PATH: (process.env.PATH ?? '') + delimiter + dirname(process.execPath),
      ...env,
    },
  });
}

function makeFixtureRepo(): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'prove-selection-fixture-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'tests'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, '.gitignore'), 'node_modules\n.e2e\n', 'utf8');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture-prove', type: 'module' }) + '\n', 'utf8');
  const fakeRunner = [
    "import { readFileSync } from 'node:fs';",
    'const grepIdx = process.argv.indexOf("--grep");',
    'const pattern = grepIdx >= 0 ? process.argv[grepIdx + 1] : "";',
    "const src = readFileSync('src/calc.mjs', 'utf8');",
    'const fixed = src.includes("a + b");',
    'if (pattern === "weak") process.exit(0);',
    'process.exit(fixed ? 0 : 1);',
    '',
  ].join('\n');
  writeFileSync(join(root, 'scripts/fake-e2e.mjs'), fakeRunner, 'utf8');
  writeFileSync(
    join(root, 'scripts/e2e-run.ts'),
    "import { spawnSync } from 'node:child_process';\nconst r = spawnSync(process.execPath, ['scripts/fake-e2e.mjs', ...process.argv.slice(2)], { stdio: 'inherit' });\nprocess.exit(r.status ?? 1);\n",
    'utf8',
  );
  writeFileSync(
    join(root, 'scripts/dev-runtime.ts'),
    "import { spawnSync } from 'node:child_process';\nconst args = process.argv.slice(2);\nif (args[0] === 'node') args.shift();\nconst r = spawnSync(process.execPath, args, { stdio: 'inherit' });\nprocess.exit(r.status ?? 1);\n",
    'utf8',
  );
  writeFileSync(join(root, 'tests/calc.e2e.ts'), "test('calc', () => {});\n", 'utf8');
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 15_000 });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  };
  git('init', '-q');
  writeFileSync(join(root, 'src/calc.mjs'), 'export const add = (a, b) => a - b;\n', 'utf8');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'broken-base');
  git('branch', 'fixture-base');
  writeFileSync(join(root, 'src/calc.mjs'), 'export const add = (a, b) => a + b;\n', 'utf8');
  git('add', 'src/calc.mjs');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'candidate');
  return {
    root,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test.describe('按改动目录选测试 CLI', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('纯文档改动只跑文档检查与冒烟，源码改动映射相关测试，配置改动回退全量', () => {
    const selectionOut = mkdtempSync(join(tmpdir(), 'selection-out-'));
    try {
      const docs = runCli(selectionScript, sourceRoot, ['README.md'], { DSH_TEST_SELECTION_DIR: selectionOut });
      assert.equal(docs.status, 0, docs.stderr + docs.stdout);
      assert.equal(docs.stdout.trim().split('\n').length, 1);
      const docsPlan = JSON.parse(readFileSync(join(selectionOut, 'plan.json'), 'utf8')) as { kind: string };
      assert.equal(docsPlan.kind, 'docs');

      const config = runCli(selectionScript, sourceRoot, ['package.json', '.github/workflows/check.yml'], {
        DSH_TEST_SELECTION_DIR: selectionOut,
      });
      assert.equal(config.status, 0, config.stderr);
      const configPlan = JSON.parse(readFileSync(join(selectionOut, 'plan.json'), 'utf8')) as { kind: string; fullGate: boolean };
      assert.equal(configPlan.kind, 'full');
      assert.equal(configPlan.fullGate, true);

      const provider = runCli(selectionScript, sourceRoot, ['src/providers/x.ts'], { DSH_TEST_SELECTION_DIR: selectionOut });
      assert.equal(provider.status, 0, provider.stderr);
      const providerPlan = JSON.parse(readFileSync(join(selectionOut, 'plan.json'), 'utf8')) as { kind: string; testFiles: string[] };
      assert.equal(providerPlan.kind, 'module');
      assert.ok(
        providerPlan.testFiles.some((file) => file.startsWith('tests/x-')),
        JSON.stringify(providerPlan.testFiles),
      );
      assert.ok(providerPlan.testFiles.length > 0);
      for (const unexpected of [['pnpm-workspace.yaml'], ['.node-version'], ['package-lock.json'], ['notes.txt']]) {
        const fallback = runCli(selectionScript, sourceRoot, unexpected, { DSH_TEST_SELECTION_DIR: selectionOut });
        assert.equal(fallback.status, 0, fallback.stderr);
        const plan = JSON.parse(readFileSync(join(selectionOut, 'plan.json'), 'utf8')) as { kind: string; fullGate: boolean };
        assert.equal(plan.fullGate, true, 'expected full fallback for ' + unexpected.join(','));
      }
      const desktopOnly = runCli(selectionScript, sourceRoot, ['tests/settings.e2e.ts'], { DSH_TEST_SELECTION_DIR: selectionOut });
      assert.equal(desktopOnly.status, 0, desktopOnly.stderr);
      const desktopPlan = JSON.parse(readFileSync(join(selectionOut, 'plan.json'), 'utf8')) as { commands: string[][] };
      const desktopCmd = desktopPlan.commands.find((cmd) => cmd.includes('--target') && cmd[cmd.indexOf('--target') + 1] === 'desktop');
      assert.ok(desktopCmd !== undefined, JSON.stringify(desktopPlan.commands));
      assert.ok(desktopCmd.includes('tests/settings.e2e.ts'), JSON.stringify(desktopCmd));
    } finally {
      rmSync(selectionOut, { recursive: true, force: true });
    }
  });

  test('--run 实际执行所选测试命令，输出落盘到运行目录并只打印一行结果摘要', () => {
    const fixture = makeFixtureRepo();
    try {
      copyFileSync(selectionScript, join(fixture.root, 'scripts/test-selection.ts'));
      const e2ePkg = join(fixture.root, 'node_modules/e2e');
      mkdirSync(e2ePkg, { recursive: true });
      writeFileSync(join(e2ePkg, 'package.json'), JSON.stringify({ bin: { e2e: 'bin.js' } }));
      writeFileSync(
        join(e2ePkg, 'bin.js'),
        `import { writeFileSync } from 'node:fs'; console.log(JSON.stringify({ pairs: process.argv.slice(2).filter(a => a.startsWith('tests/')).map(f => ({ kind: 'test', disposition: 'run', file: f, target: f.includes('settings') ? 'desktop' : 'logic', titlePath: [f] })) }));`,
      );
      const runOut = join(fixture.root, '.e2e/custom-selection');
      const executed = runCli(join(fixture.root, 'scripts/test-selection.ts'), fixture.root, ['--run', 'tests/calc.e2e.ts'], {
        DSH_TEST_SELECTION_DIR: runOut,
      });
      assert.equal(executed.status, 0, executed.stdout + executed.stderr);
      assert.match(executed.stdout, /按目录测试通过/u, executed.stdout);
      assert.equal(executed.stdout.trim().split('\n').length, 1);
      assert.ok(existsSync(join(runOut, 'runs/step-0.log')));
    } finally {
      fixture.cleanup();
    }
  });
});

test.describe('prove-fix 反向验证 CLI', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('去掉修复测试失败且恢复后通过时判定 proven，并逐字节恢复源文件', () => {
    const fixture = makeFixtureRepo();
    try {
      const target = join(fixture.root, 'src/calc.mjs');
      writeFileSync(target, 'export const add = (a, b) => a + b;\nexport const workingTreeEdit = true;\n', 'utf8');
      const before = readFileSync(target);
      const result = runCli(proveScript, fixture.root, [
        '--test',
        'tests/calc.e2e.ts',
        '--revert',
        'src/calc.mjs',
        '--base',
        'fixture-base',
      ]);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /反向验证 proven/u, result.stdout);
      assert.equal(result.stdout.trim().split('\n').length, 1);
      assert.deepEqual(readFileSync(target), before);
      const proof = JSON.parse(readFileSync(join(fixture.root, '.e2e/prove-fix/proof.json'), 'utf8')) as {
        status: string;
        withoutFixExit: number;
        withFixExit: number;
        restoredByteIdentical: boolean;
      };
      assert.equal(proof.status, 'proven');
      assert.notEqual(proof.withoutFixExit, 0);
      assert.equal(proof.withFixExit, 0);
      assert.equal(proof.restoredByteIdentical, true);
    } finally {
      fixture.cleanup();
    }
  });

  test('拿掉修复测试仍通过时判定 not_proven，拒绝还原测试文件', () => {
    const fixture = makeFixtureRepo();
    try {
      const zeroCheck = runCli(proveScript, fixture.root, [
        '--test',
        'tests/calc.e2e.ts',
        '--revert',
        'src/calc.mjs',
        '--base',
        'fixture-base',
        '--grep',
        'weak',
      ]);
      assert.equal(zeroCheck.status, 1, zeroCheck.stdout);
      assert.match(zeroCheck.stdout, /not_proven/u, zeroCheck.stdout);

      const refuseTest = runCli(proveScript, fixture.root, [
        '--test',
        'tests/calc.e2e.ts',
        '--revert',
        'tests/calc.e2e.ts',
        '--base',
        'fixture-base',
      ]);
      assert.equal(refuseTest.status, 1);
      assert.match(refuseTest.stdout, /拒绝执行/u);
      assert.ok(existsSync(join(fixture.root, 'src/calc.mjs')));
    } finally {
      fixture.cleanup();
    }
  });
});
