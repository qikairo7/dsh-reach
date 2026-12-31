import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { verifyLocal } from './verification-local.ts';
import { workspaceDigest } from './workspace-state.ts';

const claims = new Map<string, [string, string]>([
  ['compatibility', ['Windows 两版宿主的设置页和网页工具验收', '仅覆盖指定预设和隔离网络响应']],
  ['hostFont', ['下载并核对 Windows 中文字体', '不验证浏览器字体渲染']],
  ['hostSetup', ['安装分配的宿主、锁定的依赖和 Chromium', '宿主版本由会话验收另行核对']],
  ['hostModes', ['在分配的宿主上验收标准模式和 PTC 模式', '完整版本清单由汇总作业核对']],
  ['diagnose', ['核对失败运行的提交、尝试次数和可比错误', '相同错误不能证明根因相同']],
  ['history', ['核验兼容性运行或失败计量来源', '不签发独立审查结论']],
  ['prepare', ['校验公开仓库和审查输入', '仅检查允许的差异与上下文']],
  ['ocrRuntime', ['启动指定版本的 OpenCodeReview 命令', '不调用模型或签发审查结果']],
  ['publication', ['核对审查摘要和行内评论发布结果', '候选意见仍需独立裁决']],
  ['engine', ['读取本次官方审查产物', '完整性由独立作业核验']],
  ['cloud', ['Open Code Review 和独立会话审查', '只对本次提交和可见证据有效']],
  ['sign', ['复核审查凭据并签发合并请求', '不代表合并已成功']],
  ['ledger', ['存储和汇总脱敏审查计量', '未知用量和事故不按零计入']],
  ['leaks', ['Gitleaks 检查本次提交范围内的凭据', '仅检测已知模式，不证明没有凭据泄露']],
  ['policy', ['仓库约束、拓扑与证据登记', '不验证动态调度']],
  ['docs', ['文档、配置引用及链接一致性', '语义正确性需独立审阅']],
  ['package', ['包质量评分与反例', '不保证全部宿主兼容性']],
  ['lint', ['静态代码规则', '不执行用户行为']],
  ['prettier', ['文件格式', '不判断代码语义']],
  ['comments', ['零注释约束', '不评价命名质量']],
  ['install', ['按冻结锁文件安装依赖', '不证明离线安装能力']],
  ['browser', ['浏览器和系统库准备', '不代表桌面场景已通过']],
  ['host', ['宿主版本和命令可用性', '不代表工具调用成功']],
  ['results', ['收集兼容性矩阵各版本的独立结果', '结果完整不等于宿主覆盖其他版本']],
  ['dshver', ['读取宿主版本', '不验证安装产物']],
  ['ael', ['准备 AEL 可执行文件', '不代表契约检查通过']],
  ['notes', ['生成变更记录', '不证明自然语言描述正确']],
  ['summary', ['生成运行摘要', '摘要不能替代原始验证']],
  ['quality', ['汇总并行工程检查', '具体结果以各分项为准']],
  ['revision', ['工作树提交与事件目标一致', '不检查运行时行为']],
  ['versionBaseline', ['核对工作树清单与 CHANGELOG 首个稳定标题是否匹配 HEAD 最近可达正式标签', '不读取历史标签文件或验证远端发布状态']],
  ['types', ['插件及界面类型契约', '不执行宿主交互']],
  ['ratchet', ['对比基准与当前覆盖率门槛', '不测量实际覆盖率']],
  ['incremental', ['变更行质量规则', '不审查未修改的历史代码']],
  ['tests', ['脚本和测试的类型契约', '不执行测试']],
  ['build', ['构建产物预算及包质量检查', '不证明产物已经发布']],
  ['standards', ['工程边界、拓扑、文档漂移和静态分析', '不模拟工作流调度或判断教程易用性']],
  ['format', ['格式和零注释规则', '不判断实现是否必要']],
  ['models', ['尝试次数、审查、阈值、交付状态与轮次隔离模型', '限于模型定义及探索边界']],
  ['contracts', ['AEL 所有权和验证器绑定', '绑定解析不执行行为测试']],
  ['vet', ['AEL 跨边界和内聚性诊断', '命令成功不代表所有建议已采纳']],
  ['plan', ['选择本次测试范围', '计划不代表已执行']],
  ['partition', ['运行并核对分片用例', '不代表其他分片或合并后的覆盖率通过']],
  ['e2e', ['所选用户行为和覆盖率采集', '仅覆盖报告中的场景及当前平台']],
  ['full', ['全量执行路径完成', '不含其他操作系统专属场景']],
  ['sanitize', ['运行证据的已知敏感字段脱敏', '无法识别所有未知敏感数据']],
  ['wiki', ['配置参考与指定 Wiki 版本的结构、链接和事实', '教程易用性及语义仍需审阅']],
  ['classify', ['变更路径及风险分区', '通过分类不代表可自动合并']],
  ['checks', ['受保护提交的检查状态', '等待结束不代表取得合并资格']],
  ['independent', ['独立审查签名、版本、权限和证据完整性', '无法保证未发现的回归不存在']],
  ['merge', ['合并前身份及资格复核和合并请求', '主线须单独复验']],
  ['sweep', ['对账主线检查记录并处理缺项', '对账成功不代表主线已就绪']],
  ['approval', ['核对待批准的机器人运行', '不覆盖未运行的检查']],
  ['review', ['审查材料生成和交付', '不证明所有调用方安全']],
  ['observe', ['反馈与审查记录匹配', '缺少独立标签时不能估计误报率']],
  ['eval', ['选定模型的工具调用场景', '不代表其他模型或未来响应']],
  ['baseline', ['记录运行前的进程身份', '不证明进程退出']],
  ['windows', ['Windows 进程身份、超时和子进程回收', '限于指定的进程测试']],
  ['cleanup', ['对比基线与结束时的节点进程', '不能判断其他程序的归属']],
  ['target', ['确定主线发布目标', '不证明已经写入注册表']],
  ['prerequisites', ['发布前复核目标提交的工程检查和行为验收', '不检查正式包字节']],
  ['compile', ['构建插件并检查产物预算', '不证明包内容完整']],
  ['auth', ['核实发布权限', '不保证后续写入成功']],
  ['version', ['计算版本、标签和恢复策略', '计划不能证明已发布']],
  ['pack', ['打包候选版本', '不检查公开可见性']],
  ['smoke', ['检查归档内必需条目', '不执行真实宿主安装']],
  ['digest', ['生成发布包校验值', '不证明发布者身份']],
  ['preflight', ['核对历史发布状态和恢复条件', '后续写入可能失败']],
  ['npm', ['执行或恢复注册表发布', '不验证全网传播完成']],
  ['release', ['创建或恢复标签和发行版', '不验证注册表副本一致性']],
  ['verify', ['标签提交、发行资产、注册表版本与包字节一致性', '不证明其他时间或其他镜像的可见性']],
]);

const sha = (s: string | undefined) => {
  if (!s || !/^[a-f0-9]{40}$/u.test(s)) throw new Error('Invalid evidence revision');
  return s;
};

function head() {
  return sha(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10000 }).trim());
}

function check(id: string, outcome: string) {
  const claim = claims.get(id);
  if (!claim || !['success', 'failure', 'skipped', 'cancelled'].includes(outcome)) throw new Error('Invalid verification outcome: ' + id);
  return { id, outcome, scope: claim[0], limit: claim[1] };
}

function count(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid evidence count');
  return value;
}

function e2eFacts(revision: string, plan: string) {
  if (!['full', 'logic', 'incremental', 'windows'].includes(plan)) throw new Error('Invalid E2E scope');
  if (!revision || !existsSync('.e2e/run/verification.json')) throw new Error('Missing E2E run verification metadata');
  const verification = JSON.parse(readFileSync('.e2e/run/verification.json', 'utf8')) as {
    schema?: unknown;
    coverage?: unknown;
    coverageGate?: unknown;
    id?: unknown;
    reportId?: unknown;
    coverageDigest?: unknown;
    unchanged?: unknown;
    exitCode?: unknown;
    inputAfter?: unknown;
    inputDigest?: unknown;
  };
  const requiresCoverage = plan === 'full' || plan === 'incremental';
  if (
    verification.schema !== 'dsh-e2e-run-v1' ||
    typeof verification.coverage !== 'boolean' ||
    (requiresCoverage && !verification.coverage) ||
    (plan === 'full' && verification.coverageGate !== true) ||
    typeof verification.id !== 'string' ||
    verification.id.length === 0 ||
    verification.unchanged !== true ||
    verification.exitCode !== 0 ||
    verification.inputDigest !== verification.inputAfter ||
    verification.inputAfter !== workspaceDigest()
  )
    throw new Error('E2E evidence is fast, interrupted, or stale for this worktree');
  const document = JSON.parse(readFileSync('.e2e/run/report.json', 'utf8')) as {
    schemaVersion?: unknown;
    run?: Record<string, unknown>;
  };
  const run = document.run;
  if (
    document.schemaVersion !== 'report-1' ||
    run === undefined ||
    run?.git === null ||
    typeof run.git !== 'object' ||
    (run.git as { commit?: unknown }).commit !== revision ||
    run.status !== 'passed' ||
    !Array.isArray(run.results)
  )
    throw new Error('Unverified E2E report');
  const result = run as {
    id?: unknown;
    extensions?: unknown;
    results: Array<{ selected?: unknown; status?: unknown; source?: { file?: unknown; line?: unknown } }>;
    summary: { passed?: unknown; failed?: unknown; skipped?: unknown; selected?: unknown };
  };
  if (typeof run.id !== 'string' || run.id.length === 0 || verification.reportId !== run.id)
    throw new Error('E2E verification metadata belongs to another report');
  const extensions = typeof run.extensions === 'object' && run.extensions !== null ? (run.extensions as Record<string, unknown>) : {};
  if (extensions['dsh-reach.wrapper-id'] !== verification.id) throw new Error('E2E report belongs to another wrapper run');
  if (verification.coverage) {
    const summaryBytes = readFileSync('.e2e/coverage/summary.json');
    const digest = createHash('sha256').update(summaryBytes).digest('hex');
    if (typeof verification.coverageDigest !== 'string' || verification.coverageDigest !== digest)
      throw new Error('E2E coverage summary belongs to another run');
  } else if (verification.coverageDigest !== undefined) throw new Error('Unexpected coverage summary binding');
  const tests: string[] = [];
  let selected = 0;
  for (const row of result.results) {
    if (!row.selected) continue;
    selected++;
    if (row.status === 'skipped') continue;
    if (row.status !== 'passed') throw new Error('Unexpected E2E status');
    const source = row.source;
    if (source === undefined) throw new Error('Invalid E2E source');
    const { file, line } = source;
    if (typeof file !== 'string' || !/^tests\/[\w./-]+\.e2e\.ts$/u.test(file) || file.includes('..') || !count(line))
      throw new Error('Invalid E2E source');
    tests.push(file + ':' + line);
  }
  const passed = count(result.summary.passed),
    failed = count(result.summary.failed),
    skipped = count(result.summary.skipped);
  if (!passed || selected !== count(result.summary.selected) || passed !== tests.length || failed || selected !== passed + skipped)
    throw new Error('Inconsistent E2E results');
  const summary = { plan, selected, passed, failed, skipped, tests };
  if (plan === 'windows' || plan === 'logic') return summary;
  const { total } = JSON.parse(readFileSync('.e2e/coverage/summary.json', 'utf8'));
  const percent = (metric: { pct: number }) => {
    if (!Number.isFinite(metric.pct) || metric.pct < 0 || metric.pct > 100) throw new Error('Invalid coverage metric');
    return metric.pct;
  };
  return { ...summary, linesPct: percent(total.lines), branchesPct: percent(total.branches), functionsPct: percent(total.functions) };
}

function emit() {
  const e = process.env;
  const verifierSha = head();
  const checks = (e.CHECK_RESULTS ?? '')
    .trim()
    .split(/\s+/u)
    .map((pair) => {
      const [id, outcome, extra] = pair.split('=');
      if (extra !== undefined) throw new Error('Invalid outcome binding');
      return check(id, outcome);
    });
  if (new Set(checks.map((c) => c.id)).size !== checks.length) throw new Error('Duplicate check');
  const passed = (id: string) => checks.some((c) => c.id === id && c.outcome === 'success');
  if (passed('quality') && !['tests', 'build', 'standards', 'format', 'models', 'contracts', 'vet'].every(passed))
    throw new Error('Missing parallel check results');
  const subjectSha = e.SUBJECT_SHA === undefined ? verifierSha : e.SUBJECT_SHA ? sha(e.SUBJECT_SHA) : null;
  const runId = count(Number(e.GITHUB_RUN_ID)),
    attempt = count(Number(e.GITHUB_RUN_ATTEMPT));
  if (!runId || !attempt || !e.GITHUB_JOB || !e.GITHUB_REPOSITORY) throw new Error('Missing run identity');
  const digest = e.ARTIFACT_DIGEST?.replace(/^sha256:/u, '');
  if (
    passed('verify') &&
    (!subjectSha ||
      subjectSha !== e.RELEASE_SHA ||
      !/^\d+\.\d+\.\d+$/u.test(e.RELEASE_VERSION ?? '') ||
      !digest ||
      !/^[a-f0-9]{64}$/u.test(digest))
  )
    throw new Error('Missing release identity');
  const execution = passed('e2e') || passed('windows') ? e2eFacts(verifierSha, e.PLAN ?? '') : undefined;
  if (e.GITHUB_JOB === 'qa-security' && checks.every((item) => item.outcome !== 'failure' && item.outcome !== 'cancelled')) {
    const suites = e.QA_SUITES?.trim().split(/\s+/u);
    if (
      !['revision', 'leaks', 'install', 'e2e'].every(passed) ||
      !execution ||
      execution.skipped ||
      !suites?.length ||
      suites.some((file) => !execution.tests.some((item) => item.startsWith(file + ':')))
    )
      throw new Error('Incomplete QA or credential scan');
  }
  const facts = {
    ...(e.BASE_SHA ? { baseSha: sha(e.BASE_SHA) } : {}),
    ...(passed('wiki') ? { wikiSha: sha(e.WIKI_SHA) } : {}),
    ...(e.RELEASE_SHA ? { releaseSha: sha(e.RELEASE_SHA) } : {}),
    ...(e.RELEASE_VERSION && /^\d+\.\d+\.\d+$/u.test(e.RELEASE_VERSION) ? { releaseVersion: e.RELEASE_VERSION } : {}),
    ...(passed('verify') ? { artifactDigest: digest } : {}),
    ...execution,
  };
  const report = {
    version: 1,
    repository: e.GITHUB_REPOSITORY,
    job: e.GITHUB_JOB,
    runId,
    attempt,
    verifierSha,
    subjectSha,
    workflowSha: sha(e.GITHUB_WORKFLOW_SHA),
    checks,
    facts,
  };
  console.log('verification-v1 ' + JSON.stringify(report));
  if (e.GITHUB_STEP_SUMMARY)
    appendFileSync(
      e.GITHUB_STEP_SUMMARY,
      [
        '### 验证范围',
        '',
        '验证器 `' + verifierSha + '`',
        '',
        '被检提交 `' + (subjectSha ?? '未确定') + '`',
        '',
        '工作流 `' + report.workflowSha + '` · 运行 `' + runId + '` · 第 ' + attempt + ' 次尝试',
        '',
        ...Object.entries(facts)
          .filter(([key]) => key !== 'tests')
          .map(([key, value]) => '- ' + key + ' `' + value + '`'),
        '',
        ...checks.map((c) => '- `' + c.outcome + '` ' + c.scope + '。' + c.limit + '。'),
        '',
        ...(execution
          ? ['<details><summary>通过的用例位置</summary>', '', ...execution.tests.map((file) => '- `' + file + '`'), '', '</details>', '']
          : []),
      ].join('\n'),
    );
}

type Step = { id?: string; name?: string; run?: string; if?: string; env?: Record<string, string> };
async function audit() {
  const { parse } = await import('yaml');
  const dir = '.github/workflows';
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/u.test(f))) {
    const workflow: { jobs: Record<string, { steps: Step[] }> } = parse(readFileSync(join(dir, file), 'utf8'));
    if (file === 'check.yml') {
      for (const [id, label, command] of [
        ['contracts', 'Check AEL contracts', 'ael check --allow-spec-edit --no-daemon'],
        ['vet', 'Vet AEL specification', 'ael vet --no-daemon'],
      ]) {
        const matches = workflow.jobs.check?.steps.filter((step) => step.name === label || step.id === id) ?? [];
        if (matches.length !== 1 || matches[0].id !== id || matches[0].name !== label || matches[0].run !== command)
          throw new Error('Missing AEL review step: ' + label);
      }
    }
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const last = job.steps.at(-1);
      const checks = last?.env?.CHECK_RESULTS ?? '';
      if (
        last?.run !== 'node scripts/verification.ts report' ||
        !['always()', "always() && hashFiles('scripts/verification.ts') != ''"].includes(last.if ?? '')
      )
        throw new Error('Missing evidence: ' + file + ' ' + name);
      const bindings = checks.trim().split(/\s+(?=\w+=)/u);
      const expected = [];
      for (const step of job.steps.slice(0, -1)) {
        if (!step.run) continue;
        if (!step.id || !claims.has(step.id)) throw new Error('Unrecorded step: ' + file + ' ' + name + ' ' + (step.id ?? 'missing id'));
        expected.push(step.id + '=${{steps.' + step.id + '.outcome}}');
        for (const [, lane] of step.run.matchAll(/^[ \t]*run_lane (\w+) /gmu)) {
          if (!claims.has(lane)) throw new Error('Unrecorded lane: ' + lane);
          expected.push(lane + '=${{steps.' + step.id + '.outputs.' + lane + " || 'skipped'}}");
        }
      }
      if (expected.length !== bindings.length || expected.some((binding) => !bindings.includes(binding)))
        throw new Error('Invalid result bindings: ' + file + ' ' + name);
    }
  }
  const { verifyPartitions } = await import('./check-partitions.ts');
  await verifyPartitions();
}

const [mode, ...commands] = process.argv.slice(2);
if (mode === 'report') emit();
else if (mode === 'audit') await audit();
else if (mode === 'local') await verifyLocal(commands, check);
else throw new Error('Expected audit, report or local');
