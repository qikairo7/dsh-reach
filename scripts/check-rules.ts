import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MANIFEST_BLOCK_END,
  MANIFEST_BLOCK_START,
  RULE_MANIFEST,
  renderManifestBlock,
  renderManifestJson,
} from '../config/rule-manifest.ts';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

export function ruleManifestProblems(root = ROOT): string[] {
  const problems: string[] = [];
  const normalizeTable = (text: string) =>
    text
      .split('\n')
      .filter((line) => line.trim().length > 0 && !/^[\s|:-]+$/u.test(line))
      .map((line) =>
        line
          .split('|')
          .map((cell) => cell.trim())
          .filter((_, index, arr) => index > 0 && index < arr.length - 1)
          .join('|'),
      )
      .join('\n');
  const agentsPath = resolve(root, 'AGENTS.md');
  const jsonPath = resolve(root, 'docs/rule-manifest.json');
  if (existsSync(agentsPath)) {
    const agents = readFileSync(agentsPath, 'utf8').replace(/\r\n/g, '\n');
    const start = agents.indexOf(MANIFEST_BLOCK_START);
    const end = agents.indexOf(MANIFEST_BLOCK_END);
    if (start < 0 || end < start) {
      problems.push('AGENTS.md 缺少规则清单区块标记；修法：运行 node scripts/check-rules.ts --write 生成');
    } else {
      const current = agents.slice(start, end + MANIFEST_BLOCK_END.length);
      if (normalizeTable(current) !== normalizeTable(renderManifestBlock())) {
        problems.push('AGENTS.md 规则清单与 config/rule-manifest.ts 不一致；修法：运行 node scripts/check-rules.ts --write');
      }
    }
  }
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

async function writeAll(root: string) {
  const agentsPath = resolve(root, 'AGENTS.md');
  let agents = readFileSync(agentsPath, 'utf8').replace(/\r\n/g, '\n');
  const start = agents.indexOf(MANIFEST_BLOCK_START);
  const end = agents.indexOf(MANIFEST_BLOCK_END);
  const block = renderManifestBlock();
  if (start >= 0 && end >= start) {
    agents = agents.slice(0, start) + block + agents.slice(end + MANIFEST_BLOCK_END.length);
  } else {
    agents = agents.trimEnd() + '\n\n## 契约规则清单（由 scripts/check-rules.ts 生成，禁止手改）\n\n' + block + '\n';
  }
  const requireFromRepo = createRequire(import.meta.url);
  const prettier = requireFromRepo('prettier') as { format(input: string, options?: Record<string, unknown>): Promise<string> };
  const formatted = await prettier.format(agents, { parser: 'markdown', proseWrap: 'preserve' });
  writeFileSync(agentsPath, formatted, 'utf8');
  writeFileSync(resolve(root, 'docs/rule-manifest.json'), renderManifestJson(), 'utf8');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--write') {
    await writeAll(ROOT);
    console.log('check-rules: wrote AGENTS.md manifest block and docs/rule-manifest.json');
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
