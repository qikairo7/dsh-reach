import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type CheckItem = {
  name: string;
  state: string;
  bucket: string;
  link: string;
};

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function ghJson(args: string[]): unknown {
  const out = execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
  return JSON.parse(out);
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const prNumber = process.env.PR_NUMBER ?? '';
  if (!/^[^/]+\/[^/]+$/u.test(repo) || !/^\d+$/u.test(prNumber)) {
    throw new Error('Expected GITHUB_REPOSITORY and numeric PR_NUMBER');
  }
  const pr = ghJson([
    'pr',
    'view',
    prNumber,
    '--repo',
    repo,
    '--json',
    'number,title,url,headRefOid,baseRefName,headRefName,state',
  ]) as Record<string, unknown>;
  let checks: CheckItem[] = [];
  try {
    const raw = execFileSync('gh', ['pr', 'checks', prNumber, '--repo', repo, '--json', 'name,state,bucket,link'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });
    checks = JSON.parse(raw) as CheckItem[];
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? '';
    const stdout = (error as { stdout?: string }).stdout ?? '';
    if (stdout.trim().startsWith('[')) checks = JSON.parse(stdout) as CheckItem[];
    else throw new Error(`gh pr checks failed: ${stderr}`);
  }

  execFileSync('git', ['fetch', 'origin', `pull/${prNumber}/head`, '--depth=200'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });
  const diffStat = execFileSync('git', ['diff', '--stat', `origin/${String(pr.baseRefName)}...${String(pr.headRefOid)}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const rows = checks
    .map((item) => {
      const color = item.bucket === 'pass' ? '#1a7f37' : item.bucket === 'fail' ? '#cf222e' : '#9a6700';
      return `<tr><td><a href="${escapeHtml(item.link)}">${escapeHtml(item.name)}</a></td><td style="color:${color};font-weight:600">${escapeHtml(item.state)}</td></tr>`;
    })
    .join('\n');
  const html = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>PR #${escapeHtml(prNumber)} 审查卡片</title>`,
    '<style>body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:960px;margin:32px auto;padding:0 16px;color:#1f2328}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #d1d9e0;padding:8px;text-align:left}pre{background:#f6f8fa;padding:12px;overflow:auto;border-radius:6px}.card{border:1px solid #d1d9e0;border-radius:8px;padding:16px;margin-bottom:20px}</style>',
    '<h1>PR 审查与验证摘要卡片</h1>',
    '<div class="card">',
    `<div><strong>PR:</strong> <a href="${escapeHtml(String(pr.url))}">#${escapeHtml(String(pr.number))} ${escapeHtml(String(pr.title))}</a></div>`,
    `<div><strong>分支:</strong> ${escapeHtml(String(pr.headRefName))} → ${escapeHtml(String(pr.baseRefName))}</div>`,
    `<div><strong>提交 SHA:</strong> <code>${escapeHtml(String(pr.headRefOid))}</code></div>`,
    `<div><strong>生成时间:</strong> ${escapeHtml(new Date().toISOString())}</div>`,
    '</div>',
    '<div class="card"><h2>CI 与集成验证状态</h2>',
    '<table><thead><tr><th>检查项</th><th>状态</th></tr></thead>',
    `<tbody>${rows || '<tr><td colspan="2">暂无检查记录</td></tr>'}</tbody></table></div>`,
    '<div class="card"><h2>变更规模</h2>',
    `<pre>${escapeHtml(diffStat || '无差异')}</pre></div>`,
    '</html>',
  ].join('\n');

  const outDir = resolve(process.env.RUNNER_TEMP ?? '.e2e', 'pr-review-cards');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, `pr-${prNumber}-summary.html`);
  writeFileSync(outPath, html, 'utf8');
  console.log(`pr-review cards written: ${outPath}`);
}

main();
