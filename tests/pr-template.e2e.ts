import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { parse } from 'yaml';

const ROOT = resolve(import.meta.dirname, '..');
const CHECKER = join(ROOT, 'scripts/check-wiki.ts');
const PR_TEMPLATE = join(ROOT, '.github/PULL_REQUEST_TEMPLATE.md');
const TEMPLATE_DIR = join(ROOT, '.github/ISSUE_TEMPLATE');

function runPrCheck(mode: '--pr' | '--pr-template', source: string) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-pr-template-'));
  const file = join(directory, 'pull-request.md');
  try {
    writeFileSync(file, source);
    return spawnSync(process.execPath, [CHECKER, mode, file], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test.describe('PR 模板与议题表单契约', { platforms: ['node'], tags: ['integration', 'governance'] }, () => {
  test('仓库模板通过真实模板检查且关键决策可解析', () => {
    const result = runPrCheck('--pr-template', readFileSync(PR_TEMPLATE, 'utf8'));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
  });

  test('真实填写的 PR 正文无需复制模板指令即可通过 --pr 检查', () => {
    const body = [
      '### 问题与预期',
      '',
      '公开入口在特定输入下返回错误，预期返回已有结果。',
      '',
      '### 方案与影响',
      '',
      '- 问题：边界输入触发失败。',
      '- 方案：收窄校验并保留既有错误语义。',
      '- 验证证据：定向行为测试通过。',
      '- 未覆盖范围：未验证桌面端。',
      '- 安全与权限边界、兼容性和受影响调用方：无新增权限。',
      '',
      '### 风险与回退',
      '',
      '- 安全、权限、凭据、出网、费用与持久数据影响：无。',
      '- 回滚条件与恢复步骤：还原本次提交。',
      '- 版本与兼容证据：未发版。',
      '- 未发生的副作用：无。',
      '',
      '### 审查要求',
      '',
      '常规审查，无敏感变更。',
      '',
      '### 验证结果',
      '',
      'Node 定向测试通过，未运行桌面端。',
    ].join('\n');
    expect(body).not.toContain('每个独立意图对应一个可独立审查的提交并注明 SHA');
    const result = runPrCheck('--pr', body);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
  });

  test('缺少审查章节或 PR 自述边界时失败', () => {
    const source = readFileSync(PR_TEMPLATE, 'utf8');
    const missingHeading = runPrCheck('--pr', source.replace('### 风险与回退', ''));
    expect(missingHeading.status).toBe(1);
    expect(missingHeading.stderr).toContain('missing 风险与回退');
    const selfApproval = runPrCheck('--pr-template', source.replace('PR 自述只作待核声明，不得作为批准', 'PR 自述可作为批准'));
    expect(selfApproval.status).toBe(1);
    expect(selfApproval.stderr).toContain('missing PR 自述不得作为批准');
  });

  test('关键决策超过五条或反向核查被削弱时失败', () => {
    const source = readFileSync(PR_TEMPLATE, 'utf8');
    const extraDecisions = Array.from({ length: 5 }, (_, index) => `- 决策${index + 1}｜备选${index + 1}｜单向门`).join('\n');
    const tooMany = runPrCheck('--pr-template', `${source}\n${extraDecisions}\n`);
    expect(tooMany.status).toBe(1);
    expect(tooMany.stderr).toContain('关键决策超过 5 条');
    const weakened = runPrCheck('--pr-template', source.replace('反向核查阈值、默认值、静默降级、权限边界和验证削弱', '按需抽查'));
    expect(weakened.status).toBe(1);
    expect(weakened.stderr).toContain('missing 审查者反向核查');
  });

  test('Issue Forms 可解析、类型标签正确且只链接现有资料', () => {
    const forms = readdirSync(TEMPLATE_DIR)
      .filter((name) => name.endsWith('.yml') && name !== 'config.yml')
      .map((name) => ({ name, data: parse(readFileSync(join(TEMPLATE_DIR, name), 'utf8')) as Record<string, unknown> }));
    const byName = new Map(forms.map(({ name, data }) => [name, data]));
    expect(byName.get('bug_report.yml')).toMatchObject({ type: 'bug', labels: ['缺陷'] });
    expect(byName.get('feature_request.yml')).toMatchObject({ type: 'feature', labels: ['功能'] });
    expect(byName.get('task.yml')).toMatchObject({ type: 'task' });
    expect(byName.get('question.yml')).toMatchObject({ labels: ['提问'] });
    expect(byName.get('question.yml')?.type).toBeUndefined();
    const config = parse(readFileSync(join(TEMPLATE_DIR, 'config.yml'), 'utf8')) as {
      contact_links?: { url?: string }[];
    };
    const urls = [
      ...forms.flatMap(({ data }) => JSON.stringify(data).match(/https:\/\/github\.com\/qikairo7\/dsh-reach\/[^"\\\s)]+/gu) ?? []),
      ...(config.contact_links ?? []).flatMap(({ url }) => (url ? [url] : [])),
    ];
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url).not.toContain('/wiki');
      const path = url.replace('https://github.com/qikairo7/dsh-reach/blob/main/', '');
      if (path === url) expect(url).toBe('https://github.com/qikairo7/dsh-reach/security/advisories/new');
      else expect(existsSync(join(ROOT, path))).toBe(true);
    }
  });
});
