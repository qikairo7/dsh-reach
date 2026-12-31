import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isRedLinePath } from '../green-zone.ts';
import {
  assertRepo,
  collectCheckRuns,
  collectCollision,
  collectCommitsAndPatches,
  collectE2eSnapshots,
  fetchPullFiles,
  fetchPullRequest,
  ghJson,
  resolvePullRequestNumber,
  verifySnapshot,
} from './collect.ts';
import { escapeHtml } from './html.ts';
import { reviewEvidence } from './evidence.ts';
import { diagnoseRun } from './diagnose.ts';
import { renderAll, renderSummary } from './render.ts';
import type { RenderContext } from './model.ts';

interface PrArtifactResponse {
  readonly number?: number;
}

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
  'path',
  'rect',
  'circle',
  'line',
  'polyline',
  'polygon',
]);

function closeOpenTags(html: string): string {
  const stack: string[] = [];
  const re = /<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/gu;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const raw = match[0];
    const tag = (match[1] ?? '').toLowerCase();
    if (tag === 'meta' || tag === 'link') continue;
    if (VOID_TAGS.has(tag)) continue;
    if (raw.endsWith('/>')) continue;
    if (raw.startsWith('</')) {
      const idx = stack.lastIndexOf(tag);
      if (idx >= 0) stack.length = idx;
    } else {
      stack.push(tag);
    }
  }
  return `${html}${stack
    .reverse()
    .map((tag) => `</${tag}>`)
    .join('')}`;
}

function payloadBytes(type: string, body: string, sha: string): number {
  return Buffer.byteLength(JSON.stringify({ type, body, commit_oid: sha }), 'utf8');
}

function compactHtml(html: string, maxPayloadBytes: number, sha: string): string {
  let current = html;
  const tail = '</body></html>';
  for (let round = 0; round < 60 && payloadBytes('embedded_html', current, sha) > maxPayloadBytes; round += 1) {
    const nextPre = current.replace(/<pre class="patch"><code>([\s\S]*?)<\/code><\/pre>/gu, (full, inner: string) => {
      const divs = inner.match(/<div\b[\s\S]*?<\/div>/gu) ?? [];
      if (divs.length <= 10) return full;
      return `<pre class="patch"><code>${divs.slice(0, Math.max(5, Math.floor(divs.length / 2))).join('')}</code></pre>`;
    });
    if (payloadBytes('embedded_html', nextPre, sha) <= maxPayloadBytes) return nextPre;
    const bodyIdx = nextPre.indexOf(tail);
    const inner = bodyIdx > 0 ? nextPre.slice(0, bodyIdx) : nextPre;
    const sectionCut = inner.lastIndexOf('</section>');
    const detailsCut = inner.lastIndexOf('</details>');
    const cut = Math.max(sectionCut, detailsCut);
    const target = cut > Math.floor(inner.length * 0.25) ? cut + 10 : Math.max(1000, Math.floor(inner.length * 0.75));
    current = `${closeOpenTags(inner.slice(0, target))}\n${tail}\n`;
  }
  return current;
}

type ArtifactUploader = (endpoint: string, options: { method?: string; input?: unknown; version?: boolean }) => PrArtifactResponse;

export async function publishCard(
  repo: string,
  prNumber: number,
  sha: string,
  name: string,
  type: 'embedded_html' | 'generic',
  body: string,
  outDir: string,
  fileName: string,
  dryRun: boolean,
  uploader: ArtifactUploader = (endpoint, options) => ghJson<PrArtifactResponse>(endpoint, options),
): Promise<string> {
  let text = type === 'embedded_html' ? compactHtml(body, 1_850_000, sha) : body;
  while (type === 'generic' && payloadBytes(type, text, sha) > 1_850_000 && text.length > 1000) {
    text = `${text.slice(0, Math.floor(text.length * 0.8))}\n\n（内容已按体积预算精简）\n`;
  }
  writeFileSync(join(outDir, fileName), text, 'utf8');
  const payload = { type, body: text, commit_oid: sha };
  if (dryRun) {
    console.log(`[dry-run] ${name} (${type}): ${payloadBytes(type, text, sha)} payload bytes`);
    return `https://github.com/${repo}/pull/${prNumber}/artifacts/preview`;
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const res = uploader(`repos/${repo}/pulls/${prNumber}/artifacts/${encodeURIComponent(name)}`, {
        method: 'PUT',
        version: true,
        input: payload,
      });
      console.log(`Published PR artifact ${name} (#${res.number ?? '?'}, ${payloadBytes(type, text, sha)} payload bytes)`);
      return res.number ? `https://github.com/${repo}/pull/${prNumber}/artifacts/${res.number}` : '';
    } catch (error) {
      const status = (error as { status?: number }).status ?? 0;
      console.warn(
        `PR artifact ${name} upload attempt ${attempt + 1} failed (status=${status}): ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`,
      );
      if (attempt === 3) throw new Error(`PR artifact ${name} upload failed after 4 attempts`, { cause: error });
      const smallerBudget = Math.max(20_480, Math.floor(text.length * 0.5));
      if (type === 'embedded_html') {
        text = compactHtml(text, smallerBudget, sha);
      } else {
        text = `${text.slice(0, Math.max(500, smallerBudget - 500))}\n\n（内容已精简）\n`;
      }
      payload.body = text;
      writeFileSync(join(outDir, fileName), text, 'utf8');
    }
  }
  throw new Error(`PR artifact ${name} upload failed after 4 attempts`);
}

async function upsertStickyComment(repo: string, prNumber: number, sha: string, body: string, runUrl: string): Promise<void> {
  const existing = ghJson<Array<{ id: number; body?: string }>>(`repos/${repo}/issues/${prNumber}/comments?per_page=100`);
  const found = existing.find((c) => typeof c.body === 'string' && c.body.includes('<!-- dsh-reach-pr-review -->'));
  const commentBody = `${body}\n\n<!-- dsh-reach-pr-review -->\n提交 \`${sha}\`${runUrl ? ` · [运行记录](${runUrl})` : ''}\n`;
  if (found) {
    ghJson(`repos/${repo}/issues/comments/${found.id}`, { method: 'PATCH', input: { body: commentBody } });
    console.log(`Updated sticky PR comment #${found.id}`);
  } else {
    ghJson(`repos/${repo}/issues/${prNumber}/comments`, { method: 'POST', input: { body: commentBody } });
    console.log('Created sticky PR comment');
  }
}

async function main(): Promise<void> {
  const repo = assertRepo(process.env.REPO || 'qikairo7/dsh-reach');
  const dryRun = process.env.DRY_RUN === '1';
  const outDir = resolve(
    process.env.OUT_DIR || (process.env.RUNNER_TEMP ? join(process.env.RUNNER_TEMP, 'pr-review-cards') : join(tmpdir(), 'pr-review-cards')),
  );
  mkdirSync(outDir, { recursive: true });

  const explicitPr = process.env.PR_NUMBER || process.env.WORKFLOW_RUN_PR_NUMBER;
  const prNumber = resolvePullRequestNumber(repo, explicitPr, process.env.HEAD_SHA);
  const pr = fetchPullRequest(repo, prNumber);
  if (pr.draft || pr.state !== 'open') {
    console.log('Skipping draft or closed pull request.');
    return;
  }
  const headSha = pr.headSha;
  if (process.env.TRIGGER_RUN_ID && process.env.HEAD_SHA !== headSha) {
    console.log(`Trigger head ${process.env.HEAD_SHA} advanced to ${headSha}; rendering cards for current PR head into artifacts.`);
  }
  const filesInitial = fetchPullFiles(repo, prNumber);
  if (pr.changedFiles !== filesInitial.length || !filesInitial.length) throw new Error('Incomplete PR file list.');
  const { commits, files } = collectCommitsAndPatches(pr, filesInitial, repo);
  const paths = files.flatMap((f) => (f.previousFilename ? [f.previousFilename, f.filename] : [f.filename]));
  paths.push(...(process.env.REVIEW_PATHS ?? '').split(/\r?\n/u).filter(Boolean));
  const evidence = reviewEvidence(pr.baseSha, headSha, paths);
  const { head, main } = collectE2eSnapshots(repo, pr, evidence.mergeBase);
  if (
    process.env.TRIGGER_RUN_ID &&
    (head.runId !== Number(process.env.TRIGGER_RUN_ID) || head.runAttempt !== Number(process.env.TRIGGER_ATTEMPT))
  ) {
    console.log(`E2E trigger ${process.env.TRIGGER_RUN_ID} superseded by run ${head.runId}; rendering cards with latest snapshots.`);
  }
  const collision = collectCollision(repo, pr, files);
  const checks = collectCheckRuns(repo, headSha);
  const failures = new Set<number>();
  for (const check of checks) {
    if (check.status !== 'completed' || !['failure', 'timed_out'].includes(check.conclusion)) continue;
    const id = check.url.match(/\/actions\/runs\/(\d+)(?:\/|$)/u)?.[1];
    if (id && check.url.startsWith(`https://github.com/${repo}/actions/runs/`)) failures.add(Number(id));
  }
  function verifyReview() {
    const current = fetchPullRequest(repo, prNumber);
    if (
      current.state !== pr.state ||
      current.headRepo !== pr.headRepo ||
      current.headRef !== pr.headRef ||
      current.headSha !== headSha ||
      current.baseSha !== pr.baseSha ||
      current.changedFiles !== pr.changedFiles ||
      current.baseRef !== pr.baseRef
    )
      throw new Error('PR changed during review.');
    verifySnapshot(repo, head);
    verifySnapshot(repo, main);
  }

  const serverUrl = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const runId = process.env.GITHUB_RUN_ID || '';
  const runUrl = runId ? `${serverUrl}/${repo}/actions/runs/${runId}` : '';

  const baseCtx: RenderContext = {
    repo,
    pr,
    files,
    commits,
    isRedLinePath,
    head,
    main,
    collision,
    checks,
    runUrl,
  };
  const cards = renderAll(baseCtx);
  verifyReview();
  const links: Record<string, string> = {};
  links.visual = await publishCard(repo, prNumber, headSha, '变更概览', 'embedded_html', cards.visual, outDir, 'visual-diff.html', dryRun);
  links.behavior = await publishCard(
    repo,
    prNumber,
    headSha,
    '行为对比',
    'embedded_html',
    cards.behavior,
    outDir,
    'behavior-diff.html',
    dryRun,
  );
  links.tour = await publishCard(repo, prNumber, headSha, '代码导览', 'embedded_html', cards.tour, outDir, 'code-tour.html', dryRun);
  links.collision = await publishCard(
    repo,
    prNumber,
    headSha,
    '冲突检测',
    'embedded_html',
    cards.collision,
    outDir,
    'pr-collision-detector.html',
    dryRun,
  );

  const diagnosis: string[] = [];
  for (const id of Array.from(failures).slice(0, 3)) {
    try {
      diagnosis.push(...diagnoseRun(repo, id, headSha));
    } catch {
      diagnosis.push(`运行 #${id} 的诊断证据不可用，需核对运行状态与读取权限。`);
    }
  }
  if (failures.size > 3) diagnosis.push('其余失败运行未展开。');
  const notes = [
    `merge-base ${evidence.mergeBase} → head ${headSha}`,
    ...[main, head].map(
      (s) =>
        `${s === main ? '合并基点' : '当前提交'} · ${s.runId ? `run ${s.runId} / attempt ${s.runAttempt}` : '无运行'}${s.summary ? '' : ' · 缺少匹配的 E2E 产物'}`,
    ),
    ...evidence.lines,
    ...diagnosis,
  ];
  const summary = [
    renderSummary(baseCtx, collision, links),
    '',
    '## 审查证据',
    '',
    ...notes.map((line) => '    ' + line.replace(/[\r\n]/gu, ' ')),
  ].join('\n');
  verifyReview();
  writeFileSync(join(outDir, 'review-evidence.json'), JSON.stringify({ schemaVersion: 1, scope: evidence.scope }, null, 2) + '\n');
  links.summary = await publishCard(repo, prNumber, headSha, '审查摘要', 'generic', summary, outDir, 'review-summary.md', dryRun);

  if (dryRun) {
    console.log(`[dry-run] summary preview (${summary.length} chars) saved to ${join(outDir, 'review-summary.md')}`);
    return;
  }
  const cardList = [
    ['审查摘要', links.summary],
    ['变更概览', links.visual],
    ['行为对比', links.behavior],
    ['代码导览', links.tour],
    ['冲突检测', links.collision],
  ]
    .filter((pair) => Boolean(pair[1]))
    .map(([label, url]) => `[${label}](${url})`)
    .join(' · ');
  const e2eLine = head.summary ? `E2E 快照 ${head.summary.passed}/${head.summary.executed} 通过` : 'E2E 快照待生成';
  const collisionLine = collision.items.length > 0 ? `与 ${collision.items.length} 个开放 PR 有文件重叠` : '无开放 PR 文件级重叠';
  const commentBody = [
    '## PR 审查产物卡片已更新',
    '',
    cardList || '卡片已写入本次工作流 Artifacts，可下载查看。',
    '',
    `- ${escapeHtml(e2eLine)}${head.coverage ? `，行覆盖率 ${head.coverage.lines.pct}%` : ''}`,
    `- 冲突检测：${collisionLine}`,
    `- 变更规模：${files.length} 个文件，红线文件 ${files.filter((f) => isRedLinePath(f.filename) || (f.previousFilename && isRedLinePath(f.previousFilename))).length} 个`,
  ].join('\n');
  verifyReview();
  await upsertStickyComment(repo, prNumber, headSha, commentBody, runUrl);
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exitCode = 1;
  });
}
