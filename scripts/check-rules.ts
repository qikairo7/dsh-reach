import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULE_MANIFEST, renderManifestJson } from '../config/rule-manifest.ts';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

export function ruleManifestProblems(root = ROOT): string[] {
  const problems: string[] = [];
  const jsonPath = resolve(root, 'docs/rule-manifest.json');
  if (!existsSync(jsonPath) || readFileSync(jsonPath, 'utf8').replace(/\r\n/g, '\n') !== renderManifestJson()) {
    problems.push('docs/rule-manifest.json 与 config/rule-manifest.ts 不一致；修法：运行 node scripts/check-rules.ts --write');
  }

  const seen = new Set<string>();
  const oxlintConfig = JSON.parse(readFileSync(resolve(root, '.oxlintrc.json'), 'utf8')) as {
    rules?: Record<string, unknown>;
    jsPlugins?: unknown[];
  };
  for (const rule of RULE_MANIFEST) {
    if (seen.has(rule.id)) problems.push(`规则 ID 重复：${rule.id}`);
    seen.add(rule.id);
    const target = resolve(root, rule.location);
    if (!existsSync(target)) {
      problems.push(`规则 ${rule.id} 的执行器不存在：${rule.location}；修法：修正 config/rule-manifest.ts 的 location`);
      continue;
    }
    const source = readFileSync(target, 'utf8');
    if (!source.includes(rule.anchor)) {
      problems.push(`规则 ${rule.id} 的锚点 "${rule.anchor}" 在执行器 ${rule.location} 中不存在；修法：对齐锚点或同步更新清单`);
    }
    if (rule.enforcement === 'lint') {
      const key = `dsh-contract/${rule.anchor}`;
      if (oxlintConfig.rules?.[key] !== 'error') {
        problems.push(`规则 ${rule.id} 对应的 oxlint 规则 ${key} 未在 .oxlintrc.json 启用为 error；修法：将 ${key} 设为 "error"`);
      }
    }
  }
  return problems;
}

function writeManifest(root: string) {
  writeFileSync(resolve(root, 'docs/rule-manifest.json'), renderManifestJson(), 'utf8');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--write') {
    writeManifest(ROOT);
    console.log('check-rules: wrote docs/rule-manifest.json');
  } else {
    const problems = ruleManifestProblems(ROOT);
    if (problems.length > 0) {
      console.error('rule-manifest check failed:\n' + problems.join('\n'));
      process.exitCode = 1;
    } else {
      console.log(`rule-manifest check passed (${RULE_MANIFEST.length} rules).`);
    }
  }
}
