import { spawnSync } from 'node:child_process';
import { existsSync, globSync } from 'node:fs';
import { resolve } from 'node:path';

function enforceLocalE2eGate() {
  if (process.env.DSH_LOCAL_E2E === '1') return;
  if (process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true') return;
  console.error(
    'LOCAL_FULL_E2E_BLOCKED (e2e-product)：按仓库规则，本机不整包跑 test:product 或 test:infra 全量套件；请改跑具体测试文件或交由 GitHub Actions 远端执行。主人明确要求本机跑全量套件时可显式设置 DSH_LOCAL_E2E=1。',
  );
  process.exit(78);
}

const INFRA_FILES: readonly string[] = [
  'tests/ael-review-evidence.e2e.ts',
  'tests/agent-context.e2e.ts',
  'tests/agent-eval-cancellation.e2e.ts',
  'tests/audit-release-scripts.e2e.ts',
  'tests/build-sourcemap.e2e.ts',
  'tests/ci-cache.e2e.ts',
  'tests/ci-incremental-gates.e2e.ts',
  'tests/ci-diagnostic-journeys.e2e.ts',
  'tests/ci-evidence-resilience.e2e.ts',
  'tests/cloud-review-budget.e2e.ts',
  'tests/cloud-signing.e2e.ts',
  'tests/compatibility-ci.e2e.ts',
  'tests/config-reference.e2e.ts',
  'tests/continuity.e2e.ts',
  'tests/coverage-ratchet.e2e.ts',
  'tests/delivery-guard.e2e.ts',
  'tests/delivery-recovery.e2e.ts',
  'tests/delivery.e2e.ts',
  'tests/dependency-reference.e2e.ts',
  'tests/developer-runtime.e2e.ts',
  'tests/docs-links.e2e.ts',
  'tests/docs-preview.e2e.ts',
  'tests/e2e-cancellation.e2e.ts',
  'tests/e2e-ci.e2e.ts',
  'tests/e2e-collection-and-flake-report.e2e.ts',
  'tests/e2e-coverage.e2e.ts',
  'tests/e2e-fast.e2e.ts',
  'tests/e2e-host-startup.e2e.ts',
  'tests/e2e-live-config.e2e.ts',
  'tests/e2e-orchestration.e2e.ts',
  'tests/e2e-scheduling.e2e.ts',
  'tests/e2e-selection.e2e.ts',
  'tests/evaluation-cli.e2e.ts',
  'tests/evaluation-dependencies.e2e.ts',
  'tests/evaluation-endpoint.e2e.ts',
  'tests/evaluation-offline.e2e.ts',
  'tests/evaluation-report.e2e.ts',
  'tests/forge-archive.e2e.ts',
  'tests/format-cache.e2e.ts',
  'tests/independent-review.e2e.ts',
  'tests/jev-choice.e2e.ts',
  'tests/jev-privacy.e2e.ts',
  'tests/jev-selection.e2e.ts',
  'tests/local-e2e-gate.e2e.ts',
  'tests/local-verification.e2e.ts',
  'tests/main-compatibility-gate.e2e.ts',
  'tests/merge-checks.e2e.ts',
  'tests/ocr-action.e2e.ts',
  'tests/pack-cache.e2e.ts',
  'tests/pack-toolchain.e2e.ts',
  'tests/pre-commit.e2e.ts',
  'tests/quality-checks.e2e.ts',
  'tests/readme-consistency.e2e.ts',
  'tests/readme-generation.e2e.ts',
  'tests/release-immutable.e2e.ts',
  'tests/release-plan.e2e.ts',
  'tests/release-readme-version.e2e.ts',
  'tests/release-version-sync.e2e.ts',
  'tests/release.e2e.ts',
  'tests/research-evidence.e2e.ts',
  'tests/retro-install-env.e2e.ts',
  'tests/retro-output-bounds.e2e.ts',
  'tests/review-behavior-cli.e2e.ts',
  'tests/review-calibration.e2e.ts',
  'tests/review-candidate-resilience.e2e.ts',
  'tests/review-cards.e2e.ts',
  'tests/review-confidence.e2e.ts',
  'tests/review-diagnosis.e2e.ts',
  'tests/review-evidence.e2e.ts',
  'tests/review-holdout.e2e.ts',
  'tests/review-input-budget.e2e.ts',
  'tests/review-meter-resilience.e2e.ts',
  'tests/review-metric-samples.e2e.ts',
  'tests/review-metrics-journeys.e2e.ts',
  'tests/review-observations.e2e.ts',
  'tests/review-policy.e2e.ts',
  'tests/review-position.e2e.ts',
  'tests/review-quality.e2e.ts',
  'tests/reviewer-queue.e2e.ts',
  'tests/standards-cli.e2e.ts',
  'tests/standards.e2e.ts',
  'tests/test-selection-and-prove.e2e.ts',
  'tests/tarball-entry.e2e.ts',
  'tests/task-telemetry.e2e.ts',
  'tests/tla-extensions.e2e.ts',
  'tests/tla.e2e.ts',
  'tests/topology.e2e.ts',
  'tests/user-release-notes.e2e.ts',
  'tests/verification-cancellation.e2e.ts',
  'tests/verification.e2e.ts',
  'tests/verifier-identity.e2e.ts',
  'tests/verify-live-process-cleanup.e2e.ts',
  'tests/wiki.e2e.ts',
  'tests/windows-process-batch.e2e.ts',
  'tests/workspace-nested-git.e2e.ts',
  'tests/workspace-state.e2e.ts',
  'tests/worktree.e2e.ts',
];

const root = resolve(import.meta.dirname, '..');
const infraSet = new Set(INFRA_FILES);
enforceLocalE2eGate();
const mode = process.argv[2];

function main(): number {
  const missingInfra = INFRA_FILES.filter((file) => !existsSync(resolve(root, file)));
  if (missingInfra.length > 0) {
    process.stderr.write('INFRA_FILES 中的文件已不存在，请同步更新 scripts/e2e-product.ts：\n' + missingInfra.join('\n') + '\n');
    return 2;
  }
  const allTests = globSync('tests/**/*.e2e.ts', { cwd: root })
    .map((file) => file.replaceAll('\\', '/'))
    .sort();
  const selected = mode === 'infra' ? allTests.filter((file) => infraSet.has(file)) : allTests.filter((file) => !infraSet.has(file));
  if (mode !== undefined && mode !== 'infra') {
    process.stderr.write('未知模式：' + mode + '（仅支持省略参数运行产品测试，或传入 infra 运行基础设施测试）\n');
    return 2;
  }
  if (selected.length === 0) {
    process.stderr.write('选中的测试文件为空，拒绝以 0 用例静默通过。\n');
    return 2;
  }
  const label = mode === 'infra' ? 'infra' : 'product';
  process.stderr.write(`[test:${label}] 共 ${selected.length} 个文件（logic + fast 隔离，仅作内循环反馈，发版全量由远端执行）\n`);
  const result = spawnSync(
    process.execPath,
    ['scripts/dev-runtime.ts', 'node', 'scripts/e2e-run.ts', '--target', 'logic', '--fast', '--output', `.e2e/${label}`, ...selected],
    { cwd: root, stdio: 'inherit', timeout: 1_800_000, windowsHide: true },
  );
  if (result.error) {
    process.stderr.write(String(result.error) + '\n');
    return 1;
  }
  return result.status ?? 1;
}

process.exitCode = main();
