import type { Snapshot } from './native-model.ts';
import { escapeHtml, page } from './native-shell.ts';
import { budget, encodedBytes, filePages, splitPages, textPages, type Volume } from './native-volumes.ts';

type EvidenceStatus = '真实观察' | '离线测试' | '未验证';

interface Scenario {
  scene: string;
  before: string;
  after: string;
  evidence: string;
  status: EvidenceStatus;
}

interface SourceLink {
  href: string;
  label: string;
}

interface ScenarioItem {
  scenario: Scenario;
  index: number;
  total: number;
}

type BehaviorSource = 'structured' | 'acceptance' | 'files';

interface BehaviorModel {
  items: ScenarioItem[];
  source: BehaviorSource;
}

interface FieldSpec {
  key: string;
  label: string;
  value: string;
}

interface LinkContext {
  snapshot: Snapshot;
  repo: string | null;
  head: string | null;
  base: string | null;
}

const PATH_RE = /(?:^|[\s(（,，;；:：`])((?:src|e2e|tests|test|docs|config|scripts|assets|references|\.github)\/[^\s|，。；;）)]+)/gu;

const FIELD_CSS = `
.behavior-page{width:100%;color:var(--fg);background:var(--bg);font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:14px;font-weight:500;line-height:1.6}
.behavior-summary-title{flex:1 1 240px;min-width:0;color:var(--fg);font-size:20px;font-weight:600;line-height:1.4;overflow-wrap:anywhere}
.behavior-field{padding:16px}
.behavior-field h2{margin:12px 0 0;color:var(--fg);font-size:20px;font-weight:600;line-height:1.4;overflow-wrap:anywhere}
.behavior-field-value{margin-top:12px;white-space:pre-wrap;overflow-wrap:anywhere}
.behavior-origin{margin:0;padding:0 4px;color:var(--muted)}
.behavior-notice{border-color:var(--danger)}
.behavior-notice p{margin:4px 0 0;color:var(--danger)}
.status-observed{color:var(--success);border-color:var(--success)}
.status-test{color:var(--accent);border-color:var(--accent)}
.status-unverified{color:var(--danger);border-color:var(--danger)}
`;

const CSS =
  FIELD_CSS +
  `
.behavior-browser{display:flex;flex-direction:column;gap:12px}
.behavior-case{padding:0;border:1px solid var(--line);border-radius:6px;background:var(--bg)}
.behavior-case>summary{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;padding:16px;cursor:pointer;list-style:none}
.behavior-case>summary::-webkit-details-marker{display:none}
.behavior-case>summary::before{content:"›";flex:0 0 auto;color:var(--muted);font-size:20px;line-height:1;transition:transform .12s ease}
.behavior-case[open]>summary::before{transform:rotate(90deg)}
.behavior-case[open]>summary{border-bottom:1px solid var(--line)}
.behavior-summary-meta{display:flex;align-items:center;gap:8px;flex:0 0 auto;margin-left:auto}
.behavior-case-body{padding:16px}
.behavior-case h3{margin:0 0 8px;color:var(--muted);font-size:16px;font-weight:500;line-height:1.4}
.behavior-case p{margin:8px 0 0;overflow-wrap:anywhere}
.behavior-compare{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:0}
.behavior-side{min-width:0;padding:12px;border:1px solid var(--line);border-radius:6px;background:var(--subtle)}
.behavior-side-before{border-top:3px solid var(--accent)}
.behavior-side-after{border-top:3px solid var(--success)}
.behavior-side-before h3{color:var(--accent)}
.behavior-side-after h3{color:var(--success)}
.behavior-result{white-space:pre-wrap}
.behavior-evidence{display:flex;gap:8px;align-items:flex-start;margin-top:16px;padding-top:12px;border-top:1px solid var(--line)}
.behavior-evidence>span:last-child{min-width:0;overflow-wrap:anywhere}
.behavior-file-list{display:flex;flex-direction:column;gap:8px;margin:8px 0 0;padding:0;list-style:none}
.behavior-file-list li{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;min-width:0;margin:0}
.behavior-file-list a{flex:0 1 auto;overflow-wrap:anywhere}
.behavior-empty h2{margin-top:12px}
@media (max-width:520px){.behavior-compare{grid-template-columns:1fr}.behavior-case>summary,.behavior-case-body{padding:12px}}
@media (forced-colors:active){.behavior-case,.behavior-side{border-color:CanvasText}.behavior-case>summary:focus-visible{outline-color:Highlight}}
@media (prefers-reduced-motion:reduce){.behavior-case,.behavior-case>summary{transition:none}}
`;

function neutralize(value: string): string {
  return value.replace(/\$\{\{/gu, '${\u200b{');
}

function escapeText(value: string): string {
  return escapeHtml(value).replaceAll('$', '&#36;');
}

function safe(value: string): string {
  return escapeText(value);
}

interface InlinePart {
  text: string;
  code: boolean;
  href?: string;
}

function inlineParts(value: string, context?: LinkContext): InlinePart[] {
  const parts: InlinePart[] = [];
  for (const [index, text] of value.split('`').entries()) {
    const code = index % 2 === 1;
    let cursor = 0;
    if (context) {
      for (const match of text.matchAll(PATH_RE)) {
        const link = sourceLink(context, normalizePath(match[1]));
        if (!link) continue;
        const start = match.index + match[0].length - match[1].length;
        if (start > cursor) parts.push({ text: text.slice(cursor, start), code });
        parts.push({ text: match[1], code, href: link.href });
        cursor = start + match[1].length;
      }
    }
    if (cursor < text.length) parts.push({ text: text.slice(cursor), code });
  }
  return parts;
}

function renderPart(part: InlinePart) {
  const text = escapeText(part.text);
  const content = part.href ? `<a href="${safeUrl(part.href)}">${text}</a>` : text;
  return part.code ? `<code>${content}</code>` : content;
}

function renderInline(value: string, context?: LinkContext) {
  return inlineParts(value, context).map(renderPart).join('');
}

function safeUrl(value: string): string {
  return escapeHtml(value).replaceAll('$', '&#36;');
}

function repository(value: string): string | null {
  const parts = value.split('/');
  if (parts.length !== 2 || parts[0].length > 39 || parts.some((part) => !part || part === '.' || part === '..')) return null;
  return /^[A-Za-z0-9._-]+$/u.test(parts[0]) && /^[A-Za-z0-9._-]+$/u.test(parts[1]) ? value : null;
}

function commit(value: string): string | null {
  return /^[a-f0-9]{40}$/u.test(value) ? value : null;
}

function statusOf(value: string): EvidenceStatus | null {
  if (value === '真实观察' || value === '离线测试' || value === '未验证') return value;
  return null;
}

function statusClass(status: EvidenceStatus): string {
  if (status === '真实观察') return 'status-observed';
  if (status === '离线测试') return 'status-test';
  return 'status-unverified';
}

function sectionLines(body: string, heading: string): string[] {
  const lines = body.replace(/\r\n?/gu, '\n').split('\n');
  const start = lines.findIndex((line) => line.trim().replace(/\s+#+\s*$/u, '') === heading);
  if (start === -1) return [];
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^#{1,6}\s+\S/u.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start + 1, end);
}

function structuredScenarios(body: string): Scenario[] {
  const scenarios: Scenario[] = [];
  for (const line of sectionLines(body, '## 行为对照')) {
    const match = /^\s*-\s+\[([^\]]+)\]\s*(.*)$/u.exec(line);
    if (!match) continue;
    const status = statusOf(match[1].trim());
    if (!status) continue;
    const parts = match[2].split('|').map((part) => part.trim());
    if (status === '未验证' && parts.join('|') === '场景|修改前|修改后|依据') continue;
    if (parts.length < 4 || !parts[0] || !parts[2] || !parts[3]) continue;
    scenarios.push({
      scene: parts[0],
      before: parts[1],
      after: parts[2],
      evidence: parts.slice(3).join(' | '),
      status,
    });
  }
  return scenarios;
}

function acceptanceScenarios(body: string): Scenario[] {
  const scenarios: Scenario[] = [];
  for (const line of sectionLines(body, '## 验收证据')) {
    const match = /^\s*-\s+\[[xX]\]\s*(A\d+)\s+(.+?)\s*$/u.exec(line);
    if (!match) continue;
    scenarios.push({
      scene: `验收项 ${match[1]}`,
      before: '未知（PR 正文未提供修改前观察）',
      after: match[2].trim(),
      evidence: `${match[1]}，PR 自报，未独立复核`,
      status: '未验证',
    });
  }
  return scenarios;
}

function scenarioItems(scenarios: Scenario[]): ScenarioItem[] {
  return scenarios.map((scenario, index) => ({ scenario, index, total: scenarios.length }));
}

function parseBehavior(snapshot: Snapshot): BehaviorModel {
  const structured = structuredScenarios(snapshot.body);
  if (structured.length) return { items: scenarioItems(structured), source: 'structured' };
  const acceptance = acceptanceScenarios(snapshot.body);
  if (acceptance.length) return { items: scenarioItems(acceptance), source: 'acceptance' };
  return { items: [], source: 'files' };
}

function normalizePath(value: string): string {
  const trimmed = value.replace(/^["'`(<[]+/u, '').replace(/["'`>)\].,;，。；]+$/u, '');
  return trimmed.replace(/:\d+(?:-\d+)?$/u, '').replace(/#L\d+(?:-L\d+)?$/u, '');
}

function safePath(value: string): string | null {
  let hasControl = false;
  for (const char of value) {
    const code = char.codePointAt(0);
    if (code !== undefined && (code <= 31 || code === 127)) {
      hasControl = true;
      break;
    }
  }
  if (
    value.includes('\\') ||
    value.includes('${') ||
    hasControl ||
    value.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    return null;
  }
  return value;
}

function sourceLink(context: LinkContext, value: string): SourceLink | null {
  if (!context.repo) return null;
  const path = safePath(value);
  if (!path) return null;
  const current = context.snapshot.files.find((file) => file.filename === path);
  const previous = current ? undefined : context.snapshot.files.find((file) => file.previous_filename === path);
  const sha = current ? context.head : context.base;
  if (!sha || (!current && !previous)) return null;
  return {
    href: `https://github.com/${context.repo}/blob/${sha}/${path
      .split('/')
      .map((part) => part.replace(/[ -~]+/gu, encodeURIComponent))
      .join('/')}`,
    label: path,
  };
}

function linkContext(snapshot: Snapshot): LinkContext {
  return {
    snapshot,
    repo: repository(snapshot.repo),
    head: commit(snapshot.sha),
    base: commit(snapshot.base),
  };
}

function renderScenario(item: ScenarioItem, context: LinkContext, open: boolean): string {
  const { scenario, index, total } = item;
  const before = scenario.before ? renderInline(scenario.before) : '未提供修改前观察';
  const evidence = scenario.evidence ? renderInline(scenario.evidence, context) : '未提供依据';
  return `<details class="panel behavior-case" data-behavior-case="${index}"${open ? ' open' : ''}>
<summary id="behavior-title-${index}"><span class="behavior-summary-title">${safe(scenario.scene)}</span><span class="behavior-summary-meta"><span class="pill ${statusClass(scenario.status)}">${safe(scenario.status)}</span><span class="muted">场景 ${index + 1} / ${total}</span></span></summary>
<div class="behavior-case-body">
<div class="behavior-compare">
<section class="behavior-side behavior-side-before"><h3>修改前</h3><p class="behavior-result">${before}</p></section>
<section class="behavior-side behavior-side-after"><h3>修改后</h3><p class="behavior-result">${renderInline(scenario.after)}</p></section>
</div>
<div class="behavior-evidence"><span class="muted">依据</span><span>${evidence}</span></div>
</div>
</details>`;
}

function renderNotices(source: BehaviorSource, items: ScenarioItem[]): string {
  const notices: string[] = [];
  if (source === 'acceptance' && items.length) notices.push('未找到结构化行为对照，以下仅从验收证据提取；修改前未知，内容仍为 PR 自报。');
  if (items.some((item) => item.scenario.status === '未验证')) notices.push('未验证项来自 PR 自报，不代表 CI 通过。');
  if (!notices.length) return '';
  return `<div class="panel behavior-notice" role="note">${notices.map((notice) => `<p>${safe(notice)}</p>`).join('')}</div>`;
}

function renderFileList(context: LinkContext, files: Snapshot['files'], empty: string): string {
  if (!files.length) return `<p class="muted">${empty}</p>`;
  const items = files
    .map((file) => {
      const link = sourceLink(context, file.filename);
      const name = link ? `<a href="${safeUrl(link.href)}">${safe(file.filename)}</a>` : `<span>${safe(file.filename)}</span>`;
      const counts =
        file.countsKnown === false
          ? safe(file.status)
          : `${safe(file.status)} · +${safe(String(file.additions))} -${safe(String(file.deletions))}`;
      return `<li>${name}<span class="muted">${counts}</span></li>`;
    })
    .join('');
  return `<ul class="behavior-file-list">${items}</ul>`;
}

function renderInsufficient(context: LinkContext, hasBody: boolean): string {
  const testEntries = context.snapshot.files.filter(
    (file) => /(?:^|\/)(?:e2e|tests?|__tests__)\//u.test(file.filename) || /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file.filename),
  );
  const reason = hasBody
    ? 'PR 正文没有可解析的行为对照或验收证据。以下只列真实改动入口，不推断修改前后效果。'
    : '本地快照没有 PR 正文，无法提取行为对照或验收证据。以下只列真实改动入口，不推断修改前后效果。';
  return `<section class="panel behavior-empty" role="note">
<span class="pill status-unverified">证据不足</span>
<h2>无法判定修改前后行为</h2>
<p>${reason}</p>
<h3>真实改动入口</h3>
${renderFileList(context, context.snapshot.files, '没有可展示的文件改动。')}
<h3>可核对的测试入口</h3>
${renderFileList(context, testEntries, '本次改动未包含可识别的测试文件。')}
</section>`;
}

function pageSnapshot(snapshot: Snapshot): Snapshot {
  return {
    ...snapshot,
    repo: neutralize(snapshot.repo),
    sha: neutralize(snapshot.sha),
    base: neutralize(snapshot.base),
    title: neutralize(snapshot.title),
  };
}

function renderBehaviorContent(snapshot: Snapshot, items: ScenarioItem[], source: BehaviorSource, context: LinkContext): string {
  let content = '<div class="behavior-page stack">';
  content += renderNotices(source, items);
  if (items.length) {
    content += `<div class="behavior-browser"><p class="behavior-origin">来源：PR 正文，需与实际检查交叉核对。</p>${items
      .map((item, position) => renderScenario(item, context, position === 0))
      .join('')}</div>`;
  } else {
    content += renderInsufficient(context, Boolean(snapshot.body.trim()));
  }
  content += '</div>';
  return content;
}

function renderBehaviorDocument(snapshot: Snapshot, items: ScenarioItem[], source: BehaviorSource, context: LinkContext): string {
  return page(
    pageSnapshot(snapshot),
    'Behavior Diff',
    '行为对照',
    '按场景查看修改前后的行为、依据与测试出处。',
    renderBehaviorContent(snapshot, items, source, context),
    CSS,
    '',
  );
}

function renderFieldDocument(
  snapshot: Snapshot,
  item: ScenarioItem,
  source: BehaviorSource,
  field: FieldSpec,
  valueHtml: string,
  heading: string,
): string {
  const content = `<div class="behavior-page stack">${renderNotices(source, [item])}<p class="behavior-origin">来源：PR 正文，需与实际检查交叉核对。</p><article class="panel behavior-field" data-behavior-case="${item.index}" data-behavior-field="${field.key}">
<div class="row"><span class="pill ${statusClass(item.scenario.status)}">${safe(item.scenario.status)}</span><span class="muted">场景 ${item.index + 1} / ${item.total}</span></div>
${heading}<h2>${safe(field.label)}</h2><div class="behavior-field-value">${valueHtml}</div>
</article></div>`;
  return page(
    { ...pageSnapshot(snapshot), continuation: true },
    'Behavior Diff',
    '行为对照',
    '按字段查看超长场景的完整内容。',
    content,
    FIELD_CSS,
    '',
  );
}

function divideScenario(snapshot: Snapshot, item: ScenarioItem, source: BehaviorSource, context: LinkContext): Volume[] {
  const fields: FieldSpec[] = [
    { key: 'scene', label: '场景', value: item.scenario.scene },
    { key: 'before', label: '修改前', value: item.scenario.before || '未提供修改前观察' },
    { key: 'after', label: '修改后', value: item.scenario.after },
    { key: 'evidence', label: '依据', value: item.scenario.evidence || '未提供依据' },
  ];
  const scene = safe(item.scenario.scene);
  const capacity = snapshot.pageBytes ?? budget;
  return fields.flatMap((field) => {
    const draw = (body: string, heading = '') => renderFieldDocument(snapshot, item, source, field, body, heading);
    if (field.key === 'scene') return textPages(field.value, (text) => draw(safe(text)), capacity);
    const room = capacity - encodedBytes(draw(''));
    const heading = encodedBytes(scene) < room / 2 ? `<p class="behavior-summary-title">${scene}</p>` : '';
    const parts = inlineParts(field.value, field.key === 'evidence' ? context : undefined);
    return splitPages(
      parts,
      (chunk) => draw(chunk.map(renderPart).join(''), heading),
      (part) => {
        const pages = textPages(part.text, (text) => draw(renderPart({ code: part.code, text }), heading), capacity);
        if (!part.href) return pages;
        const link = draw(renderPart({ href: part.href, code: false, text: '查看源码' }));
        if (encodedBytes(link) <= capacity) return [...pages, { body: link }];
        return [
          ...pages,
          ...textPages(part.href, (text) => draw('<p>源码网址</p><code data-source-url>' + safeUrl(text) + '</code>'), capacity),
        ];
      },
      undefined,
      capacity,
    );
  });
}

export function behaviorPages(snapshot: Snapshot): Volume[] {
  const model = parseBehavior(snapshot);
  if (model.source === 'files') {
    return filePages(snapshot, (piece) => renderBehaviorDocument(piece, [], 'files', linkContext(piece)));
  }
  return splitPages(
    model.items,
    (items) => renderBehaviorDocument(snapshot, items, model.source, linkContext(snapshot)),
    (item) => divideScenario(snapshot, item, model.source, linkContext(snapshot)),
    undefined,
    snapshot.pageBytes,
  );
}
