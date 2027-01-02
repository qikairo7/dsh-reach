function isAgentInstruction(normalized: string): boolean {
  const base = normalized.split('/').at(-1) ?? '';
  if (base === 'CLAUDE.md' || base === 'GEMINI.md' || base === 'AGENTS.md') return true;
  return false;
}

export const ROOT_AGENTS_MAX_LINES = 80;
export const ROOT_AGENTS_MAX_BYTES = 6144;
export const LOCAL_AGENTS_MAX_LINES = 50;
export const REVIEW_MAX_LINES = 60;
export const DOC_MAX_LINES = 500;

export const ALLOWED_AGENT_FILES: ReadonlySet<string> = new Set([
  'AGENTS.md',
  'docs/AGENTS.md',
  'src/AGENTS.md',
  'src/client/AGENTS.md',
  'scripts/AGENTS.md',
]);

export function lineCount(source: string): number {
  return source.split(/\r?\n/u).length - Number(/\r?\n$/u.test(source));
}

export function withFix(location: string, problem: string, fix: string): string {
  return `${location} ${problem}；修法：${fix}`;
}

export function instructionFileProblems(path: string): string[] {
  const normalized = path.replaceAll('\\', '/').replace(/^\.\//u, '');
  const base = normalized.split('/').at(-1) ?? '';
  if (
    /^(?:CLAUDE(?:\.local)?|GEMINI)\.md$/iu.test(base) ||
    /^\.cursorrules$/iu.test(base) ||
    /^AGENTS\.override\.md$/iu.test(base) ||
    /^\.github\/copilot-instructions\.md$/iu.test(normalized) ||
    /(?:^|\/)\.(?:cursor|claude|agents)\/rules\//iu.test(normalized)
  ) {
    return [
      withFix(
        normalized,
        '存在平行或废弃的 AI 规则入口',
        `删除 ${normalized}（执行 git rm ${normalized}），把仍有价值的约束合并进根 AGENTS.md 路由指向的白名单局部 AGENTS.md`,
      ),
    ];
  }
  if (normalized.startsWith('tests/agent-eval/')) return [];
  if (/(?:^|\/)(?:skills|agents)\/[^/]+\/SKILL\.md$/iu.test(normalized) || /^SKILL\.md$/iu.test(base)) {
    return [
      withFix(
        normalized,
        '仓库内跟踪的 SKILL.md 须归入 AGENTS.md 路由文档',
        `若是个人本地技能，请确认目录已被 .gitignore 忽略后移出本仓库（git check-ignore ${normalized}）；若是项目规则，请改写进白名单 AGENTS.md 或 docs/ 短文档`,
      ),
    ];
  }
  if (isAgentInstruction(normalized) && !ALLOWED_AGENT_FILES.has(normalized)) {
    return [
      withFix(
        normalized,
        '规则或技能入口不在白名单内（仅允许根、docs/、src/、src/client/、scripts/ 下的 AGENTS.md）',
        `删除 ${normalized}，把内容整合进对应白名单 AGENTS.md，或在 docs/<主题>.md 编写细则并在根 AGENTS.md 按需阅读表加一行链接`,
      ),
    ];
  }
  return [];
}

export function ruleDocumentProblems(file: string, source: string): string[] {
  const normalized = file.replaceAll('\\', '/');
  const count = lineCount(source);
  if (ALLOWED_AGENT_FILES.has(normalized) || normalized === 'REVIEW.md') {
    const problems: string[] = [];
    const limit =
      normalized === 'AGENTS.md' ? ROOT_AGENTS_MAX_LINES : normalized === 'REVIEW.md' ? REVIEW_MAX_LINES : LOCAL_AGENTS_MAX_LINES;
    if (count > limit) {
      problems.push(
        withFix(
          normalized,
          `超过 ${limit} 行上限（实际 ${count} 行）`,
          '把操作细则移入 docs/ 对应主题文档或局部 AGENTS.md，本文件只保留触发条件、硬边界与相对链接',
        ),
      );
    }
    if (normalized === 'AGENTS.md') {
      const bytes = Buffer.byteLength(source, 'utf8');
      if (bytes > ROOT_AGENTS_MAX_BYTES) {
        problems.push(
          withFix(
            normalized,
            `超过 ${ROOT_AGENTS_MAX_BYTES} 字节上限（实际 ${bytes} 字节）`,
            '把操作细则移入 docs/ 对应主题文档或局部 AGENTS.md，本文件只保留触发条件、硬边界与相对链接',
          ),
        );
      }
    }
    return problems;
  }
  if (!normalized.startsWith('docs/') || !normalized.endsWith('.md')) return [];
  const problems: string[] = [];
  const depth = normalized.slice('docs/'.length).split('/').length - 1;
  if (depth > 1) {
    problems.push(
      withFix(
        normalized,
        '文档目录嵌套超过一层',
        '移动到 docs/<主题>.md 或 docs/<主题>/<子页>.md，保持 docs/ 下最多一层目录且子目录内平铺 .md 文件',
      ),
    );
  }
  if (count > DOC_MAX_LINES) {
    problems.push(
      withFix(normalized, `超过 ${DOC_MAX_LINES} 行上限（实际 ${count} 行）`, '按主题拆分为 docs/<主题>.md 与 docs/<主题>/<子页>.md'),
    );
  }
  const nonHeading = source
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
    .slice(0, 4)
    .join(' ');
  if (!/(?:什么时候读|何时读|时阅读本文|时先读本文|时参阅本文|read this page (?:when|to))/iu.test(nonHeading)) {
    problems.push(
      withFix(
        `${normalized}:1`,
        '首段缺少「什么时候读本文」说明',
        '在标题下方补一句「什么时候读本文：……时阅读本文。」（英文文档写 Read this page when/to …）说明触发场景；生成文档请改对应生成器模板而非手改',
      ),
    );
  }
  return problems;
}
