import { collectCoverageSummary, coverageThresholdProblems, writeCoverageReports } from './check-coverage.ts';

export function coverageChildEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const hookUrl = new URL('./client-coverage-hook.ts', import.meta.url).href;
  const existing = baseEnv.NODE_OPTIONS?.trim();
  return {
    ...baseEnv,
    NODE_OPTIONS: existing ? `${existing} --import ${hookUrl}` : `--import ${hookUrl}`,
  };
}

export async function finalizeCoverage(covDir: string, clientCovDir: string, enforceCoverageGate: boolean): Promise<string[]> {
  const snapshot = process.env.DSH_E2E_CI_PART === '1' ? '.e2e/coverage-part.json' : undefined;
  const result = await collectCoverageSummary(process.cwd(), covDir, [clientCovDir], snapshot);
  writeCoverageReports(covDir, result);
  console.log('Coverage samples: ' + result.filesFound);
  return enforceCoverageGate ? coverageThresholdProblems(result.summary, result.total, result.allSummary) : [];
}
