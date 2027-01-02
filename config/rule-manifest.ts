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
    title: '禁止审批回执与旧自动绿区合并器',
    summary:
      '禁止审批回执、旧自动绿区合并器与覆盖率门禁组件回流。合并采用 R0/R1/R2/R3 分级，R0 仅限可证确定性生成的无害范围，当前仅可信生成物在实时核验全部通过后可显式 --apply 受控写入。R1 只评估独立有效真人审批资格及确定性证据，因 GitHub 未服务端强制审批存在撤回竞态且独立身份尚未配置，当前无论有无审批 --apply 始终阻断。R2/R3 阻断自动合并且不自动执行，R3 保留主人明确授权。分级写入仅由本机可信 main 显式运行 scripts/pr-review/auto-merge.ts，默认只读，GitHub Actions 保留只读资格评估，原生自动合并保持关闭；PR 正文、模型自报、作者或提交签名无权批准。',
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
    summary: 'docs/rule-manifest.json 由规则清单生成，每条规则的执行器位置与锚点必须真实存在。',
    enforcement: 'check',
    location: 'scripts/check-rules.ts',
    anchor: 'ruleManifestProblems',
  },
] as const;

export function renderManifestJson(): string {
  return JSON.stringify(RULE_MANIFEST, null, 2) + '\n';
}
