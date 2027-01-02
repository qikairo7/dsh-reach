export const DSH_COMPATIBILITY = {
  host: '@deepseek-ai/dsh',
  baseline: '0.4.0-rc.2',
  cordis: ['4.3.0', '4.3.1-alpha.1', '4.3.1-alpha.3'],
  targets: ['0.4.1-alpha.1'],
  peers: ['@deepseek-ai/dsh-credentials', '@deepseek-ai/dsh-tool-web', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-web'],
} as const;

export const DSH_COMPATIBILITY_VERSIONS = [DSH_COMPATIBILITY.baseline, ...DSH_COMPATIBILITY.targets] as const;
