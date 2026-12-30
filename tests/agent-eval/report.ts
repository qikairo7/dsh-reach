import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  estimatedCost,
  pricingMetadata,
  sanitizeJsonReport,
  sanitizeReportText,
  sumTokenUsage,
  unknownTokenUsage,
  workspaceRelativePath,
} from '../../config/evaluation-metadata.ts';
import type { AgentEvaluationReport, CaseResult, EvalCase } from './types.ts';

type ReportOptions = {
  readonly baseURL: string;
  readonly apiKey: string;
  readonly model: string;
  readonly profilePath?: string;
  readonly outDir?: string;
  readonly label?: string;
};

export type AgentReportInput = {
  readonly configuration: ReturnType<typeof import('../../config/evaluation-metadata.ts').evaluationMetadata>;
  readonly options: ReportOptions;
  readonly profileId: string;
  readonly availableCases: readonly EvalCase[];
  readonly cases: readonly EvalCase[];
  readonly results: readonly CaseResult[];
  readonly avgScore: number;
  readonly passRate: number;
};

export function writeAgentReport(input: AgentReportInput): void {
  const { configuration, options, profileId, availableCases, cases, results, avgScore, passRate } = input;
  const outDir = options.outDir ?? join(process.cwd(), '.e2e', 'agent-eval');
  mkdirSync(outDir, { recursive: true });
  const label = (options.label ?? 'run').replace(/[^A-Za-z0-9._-]/gu, '_');
  const metadata = configuration.finish();
  const tokens = sumTokenUsage(results.map((result) => result.modelUsage?.total ?? unknownTokenUsage()));
  const cost = estimatedCost(tokens, configuration.pricing);
  const profile = { id: profileId, path: options.profilePath ? workspaceRelativePath(options.profilePath, process.cwd()) : null };
  const report: AgentEvaluationReport = {
    profileId,
    metadata,
    profile,
    cases: {
      available: availableCases.length,
      selected: cases.length,
      ids: cases.map((scenario) => scenario.id).sort(),
      clusters: [...new Set(cases.map((scenario) => scenario.cluster))].sort(),
    },
    pricing: pricingMetadata(configuration.pricing),
    usage: { tokens, cost },
    avgScore,
    passRate,
    results,
  };
  const secrets = [options.apiKey, options.baseURL];
  writeFileSync(join(outDir, `${label}.json`), sanitizeJsonReport(JSON.stringify(report), process.cwd(), secrets), 'utf8');
  const md = [
    `# Agent 评测报告 · ${profileId}`,
    '',
    `- 报告 schema：\`${metadata.schema}\``,
    `- 运行 ID：\`${metadata.runId}\``,
    `- 模型技术标识：\`${metadata.modelId}\``,
    `- 端点别名：\`${metadata.endpointAlias}\``,
    `- 开始时间：${metadata.startedAt}`,
    `- 完成时间：${metadata.finishedAt}`,
    `- Git revision：${metadata.git.revision ?? '未知'}`,
    `- Git dirty：${metadata.git.dirty === null ? '未知' : metadata.git.dirty ? '是' : '否'}`,
    `- Profile：${profile.id}${profile.path ? `（${profile.path}）` : ''}`,
    `- 用例集：可用 ${report.cases.available} 个，已选 ${report.cases.selected} 个；分组 ${report.cases.clusters.join('、') || '无'}`,
    `- 价格版本：${report.pricing.version ?? '未知'}；币种：${report.pricing.currency ?? '未知'}`,
    `- 输入单价：${report.pricing.inputPerMillion ?? '未知'} / 百万 token；输出单价：${report.pricing.outputPerMillion ?? '未知'} / 百万 token`,
    `- Token 汇总：输入 ${tokens.inputTokens ?? '未知'}，输出 ${tokens.outputTokens ?? '未知'}，合计 ${tokens.totalTokens ?? '未知'}`,
    `- 估算费用：${[cost.total ?? '未知', cost.currency].filter((value) => value !== null).join(' ')}`,
    '',
    `平均得分为 ${(avgScore * 100).toFixed(1)} 分。共 ${results.length} 项，全部检查通过的有 ${results.filter((result) => result.passed).length} 项。`,
    '',
    '事实按预设论断统计。只有明确标注的独立来源才计入核验。未匹配的调用可能提供了检索线索。',
    '',
    ...results.flatMap((result) => {
      const counts = result.readingSummary?.counts;
      return [
        `## ${result.id} · ${result.passed ? '通过' : '未通过'}`,
        '',
        `- ${result.cluster} 组得分 ${result.score.toFixed(2)}，调用工具 ${result.callCount} 次（${result.toolsCalled.join('、') || '无'}）。`,
        ...(counts
          ? [
              `- 新增事实 ${counts.added} 项，独立核验 ${counts.independent} 项，重复 ${counts.repeated} 项，来源关系不明 ${counts.unknown} 项。`,
              `- 无效请求 ${counts.invalid} 次，未匹配论断的检索或阅读 ${counts.unmatched} 次。`,
            ]
          : []),
        `- 输入合计 ${result.modelUsage?.total.inputTokens ?? '未知'}，单步输入峰值 ${result.modelUsage?.peak.inputTokens ?? '未知'}，输出合计 ${result.modelUsage?.total.outputTokens ?? '未知'}，单位为 token。`,
        '',
      ];
    }),
  ].join('\n');
  writeFileSync(join(outDir, `${label}.md`), sanitizeReportText(md, process.cwd(), secrets), 'utf8');
  console.log(`SUMMARY label=${label} avgScore=${(avgScore * 100).toFixed(2)} passRate=${(passRate * 100).toFixed(2)}%`);
}
