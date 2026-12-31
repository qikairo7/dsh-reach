export interface RuleSpec {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly enforcement: 'lint' | 'check' | 'test';
  readonly location: string;
  readonly anchor: string;
}

export const RULE_MANIFEST: readonly RuleSpec[] = [
  {
    id: 'no-unit-tests',
    title: '禁止单元测试，只保留集成与端到端行为测试',
    summary: '测试必须从公开入口、宿主或浏览器验证用户可观察行为；禁止 node:test/vitest/jest，禁止 import 内部模块。',
    enforcement: 'lint',
    location: 'config/oxlint-contracts.mjs',
    anchor: 'no-unit-tests',
  },
  {
    id: 'cli-process-tests',
    title: '脚本测试只走子进程 CLI',
    summary: '测试脚本行为时通过子进程调用脚本入口核对退出码与公开输出，不 import scripts/ 内部函数。',
    enforcement: 'lint',
    location: 'config/oxlint-contracts.mjs',
    anchor: 'cli-process-tests',
  },
  {
    id: 'server-purity',
    title: '服务端运行时不启动子进程',
    summary: 'src/ 下业务代码禁止引入 child_process 与 worker_threads；浏览器宿主集成由隔离测试运行器负责。',
    enforcement: 'lint',
    location: 'config/oxlint-contracts.mjs',
    anchor: 'server-purity',
  },
  {
    id: 'no-approval-bureaucracy',
    title: '禁止审批回执与绿区分类机器回流',
    summary: '合并只看确定性 CI 检查是否全绿；禁止绿区/红线审批、签名回执、覆盖率百分比门禁。',
    enforcement: 'lint',
    location: 'config/oxlint-contracts.mjs',
    anchor: 'no-approval-bureaucracy',
  },
  {
    id: 'module-direction',
    title: '模块依赖方向与文件行数上限',
    summary: '服务端不依赖客户端；运行时文件不超 500 行；仓库文件与目录在白名单内。',
    enforcement: 'check',
    location: 'scripts/check-standards.ts',
    anchor: 'MAX_FILE_LINES',
  },
  {
    id: 'official-endpoint-keys',
    title: '凭据只发往对应官方端点',
    summary: '非官方 baseURL 或伪装域名绝不携带 API Key、Cookie 或登录令牌。',
    enforcement: 'test',
    location: 'tests/security-boundaries.e2e.ts',
    anchor: '非官方端点不泄露凭据',
  },
  {
    id: 'private-network-guard',
    title: '私网与回环地址默认拦截',
    summary: '公网抓取与云端代抓拒绝私网、回环与内网解析地址，云代抓不携带站点登录态跨域跳转。',
    enforcement: 'test',
    location: 'tests/security-boundaries.e2e.ts',
    anchor: '私网与回环目标在出网前被拒绝',
  },
  {
    id: 'opt-in-telemetry',
    title: '匿名错误上报默认关闭且脱敏',
    summary: '未经用户在设置页显式开启，不向外部错误平台发送任何请求；开启后仍脱敏本地路径与凭据。',
    enforcement: 'test',
    location: 'tests/session-and-state.e2e.ts',
    anchor: '错误上报默认关闭',
  },
  {
    id: 'manifest-consistency',
    title: '规则清单与执行器锚点一致',
    summary: 'AGENTS.md 的规则区块与 rule-manifest.json 由清单生成，每条规则的执行器位置与锚点必须真实存在。',
    enforcement: 'check',
    location: 'scripts/check-rules.ts',
    anchor: 'ruleManifestProblems',
  },
] as const;

export const MANIFEST_BLOCK_START = '<!-- RULE_MANIFEST:BEGIN -->';
export const MANIFEST_BLOCK_END = '<!-- RULE_MANIFEST:END -->';

export function renderManifestBlock(): string {
  const rows = RULE_MANIFEST.map((rule) => `| ${rule.id} | ${rule.title} | ${rule.enforcement} | \`${rule.location}\` | ${rule.summary} |`);
  return [
    MANIFEST_BLOCK_START,
    '| ID | 规则 | 执行层 | 执行器 | 行为承诺 |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    MANIFEST_BLOCK_END,
  ].join('\n');
}

export function renderManifestJson(): string {
  return JSON.stringify(RULE_MANIFEST, null, 2) + '\n';
}
