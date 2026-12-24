import type { CheckSnapshot } from './native-collect.ts';
import { UI_SMOKE_CHECK } from './native-gates.ts';
import type { Snapshot } from './native-model.ts';
import { type artifactPlan, plannedNames } from './native-plan.ts';

type Plan = ReturnType<typeof artifactPlan>;
type Smoke = { label: string; link: string };

function markdownText(value: string) {
  return value
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim()
    .replace(/[!#%&()*+:<>@[\\\]^_{}|~\x60]/gu, (char) => '&#' + char.charCodeAt(0) + ';');
}

function section(text: string, title: string) {
  const sections = text.split(/^#{2,3} +(.+?) *$/gmu);
  const index = sections.findIndex((entry, i) => i % 2 === 1 && entry === title);
  return index < 0 ? '' : sections[index + 1].trim();
}

const labels = new Map([
  ['success', '通过'],
  ['failure', '失败'],
  ['timed_out', '超时'],
  ['cancelled', '取消'],
  ['skipped', '跳过'],
  ['action_required', '需要处理'],
  ['startup_failure', '启动失败'],
  ['neutral', '无结论'],
  ['stale', '过期'],
  ['queued', '排队中'],
  ['requested', '已请求'],
  ['in_progress', '进行中'],
  ['waiting', '等待中'],
  ['pending', '待定'],
  ['missing', '未找到记录'],
  ['invalid', '无法核实'],
]);
const failed = (code: string) => ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(code);

function status(s: Snapshot, result: CheckSnapshot, smoke: Smoke, showUi: boolean) {
  if (s.local) return '本地预览';
  if (failed(s.conclusion) || result.rows.some((row) => failed(row.conclusion)) || (showUi && ['失败', '超时'].includes(smoke.label)))
    return '检查失败';
  if (
    result.rows.some((row) => ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(row.status)) ||
    (showUi && smoke.label.startsWith('待定'))
  )
    return '检查进行中';
  if (
    s.conclusion !== 'success' ||
    !result.complete ||
    !result.rows.length ||
    (showUi &&
      (smoke.label !== '通过' ||
        !result.rows.some((row) => row.name === UI_SMOKE_CHECK && row.url.startsWith(smoke.link.split('/attempts/')[0] + '/job/')))) ||
    result.rows.some((row) => row.status !== 'completed' || row.conclusion !== 'success')
  )
    return '检查不完整';
  return '检查通过';
}

export function reviewSections(
  s: Snapshot,
  plan: Plan,
  result: CheckSnapshot,
  smoke: Smoke,
  links: ReadonlyMap<string, string> = new Map(),
) {
  if (!s.local && (typeof s.checks !== 'string' || !s.checks.trim())) throw new Error('缺少检查记录');
  const root = 'https://github.com/' + s.repo;
  const showUi = result.rows.some((row) => row.name === UI_SMOKE_CHECK);
  const title = status(s, result, smoke, showUi);
  const body = s.body.replaceAll('\r', '');
  const issue = /^Closes #([1-9]\d{0,9})[ \t]*$/mu.exec(body)?.[1];
  const evidence = section(body, '验收证据')
    .split('\n')
    .flatMap((line) => {
      const match = /^- \[[xX]\] (A[1-9]\d* .+)$/u.exec(line);
      return match ? [markdownText(match[1])] : [];
    });
  const codeReview = /^- (独立子代理代码审查 [^\n]*)$/mu.exec(section(body, '验证'))?.[1];
  const count = s.files.reduce((sum, file) => ({ plus: sum.plus + file.additions, minus: sum.minus + file.deletions }), {
    plus: 0,
    minus: 0,
  });
  const run = root + '/actions/runs/' + s.runId + '/attempts/' + s.attempt;
  const names = plannedNames(plan).map((name) => {
    const href = links.get(name);
    return href ? '[' + name + '](' + href + ')' : name;
  });
  const limits = [
    ...(s.pageBytes ? ['[dsh-page-bytes]: #' + s.pageBytes] : []),
    ...Object.entries(s.htmlLimits ?? {})
      .sort()
      .map(([kind, limit]) => '[dsh-' + kind + '-bytes]: #' + limit),
  ];
  const header = [
    '# Review Summary',
    '',
    '## ' + title,
    '',
    s.files.some((file) => file.countsKnown === false)
      ? '- ' + s.total + ' 条变更路径，Git 目录中的重命名可能分别列出旧路径和新路径。'
      : '- ' + s.total + ' 个文件，+' + count.plus + ' −' + count.minus,
    '',

    s.local
      ? '本地比较，未读取线上检查或在办 PR。'
      : '[PR #' +
        s.number +
        '](' +
        root +
        '/pull/' +
        s.number +
        ')' +
        (issue ? ' · [工单 #' + issue + '](' + root + '/issues/' + issue + ')' : '') +
        ' · [第 ' +
        s.attempt +
        ' 次检查](' +
        run +
        ')',
    '',
    '- 基线 ' + s.base + ' → 提交 ' + s.sha,
    '',
    ...(limits.length ? [...limits, ''] : []),
    '本次产物 · ' + names.join(' · '),
    '',
  ];
  const overview = [
    '## 变更内容',
    '',
    markdownText(section(body, '变更') || s.title || '未提供变更说明'),
    '',
    '## 审查重点',
    '',
    markdownText(section(body, '风险与回退') || '未说明，须核实。'),
    '',
  ];
  const checks: string[] = [];
  if (!s.local) {
    const uiLink = smoke.link ? '[' + smoke.label + '](' + smoke.link + ')' : '无法核实';
    checks.push(
      '| 检查 | 当前结果 |',
      '| --- | --- |',
      ...result.rows
        .filter((row) => row.name !== UI_SMOKE_CHECK)
        .map(
          (row) => '| [' + markdownText(row.name) + '](' + row.url + ') | ' + (labels.get(row.conclusion || row.status) ?? '未知') + ' |',
        ),
      '| UI Smoke | ' + (showUi ? uiLink : '未触发') + ' |',
      '',
    );
    const ui = result.rows.find((row) => row.name === UI_SMOKE_CHECK);
    if (ui && (ui.status !== 'completed' || ui.conclusion !== 'success'))
      checks.push('UI 作业记录 · ' + (labels.get(ui.conclusion || ui.status) ?? '未知'), '');
  }
  const notes = [
    '## 验收记录（PR 自报）',
    '',
    ...evidence.map((item) => '- ' + item),
    ...(evidence.length === 0 ? ['未提供逐项记录。'] : []),
    '',
    codeReview ? markdownText(codeReview) : '未附独立子代理代码审查记录。',
    '',
    '## 未测范围',
    '',
    markdownText(section(body, '未测范围') || '未说明，须核实。'),
  ];
  const receipt = s.local ? [] : [s.checks];
  return {
    full: [...header, ...overview, ...checks, ...notes, ...(s.local ? [] : ['']), ...receipt].join('\n'),
    core: [...header, ...checks, ...receipt].join('\n').trimEnd(),
    details: [...overview, ...notes].join('\n'),
  };
}

export function reviewSummary(...args: Parameters<typeof reviewSections>) {
  return reviewSections(...args).full;
}
