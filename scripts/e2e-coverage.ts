import { collectCoverageSummary, coverageThresholdProblems, writeCoverageReports } from './check-coverage.ts';

export function coverageChildEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (baseEnv.DSH_E2E_COVERAGE === '0') return { ...baseEnv };
  const hookUrl = new URL('./client-coverage-hook.ts', import.meta.url).href;
  const existing = baseEnv.NODE_OPTIONS?.trim();
  return {
    ...baseEnv,
    NODE_OPTIONS: existing ? `${existing} --import ${hookUrl}` : `--import ${hookUrl}`,
  };
}

export async function finalizeCoverage(covDir: string, clientCovDir: string, enforceCoverageGate: boolean): Promise<string[]> {
  const result = await collectCoverageSummary(process.cwd(), covDir, [clientCovDir]);
  writeCoverageReports(covDir, result);
  console.log('Coverage samples: ' + result.filesFound);
  if (enforceCoverageGate && result.filesFound === 0) return ['覆盖率采集未获得有效样本'];
  return enforceCoverageGate ? coverageThresholdProblems(result.summary, result.total, result.allSummary) : [];
}
