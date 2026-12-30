import { join } from 'node:path';
import {
  estimatedCost,
  pricingMetadata,
  sanitizeJsonReport,
  sanitizeReportText,
  sumTokenUsage,
  unknownTokenUsage,
  writeTextFileAtomically,
  workspaceRelativePath,
} from '../../config/evaluation-metadata.ts';
import type { AgentEvaluationReport, CaseResult } from './types.ts';

interface ReportOptions {
  readonly outDir: string;
  readonly label: string;
  readonly profileId: string;
  readonly profilePath?: string;
  readonly available: number;
  readonly cases: readonly { readonly id: string; readonly cluster: string }[];
  readonly results: readonly CaseResult[];
  readonly avgScore: number;
  readonly passRate: number;
  readonly configuration: ReturnType<typeof import('../../config/evaluation-metadata.ts').evaluationMetadata>;
  readonly secrets: readonly string[];
  readonly cwd?: string;
}

export function writeAgentEvaluationReport(options: ReportOptions): void {
  const cwd = options.cwd ?? process.cwd();
  const metadata = options.configuration.finish();
  const tokens = sumTokenUsage(options.results.map((result) => result.modelUsage?.total ?? unknownTokenUsage()));
  const cost = estimatedCost(tokens, options.configuration.pricing);
  const report: AgentEvaluationReport = {
    profileId: options.profileId,
    metadata,
    profile: {
      id: options.profileId,
      path: options.profilePath ? workspaceRelativePath(options.profilePath, cwd) : null,
    },
    cases: {
      available: options.available,
      selected: options.cases.length,
      ids: options.cases.map((scenario) => scenario.id).sort(),
      clusters: [...new Set(options.cases.map((scenario) => scenario.cluster))].sort(),
    },
    pricing: pricingMetadata(options.configuration.pricing),
    usage: { tokens, cost },
    avgScore: options.avgScore,
    passRate: options.passRate,
    results: options.results,
  };
  writeTextFileAtomically(join(options.outDir, `${options.label}.json`), sanitizeJsonReport(JSON.stringify(report), cwd, options.secrets));
  const markdown = [
    `# Agent 评测报告 · ${options.profileId}`,
    '',
    `- 报告 schema：\`${metadata.schema}\``,
    `- 运行 ID：\`${metadata.runId}\``,
    `- 模型技术标识：\`${metadata.modelId}\``,
    `- 端点别名：\`${metadata.endpointAlias}\``,
    `- 开始时间：${metadata.startedAt}`,
    `- 完成时间：${metadata.finishedAt}`,
    `- Git revision：${metadata.git.revision ?? '未知'}`,
    `- Git dirty：${metadata.git.dirty === null ? '未知' : metadata.git.dirty ? '是' : '否'}`,
    `- Profile：${options.profileId}${report.profile.path ? `（${report.profile.path}）` : ''}`,
    `- 用例集：可用 ${report.cases.available} 个，已选 ${report.cases.selected} 个；分组 ${report.cases.clusters.join('、') || '无'}`,
    `- 价格版本：${report.pricing.version ?? '未知'}；币种：${report.pricing.currency ?? '未知'}`,
    `- Token 汇总：输入 ${tokens.inputTokens ?? '未知'}，输出 ${tokens.outputTokens ?? '未知'}，合计 ${tokens.totalTokens ?? '未知'}`,
    `- 估算费用：${[cost.total ?? '未知', cost.currency].filter((value) => value !== null).join(' ')}`,
    '',
    `平均得分为 ${(options.avgScore * 100).toFixed(1)} 分。共 ${options.results.length} 项，全部检查通过的有 ${options.results.filter((result) => result.passed).length} 项。`,
    '',
    '事实按预设论断统计。只有明确标注的独立来源才计入核验。未匹配的调用可能提供了检索线索。',
    '',
    ...options.results.flatMap((result) => {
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
  writeTextFileAtomically(join(options.outDir, `${options.label}.md`), sanitizeReportText(markdown, cwd, options.secrets));
}
