import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { PR_BODY_SCRIPT, ROOT, makeRepo, runNode, writeJson, type RepoFixture } from './support/pr-review-fixtures.ts';

interface BodyReport {
  decision: string;
  problems: string[];
  body_requires_manual_review: boolean;
  manual_review_required: boolean;
  merge_authorized: boolean;
}

const source = [{ filename: 'notes/guide.md', status: 'modified' }];

function inspect(fixture: RepoFixture, body: string, files = source, user?: Record<string, unknown>) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-pr-decisions-'));
  try {
    const pr = join(directory, 'pr.json');
    const changed = join(directory, 'files.json');
    const output = join(directory, 'report.json');
    const sha = fixture.shas[0]!;
    writeJson(pr, {
      number: 17,
      state: 'open',
      draft: false,
      body,
      head: { sha },
      base: { sha },
      ...(user === undefined ? {} : { user }),
    });
    writeJson(changed, files);
    const result = runNode(PR_BODY_SCRIPT, [
      '--repo',
      fixture.repo,
      '--trusted-base',
      sha,
      '--pr-json',
      pr,
      '--files-json',
      changed,
      '--output',
      output,
    ]);
    return { result, report: JSON.parse(readFileSync(output, 'utf8')) as BodyReport };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function declarations(fixture: RepoFixture, risk = '未知') {
  return [`风险分类：${risk}`, `审查头：${fixture.shas[0]!}`, '审查决策：PASS'].join('\n');
}

test.describe('真实 PR 正文关键决策校验', { platforms: ['node'], tags: ['integration', 'governance'] }, () => {
  const fixture = makeRepo([{ 'notes/guide.md': 'guide\n' }]);
  test.afterAll(() => rmSync(fixture.repo, { recursive: true, force: true }));

  test('非空三字段与一至五条合法结构通过，不授予合并资格，也不宣称理解语义', () => {
    const row = (index: number, gate = '双向门') =>
      `- 保留第${index}项有界选择｜采用另一项实现，代价：需迁移（可回退）｜${gate}：依据、代价与回退均已记录。`;
    for (const reversal of ['单向门', '双向门', '单向门：依据与代价', '双向门: explanation']) {
      const { result, report } = inspect(fixture, `${declarations(fixture)}\n### 关键决策\n${row(1, reversal)}`);
      expect(result.status, result.stderr).toBe(0);
      expect(report.problems.filter((problem) => problem.includes('key-decision'))).toEqual([]);
      expect(report.decision).toBe('MANUAL_REVIEW');
      expect(report.body_requires_manual_review).toBe(true);
      expect(report.manual_review_required).toBe(true);
      expect(report.merge_authorized).toBe(false);
    }
    const five = Array.from({ length: 5 }, (_, index) => row(index + 1)).join('\n');
    const { result, report } = inspect(fixture, `${declarations(fixture)}\n关键决策：\n${five}`);
    expect(result.status, result.stderr).toBe(0);
    expect(report.problems.filter((problem) => problem.includes('key-decision'))).toEqual([]);
  });

  test('超过五条、缺失、空字段、占位文本和无效门型进入问题报告并阻断人工确认', () => {
    const valid = '- 决策甲｜备选乙｜双向门：可回退，代价是迁移。';
    const invalid = [
      ['key-decisions-exceed-five', Array.from({ length: 6 }, (_, index) => `- 决策${index + 1}｜备选乙｜双向门：可回退。`).join('\n')],
      ['key-decisions-missing', declarations(fixture)],
      ['key-decisions-missing', `${declarations(fixture)}\n关键决策：\n`],
      ['key-decision-malformed', `${declarations(fixture)}\n关键决策：\n- ｜备选乙｜双向门：理由`],
      ['key-decision-malformed', `${declarations(fixture)}\n关键决策：\n- 决策甲｜｜双向门：理由`],
      ['key-decision-malformed', `${declarations(fixture)}\n关键决策：\n- 决策甲｜备选乙｜`],
      ['key-decision-malformed', `${declarations(fixture)}\n关键决策：\n- 决策甲｜备选乙｜双向门：`],
      ['key-decision-malformed', `${declarations(fixture)}\n关键决策：\n- 决策甲｜备选乙｜前向门：理由`],
      ['key-decision-malformed', `${declarations(fixture)}\n关键决策：\n${valid}｜附加字段`],
      ['key-decision-malformed', `${declarations(fixture)}\n关键决策：\n- 填写决策｜填写备选｜双向门：填写依据、代价与影响`],
    ];
    for (const [problem, body] of invalid) {
      const { result, report } = inspect(fixture, body);
      expect(result.status, problem).toBe(1);
      expect(report.problems, problem).toContain(problem);
      expect(report.body_requires_manual_review, problem).toBe(true);
      expect(report.merge_authorized, problem).toBe(false);
      expect(report.problems, problem).not.toContain('declared_risk_below_trusted');
    }
  });

  test('裸标题章节中的非法项和超限项不得被合法行遮蔽', () => {
    const valid = '- 决策甲｜备选乙｜双向门：可回退，存在迁移代价。';
    const malformed = ['- 残缺决策｜只有两字段', '- 决策甲｜备选乙｜前向门：理由', '- 决策甲｜备选乙｜双向门：理由｜附加字段'];
    for (const row of malformed) {
      const mixed = inspect(fixture, `${declarations(fixture)}\n### 关键决策\n${valid}\n${row}`);
      expect(mixed.result.status, row).toBe(1);
      expect(mixed.report.problems, row).toEqual(['key-decision-malformed']);
      expect(mixed.report.body_requires_manual_review, row).toBe(true);
      expect(mixed.report.merge_authorized, row).toBe(false);
    }
    const five = Array.from({ length: 5 }, (_, index) => `- 决策${index + 1}｜备选乙｜双向门：可回退，存在迁移代价。`).join('\n');
    const over = inspect(fixture, `${declarations(fixture)}\n### 关键决策\n${five}\n${malformed[0]}`);
    expect(over.result.status).toBe(1);
    expect(over.report.problems).toEqual(['key-decision-malformed', 'key-decisions-exceed-five']);
    expect(over.report.body_requires_manual_review).toBe(true);
    expect(over.report.merge_authorized).toBe(false);
    const sixth = inspect(fixture, `${declarations(fixture)}\n### 关键决策\n${five}\n${valid}`);
    expect(sixth.result.status).toBe(1);
    expect(sixth.report.problems).toEqual(['key-decisions-exceed-five']);
    expect(sixth.report.body_requires_manual_review).toBe(true);
  });

  test('真实 PR 模板的说明和后续章节不误伤，占位行仍被拒绝', () => {
    const template = readFileSync(join(ROOT, '.github/PULL_REQUEST_TEMPLATE.md'), 'utf8');
    const raw = inspect(fixture, template);
    expect(raw.result.status).toBe(1);
    expect(raw.report.problems).toContain('key-decision-malformed');
    expect(raw.report.problems).not.toContain('key-decisions-exceed-five');
    const filled = template
      .replace('- 填写决策｜填写备选｜双向门：填写依据、代价与影响', '- 保留现有政策｜改写全部合并规则｜双向门：迁移与回退已记录。')
      .replace('风险分类：绿区 / 未知 / 高风险 / R3（按可信基准复算填写，PR 自述不构成授权）', '风险分类：未知')
      .replace('审查头：填写当前 head 的完整 40 位提交 SHA', `审查头：${fixture.shas[0]!}`)
      .replace('审查决策：PASS / FAIL / INCOMPLETE / STALE（仅记录独立审查结果）', '审查决策：INCOMPLETE');
    const completed = inspect(fixture, filled);
    expect(completed.result.status, completed.result.stderr).toBe(0);
    expect(completed.report.problems).toEqual([]);
    expect(completed.report.body_requires_manual_review).toBe(true);
    expect(completed.report.merge_authorized).toBe(false);
  });

  test('普通绿区文档和围栏示例不被误伤，缺失或损坏的声明不清空既有问题', () => {
    const green = [{ filename: 'docs/guide.md', status: 'modified' }];
    const { result, report } = inspect(fixture, declarations(fixture, '绿区'), green);
    expect(result.status, result.stderr).toBe(0);
    expect(report.problems).toEqual([]);
    expect(report.body_requires_manual_review).toBe(false);
    const prose = [
      declarations(fixture),
      '- 普通列表：讨论方案、代价和取舍，| 以及 ASCII 竖线。',
      '关键决策：',
      '```markdown',
      '- 示例｜仅作示例｜第3种门：不是实际决策',
      '```',
      '- 保留有界行为｜改用另一种行为｜双向门：可在后续版本回退。',
      '关键决策：这里不是新增章节，而是讨论记录。',
    ].join('\n');
    const mixed = inspect(fixture, `${prose}\n\n审查决策：FAIL`);
    expect(mixed.report.problems.filter((problem) => problem.startsWith('review-decision'))).toEqual(['review-decision-ambiguous']);
    expect(mixed.report.problems.filter((problem) => problem.includes('key-decision'))).toEqual([]);
    expect(mixed.result.status).toBe(1);
    expect(mixed.report.body_requires_manual_review).toBe(true);
  });

  test('作者身份不新增豁免或权限，缺失和错误决策仍进入人工复核', () => {
    const bot = { login: 'dependabot[bot]', type: 'Bot' };
    const absent = inspect(fixture, declarations(fixture), source, bot);
    expect(absent.result.status).toBe(1);
    expect(absent.report.problems).toContain('key-decisions-missing');
    expect(absent.report.merge_authorized).toBe(false);
    const malformed = inspect(fixture, `${declarations(fixture)}\n关键决策：\n- 决策甲｜备选乙｜双向门：理由｜附加`, source, bot);
    expect(malformed.result.status).toBe(1);
    expect(malformed.report.problems).toContain('key-decision-malformed');
    expect(malformed.report.merge_authorized).toBe(false);
  });
});
