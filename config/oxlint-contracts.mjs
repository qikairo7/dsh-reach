const UNIT_FRAMEWORKS = new Set(['node:test', 'vitest', 'jest', '@jest/globals', 'mocha']);
const BUREAUCRACY_PATTERNS = [
  'green-zone',
  'main-gate',
  'verifyReceipt',
  'review_matches_revision',
  'COVERAGE_THRESHOLDS',
  'coverageThresholdProblems',
];

function sourceOf(node) {
  return node && node.source && typeof node.source.value === 'string' ? node.source.value : '';
}

function checkImport(context, node, value, rule) {
  const raw = typeof context.getFilename === 'function' ? context.getFilename() : context.filename || '';
  const file = raw.replace(/\\/g, '/');
  const isTest = /\/tests\/.*\.(?:ts|tsx|mts|cts|js|jsx)$/.test(file) || /\.e2e\.ts$/.test(file);
  const isServer = /\/src\/(?!client\/).*\.ts$/.test(file);
  if (rule === 'no-unit-tests') {
    if (!isTest) return;
    if (UNIT_FRAMEWORKS.has(value)) {
      context.report({ node, messageId: 'forbidden', data: { detail: '单元测试框架被禁止：' + value } });
      return;
    }
    if (value.includes('scripts/')) {
      context.report({ node, messageId: 'forbidden', data: { detail: '测试不得 import scripts/ 内部实现，请通过子进程调用 CLI' } });
      return;
    }
    const srcMatch = value.match(/src\/(.+)$/);
    if (srcMatch && srcMatch[1] !== 'index.ts' && srcMatch[1] !== 'index') {
      context.report({
        node,
        messageId: 'forbidden',
        data: { detail: '测试只能导入公开入口 src/index.ts，禁止导入内部模块 ' + srcMatch[1] },
      });
    }
    return;
  }
  if (rule === 'cli-process-tests') {
    if (!isTest) return;
    if (value.endsWith('.ts') && value.startsWith('.') && /(?:check-|gate|standards)/.test(value)) {
      context.report({ node, messageId: 'forbidden', data: { detail: '脚本行为验证请使用子进程 CLI，不要 import 检查脚本' } });
    }
    return;
  }
  if (rule === 'server-purity') {
    if (isServer && /^(?:node:)?(?:child_process|worker_threads)(?:\/|$)/.test(value)) {
      context.report({ node, messageId: 'forbidden', data: { detail: '服务端运行时禁止启动子进程或工作线程' } });
    }
    return;
  }
  if (rule === 'no-approval-bureaucracy') {
    const target = isServer || file.includes('/scripts/') || file.includes('/config/');
    if (!target) return;
    for (const pattern of BUREAUCRACY_PATTERNS) {
      if (value.includes(pattern)) {
        context.report({
          node,
          messageId: 'forbidden',
          data: { detail: '禁止使用已废除的审批回执、旧自动绿区合并器或覆盖率门禁：' + pattern },
        });
        return;
      }
    }
  }
}

function makeRule(rule, description) {
  return {
    meta: { type: 'problem', docs: { description }, messages: { forbidden: '契约违规：{{detail}}' } },
    create(context) {
      return {
        ImportDeclaration(node) {
          checkImport(context, node, sourceOf(node), rule);
        },
        ImportExpression(node) {
          checkImport(context, node, sourceOf(node), rule);
        },
      };
    },
  };
}

export default {
  meta: { name: 'dsh-contract', version: '1.0.0' },
  rules: {
    'no-unit-tests': makeRule('no-unit-tests', '禁止单元测试与内部模块导入'),
    'cli-process-tests': makeRule('cli-process-tests', '脚本测试只走子进程 CLI'),
    'server-purity': makeRule('server-purity', '服务端禁止子进程'),
    'no-approval-bureaucracy': makeRule('no-approval-bureaucracy', '禁止审批回执、旧自动绿区合并器与覆盖率门禁回流'),
  },
};
