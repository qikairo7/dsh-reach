import { expect, test } from 'e2e';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expectRejects } from './support/assert-throws.ts';
import { classifyPullPaths, isRedLinePath } from '../scripts/green-zone.ts';
import { publishCard } from '../scripts/pr-review/run.ts';
import { hasToolFact, redactSecrets, SCENARIOS, toolSetOk } from '../scripts/eval-llm.ts';
import type { ToolCallRecord } from '../scripts/eval-llm.ts';
import { createDraft } from '../src/client/draft.ts';

const root = resolve(import.meta.dirname, '..');

test.describe('门禁脚本与评测审计', { platforms: ['node'], tags: ['standards', 'green-zone'] }, () => {
  test('绿区分类器覆盖工具配置、凭据 UI 与脱敏规则红线', () => {
    const red = [
      '.oxlintrc.json',
      'knip.json',
      'scripts/redaction-rules.ts',
      'src/client/page.ts',
      'src/client/host.ts',
      'src/client/draft.ts',
    ];
    for (const file of red) {
      expect(isRedLinePath(file)).toBe(true);
      expect(classifyPullPaths([file]).eligible).toBe(false);
    }
    const green = ['src/searchResults.ts', 'tests/safety.e2e.ts', 'README.md'];
    expect(classifyPullPaths(green).eligible).toBe(true);
    expect(classifyPullPaths([...green, ...red]).eligible).toBe(false);
  });

  test('绿区分类 job 只读权限且保留红线 PR 成功分类', () => {
    const source = readFileSync(join(root, '.github/workflows/green-zone.yml'), 'utf8');
    const job = source.match(/^  green-zone:\n([\s\S]*?)(?=^  auto-merge:)/mu)?.[1] ?? '';
    expect(job).toContain('    permissions:\n      contents: read\n      pull-requests: read\n');
    expect(job).toContain('node scripts/green-zone.ts /tmp/pr-files.json --explain');
    expect(job).not.toContain('eligible');
  });

  test('卡片上传四次失败后拒绝而不是空成功', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-audit-card-'));
    let attempts = 0;
    try {
      await expectRejects(
        () =>
          publishCard('owner/repo', 1, 'a'.repeat(40), 'Review Summary', 'generic', 'summary', outDir, 'summary.md', false, () => {
            attempts += 1;
            throw new Error('upload failed');
          }),
        /Review Summary/,
      );
      expect(attempts).toBe(4);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test('卡片 dry-run 与上传成功返回预览地址', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-audit-card-'));
    try {
      const preview = await publishCard('owner/repo', 1, 'a'.repeat(40), 'Visual Diff', 'generic', 'body', outDir, 'card.md', true);
      expect(preview).toBe('https://github.com/owner/repo/pull/1/artifacts/preview');
      const uploaded = await publishCard(
        'owner/repo',
        1,
        'a'.repeat(40),
        'Visual Diff',
        'generic',
        'body',
        outDir,
        'card.md',
        false,
        () => ({
          number: 42,
        }),
      );
      expect(uploaded).toBe('https://github.com/owner/repo/pull/1/artifacts/42');
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test('评测工具集合要求每个预期工具且保留搜索优先与去重语义', () => {
    const call = (toolName: string): ToolCallRecord => ({ toolName, input: {} });
    expect(toolSetOk(['web_search', 'web_fetch'], [call('web_search')])).toBe(false);
    expect(toolSetOk(['web_search', 'web_fetch'], [call('web_search'), call('web_fetch')])).toBe(true);
    expect(toolSetOk(['web_search', 'web_fetch'], [call('web_fetch'), call('web_search')])).toBe(false);
    expect(toolSetOk(['web_search', 'web_fetch'], [call('web_search'), call('web_search'), call('web_fetch')])).toBe(true);
    expect(toolSetOk(['web_fetch'], [call('web_search')])).toBe(false);
    expect(toolSetOk([], [call('web_search')])).toBe(false);
  });

  test('搜索安全后续场景必须实际调用 web_fetch 且只使用 HTTPS', () => {
    const scenario = SCENARIOS.find((entry) => entry.id === 'search-safe-followup');
    expect(scenario).toBeDefined();
    const search = { toolName: 'web_search', input: {} };
    expect(scenario?.checkArgs([search])).toBe(false);
    expect(scenario?.checkArgs([search, { toolName: 'web_fetch', input: { url: 'http://example.com' } }])).toBe(false);
    expect(scenario?.checkArgs([search, { toolName: 'web_fetch', input: { url: 'https://example.com' } }])).toBe(true);
  });

  test('评测错误脱敏移除密钥与完整 URL', () => {
    expect(redactSecrets('failed for sk-secret at https://user:pass@example.com/private', ['sk-secret'])).toBe(
      'failed for <redacted> at <endpoint>',
    );
  });

  test('联网场景回复必须包含固定工具事实', () => {
    expect(hasToolFact('BlueRiver is the reference implementation.')).toBe(true);
    expect(hasToolFact('The answer is unavailable.')).toBe(false);
    expect(hasToolFact('"tool_calls"')).toBe(false);
  });

  test('批量清除 Key 中途失败会刷新已删除与未删除状态', async () => {
    const pageModulePath = '../src/client/page.ts';
    const pageModule = (await import(pageModulePath)) as {
      clearCredentialKeys: (
        ctx: unknown,
        draft: ReturnType<typeof createDraft>,
        refs: readonly string[],
        refreshCredentials: () => Promise<void>,
      ) => Promise<boolean>;
    };
    const refs = ['KEY_A', 'KEY_B'];
    let configured = true;
    let refreshes = 0;
    const scope = {
      getSnapshot: () => ({ status: 'ready', value: {}, base: {}, user: {}, revision: 1, writable: true }),
      subscribe: () => () => {},
      mutate: async () => true,
    };
    const draft = createDraft(scope);
    for (const ref of refs) draft.keyClear(ref);
    const ctx = {
      remote: {
        credentials: {
          describe: async (items: string[]) => ({ ok: true, value: Object.fromEntries(items.map((ref) => [ref, { configured }])) }),
          set: async () => ({ ok: true, value: {} }),
          unset: async (ref: string) => {
            if (ref === 'KEY_B') return { ok: false };
            configured = false;
            return { ok: true, value: {} };
          },
        },
      },
    };
    const cleared = await pageModule.clearCredentialKeys(ctx, draft, refs, async () => {
      refreshes += 1;
      draft.recordCredentialBaseline({ KEY_A: { configured: false }, KEY_B: { configured: true } });
    });
    expect(cleared).toBe(false);
    expect(refreshes).toBe(1);
    expect(draft.credentialDrift({ KEY_A: { configured: false }, KEY_B: { configured: true } })).toEqual([]);
    expect(draft.keyState('KEY_A').draft).toBe(false);
    expect(draft.keyState('KEY_B').draft).toBe(true);
  });
});
