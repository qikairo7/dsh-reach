import { strict as assert } from 'node:assert';
import { accessSync, constants, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { terminateProcess } from './dev-runtime.ts';
import { spawnManagedProcess } from './windows-job-process.ts';
type JsonObject = Record<string, unknown>;
type Invocation = { readonly command: string; readonly prefix: readonly string[] };
type ProcessResult = { code: number; stdout: string; stderr: string; timedOut: boolean; overflow: boolean };
const CODEGRAPH_TIMEOUT_MS = 60_000;
const CODEX_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const SERENA_REQUIRED = ['find_symbol', 'find_referencing_symbols', 'get_symbols_overview', 'initial_instructions'] as const;
const SERENA_READ_ONLY_TOOLS = [...SERENA_REQUIRED, 'find_declaration', 'find_implementations', 'get_diagnostics_for_file'] as const;
const SERENA_EDIT_TOOLS = ['rename_symbol', 'replace_symbol_body'] as const;
export const SERENA_TOOLS = [...SERENA_READ_ONLY_TOOLS, ...SERENA_EDIT_TOOLS] as const;
const EXPLORE_TOOLS = ['explore', 'codegraph_explore'] as const;
const INDEX_ZERO_FIELDS = ['pendingRefs', 'filesNeedingReindex', 'filesWithParseErrors', 'filesOverSizeLimit'] as const;
const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const requireObject = (value: unknown, label: string): JsonObject => (assert(isObject(value), `${label} 格式无效`), value);
const requireString = (value: unknown, key: string, label: string): string => {
  assert(typeof value === 'string' && value.length > 0, `${label} 缺少有效字段 ${key}`);
  return value;
};
const requireEqual = (value: JsonObject, key: string, label: string, expected: boolean | number): void =>
  assert(value[key] === expected, `${label}.${key} 必须为 ${String(expected)}`);
const pathDirectories = (environment: NodeJS.ProcessEnv): string[] => {
  const entry = Object.entries(environment).find(([key]) => key.toLowerCase() === 'path');
  return (entry?.[1] ?? '')
    .split(delimiter)
    .map((value) => value.trim().replace(/^"(.*)"$/u, '$1'))
    .filter((value) => value.length > 0);
};
const isRunnableFile = (candidate: string): boolean => {
  try {
    return statSync(candidate).isFile() && (process.platform === 'win32' || (accessSync(candidate, constants.X_OK), true));
  } catch {
    return false;
  }
};
const resolveWindowsShim = (candidate: string): Invocation => {
  const content = readFileSync(candidate, 'utf8');
  const relativeScript = [...content.matchAll(/%dp0%\\([^"\r\n]+\.(?:c|m)?js)/giu)].at(-1)?.[1];
  assert(relativeScript !== undefined, `Windows 包装脚本无法安全解析为 Node JS 入口，拒绝通过 shell 执行：${candidate}`);
  const script = resolve(dirname(candidate), relativeScript.replaceAll('\\', '/'));
  assert(isRunnableFile(script), `Windows 包装脚本引用的 JS 入口不存在：${script}`);
  return { command: process.execPath, prefix: [script] };
};
export const resolveInvocation = (name: string, environment: NodeJS.ProcessEnv): Invocation => {
  const extensions = process.platform === 'win32' ? ['.exe', '.com', '.cmd', '.bat', ''] : [''];
  for (const directory of pathDirectories(environment)) {
    for (const extension of extensions) {
      const candidate = join(directory, name + extension);
      if (!isRunnableFile(candidate)) continue;
      if (process.platform === 'win32' && /\.(?:cmd|bat)$/iu.test(candidate)) return resolveWindowsShim(candidate);
      return { command: candidate, prefix: [] };
    }
  }
  throw new Error(`PATH 中找不到可执行文件 ${name}`);
};
const runProcess = (call: Invocation, args: readonly string[], cwd: string, timeout: number): Promise<ProcessResult> =>
  new Promise<ProcessResult>((settle, reject) => {
    const child = spawnManagedProcess(call.command, [...call.prefix, ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    const state = { stdout: '', stderr: '', bytes: 0, overflow: false, timedOut: false };
    const collect = (target: 'stdout' | 'stderr', chunk: Buffer | string): void => {
      const value = String(chunk);
      state.bytes += Buffer.byteLength(value);
      if (state.bytes > MAX_OUTPUT_BYTES) state.overflow = true;
      else state[target] += value;
    };
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => collect('stdout', chunk));
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => collect('stderr', chunk));
    const timer = setTimeout(() => {
      state.timedOut = true;
      try {
        terminateProcess(child, 'SIGKILL', true);
      } catch (error) {
        reject(error);
      }
    }, timeout);
    child.once('error', (error) => (clearTimeout(timer), reject(error)));
    child.once('close', (code) => (clearTimeout(timer), settle({ code: code ?? 1, ...state })));
  });
const parseJson = (input: string, label: string): unknown => {
  assert(input.trim().length > 0, `${label} 未返回 JSON`);
  try {
    return JSON.parse(input);
  } catch {
    throw new Error(`${label} 返回了无效 JSON`);
  }
};
const runJson = async (call: Invocation, args: readonly string[], cwd: string, timeout: number, label: string): Promise<unknown> => {
  const result = await runProcess(call, args, cwd, timeout);
  assert(!result.timedOut, `${label} 超时（${timeout}ms）`);
  assert(!result.overflow, `${label} 输出超过 ${MAX_OUTPUT_BYTES} 字节上限`);
  if (result.code !== 0) {
    const transport = label.startsWith('[MCP]') && /invalid transport/iu.test(result.stderr);
    const cause = transport
      ? /codebase-memory/iu.test(result.stderr)
        ? '；配置无效（invalid transport），请修复 mcp_servers.codebase-memory 配置'
        : '；配置无效（invalid transport）'
      : '';
    throw new Error(`${label} 失败（exit ${result.code}${cause}；原始输出已抑制）`);
  }
  return parseJson(result.stdout, label);
};
const normalizedPath = (value: string, base: string): string => {
  const absolute = isAbsolute(value) ? resolve(value) : resolve(base, value);
  try {
    const actual = realpathSync.native(absolute);
    return process.platform === 'win32' ? actual.toLowerCase() : actual;
  } catch {
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  }
};
const samePath = (left: string, right: string, base: string): boolean => normalizedPath(left, base) === normalizedPath(right, base);
const verifyLocalIndex = (cwd: string): string => {
  const indexDirectory = join(cwd, '.codegraph');
  const info = lstatSync(indexDirectory, { throwIfNoEntry: false });
  assert(info !== undefined, `当前目录未初始化 CodeGraph 索引（缺少本仓 .codegraph）：${cwd}；不会向上查找，也不会执行 init/index`);
  assert(info.isDirectory() && !info.isSymbolicLink(), `本仓 .codegraph 不是本地目录：${indexDirectory}`);
  const database = statSync(join(indexDirectory, 'codegraph.db'), { throwIfNoEntry: false });
  assert(
    database?.isFile() === true,
    `当前目录 CodeGraph 索引尚未初始化（缺少 .codegraph/codegraph.db）：${cwd}；不会向上查找，也不会执行 init/index`,
  );
  return indexDirectory;
};
const verifyStatus = (value: unknown, cwd: string, indexDirectory: string): void => {
  const status = requireObject(value, 'CodeGraph status');
  requireEqual(status, 'initialized', 'CodeGraph status', true);
  const projectPath = requireString(status.projectPath, 'projectPath', 'CodeGraph status');
  const indexPath = requireString(status.indexPath, 'indexPath', 'CodeGraph status');
  assert(samePath(projectPath, cwd, cwd), `CodeGraph status.projectPath 不是当前目录：${projectPath}`);
  assert(samePath(indexPath, indexDirectory, cwd), `CodeGraph status.indexPath 不是当前目录索引：${indexPath}`);
  requireEqual(status, 'rebuildInProgress', 'CodeGraph status', false);
  assert(status.worktreeMismatch === null || status.worktreeMismatch === false, 'CodeGraph status.worktreeMismatch 表明索引与工作树不一致');
  const pending = requireObject(status.pendingChanges, 'CodeGraph status.pendingChanges');
  for (const key of ['added', 'modified', 'removed'] as const) requireEqual(pending, key, 'CodeGraph status.pendingChanges', 0);
  const index = requireObject(status.index, 'CodeGraph status.index');
  assert(index.state === 'complete', `CodeGraph status.index.state 必须为 complete，实际为 ${String(index.state)}`);
  for (const key of INDEX_ZERO_FIELDS) requireEqual(index, key, 'CodeGraph status.index', 0);
  requireEqual(index, 'reindexRecommended', 'CodeGraph status.index', false);
  const unparsed = status.unparsedLanguages;
  assert(unparsed === undefined || (Array.isArray(unparsed) && unparsed.length === 0), 'CodeGraph status.unparsedLanguages 非空');
};
const verifyQuery = (value: unknown, cwd: string): void => {
  assert(Array.isArray(value), 'CodeGraph query 结果不是数组');
  const expected = normalizedPath(join(cwd, 'src', 'keyRotation.ts'), cwd);
  const found = value.some(
    (entry) =>
      isObject(entry) &&
      isObject(entry.node) &&
      entry.node.name === 'restDurationMs' &&
      typeof entry.node.filePath === 'string' &&
      normalizedPath(entry.node.filePath, cwd) === expected,
  );
  assert(found, 'CodeGraph query 未命中 src/keyRotation.ts 的 restDurationMs');
};
const toolList = (value: unknown, label: string): readonly string[] | null => {
  if (value === null || value === undefined) return null;
  assert(Array.isArray(value) && value.every((item) => typeof item === 'string'), `${label} 工具列表格式无效`);
  return value;
};
const mcpEntries = (value: unknown): readonly JsonObject[] => {
  assert(Array.isArray(value), 'codex mcp list 返回格式无效');
  return value.map((entry) => requireObject(entry, 'codex mcp list 条目'));
};
const mcpEntry = (entries: readonly JsonObject[], name: string): JsonObject | undefined => {
  const matches = entries.filter((item) => item.name === name);
  assert(matches.length <= 1, `MCP ${name} 配置重复`);
  return matches[0];
};
const requireEnabled = (entries: readonly JsonObject[], name: string): void => {
  const entry = mcpEntry(entries, name);
  assert(entry !== undefined, `MCP ${name} 未配置`);
  assert(entry.enabled === true, `MCP ${name} 未启用`);
};
const verifyCodegraphMcp = (config: JsonObject): void => {
  requireEqual(config, 'enabled', 'MCP codegraph', true);
  const enabled = toolList(config.enabled_tools, 'MCP codegraph.enabled_tools');
  const disabled = toolList(config.disabled_tools, 'MCP codegraph.disabled_tools') ?? [];
  assert(
    !disabled.includes('*') && !EXPLORE_TOOLS.some((tool) => disabled.includes(tool)),
    'MCP codegraph 的 disabled_tools 禁止了 explore',
  );
  assert(enabled === null || EXPLORE_TOOLS.some((tool) => enabled.includes(tool)), 'MCP codegraph 的 enabled_tools 未允许 explore');
};
const verifySerenaMcp = (
  config: JsonObject,
): { readonly mode: 'read-only' | 'symbol-edit'; readonly tools: readonly string[]; readonly editTools: readonly string[] } => {
  requireEqual(config, 'enabled', 'MCP serena', true);
  const enabled = toolList(config.enabled_tools, 'MCP serena.enabled_tools');
  assert(enabled !== null, 'MCP serena 缺少 enabled_tools 四项白名单');
  const missing = SERENA_REQUIRED.filter((tool) => !enabled.includes(tool));
  const extra = enabled.filter((tool) => !SERENA_TOOLS.some((allowed) => allowed === tool));
  assert(
    missing.length === 0 && extra.length === 0 && new Set(enabled).size === enabled.length,
    `MCP serena enabled_tools 必须为严格只读白名单，或仅增加 rename_symbol、replace_symbol_body；缺少 [${missing.join(', ')}]，多余 [${extra.join(', ')}]，且不得重复`,
  );
  const disabled = toolList(config.disabled_tools, 'MCP serena.disabled_tools') ?? [];
  const conflicts = enabled.filter((tool) => disabled.includes(tool));
  assert(!disabled.includes('*') && conflicts.length === 0, `MCP serena disabled_tools 与工具白名单冲突：[${conflicts.join(', ')}]`);
  const editTools = SERENA_EDIT_TOOLS.filter((tool) => enabled.includes(tool));
  return { mode: editTools.length === 0 ? 'read-only' : 'symbol-edit', tools: enabled, editTools };
};
const mcpConfig = async (codex: Invocation, name: string, cwd: string): Promise<JsonObject> =>
  requireObject(await runJson(codex, ['mcp', 'get', name, '--json'], cwd, CODEX_TIMEOUT_MS, `[MCP] codex mcp get ${name}`), `MCP ${name}`);
const main = async (): Promise<void> => {
  const cwd = resolve(process.cwd());
  const indexDirectory = verifyLocalIndex(cwd);
  const codegraph = resolveInvocation('codegraph', process.env);
  const codex = resolveInvocation('codex', process.env);
  console.log(`[CLI] CodeGraph 目标：${cwd}`);
  const sync = await runProcess(codegraph, ['sync', cwd], cwd, CODEGRAPH_TIMEOUT_MS);
  assert(!sync.timedOut, `[CLI] CodeGraph sync 超时（${CODEGRAPH_TIMEOUT_MS}ms）`);
  assert(!sync.overflow, `[CLI] CodeGraph sync 输出超过 ${MAX_OUTPUT_BYTES} 字节上限`);
  assert(sync.code === 0, `[CLI] CodeGraph sync 失败（exit ${sync.code}）`);
  console.log('[CLI] CodeGraph sync：通过');
  const status = await runJson(codegraph, ['status', '--json', '--strict', cwd], cwd, CODEGRAPH_TIMEOUT_MS, '[CLI] CodeGraph status');
  verifyStatus(status, cwd, indexDirectory);
  console.log('[CLI] CodeGraph status：通过（本仓路径、fresh complete、零 pending、零解析失败、无未完成重建）');
  const query = await runJson(codegraph, ['query', '-j', 'restDurationMs', '-p', cwd], cwd, CODEGRAPH_TIMEOUT_MS, '[CLI] CodeGraph query');
  verifyQuery(query, cwd);
  console.log('[CLI] CodeGraph query：通过（restDurationMs 命中 src/keyRotation.ts）');
  const listed = mcpEntries(await runJson(codex, ['mcp', 'list', '--json'], cwd, CODEX_TIMEOUT_MS, '[MCP] codex mcp list'));
  requireEnabled(listed, 'codegraph');
  requireEnabled(listed, 'serena');
  const memoryEntry = mcpEntry(listed, 'codebase-memory');
  verifyCodegraphMcp(await mcpConfig(codex, 'codegraph', cwd));
  console.log('[MCP] codegraph 配置：通过（已启用且允许 explore；仅校验配置）');
  const serena = verifySerenaMcp(await mcpConfig(codex, 'serena', cwd));
  const whitelist =
    serena.mode === 'read-only'
      ? `${serena.tools.length === SERENA_REQUIRED.length ? '四项工具白名单' : '严格只读工具白名单'}包含 initial_instructions`
      : `精确符号编辑工具白名单（${serena.editTools.join('、')}）包含 initial_instructions`;
  console.log(`[MCP] serena 配置：通过（${whitelist}；仅校验配置）`);
  if (memoryEntry === undefined) {
    console.log('[MCP] codebase-memory：通过（未配置）');
  } else {
    assert((await mcpConfig(codex, 'codebase-memory', cwd)).enabled === false, 'MCP codebase-memory 必须保持禁用或未配置');
    console.log('[MCP] codebase-memory：通过（已禁用）');
  }
  console.log('结果：CLI 与 MCP 配置检查全部通过；未建立 MCP 实时连接，未宣称 MCP 实时通信通过');
};
const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error: unknown) => {
    console.error(`检查失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
