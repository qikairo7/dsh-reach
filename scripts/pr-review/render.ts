import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { CoverageData, E2eSnapshot, FileChange, RenderContext } from './model.ts';
import { cardHeader, deltaText, escapeHtml, externalLink, formatMs, pageDocument, shortSha } from './html.ts';

export interface RenderedCards {
  readonly visual: string;
  readonly behavior: string;
  readonly tour: string;
  readonly collision: string;
  readonly summary: string;
}

const MAX_TOUR_BYTES = 840_000;

function statusPill(status: string): string {
  const map: Record<string, { label: string; cls: string }> = {
    passed: { label: '通过', cls: 'pill green' },
    success: { label: '通过', cls: 'pill green' },
    failed: { label: '失败', cls: 'pill red' },
    failure: { label: '失败', cls: 'pill red' },
    skipped: { label: '跳过', cls: 'pill' },
    cancelled: { label: '取消', cls: 'pill amber' },
    completed: { label: '已完成', cls: 'pill' },
  };
  const item = map[status] ?? { label: status || '进行中', cls: 'pill amber' };
  return `<span class="${item.cls}">${escapeHtml(item.label)}</span>`;
}

interface Chapter {
  readonly title: string;
  readonly note: string;
  readonly match: (file: string) => boolean;
}

const CHAPTERS: readonly Chapter[] = [
  {
    title: '运行时与路由',
    note: '插件入口、自动路由回退、额度与健康状态',
    match: (f) => f.startsWith('src/') && !f.startsWith('src/providers/') && !f.startsWith('src/client/'),
  },
  { title: '外部搜索与抓取来源', note: '各家 provider 客户端与直连 HTTP 抓取', match: (f) => f.startsWith('src/providers/') },
  {
    title: '设置界面与前端资源',
    note: '用户在 DSH 设置页看到的界面与静态资源',
    match: (f) => f.startsWith('src/client/') || f.startsWith('assets/'),
  },
  { title: 'E2E 行为验收', note: '公开外部行为与安全不变量测试', match: (f) => f.startsWith('tests/') || f === 'e2e.config.ts' },
  { title: 'AEL 设计约束', note: '机器可验证的意图、不变量与符号契约', match: (f) => f.startsWith('.ael/') },
  { title: 'CI 与发布工作流', note: 'PR 门禁、自动合并与 npm 发布流水线', match: (f) => f.startsWith('.github/') },
  { title: '工程与门禁脚本', note: '仓库白名单、0 注释、打包与发布脚本', match: (f) => f.startsWith('scripts/') },
  {
    title: '依赖与工程配置',
    note: '依赖清单、锁文件、构建与覆盖率阈值配置',
    match: (f) =>
      f.startsWith('config/') ||
      f.startsWith('tsconfig') ||
      f === 'package.json' ||
      f === 'pnpm-lock.yaml' ||
      f === 'pnpm-workspace.yaml' ||
      f === 'tsdown.config.ts',
  },
  {
    title: '协议、许可证与自述门面',
    note: 'README 门面、许可证与社区说明',
    match: (f) => /^(README|LICENSE|CONTRIBUTING|THIRD_PARTY|TRADEMARKS|SECURITY)/u.test(f),
  },
];

function renderPatch(patch: string, maxLines: number): string {
  const lines = patch.split(/\r?\n/u);
  const shown = lines.slice(0, maxLines);
  const html = shown
    .map((line) => {
      const cls =
        line.startsWith('+') && !line.startsWith('+++')
          ? 'add'
          : line.startsWith('-') && !line.startsWith('---')
            ? 'del'
            : line.startsWith('@@')
              ? 'hunk'
              : '';
      return `<div class="${cls}">${escapeHtml(line || ' ')}</div>`;
    })
    .join('');
  const extra =
    lines.length > maxLines ? `<div class="hunk">… 已折叠其余 ${lines.length - maxLines} 行，完整 diff 见 Files changed</div>` : '';
  return `<pre class="patch"><code>${html}${extra}</code></pre>`;
}

export function renderTour(ctx: RenderContext): string {
  const { pr, files, isRedLinePath } = ctx;
  const redCount = files.filter((f) => isRedLinePath(f.filename) || (f.previousFilename && isRedLinePath(f.previousFilename))).length;
  const groups = new Map<string, { chapter: Chapter | { title: string; note: string }; items: FileChange[] }>();
  for (const chapter of CHAPTERS) groups.set(chapter.title, { chapter, items: [] });
  groups.set('其他文件', { chapter: { title: '其他文件', note: '未归入上述模块的文件变更' }, items: [] });
  for (const file of files) {
    const chapter = CHAPTERS.find((c) => c.match(file.filename));
    const key = chapter ? chapter.title : '其他文件';
    groups.get(key)?.items.push(file);
  }
  let budget = MAX_TOUR_BYTES;
  const sections: string[] = [];
  for (const { chapter, items } of groups.values()) {
    if (items.length === 0) continue;
    const plus = items.reduce((a, f) => a + f.additions, 0);
    const minus = items.reduce((a, f) => a + f.deletions, 0);
    const blocks = items.map((f) => {
      const red = isRedLinePath(f.filename) || (f.previousFilename && isRedLinePath(f.previousFilename));
      const badge = red ? '<span class="pill red">红线</span>' : '<span class="pill green">绿区</span>';
      const statusLabel = { added: '新增', modified: '修改', removed: '删除', renamed: '重命名' }[f.status] ?? f.status;
      const perFileLines = budget < 240_000 ? 25 : budget < 450_000 ? 45 : 90;
      const body = f.patch
        ? renderPatch(f.patch, perFileLines)
        : `<p class="muted">无文本 diff（二进制文件、纯重命名或超出 API patch 上限）。</p>`;
      const prev = f.previousFilename ? `<span class="muted">（原路径 <code>${escapeHtml(f.previousFilename)}</code>）</span>` : '';
      return `<details class="stop"><summary class="stop-title"><span class="pill">${escapeHtml(statusLabel)}</span><code>${escapeHtml(f.filename)}</code><span class="muted">+${f.additions} −${f.deletions}</span>${badge}</summary><div class="pad">${prev}${body}</div></details>`;
    });
    const section = `<section class="card stack"><div class="row between"><h2>${escapeHtml(chapter.title)}</h2><div class="row"><span class="pill">${items.length} 个文件</span><span class="up">+${plus}</span><span class="down">−${minus}</span></div></div><p class="muted">${escapeHtml(chapter.note)}</p><div class="stack">${blocks.join('')}</div></section>`;
    sections.push(section);
    budget -= section.length;
  }
  const commits = ctx.commits.length
    ? `<section class="card stack"><h2>提交记录（${ctx.commits.length}）</h2><ul class="clean">${ctx.commits
        .slice(0, 30)
        .map((c) => `<li><code>${escapeHtml(c.slice(0, 120))}</code></li>`)
        .join('')}</ul></section>`
    : '';
  const head = cardHeader(
    'Code Tour',
    `按模块导览：${pr.title}`,
    `共 ${files.length} 个变更文件，${files.length > 0 ? `+${files.reduce((a, f) => a + f.additions, 0)} −${files.reduce((a, f) => a + f.deletions, 0)}` : '无文件变更'}。点开任意文件查看改动片段。`,
    `<span class="pill ${redCount > 0 ? 'red' : 'green'}">红线文件 ${redCount}</span><span class="pill green">绿区文件 ${files.length - redCount}</span>`,
  );
  return pageDocument('Code Tour', pr.title, pr.headSha, pr.baseSha, ctx.repo, pr.number, `${head}${sections.join('')}${commits}`);
}

function coverageRow(label: string, head?: { pct: number }, main?: { pct: number }): string {
  if (!head)
    return `<tr><td>${escapeHtml(label)}</td><td class="muted">未采集</td><td>${main ? `${main.pct}%` : '—'}</td><td class="muted">—</td></tr>`;
  const delta = main ? head.pct - main.pct : 0;
  return `<tr><td>${escapeHtml(label)}</td><td><strong>${head.pct}%</strong></td><td>${main ? `${main.pct}%` : '—'}</td><td>${main ? deltaText(delta, 2, '%') : '<span class="muted">无基线</span>'}</td></tr>`;
}

function transitionRows(head: E2eSnapshot, main: E2eSnapshot): string {
  const executed = (snapshot: E2eSnapshot) =>
    new Map(
      snapshot.results
        .filter((r) => r.selected && (r.status === 'passed' || r.status === 'failed'))
        .map((r) => [`${r.target} · ${r.key}`, r]),
    );
  const mainMap = executed(main);
  const headMap = executed(head);
  if (!mainMap.size || !headMap.size)
    return '<section class="card"><p class="muted">缺少实际执行的用例结果，无法比较两个提交。</p></section>';
  const added: string[] = [];
  const fixed: string[] = [];
  const regressed: string[] = [];
  const removed: string[] = [];
  for (const [key, h] of headMap) {
    const m = mainMap.get(key);
    if (!m) added.push(key);
    else {
      if (m.status === 'failed' && h.status === 'passed') fixed.push(key);
      if (m.status === 'passed' && h.status === 'failed') regressed.push(key);
    }
  }
  for (const key of mainMap.keys()) if (!headMap.has(key)) removed.push(key);
  const group = (title: string, items: string[], cls: string) =>
    items.length
      ? `<section class="card stack"><div class="row between"><h3>${escapeHtml(title)}</h3><span class="pill ${cls}">${items.length}</span></div><ul class="clean">${items
          .slice(0, 20)
          .map((k) => `<li>${escapeHtml(k)}</li>`)
          .join('')}</ul></section>`
      : '';
  const parts = [
    group('修复（未通过 → 通过）', fixed, 'green'),
    group('回归（通过 → 未通过）', regressed, 'red'),
    group('本次新增执行的用例', added, ''),
    group('本次未选中执行（基线执行过）', removed, ''),
  ];
  const combined = parts.filter(Boolean).join('');
  if (combined) return combined;
  return `<section class="card"><p>两个提交中同名、同目标的已执行用例状态一致。用例名称相同无法证明输入相同。</p></section>`;
}

export function renderBehavior(ctx: RenderContext): string {
  const { pr, head, main } = ctx;
  const hs = head.summary;
  const ms = main.summary;
  const hc = head.coverage as CoverageData | null;
  const mc = main.coverage as CoverageData | null;
  const runLink = (snap: E2eSnapshot, label: string) =>
    snap.runUrl ? externalLink(snap.runUrl, `${label} run #${snap.runId}`) : escapeHtml(`${label} 运行不可用`);
  const tableRows = (items: typeof head.results) =>
    items
      .slice(0, 90)
      .map((r) => `<tr><td>${escapeHtml(r.key)}</td><td>${statusPill(r.status)}</td><td>${escapeHtml(formatMs(r.durationMs))}</td></tr>`)
      .join('');
  const evidenceCards = head.evidence
    .map(
      (e) =>
        `<div class="card stack"><strong>${escapeHtml(e.name)}</strong><span class="muted">页面标题：${escapeHtml(e.title || '—')}</span>${
          e.modelRequestCount !== null
            ? `<span>模型调用轮次：${e.modelRequestCount}</span>`
            : e.requestCount !== null
              ? `<span>观测请求数：${e.requestCount}</span>`
              : ''
        }${e.hosts.length ? `<span class="muted">涉及域名：${escapeHtml(e.hosts.join('、'))}</span>` : ''}</div>`,
    )
    .join('');
  const headPassDelta = hs && ms ? hs.passed - ms.passed : 0;
  const runtimeFiles = ctx.files.filter((file) => file.filename.startsWith('src/') && !file.filename.startsWith('src/client/'));
  const publicChanges = runtimeFiles.filter((file) => {
    const name = file.filename.split('/').pop() ?? '';
    return /^(?:index|host|catalog|settings|errors|roles|routing|routingPolicy|providerRunner|quota|credentials|keyring|http|cloudPolicy)\.ts$/u.test(
      name,
    );
  });
  const apiRows = publicChanges.length
    ? publicChanges
        .map((file) => {
          const exportedSymbols = (added: boolean) =>
            [
              ...file.patch.matchAll(
                added
                  ? /^[+]\s*export\s+(?:async\s+)?(?:const|function|class|interface|type)\s+([A-Za-z_$][\w$]*)/gmu
                  : /^[-]\s*export\s+(?:async\s+)?(?:const|function|class|interface|type)\s+([A-Za-z_$][\w$]*)/gmu,
              ),
            ]
              .map((match) => match[1])
              .filter((value): value is string => value !== undefined);
          const added = exportedSymbols(true);
          const removed = exportedSymbols(false);
          const url = `https://github.com/${ctx.repo}/blob/${pr.headSha}/${file.filename}`;
          const changes = [...added.map((symbol) => `+ ${symbol}`), ...removed.map((symbol) => `− ${symbol}`)];
          return `<tr><td>${externalLink(url, file.filename)}</td><td>${changes.length ? changes.slice(0, 8).map(escapeHtml).join('<br>') : '实现或内部依赖变更'}</td><td><span class="pill amber">需核对调用方</span></td></tr>`;
        })
        .join('')
    : `<tr><td colspan="3"><span class="ok">本 PR 未直接修改公开入口、设置、凭据、出网或路由模块。</span></td></tr>`;
  const changedTests = ctx.files.filter((file) => file.filename.startsWith('tests/'));
  const gapFiles = runtimeFiles.filter((file) => {
    const stem = (file.filename.split('/').pop() ?? '').replace(/\.ts$/u, '');
    return !changedTests.some((test) => test.filename.toLowerCase().includes(stem.toLowerCase()));
  });
  const gapHtml = gapFiles.length
    ? `<section class="card stack"><h2>测试覆盖提示</h2><p class="muted">以下运行时文件没有同名的测试文件改动。这只是审查提示，不代表缺少覆盖；请结合公开行为用例确认。</p><ul class="clean">${gapFiles
        .slice(0, 20)
        .map((file) => `<li><code>${escapeHtml(file.filename)}</code></li>`)
        .join('')}</ul></section>`
    : runtimeFiles.length > 0
      ? `<section class="card"><h2>测试覆盖提示</h2><p class="ok">运行时改动均有同名测试文件变更；覆盖是否充分仍需查看行为断言。</p></section>`
      : `<section class="card"><h2>测试覆盖提示</h2><p class="muted">本 PR 没有运行时源码改动。</p></section>`;
  const mainDurations = new Map(
    main.results.filter((r) => r.selected && r.status === 'passed').map((r) => [`${r.target} · ${r.key}`, r.durationMs]),
  );
  const perfRows = head.results
    .filter((result) => result.selected && result.status === 'passed')
    .map((result) => {
      const baseline = mainDurations.get(`${result.target} · ${result.key}`) ?? 0;
      const delta = result.durationMs - baseline;
      const ratio = baseline > 0 ? delta / baseline : 0;
      return { result, baseline, delta, ratio };
    })
    .filter((row) => row.baseline >= 50 && row.delta >= 50 && row.ratio >= 0.2)
    .sort((left, right) => right.delta - left.delta)
    .slice(0, 12);
  const perfHtml = perfRows.length
    ? `<div class="table-wrap"><table><thead><tr><th>用例</th><th>合并基点</th><th>当前 PR</th><th>增加</th></tr></thead><tbody>${perfRows
        .map(
          (row) =>
            `<tr><td>${escapeHtml(row.result.key)}</td><td>${escapeHtml(formatMs(row.baseline))}</td><td>${escapeHtml(formatMs(row.result.durationMs))}</td><td><span class="pill amber">+${escapeHtml(formatMs(row.delta))} · +${Math.round(row.ratio * 100)}%</span></td></tr>`,
        )
        .join(
          '',
        )}</tbody></table></div><p class="muted">仅提示达到“基线至少 50ms、增加至少 50ms 且至少 20%”的共同通过用例。E2E 耗时受机器与并发影响，不替代性能基准测试。</p>`
    : `<section class="card"><h2>性能耗时对比</h2><p class="ok">共同执行的通过用例中，没有达到“基线至少 50ms、增加至少 50ms 且至少 20%”提示阈值的项目。该筛选不替代性能基准测试。</p></section>`;
  const body = [
    cardHeader(
      'Behavior Diff',
      '外部行为与覆盖率对比',
      '对比本 PR 与 合并基点的公开行为 E2E 结果、覆盖率与工具运行证据，只读外部可观察产物。',
      `<span class="pill ${hs && hs.failed === 0 ? 'green' : hs ? 'red' : 'amber'}">${hs ? `${hs.passed}/${hs.executed} 通过` : 'E2E 结果待生成'}</span>`,
    ),
    `<section class="card stack"><div class="row between"><h2>E2E 运行对比</h2><div class="row">${runLink(head, '当前')} ${runLink(main, '基线')}</div></div>`,
    `<p class="muted">${escapeHtml(head.note)}</p>`,
    `<div class="table-wrap"><table><thead><tr><th>指标</th><th>当前 PR</th><th>合并基点</th><th>变化</th></tr></thead><tbody>`,
    `<tr><td>通过 / 执行</td><td><strong>${hs ? `${hs.passed} / ${hs.executed}` : '—'}</strong></td><td>${ms ? `${ms.passed} / ${ms.executed}` : '—'}</td><td>${ms && hs ? deltaText(headPassDelta, 0, ' 项') : '<span class="muted">—</span>'}</td></tr>`,
    `<tr><td>失败用例</td><td>${hs ? statusPill(hs.failed === 0 ? 'passed' : 'failed') + ` ${hs.failed}` : '—'}</td><td>${ms ? `${ms.failed}` : '—'}</td><td>${hs && ms ? deltaText(hs.failed - ms.failed, 0, ' 项') : '—'}</td></tr>`,
    coverageRow('行覆盖率', hc?.lines, mc?.lines),
    coverageRow('分支覆盖率', hc?.branches, mc?.branches),
    coverageRow('函数覆盖率', hc?.functions, mc?.functions),
    `</tbody></table></div>`,
    `<p class="muted">口径说明：PR 增量运行经 Jev 筛选非 smoke 用例，执行数与 main 全量不同属正常现象；覆盖率棘轮门禁在全量 main 运行把关。</p></section>`,
    `<section class="card stack"><h2>API 与公共契约影响</h2><p class="muted">根据改动路径和新增、删除导出定位需要审查的契约面，不自动判定兼容性。</p><div class="table-wrap"><table><thead><tr><th>文件</th><th>导出变化</th><th>审查动作</th></tr></thead><tbody>${apiRows}</tbody></table></div></section>`,
    gapHtml,
    `<section class="card stack"><h2>性能耗时对比</h2>${perfHtml}</section>`,
    `<h2>行为迁移</h2>${transitionRows(head, main)}`,
    `<section class="card stack"><h2>本次运行用例明细（logic ${head.results.filter((r) => r.target === 'logic' || r.target === 'node').length} · desktop ${head.results.filter((r) => r.target !== 'logic' && r.target !== 'node').length}）</h2>`,
    head.results.length
      ? `<div class="table-wrap"><table><thead><tr><th>用例</th><th>结果</th><th>耗时</th></tr></thead><tbody>${tableRows(head.results)}</tbody></table></div>`
      : '<p class="muted">暂无可读取的用例结果。</p>',
    `</section>`,
    evidenceCards ? `<section class="stack"><h2>工具与界面运行证据摘要</h2><div class="shot-grid">${evidenceCards}</div></section>` : '',
    `<footer class="muted">提交 ${escapeHtml(shortSha(pr.headSha))} · 基线 ${escapeHtml(shortSha(pr.baseSha))}</footer>`,
  ].join('');
  return pageDocument('Behavior Diff', pr.title, pr.headSha, pr.baseSha, ctx.repo, pr.number, body);
}

function walkPngs(dir: string, out: string[] = []): string[] {
  try {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      try {
        if (statSync(full).isDirectory()) walkPngs(full, out);
        else if (name.endsWith('.png')) out.push(full);
      } catch {}
    }
  } catch {}
  return out;
}

function findPng(root: string, rel: string): string | null {
  if (!rel || !existsSync(root)) return null;
  const direct = join(root, rel);
  if (existsSync(direct)) return direct;
  const suffix = basename(rel);
  const all = walkPngs(root);
  return all.find((f) => basename(f) === suffix) ?? null;
}
function imageDataUri(path: string | null, maxBytes: number): string | null {
  if (!path || !existsSync(path)) return null;
  try {
    const buf = readFileSync(path);
    if (buf.length > maxBytes || buf.length < 24) return null;
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

function groupDistributionSvg(files: readonly FileChange[]): string {
  const buckets = new Map<string, number>();
  for (const item of files) {
    const f = item.filename;
    const top = f.split('/')[0] || f;
    const key = f.startsWith('src/providers/') ? 'src/providers' : f.startsWith('src/client/') ? 'src/client' : top;
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  const rows = [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const max = Math.max(1, ...rows.map((r) => r[1]));
  const height = Math.max(60, rows.length * 26 + 20);
  const bars = rows
    .map(([label, count], i) => {
      const y = 12 + i * 26;
      const w = Math.max(4, Math.round((count / max) * 520));
      return `<text x="0" y="${y + 13}">${escapeHtml(label.slice(0, 26))}</text><rect x="150" y="${y}" width="${w}" height="17" rx="4" fill="#0969da"/><text x="${158 + w}" y="${y + 13}">${count} 文件</text>`;
    })
    .join('');
  return `<svg viewBox="0 0 760 ${height}" width="100%" height="${height}" role="img" aria-label="变更目录分布">${bars}</svg>`;
}

export function renderVisual(ctx: RenderContext): string {
  const { pr, head, main, files } = ctx;
  const pairs: Array<{ name: string; before: string | null; after: string | null }> = [];
  let budget = 420_000;
  for (const ev of head.evidence) {
    if (pairs.length >= 4 || budget < 40_000) break;
    if (!ev.screenshot) continue;
    const afterPath = findPng(head.imagesDir, ev.screenshot);
    const mainEv = main.evidence.find((e) => e.name === ev.name);
    const beforePath = mainEv?.screenshot ? findPng(main.imagesDir, mainEv.screenshot) : null;
    const perShot = Math.min(110_000, Math.floor(budget / 2));
    const before = imageDataUri(beforePath, perShot);
    const after = imageDataUri(afterPath, perShot);
    if (!before && !after) continue;
    budget -= (before?.length ?? 0) + (after?.length ?? 0);
    pairs.push({ name: ev.name, before, after });
  }
  const shotsHtml = pairs.length
    ? `<section class="card stack"><h2>界面与工具证据截图对比</h2><p class="muted">左列为 合并基点，右列为本 PR 当前提交的运行。内嵌为低尺寸预览，完整原图可下载工作流产物查看。</p><div class="stack">${pairs
        .map(
          (p) =>
            `<div class="shot-box"><strong>${escapeHtml(p.name)}</strong><div class="shot-compare"><div><div class="muted">合并基点</div>${p.before ? `<img src="${p.before}" alt="${escapeHtml(p.name)} baseline">` : '<p class="muted">基线无对应截图</p>'}</div><div><div class="muted">本 PR</div>${p.after ? `<img src="${p.after}" alt="${escapeHtml(p.name)} current">` : '<p class="muted">当前运行未产出截图</p>'}</div></div></div>`,
        )
        .join('')}</div></section>`
    : `<section class="card"><h2>界面与工具证据截图</h2><p class="muted">当前未采集到可内嵌的桌面截图（增量筛选未运行桌面用例或截图超出内嵌体积预算）。下方提供变更结构与界面相关文件概览。</p></section>`;
  const uiFiles = files.filter((f) => f.filename.startsWith('src/client/') || f.filename.startsWith('assets/'));
  const uiHtml = uiFiles.length
    ? `<section class="card stack"><h2>界面与视觉资源变更（${uiFiles.length}）</h2><ul class="clean">${uiFiles.map((f) => `<li><code>${escapeHtml(f.filename)}</code> <span class="muted">+${f.additions} −${f.deletions}</span></li>`).join('')}</ul></section>`
    : `<section class="card"><h2>界面与视觉资源变更</h2><p class="ok">本 PR 未修改界面源码（<code>src/client/</code>）或静态资源（<code>assets/</code>）。</p></section>`;
  const body = [
    cardHeader(
      'Visual Diff',
      '视觉与界面变化概览',
      '对比桌面证据截图、界面相关文件改动与目录变更分布。',
      `<span class="pill ${uiFiles.length ? 'amber' : 'green'}">${uiFiles.length ? `界面文件改动 ${uiFiles.length}` : '无界面源码改动'}</span>`,
    ),
    shotsHtml,
    uiHtml,
    `<section class="card stack"><h2>变更文件目录分布</h2><div class="diagram">${groupDistributionSvg(files)}</div></section>`,
  ].join('');
  return pageDocument('Visual Diff', pr.title, pr.headSha, pr.baseSha, ctx.repo, pr.number, body);
}

export function renderCollision(ctx: RenderContext): string {
  const { pr, collision } = ctx;
  const hasOverlap = collision.items.length > 0;
  const itemsHtml = hasOverlap
    ? collision.items
        .map(
          (it) =>
            `<section class="card stack"><div class="row between"><div class="row"><h3>${externalLink(it.url, `PR #${it.number}`)}</h3><span class="muted">${escapeHtml(it.title)}</span></div><div class="row"><span class="pill">${escapeHtml(it.mergeableState)}</span><span class="pill amber">重叠 ${it.overlapFiles.length}</span></div></div><p class="muted">作者：@${escapeHtml(it.author)}</p><div class="row wrap">${it.overlapFiles.map((f) => `<code class="${it.hotFiles.includes(f) ? 'hot-file' : ''}">${escapeHtml(f)}</code>`).join(' ')}</div>${it.hotFiles.length ? `<p class="down">包含 ${it.hotFiles.length} 个高冲突热点文件（CI 工作流、锁文件、配置或 AEL），合并前请提前协调顺序并 rebase/merge main。</p>` : '<p class="muted">重叠均为普通代码或测试文件，注意合并顺序即可。</p>'}</section>`,
        )
        .join('')
    : `<section class="card stack"><h2><span class="ok">未检测到与其他开放 PR 的文件级重叠</span></h2><p class="muted">已检查 ${collision.checkedCount} 个其他开放 PR（仓库当前共 ${collision.totalOpenPrs} 个开放 PR），没有任何两个 PR 改动同一个文件。</p></section>`;
  const body = [
    cardHeader(
      'PR Collision Detector',
      '开放 PR 冲突雷达',
      '扫描仓库当前所有开放 PR 的变更文件清单，与本 PR 的文件路径（含重命名前路径）求交集，标出文件重叠与高冲突热点。',
      `<span class="pill ${hasOverlap ? 'red' : 'green'}">${hasOverlap ? `${collision.items.length} 个 PR 有重叠` : '无文件重叠'}</span>`,
    ),
    `<section class="card stack"><div class="row between"><h2>扫描范围</h2><span class="pill">已检查 ${collision.checkedCount} / ${collision.totalOpenPrs} 个开放 PR</span></div><p class="muted">热点路径包括 .github/workflows/、.ael/、config/、package.json、pnpm-lock.yaml、scripts/check-standards.ts、scripts/green-zone.ts。即使未命中同一文件，不同分支基于旧 main 修改同一模块接口时也建议在合并前更新分支跑完整门禁。${collision.truncated ? '开放 PR 数量超过 30 个，仅检查最近更新的 30 个。' : ''}</p></section>`,
    itemsHtml,
  ].join('');
  return pageDocument('PR Collision Detector', pr.title, pr.headSha, pr.baseSha, ctx.repo, pr.number, body);
}

export function renderSummary(
  ctx: RenderContext,
  _collisionData: RenderContext['collision'],
  cardLinks: Readonly<Record<string, string>>,
): string {
  const { pr, head, collision, checks } = ctx;
  const redFiles = ctx.files.filter((f) => ctx.isRedLinePath(f.filename) || (f.previousFilename && ctx.isRedLinePath(f.previousFilename)));
  const checkRows = checks.length
    ? checks
        .slice(0, 20)
        .map((c) => `| ${c.url ? `[${c.name.replaceAll('|', '\\|')}](${c.url})` : c.name} | ${c.status} | ${c.conclusion || '—'} |`)
        .join('\n')
    : '| 暂无 check runs 记录 | — | — |';
  const links = [
    ['Visual Diff', cardLinks.visual],
    ['Behavior Diff', cardLinks.behavior],
    ['Code Tour', cardLinks.tour],
    ['PR Collision Detector', cardLinks.collision],
  ]
    .filter((entry) => entry[1])
    .map(([label, url]) => `- [${label}](${url})`)
    .join('\n');
  const runLine = ctx.runUrl ? `\n\n[查看生成本摘要的工作流运行](${ctx.runUrl})` : '';
  return [
    '# PR 审查产物摘要',
    '',
    `- 提交：\`${pr.headSha}\` → 基线 \`${pr.baseSha}\`（${pr.baseRef}）`,
    `- 文件变更：${ctx.files.length} 个文件，+${pr.additions} / −${pr.deletions}，红线文件 ${redFiles.length} 个`,
    `- 风险分区：${redFiles.length > 0 ? '红线 PR（需维护者审查合入）' : '绿区候选（须通过确定性检查和 Jev 审查）'}`,
    `- E2E 当前快照：${head.summary ? `${head.summary.passed}/${head.summary.executed} 通过` : '暂未完成/未找到产物'}${head.coverage ? `，行覆盖率 ${head.coverage.lines.pct}%` : ''}`,
    `- 冲突检测：${collision.items.length > 0 ? `${collision.items.length} 个开放 PR 与本 PR 有文件重叠` : `未发现文件级重叠（已检查 ${_collisionData.checkedCount} 个其他开放 PR）`}`,
    '',
    '## 本次审查卡片',
    '',
    links || '- 卡片链接不可用（可打开 Actions 产物压缩包查看 HTML）',
    '',
    '## 当前提交检查状态',
    '',
    '| 检查 | 状态 | 结论 |',
    '| --- | --- | --- |',
    checkRows,
    runLine,
    '',
  ].join('\n');
}

export function renderAll(ctx: RenderContext): Omit<RenderedCards, 'summary'> {
  return {
    visual: renderVisual(ctx),
    behavior: renderBehavior(ctx),
    tour: renderTour(ctx),
    collision: renderCollision(ctx),
  };
}
