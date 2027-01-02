import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const CHECKER = join(ROOT, 'scripts/check-agent-tools.ts');
const SECRET = ['test', 'credential', '987654'].join('-');
const MEMORY_KEY = 'mcp_servers.codebase-memory';
const FAKE_ENV_KEYS = new Set(['fake_mode', 'fake_marker', 'fake_secret']);

const FAKE_CODEGRAPH = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const command = process.argv[2];
const mode = process.env.FAKE_MODE ?? 'success';
if (process.env.FAKE_MARKER) writeFileSync(process.env.FAKE_MARKER, command ?? 'called');
if (mode === 'secret-failure') {
  process.stdout.write(process.env.FAKE_SECRET ?? '');
  process.stderr.write(process.env.FAKE_SECRET ?? '');
  process.exitCode = 7;
} else if (command === 'sync') {
  process.exitCode = 0;
} else if (command === 'status') {
  const cwd = process.cwd();
  console.log(JSON.stringify({ initialized: true, projectPath: cwd, indexPath: join(cwd, '.codegraph'), rebuildInProgress: false, worktreeMismatch: null,
    pendingChanges: { added: mode === 'stale' ? 1 : 0, modified: 0, removed: 0 },
    index: { state: 'complete', pendingRefs: 0, filesNeedingReindex: 0, filesWithParseErrors: 0, filesOverSizeLimit: 0, reindexRecommended: false },
    unparsedLanguages: [] }));
} else if (command === 'query') {
  const cwd = process.cwd();
  const result = mode === 'empty' ? [] : [{ node: { name: 'restDurationMs', filePath: join(cwd, 'src', 'keyRotation.ts') } }];
  console.log(JSON.stringify(result));
} else {
  process.exitCode = 9;
}
`;

const FAKE_CODEX = `
const [area, action, name] = process.argv.slice(2);
const mode = process.env.FAKE_MODE ?? 'success';
if (mode === 'invalid-transport') {
  process.stderr.write(\`invalid transport in ${MEMORY_KEY}: \${process.env.FAKE_SECRET ?? ''}\`);
  process.exitCode = 7;
} else if (area === 'mcp' && action === 'list') {
  const entries = [
    { name: 'codegraph', enabled: true },
    { name: 'serena', enabled: true },
  ];
  if (mode === 'memory-enabled') entries.push({ name: 'codebase-memory', enabled: true });
  if (mode === 'serena-duplicate') entries.push({ name: 'serena', enabled: true });
  console.log(JSON.stringify(entries));
} else if (area === 'mcp' && action === 'get' && name === 'codegraph') {
  console.log(JSON.stringify({ enabled: true, enabled_tools: null, disabled_tools: [] }));
} else if (area === 'mcp' && action === 'get' && name === 'serena') {
  const readOnlyTools = ['find_symbol', 'find_referencing_symbols', 'get_symbols_overview', 'initial_instructions', 'find_declaration', 'find_implementations', 'get_diagnostics_for_file'];
  const enabledTools = mode === 'serena-missing-instructions'
    ? readOnlyTools.filter((tool) => tool !== 'initial_instructions')
    : mode === 'serena-precise-edit'
      ? [...readOnlyTools, 'rename_symbol', 'replace_symbol_body']
      : mode === 'serena-shell'
        ? [...readOnlyTools, 'execute_shell_command']
        : mode === 'serena-memory'
          ? [...readOnlyTools, 'read_memory', 'write_memory']
          : mode === 'serena-replace-content'
            ? [...readOnlyTools, 'replace_content']
            : readOnlyTools;
  console.log(JSON.stringify({
    enabled: true,
    enabled_tools: enabledTools,
    disabled_tools: [],
  }));
} else if (area === 'mcp' && action === 'get' && name === 'codebase-memory') {
  console.log(JSON.stringify({ enabled: true, enabled_tools: null, disabled_tools: [] }));
} else {
  process.exit(8);
}
`;

function isolatedEnvironment(pathValue: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const normalized = key.toLowerCase();
    if (normalized !== 'path' && !FAKE_ENV_KEYS.has(normalized)) environment[key] = value;
  }
  environment.PATH = pathValue;
  return { ...environment, ...extra };
}

function installTool(binDirectory: string, name: string, source: string): void {
  if (process.platform === 'win32') {
    writeFileSync(join(binDirectory, `${name}.js`), source);
    writeFileSync(join(binDirectory, `${name}.cmd`), `@echo off\r\n"%dp0%\\${name}.js" %*\r\n`);
    return;
  }
  const executable = join(binDirectory, name);
  writeFileSync(executable, `#!${process.execPath}\n${source}`);
  chmodSync(executable, 0o755);
}

function createWorkspace(withLocalIndex: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-agent-tools-'));
  const cwd = join(root, 'project');
  const bin = join(root, 'bin');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(bin, { recursive: true });
  if (withLocalIndex) {
    mkdirSync(join(cwd, '.codegraph'));
    writeFileSync(join(cwd, '.codegraph', 'codegraph.db'), '');
  }
  installTool(bin, 'codegraph', FAKE_CODEGRAPH);
  installTool(bin, 'codex', FAKE_CODEX);
  return { root, cwd, bin };
}

function runChecker(cwd: string, pathValue: string, extra: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [CHECKER], {
    cwd,
    env: isolatedEnvironment(pathValue, extra),
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function withWorkspace(run: (workspace: ReturnType<typeof createWorkspace>) => void, withLocalIndex = true): void {
  const workspace = createWorkspace(withLocalIndex);
  try {
    run(workspace);
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
}

test.describe('本地 agent 工具 CLI 验收', { platforms: ['node'], tags: ['smoke', 'integration', 'agent-tools'] }, () => {
  test('缺少 codegraph 时退出非零并给出 PATH 诊断', () => {
    withWorkspace(({ root, cwd }) => {
      const emptyBin = join(root, 'empty-bin');
      mkdirSync(emptyBin);
      const result = runChecker(cwd, emptyBin);
      expect(result.status, result.stderr).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain('PATH 中找不到可执行文件 codegraph');
    });
  });

  test('拒绝向上复用索引且不执行工具', () => {
    withWorkspace(({ root, cwd, bin }) => {
      mkdirSync(join(root, '.codegraph'));
      writeFileSync(join(root, '.codegraph', 'codegraph.db'), '');
      const marker = join(root, 'invoked.txt');
      const result = runChecker(cwd, bin, { FAKE_MARKER: marker });
      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.status, result.stderr).not.toBe(0);
      expect(output).toContain('当前目录未初始化 CodeGraph 索引');
      expect(output).toContain('不会向上查找');
      expect(existsSync(marker)).toBe(false);
    }, false);
  });

  test('子进程错误输出不泄露密钥', () => {
    withWorkspace(({ cwd, bin }) => {
      const result = runChecker(cwd, bin, { FAKE_MODE: 'secret-failure', FAKE_SECRET: SECRET });
      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.status, result.stderr).not.toBe(0);
      expect(output).toContain('CodeGraph sync 失败（exit 7）');
      expect(output).not.toContain(SECRET);
    });
  });

  test('通过本仓 fresh 索引与 MCP 白名单检查', () => {
    withWorkspace(({ cwd, bin }) => {
      const result = runChecker(cwd, bin);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('本仓路径、fresh complete');
      expect(result.stdout).toContain('严格只读工具白名单');
      expect(result.stdout).toContain('codebase-memory：通过（未配置）');
      expect(result.stdout).toContain('结果：CLI 与 MCP 配置检查全部通过');
    });
  });

  test('通过包含精确符号编辑的 Serena 九项白名单', () => {
    withWorkspace(({ cwd, bin }) => {
      const result = runChecker(cwd, bin, { FAKE_MODE: 'serena-precise-edit' });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('精确符号编辑工具白名单（rename_symbol、replace_symbol_body）');
      expect(result.stdout).not.toContain('严格只读工具白名单');
      expect(result.stdout).toContain('仅校验配置');
      expect(result.stdout).toContain('未建立 MCP 实时连接');
    });
  });

  const invalidTransport = { FAKE_MODE: 'invalid-transport', FAKE_SECRET: SECRET };
  const failures = [
    ['拒绝存在 pendingChanges 的过期索引', { FAKE_MODE: 'stale' }, ['CodeGraph status.pendingChanges.added 必须为 0']],
    ['拒绝空查询命中', { FAKE_MODE: 'empty' }, ['CodeGraph query 未命中 src/keyRotation.ts 的 restDurationMs']],
    ['invalid transport 配置错误非零且不泄露密钥', invalidTransport, ['配置无效（invalid transport）', MEMORY_KEY], [SECRET]],
    ['拒绝启用的重复索引 codebase-memory', { FAKE_MODE: 'memory-enabled' }, ['MCP codebase-memory 必须保持禁用或未配置']],
    ['拒绝缺少 initial_instructions 的 Serena 名单', { FAKE_MODE: 'serena-missing-instructions' }, ['initial_instructions', '缺少']],
    ['拒绝同名重复 Serena 记录', { FAKE_MODE: 'serena-duplicate' }, ['MCP serena', '重复']],
    ['拒绝 Serena Shell 工具', { FAKE_MODE: 'serena-shell' }, ['execute_shell_command', '多余']],
    ['拒绝 Serena Memory 工具', { FAKE_MODE: 'serena-memory' }, ['read_memory', 'write_memory', '多余']],
    ['拒绝 Serena replace_content 工具', { FAKE_MODE: 'serena-replace-content' }, ['replace_content', '多余']],
  ] as const;

  for (const [title, env, includes, excludes = []] of failures) {
    test(title, () => {
      withWorkspace(({ cwd, bin }) => {
        const result = runChecker(cwd, bin, env);
        const output = `${result.stdout}\n${result.stderr}`;
        expect(result.status, result.stderr).not.toBe(0);
        for (const text of includes) expect(output).toContain(text);
        for (const text of excludes) expect(output).not.toContain(text);
      });
    });
  }
});
