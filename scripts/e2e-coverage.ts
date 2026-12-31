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

function partitionSnapshot() {
  const digest = process.env.DSH_E2E_CI_DIGEST;
  if (digest === undefined) return;
  const head = process.env.TARGET_SHA;
  const number = Number(process.env.PART);
  if (!head || !/^[a-f0-9]{40}$/u.test(head) || !/^[a-f0-9]{64}$/u.test(digest) || !Number.isSafeInteger(number) || number < 1)
    throw new Error('Invalid coverage partition');
  return { path: '.e2e/coverage-part.json', head, digest, number };
}

export async function finalizeCoverage(covDir: string, clientCovDir: string, enforceCoverageGate: boolean): Promise<string[]> {
  const result = await collectCoverageSummary(process.cwd(), covDir, [clientCovDir], partitionSnapshot());
  writeCoverageReports(covDir, result);
  console.log('Coverage samples: ' + result.filesFound);
  if (enforceCoverageGate && result.filesFound === 0) return ['覆盖率采集未获得有效样本'];
  return enforceCoverageGate ? coverageThresholdProblems(result.summary, result.total, result.allSummary) : [];
}
