import { resolve } from 'node:path';

import { VERDICT_CODES, type Verdict } from './shared.ts';

const NODE_COMMAND = 'node';
const SCRIPT_EXT = '.ts';
const DEFAULT_READY_TIMEOUT_MS = 180_000;

export type VerifyMode = 'live' | 'teardown' | 'verdict' | 'help';

export interface VerifyOptions {
  mode: VerifyMode;
  port?: number;
  packagePath?: string;
  claim?: string;
  timeoutMs: number;
  sessionPath?: string;
  verdict?: Verdict;
  evidencePath?: string;
  e2eUi?: boolean;
  modelPatchPath?: string;
}

export function usage() {
  return [
    `用法：${NODE_COMMAND} scripts/verify-live${SCRIPT_EXT} [选项]`,
    '',
    '',
    '选项：',
    '  --live                 在 %TEMP% 下建隔离 home，构建、打包、装进隔离实例并起 dsh web',
    '  --port <端口>          实例监听端口，默认 0 由系统挑；压力测试时指向已占用的端口',
    '  --package <安装包>     跳过构建打包，直接装这个 tarball；文件不存在直接报错',
    '  --e2e-ui               使用 E2E 专用界面覆盖层',
    '  --model-patch <yaml>   追加宿主模型或路由 patch 文件（须为本次隔离目录或仓库 .e2e 内真实存在的无软链接文件）',
    '  --claim <主张名>       产物目录名，默认 offline（离线）或 live（真机）',
    '  --timeout <毫秒>       实例就绪等待上限，默认 180000',
    '  --teardown <会话文件>  按进程号停实例、删临时目录与产物目录，核对没有残留',
    '  --verdict <判决>       把结论落到产物目录：VERIFIED、NOT VERIFIED 或 INCONCLUSIVE',
    '  --evidence <文件>      与 --verdict 一起用，读了写到产物目录的 verdict.md',
    '  --help                 打印这段用法，不跑验证',
    '',
    '最后一行只会是 VERIFIED（退出码 0）、NOT VERIFIED（1）或 INCONCLUSIVE（2）之一。',
  ].join('\n');
}

function isVerdict(value: string): value is Verdict {
  return Object.hasOwn(VERDICT_CODES, value);
}

export function parseArgs(argv: string[]): VerifyOptions {
  const options: VerifyOptions = {
    mode: 'live',
    port: undefined,
    packagePath: undefined,
    claim: undefined,
    timeoutMs: DEFAULT_READY_TIMEOUT_MS,
  };
  const pending = [...argv];
  let verdict: string | undefined;
  while (pending.length > 0) {
    const flag = pending.shift();
    const value = () => {
      const next = pending.shift();
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} 需要一个值`);
      return next;
    };
    if (flag === '--live') options.mode = 'live';
    else if (flag === '--e2e-ui') options.e2eUi = true;
    else if (flag === '--model-patch') {
      const target = value();
      if (!/\.ya?ml$/iu.test(target)) throw new Error('--model-patch 需要指向 .yml 或 .yaml 文件');
      options.modelPatchPath = resolve(target);
    } else if (flag === '--teardown') {
      options.mode = 'teardown';
      options.sessionPath = value();
    } else if (flag === '--verdict') {
      options.mode = 'verdict';
      verdict = value();
    } else if (flag === '--evidence') options.evidencePath = value();
    else if (flag === '--port') {
      const port = Number(value());
      if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error(`${flag} 之后要给 0 到 65535 的端口`);
      options.port = port;
    } else if (flag === '--package') options.packagePath = resolve(value());
    else if (flag === '--claim') options.claim = value();
    else if (flag === '--timeout') {
      const timeout = Number(value());
      if (!Number.isInteger(timeout) || timeout < 1_000) throw new Error('--timeout 至少 1000 毫秒');
      options.timeoutMs = timeout;
    } else if (flag === '--help' || flag === '-h') options.mode = 'help';
    else throw new Error(`看不懂的参数：${flag}`);
  }
  if (options.mode === 'verdict') {
    if (verdict === undefined) throw new Error('--verdict 需要一个判决');
    if (!isVerdict(verdict)) throw new Error(`判决只能是 VERIFIED、NOT VERIFIED 或 INCONCLUSIVE：${verdict}`);
    if (options.evidencePath === undefined) throw new Error('--verdict 需要配 --evidence <文件>');
    options.evidencePath = resolve(options.evidencePath);
    options.verdict = verdict;
  }
  return options;
}
