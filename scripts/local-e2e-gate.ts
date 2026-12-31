export const LOCAL_E2E_GATE_EXIT_CODE = 78;

export function localE2eAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.DSH_LOCAL_E2E === '1') return true;
  return env.CI === 'true' && env.GITHUB_ACTIONS === 'true';
}

export function enforceLocalE2eGate(entry: string): void {
  if (localE2eAllowed()) return;
  console.error(
    `LOCAL_E2E_BLOCKED (${entry})：按仓库规则，本机禁止运行 E2E 测试、test:product、test:infra、test:changed 或 prove-fix；日常验证由 GitHub Actions 远端增量执行，全量 E2E 仅在发版前由 publish.yml 在远端执行。如主人明确要求本机复现，请显式设置环境变量 DSH_LOCAL_E2E=1 后重试。`,
  );
  process.exit(LOCAL_E2E_GATE_EXIT_CODE);
}
