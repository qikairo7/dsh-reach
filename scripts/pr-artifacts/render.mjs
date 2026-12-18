const MAX_FILES = 100;
const MAX_PATCH_CHARS = 3000;
const MAX_TOTAL_PATCH_CHARS = 60000;
const MAX_PAGE_PATCH_CHARS = 18000;
const MAX_FIELD_CHARS = 120;
const SHA_PATTERN = /^[0-9a-f]{40}$/u;
const STATUSES = new Set(['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged']);
const MODE_ORDER = ['auto', 'direct', 'host'];
const MODE_LABELS = { auto: '自动', direct: '应用直连', host: '跟随宿主' };
const MODULE_LABELS = {
  network: '网络与传输',
  settings: '设置与入口',
  services: '服务接线',
  quota: '额度与缓存',
  tests: '测试与证据',
  ci: '构建与发布',
  docs: '文档',
  ui: '界面',
  core: '核心',
};
const RISK_LABELS = {
  network: '网络',
  config: '配置',
  services: '服务',
  quota: '费用',
  tests: '验证',
  release: 'CI / 发布',
  docs: '文档',
  gap: '证据缺口',
  core: '核心',
};
const RISK_ORDER = ['network', 'config', 'services', 'quota', 'release', 'tests', 'gap', 'core', 'docs'];

function text(value, limit = MAX_FIELD_CHARS) {
  const raw = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  let clean = '';
  for (const character of raw.replace(/\r\n?/gu, '\n')) {
    const code = character.charCodeAt(0);
    if (code < 32 && code !== 9 && code !== 10) continue;
    if (code === 127) continue;
    clean += character;
  }
  if (clean.length <= limit) return { value: clean, truncated: false };
  return { value: `${clean.slice(0, Math.max(0, limit - 1))}…`, truncated: true };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function parseRepository(value) {
  if (typeof value !== 'string') return undefined;
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u.exec(value);
  if (!match || match[1] === '.' || match[1] === '..' || match[2] === '.' || match[2] === '.') return undefined;
  return { full: `${match[1]}/${match[2]}`, owner: match[1], name: match[2] };
}

function parseSha(value) {
  return typeof value === 'string' && SHA_PATTERN.test(value) ? value : undefined;
}

function encodePath(path) {
  return path
    .split('/')
    .map((segment) =>
      segment === '.' || segment === '..'
        ? segment
        : encodeURIComponent(segment).replace(/[!'()*]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`),
    )
    .join('/');
}

function repoUrl(repo) {
  return repo === undefined ? undefined : `https://github.com/${repo.owner}/${repo.name}`;
}

function sourceUrl(repo, sha, path) {
  if (repo === undefined || sha === undefined || path === undefined) return undefined;
  return `${repoUrl(repo)}/blob/${sha}/${encodePath(path)}`;
}

function prUrl(repo, number) {
  return repo === undefined || !positiveInteger(number) ? undefined : `${repoUrl(repo)}/pull/${number}`;
}

function runUrl(repo, runId, attempt) {
  if (repo === undefined || !positiveInteger(runId)) return undefined;
  const suffix = positiveInteger(attempt) ? `/attempts/${attempt}` : '';
  return `${repoUrl(repo)}/actions/runs/${runId}${suffix}`;
}

function shortSha(value) {
  return value === undefined ? '不可用' : value.slice(0, 8);
}

function encodePatch(value) {
  return Buffer.from(value, 'utf8').toString('base64');
}

function decodePatch(encoded) {
  return Buffer.from(encoded, 'base64').toString('utf8');
}

function moduleFor(filename) {
  if (
    filename.startsWith('.github/workflows/') ||
    filename === 'package.json' ||
    filename === 'pnpm-lock.yaml' ||
    filename.startsWith('config/')
  ) {
    return 'ci';
  }
  if (
    filename.startsWith('e2e/') ||
    filename.startsWith('test/') ||
    filename.startsWith('tests/') ||
    /\.(?:test|spec)\.[^.]+$/u.test(filename)
  ) {
    return 'tests';
  }
  if (filename.startsWith('docs/') || filename === 'README.md' || filename.endsWith('.md')) return 'docs';
  if (filename.startsWith('src/client/') || /(?:^|\/)style\.[^.]+$/u.test(filename) || /(?:^|\/)locale\.[^.]+$/u.test(filename)) {
    return 'ui';
  }
  if (/settings|config|catalog/iu.test(filename)) return 'settings';
  if (/quota|budget|cache/iu.test(filename)) return 'quota';
  if (/http|host|network|transport|dns|proxy/iu.test(filename) || filename.startsWith('src/providers/')) return 'network';
  if (filename.startsWith('src/providers/') || filename.startsWith('src/')) return 'core';
  return 'core';
}

function riskFor(filename, item) {
  const risks = [];
  if (/http|host|network|transport|dns|proxy/iu.test(filename) || filename.startsWith('src/providers/')) risks.push('network');
  if (/settings|config|catalog|locale/iu.test(filename)) risks.push('config');
  if (filename.startsWith('src/providers/')) risks.push('services');
  if (/quota|budget|cache/iu.test(filename)) risks.push('quota');
  if (filename.startsWith('.github/') || /release|publish|package\.json|lock/u.test(filename)) risks.push('release');
  if (filename.startsWith('e2e/') || filename.startsWith('tests/') || filename.startsWith('test/')) risks.push('tests');
  if (item.patchMissing) risks.push('gap');
  if (filename.startsWith('docs/') || filename.endsWith('.md')) risks.push('docs');
  return [...new Set(risks.length ? risks : ['core'])].sort((left, right) => RISK_ORDER.indexOf(left) - RISK_ORDER.indexOf(right));
}

function statusLabel(status) {
  return (
    {
      added: '新增',
      removed: '删除',
      modified: '修改',
      renamed: '重命名',
      copied: '复制',
      changed: '变更',
      unchanged: '未变化',
    }[status] ?? '变更'
  );
}

function normalizeFile(raw, index, patchBudget, warnings) {
  const source = raw !== null && typeof raw === 'object' ? raw : {};
  const filename = text(source.filename, MAX_FIELD_CHARS);
  const previous = text(source.previous_filename, MAX_FIELD_CHARS);
  const patch = text(source.patch, MAX_PATCH_CHARS);
  const additions = count(source.additions);
  const deletions = count(source.deletions);
  const status = STATUSES.has(source.status) ? source.status : 'modified';
  const item = {
    index,
    filename: filename.value || '（未提供路径）',
    filenameTruncated: filename.truncated,
    previousFilename: previous.value || undefined,
    previousFilenameTruncated: previous.truncated,
    status,
    additions,
    deletions,
    patchEncoded: '',
    patchChars: 0,
    patchTruncated: patch.truncated,
    aggregateTruncated: false,
    aggregateOmitted: false,
    patchMissing: !patch.value || !/^@@ /mu.test(patch.value),
  };
  if (patch.truncated) warnings.push(`第 ${index + 1} 个文件的 patch 超过 ${MAX_PATCH_CHARS} 字符，已截断。`);
  if (item.filenameTruncated || item.previousFilenameTruncated)
    warnings.push(`第 ${index + 1} 个文件的路径超过 ${MAX_FIELD_CHARS} 字符，已截断。`);
  if (item.patchMissing) warnings.push(`第 ${index + 1} 个文件未提供 patch，导览保留路径、状态和行数。`);
  if (patchBudget.remaining > 0 && patch.value) {
    const kept = patch.value.slice(0, patchBudget.remaining);
    item.patchEncoded = encodePatch(kept);
    item.patchChars = kept.length;
    item.aggregateTruncated = kept.length < patch.value.length;
    patchBudget.remaining -= kept.length;
    if (item.aggregateTruncated) warnings.push(`第 ${index + 1} 个文件的 patch 因累计 ${MAX_PAGE_PATCH_CHARS} 字符上限被截断。`);
  } else if (patch.value) {
    item.aggregateOmitted = true;
    item.aggregateTruncated = true;
    warnings.push(`第 ${index + 1} 个文件的 patch 因页面累计 ${MAX_PAGE_PATCH_CHARS} 字符上限被省略。`);
  }
  item.module = moduleFor(item.filename);
  item.moduleLabel = MODULE_LABELS[item.module];
  item.statusLabel = statusLabel(status);
  item.risks = riskFor(item.filename, item).map((id) => ({ id, label: RISK_LABELS[id] }));
  item.primaryRisk = item.risks[0].id;
  item.primaryRiskLabel = item.risks[0].label;
  item.sourceUrl = sourceUrl(undefined, undefined, undefined);
  return item;
}

function parseNetwork(patch, filename) {
  if (!/\.(?:[cm]?[jt]s|tsx?|jsx?)$/u.test(filename)) return undefined;
  const lines = patch.split('\n');
  const additions = lines.filter((line) => line.startsWith('+') && !line.startsWith('+++')).map((line) => line.slice(1));
  const deletions = lines.filter((line) => line.startsWith('-') && !line.startsWith('---')).map((line) => line.slice(1));
  const joined = `${deletions.join('\n')}\n${additions.join('\n')}`;
  if (!/networkMode|NETWORK_MODE/iu.test(joined)) return undefined;
  const modes = new Set();
  for (const rawLine of lines) {
    if (!/NETWORK_MODES/iu.test(rawLine)) continue;
    for (const match of rawLine.matchAll(/['"]([a-z][a-z0-9_-]{0,31})['"]/gu)) modes.add(match[1]);
  }
  for (const match of joined.matchAll(/networkMode\s*[:=]\s*['"]([a-z][a-z0-9_-]{0,31})['"]/gu)) modes.add(match[1]);
  const added = new Set();
  const removed = new Set();
  for (const rawLine of lines) {
    if (!/NETWORK_MODES/iu.test(rawLine)) continue;
    for (const match of rawLine.matchAll(/['"]([a-z][a-z0-9_-]{0,31})['"]/gu)) {
      if (rawLine.startsWith('+')) added.add(match[1]);
      if (rawLine.startsWith('-')) removed.add(match[1]);
    }
  }
  const serviceSet = new Set();
  const defaults = {};
  let currentService;
  const provider = /providers?\/([A-Za-z0-9_.-]+)\.(?:[cm]?[jt]s|tsx?|jsx?)$/u.exec(filename);
  const providerService = provider && !/^(?:shared|.*client)$/iu.test(provider[1]) ? provider[1] : undefined;
  if (providerService && /networkMode/iu.test(joined)) serviceSet.add(providerService);
  for (const rawLine of lines) {
    const sign = rawLine[0];
    const line = sign === '+' || sign === '-' || sign === ' ' ? rawLine.slice(1) : rawLine;
    const objectStart = /^\s*([A-Za-z][A-Za-z0-9_-]{0,63})\s*:\s*Object\.freeze\(\{\s*$/u.exec(line);
    if (objectStart) currentService = objectStart[1];
    const property = /^\s*networkMode\s*:\s*['"]([a-z][a-z0-9_-]{0,31})['"]/u.exec(line);
    if (property && currentService) {
      serviceSet.add(currentService);
      if (sign === '+') defaults[currentService] = property[1];
    }
    const assigned = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*['"]([a-z][a-z0-9_-]{0,31})['"]/u.exec(line);
    if (sign === '+' && assigned && /mode/iu.test(assigned[1]) && modes.has(assigned[2])) {
      serviceSet.add(
        providerService ??
          filename
            .split('/')
            .pop()
            .replace(/\.[^.]+$/u, ''),
      );
      added.add(assigned[2]);
    }
  }
  if (!serviceSet.size) return undefined;
  return { services: [...serviceSet], added, removed, defaults, evidence: filename };
}

function buildNetwork(items, decodedPatches) {
  const networkItems = items.filter((item) => item.status !== 'removed' && !item.patchMissing);
  const candidates = networkItems.map((item) => parseNetwork(decodedPatches[item.index] ?? '', item.filename)).filter(Boolean);
  if (!candidates.length) return null;
  const serviceSet = new Set();
  const added = new Set();
  const removed = new Set();
  const defaults = {};
  const evidence = [];
  for (const candidate of candidates) {
    candidate.services.forEach((service) => serviceSet.add(service));
    candidate.added.forEach((mode) => added.add(mode));
    candidate.removed.forEach((mode) => removed.add(mode));
    Object.assign(defaults, candidate.defaults);
    evidence.push(candidate.evidence);
  }
  for (const mode of removed) if (!added.has(mode)) defaults[`removed:${mode}`] = mode;
  const addedModes = MODE_ORDER.filter((mode) => added.has(mode));
  const removedModes = MODE_ORDER.filter((mode) => removed.has(mode) && !added.has(mode));
  if (!addedModes.length && !removedModes.length) return null;
  const available = addedModes.length ? addedModes : removedModes;
  return {
    services: [...serviceSet].map((id) => ({ id, label: id })),
    addedModes,
    removedModes,
    rules: Object.fromEntries(
      available.map((mode) => [
        mode,
        {
          label: MODE_LABELS[mode] ?? mode,
          app: mode === 'direct' ? '公开地址校验后，应用直连目标' : mode === 'host' ? '公开地址校验后交给宿主代理' : '沿用服务原有网络路径',
          host:
            mode === 'direct' ? '不读取宿主 HTTP 代理或 NO_PROXY' : mode === 'host' ? '由宿主代理与 NO_PROXY 决定' : '取决于服务原有实现',
        },
      ]),
    ),
    selectableModes: available,
    defaults,
    evidence,
  };
}

function groupModules(items) {
  const modules = new Map();
  for (const item of items) {
    const entry = modules.get(item.module) ?? {
      id: item.module,
      label: item.moduleLabel,
      files: 0,
      additions: 0,
      deletions: 0,
      patches: 0,
      trials: [],
    };
    entry.files += 1;
    entry.additions += item.additions;
    entry.deletions += item.deletions;
    if (item.patchChars) entry.patches += 1;
    modules.set(item.module, entry);
  }
  for (const entry of modules.values()) {
    entry.trials = items
      .filter((item) => item.module === entry.id)
      .slice(0, 4)
      .map((item) => item.filename);
  }
  return [...modules.values()].sort((left, right) => right.files - left.files || left.label.localeCompare(right.label));
}

function normalize(input) {
  const warnings = [];
  const source = input !== null && typeof input === 'object' ? input : {};
  const repo = parseRepository(source.repo);
  if (!repo) warnings.push('仓库标识无效或缺失，GitHub 源码、PR 与运行链接不生成。');
  const sha = parseSha(source.sha);
  const base = parseSha(source.base);
  if (!sha) warnings.push('当前提交 SHA 无效或缺失，当前源码链接不生成。');
  if (!base) warnings.push('基线 SHA 无效或缺失，基线源码链接不生成。');
  const number = positiveInteger(source.number) ? source.number : 0;
  const runId = positiveInteger(source.runId) ? source.runId : 0;
  const attempt = positiveInteger(source.attempt) ? source.attempt : 0;
  const total = count(source.total);
  const rawFiles = Array.isArray(source.files) ? source.files : [];
  if (!Array.isArray(source.files)) warnings.push('files 不是数组，按空变更处理。');
  if (total !== rawFiles.length) warnings.push(`GitHub changed_files 为 ${total}，实际提供 ${rawFiles.length} 个文件。`);
  if (rawFiles.length > MAX_FILES)
    warnings.push(`输入含 ${rawFiles.length} 个文件，只展示前 ${MAX_FILES} 个，另有 ${rawFiles.length - MAX_FILES} 个未提供内容。`);
  if (total > rawFiles.length) warnings.push(`文件列表不完整，${total - rawFiles.length} 个变更没有文件明细。`);
  const patchBudget = { remaining: MAX_PAGE_PATCH_CHARS };
  const selectedFiles = rawFiles.slice(0, MAX_FILES);
  const patchPriority = (raw) =>
    typeof raw?.filename === 'string' && /^src\/settings\./u.test(raw.filename)
      ? 0
      : typeof raw?.filename === 'string' && (/^src\/(?:http|host)\./u.test(raw.filename) || raw.filename.startsWith('src/providers/'))
        ? 1
        : typeof raw?.filename === 'string' && /(?:network|proxy|dns|quota|budget|cache)/iu.test(raw.filename)
          ? 2
          : 3;
  const orderedFiles = selectedFiles
    .map((raw, index) => ({ raw, index }))
    .sort((left, right) => patchPriority(left.raw) - patchPriority(right.raw) || left.index - right.index);
  const itemsByIndex = new Map(orderedFiles.map(({ raw, index }) => [index, normalizeFile(raw, index, patchBudget, warnings)]));
  const items = selectedFiles.map((_, index) => itemsByIndex.get(index));
  const decodedPatches = items.map((item) => (item.patchEncoded ? decodePatch(item.patchEncoded) : ''));
  if (rawFiles.slice(0, MAX_FILES).some((raw) => typeof raw?.patch === 'string' && raw.patch.length > MAX_PATCH_CHARS)) {
    warnings.push(`输入 patch 含超过单文件 ${MAX_PATCH_CHARS} 字符的内容，页面已在可见边界内截断。`);
  }
  if (
    rawFiles
      .slice(0, MAX_FILES)
      .reduce((sum, raw) => sum + (typeof raw?.patch === 'string' ? Math.min(raw.patch.length, MAX_PATCH_CHARS) : 0), 0) >
    MAX_TOTAL_PATCH_CHARS
  ) {
    warnings.push(`输入 patch 累计超过 ${MAX_TOTAL_PATCH_CHARS} 字符，页面进一步收敛以保持单页体积。`);
  }
  for (const item of items) item.sourceUrl = sourceUrl(repo, sha, item.filename);
  const modules = groupModules(items);
  const network = buildNetwork(items, decodedPatches);
  const additions = items.reduce((sum, item) => sum + item.additions, 0);
  const deletions = items.reduce((sum, item) => sum + item.deletions, 0);
  const omitted = Math.max(0, total - items.length);
  const summaryText =
    items.length === 0
      ? '实际变动：没有可展示的文件明细。'
      : `实际变动：已纳入 ${items.length}/${total} 个文件，+${additions}/-${deletions} 行，涉及 ${modules.length} 个模块${omitted ? `，${omitted} 个文件仅有计数` : ''}。`;
  const meta = {
    repo: repo?.full ?? '不可用',
    repoOwner: repo?.owner,
    repoName: repo?.name,
    number,
    sha,
    base,
    runId,
    attempt,
    total,
    shown: items.length,
    localPreview: number === 0 && runId === 0 && attempt === 0,
    summaryText,
    prUrl: prUrl(repo, number),
    runUrl: runUrl(repo, runId, attempt),
    commitUrl: repo && sha ? `${repoUrl(repo)}/commit/${sha}` : undefined,
    baseUrl: repo && base ? `${repoUrl(repo)}/commit/${base}` : undefined,
    dshRun: `${runId}:${attempt}`,
  };
  return { meta, items, modules, network, warnings: [...new Set(warnings)], additions, deletions };
}

function safeJson(value) {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

function attr(value) {
  return escapeHtml(value ?? '');
}

function sourceLink(label, href) {
  return href ? `<a href="${attr(href)}">${escapeHtml(label)}</a>` : `<span>${escapeHtml(label)}</span>`;
}

function metaTags(meta, title) {
  return [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<meta name="color-scheme" content="light">`,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'">`,
    `<meta name="dsh-run" content="${attr(meta.dshRun)}">`,
    `<meta name="dsh-change-summary" content="${attr(meta.summaryText)}">`,
    `<title>${escapeHtml(title)}</title>`,
  ].join('\n');
}

function baseCss() {
  return `
.warning summary{display:flex;align-items:center;min-height:44px;font-weight:600;cursor:pointer}
:root{--paper:#ffffff;--warm:#f6f5f4;--warm2:#f9f9f8;--line:rgba(0,0,0,.09);--strong:#dfdcd9;--ink:#191918;--body:#37352f;--muted:#787774;--faint:#a39e98;--green:#edf3ec;--green-ink:#3f624f;--amber:#fbf3db;--amber-ink:#6b5624;--red:#fdebec;--red-ink:#7c413c;--blue:#2383e2;--sans:ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box}html{scroll-behavior:smooth;-webkit-font-smoothing:antialiased}body{margin:0;background:var(--paper);color:var(--body);font:15px/1.55 var(--sans)}button,input,select{font:inherit}button,a,input,select,summary{-webkit-tap-highlight-color:transparent}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--ink);outline-offset:2px}code{font-family:var(--mono);font-size:.9em;background:var(--warm);border-radius:3px;padding:1px 4px;overflow-wrap:anywhere}a{color:var(--ink);text-decoration-color:var(--strong);text-underline-offset:3px}.skip-link{position:fixed;left:12px;top:-60px;z-index:10;background:var(--ink);color:#fff;padding:10px 14px;border-radius:4px;text-decoration:none}.skip-link:focus{top:12px}.topbar{border-bottom:1px solid var(--line);font-size:12px;color:var(--muted)}.topbar .wrap{min-height:42px;display:flex;align-items:center;justify-content:space-between;gap:12px}.wrap{width:min(100%,920px);margin:auto;padding:0 20px}.snapshot{color:var(--faint);white-space:nowrap}.doc{padding:26px 0 72px}.page-icon{width:36px;height:36px;color:var(--ink)}.page-title{margin:8px 0 0;color:var(--ink);font-size:32px;font-weight:700;line-height:1.16;letter-spacing:-.6px;text-wrap:balance}.lead{max-width:760px;margin:8px 0 0;color:var(--muted);text-wrap:pretty}.props{display:grid;margin:8px 0 0;font-size:13px}.prop{display:grid;grid-template-columns:16px 104px minmax(0,1fr);gap:8px;min-height:30px;align-items:center}.prop dt{color:var(--muted)}.prop dd{margin:0;color:var(--body);min-width:0;overflow-wrap:anywhere}.tabs{display:flex;gap:22px;margin-top:14px;border-bottom:1px solid var(--line);overflow-x:auto}.tab{position:relative;min-height:42px;border:0;background:none;color:var(--muted);padding:0 1px;white-space:nowrap;cursor:pointer}.tab[aria-selected=true]{color:var(--ink);font-weight:600}.tab[aria-selected=true]::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:var(--ink)}.panel{padding-top:18px}.panel[hidden]{display:none}.section-title{margin:0 0 8px;color:var(--ink);font-size:21px;font-weight:650;line-height:1.3;text-wrap:balance}.copy{margin:0 0 14px;color:var(--muted);font-size:14px;text-wrap:pretty}.toolbar{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;padding:10px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.btn,.chip{min-height:40px;border:1px solid var(--strong);border-radius:4px;background:var(--paper);color:var(--body);padding:0 10px;cursor:pointer}.chip{border-color:var(--line);color:var(--muted)}.chip[aria-pressed=true]{background:var(--warm);border-color:var(--strong);color:var(--ink);font-weight:600}.btn:hover,.chip:hover{background:var(--warm2);color:var(--ink)}.btn:active,.chip:active,.mode:active,.trial:active{transform:scale(.96)}.segmented{display:flex;border:1px solid var(--strong);border-radius:4px;overflow:hidden}.segmented button{min-height:40px;border:0;border-right:1px solid var(--strong);background:var(--paper);padding:0 10px;cursor:pointer;color:var(--muted)}.segmented button:last-child{border-right:0}.segmented button[aria-pressed=true]{background:var(--ink);color:#fff}.select,input[type=search]{min-height:40px;border:1px solid var(--strong);border-radius:4px;background:var(--paper);padding:0 9px;max-width:100%}.summary{margin:12px 0;padding:10px 12px;border-radius:4px;background:var(--warm);color:var(--body);font-size:14px}.summary strong{color:var(--ink)}.notice{margin:12px 0;padding:10px 12px;border-left:3px solid var(--ink);color:var(--body)}.warning{background:var(--amber);color:var(--amber-ink);border-radius:4px;padding:10px 12px;margin:10px 0}.warning ul{margin:4px 0 0;padding-left:20px}.tag{display:inline-flex;align-items:center;min-height:22px;padding:1px 7px;border-radius:3px;background:var(--warm);color:var(--body);font-size:12px;font-weight:600;white-space:nowrap}.tag.network{background:#e7f3f8;color:#337ea9}.tag.config{background:var(--amber);color:var(--amber-ink)}.tag.release{background:var(--red);color:var(--red-ink)}.tag.tests{background:var(--green);color:var(--green-ink)}.table-scroll{overflow-x:auto;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:9px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{color:var(--faint);font-size:12px;font-weight:500;white-space:nowrap}tr:last-child td{border-bottom:0}.count{color:var(--faint);font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums}.empty{padding:36px 0;color:var(--muted);border-bottom:1px solid var(--line)}.footer{margin-top:28px;padding-top:12px;border-top:1px solid var(--line);color:var(--faint);font-size:12px}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}.module-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.trial{min-height:120px;border:0;border-right:1px solid var(--line);border-bottom:1px solid var(--line);background:var(--paper);padding:14px;text-align:left;cursor:pointer}.trial:nth-child(3n){border-right:0}.trial:hover,.trial[aria-pressed=true]{background:var(--warm2)}.trial strong{display:block;color:var(--ink);font-size:15px}.trial span{display:block;margin-top:6px;color:var(--muted);font-size:12px}.diff-list{display:grid;gap:10px;margin-top:14px}.diff-card{border:1px solid var(--line);border-radius:4px}.diff-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line)}.diff-title{min-width:0;overflow-wrap:anywhere;color:var(--ink);font-weight:600}.diff-body{display:grid;grid-template-columns:1fr;min-height:90px}.diff-side{min-width:0;padding:10px 12px}.diff-side+.diff-side{border-left:1px solid var(--line)}.diff-side h3{margin:0 0 6px;color:var(--faint);font-size:12px}.diff-side pre,.patch{max-height:260px;margin:0;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.55 var(--mono);color:var(--body);background:var(--warm2);padding:8px}.line-add{color:var(--green-ink)}.line-del{color:var(--red-ink)}.network-layout{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(260px,.9fr);gap:24px}.service-list{border-top:1px solid var(--line)}.service{display:grid;grid-template-columns:minmax(0,1fr) minmax(130px,auto);gap:10px;align-items:center;min-height:52px;border-bottom:1px solid var(--line);padding:6px 0}.service-name{color:var(--ink);font-weight:600;overflow-wrap:anywhere}.modes{display:flex;flex-wrap:wrap;gap:4px}.mode{min-height:40px;border:1px solid var(--line);border-radius:4px;background:var(--paper);color:var(--muted);padding:0 8px;cursor:pointer}.mode[aria-pressed=true]{background:var(--warm);border-color:var(--strong);color:var(--ink);font-weight:600}.impact{padding-left:16px;border-left:3px solid var(--ink)}.impact dl{margin:0}.impact dt{color:var(--faint);font-size:12px}.impact dd{margin:2px 0 10px;color:var(--body)}.evidence{margin:6px 0 0;padding-left:18px;color:var(--muted);font-size:13px}.tour-layout{display:grid;grid-template-columns:minmax(0,1fr) 220px;gap:28px}.tour-side{position:sticky;top:12px;align-self:start;max-height:calc(100vh - 24px);overflow:auto}.tour-item{border-bottom:1px solid var(--line);padding:16px 0}.tour-item:focus{outline:none}.tour-item[data-complete=true] .check-title{color:var(--green-ink)}.tour-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.tour-path{min-width:0;overflow-wrap:anywhere;color:var(--ink);font-weight:600}.meta-row{display:flex;flex-wrap:wrap;gap:6px;margin:7px 0}.check-label{display:flex;align-items:flex-start;gap:8px;min-height:44px;color:var(--body);cursor:pointer;margin-top:8px}.check-label input{width:16px;height:16px;margin:14px 0 0;accent-color:var(--ink)}.progress-track{height:4px;border-radius:2px;background:#efeeec;overflow:hidden}.progress-fill{height:100%;background:var(--ink);width:0}.links{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px}.links a,.links span{min-height:40px;display:inline-flex;align-items:center}.risk-summary{display:grid;gap:5px;margin:12px 0;padding:0;list-style:none}.risk-summary li{display:flex;justify-content:space-between;gap:8px;color:var(--muted);font-size:12px}.check-gap{background:var(--amber);color:var(--amber-ink);border-radius:4px;padding:10px 12px}.inline-code{overflow-wrap:anywhere}
@media(max-width:720px){.wrap{padding:0 20px}.topbar .wrap{align-items:flex-start;flex-wrap:wrap;padding-top:8px;padding-bottom:8px;gap:3px 10px}.snapshot{white-space:normal}.page-title{font-size:32px}.prop{grid-template-columns:16px 72px minmax(0,1fr)}.tab{min-height:44px}.module-grid{grid-template-columns:1fr}.trial{border-right:0;min-height:96px}.diff-body{grid-template-columns:1fr}.diff-side+.diff-side{border-left:0;border-top:1px solid var(--line)}.network-layout,.tour-layout{grid-template-columns:1fr}.tour-side{position:static;max-height:none}.btn,.chip,.select,input[type=search],.mode,.segmented button{min-height:44px}.tour-path{font-size:14px}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}*,*::before,*::after{transition-duration:.01ms!important;animation-duration:.01ms!important}button:active{transform:none!important}}
`;
}

function shellHead(title, meta) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
${metaTags(meta, title)}
<style>${baseCss()}</style>
</head>`;
}

function topbar(meta, pageName) {
  const repoLabel = meta.repo === '不可用' ? '仓库不可用' : meta.repo;
  return `<header class="topbar"><div class="wrap"><span>${escapeHtml(repoLabel)} / ${escapeHtml(pageName)}</span><span class="snapshot">${meta.localPreview ? '本地预览' : `PR #${meta.number} · ${shortSha(meta.sha)}`}</span></div></header>`;
}

function pageHead(icon, title, lead, props) {
  return `<header><svg class="page-icon" viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg><h1 class="page-title" id="page-title">${escapeHtml(title)}</h1><p class="lead">${escapeHtml(lead)}</p><dl class="props">${props
    .map(([label, value]) => `<div class="prop"><span aria-hidden="true">·</span><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`)
    .join('')}</dl></header>`;
}

function warningsHtml(warnings) {
  if (!warnings.length) return '';
  return `<details class="warning" data-truncation aria-label="输入与截断提示"><summary>读取边界 · ${warnings.length} 项提示</summary><ul>${warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul></details>`;
}

function linkOrText(label, url) {
  return url ? `<a href="${attr(url)}">${escapeHtml(label)}</a>` : `<span>${escapeHtml(label)}</span>`;
}

function summaryCard(model) {
  return `<p class="summary"><strong data-change-summary>${escapeHtml(model.meta.summaryText)}</strong><br><span>${model.meta.localPreview ? '本地预览，不生成 PR 或运行链接。' : '结果绑定当前 head，仅记录输入事实，不授予合并或发布权限。'}</span></p>`;
}

function tabs() {
  return `<nav class="tabs" role="tablist" aria-label="页面视图"><button class="tab" id="tabDemo" role="tab" aria-controls="panelDemo" aria-selected="true" data-view="demo">交互演示</button><button class="tab" id="tabFiles" role="tab" aria-controls="panelFiles" aria-selected="false" tabindex="-1" data-view="files">逐项对照</button></nav>`;
}

function emptyState(label) {
  return `<div class="empty">${escapeHtml(label)}</div>`;
}

function patchPreview(encoded, missing) {
  if (!encoded)
    return {
      before: missing ? '未提供 patch。' : '该文件没有可展示的前值。',
      after: missing ? '未提供 patch。' : '该文件没有可展示的后值。',
    };
  const patch = decodePatch(encoded);
  const before = [];
  const after = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@') || line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) continue;
    if (line.startsWith('-')) before.push(line.slice(1));
    else if (line.startsWith('+')) after.push(line.slice(1));
    else {
      before.push(line.slice(1));
      after.push(line.slice(1));
    }
  }
  return {
    before: before.join('\n') || '该文件没有可展示的前值。',
    after: after.join('\n') || '该文件没有可展示的后值。',
  };
}

function renderGenericLab(model) {
  if (!model.items.length) return emptyState('没有可展示的文件。');
  return `<section data-generic-lab aria-labelledby="generic-title"><h2 class="section-title" id="generic-title">按模块试用</h2><p class="copy">选择真实改动模块，试用页内视图，不执行 PR 代码。</p><div class="module-grid">${model.modules
    .map(
      (module) =>
        `<button type="button" class="trial" data-module-choice="${attr(module.id)}" aria-pressed="false"><strong>${escapeHtml(module.label)}</strong><span>${module.files} 个文件 · +${module.additions}/-${module.deletions}</span><span>${module.patches} 个可对照 patch</span></button>`,
    )
    .join('')}</div><p class="summary" data-module-result aria-live="polite">选择模块后显示试用提示。</p></section>`;
}

function renderNetworkLab(model) {
  const network = model.network;
  if (!network) return '';
  const first = network.services[0];
  const firstMode = network.addedModes[0];
  return `<section aria-labelledby="network-title"><h2 class="section-title" id="network-title">网络模式试用</h2><p class="copy">服务与模式取自当前 diff，切换只改页面说明，不发请求。</p><div class="network-layout"><div><label class="select" for="netService">服务 <select id="netService" data-net-service>${network.services
    .map((service) => `<option value="${attr(service.id)}" data-service="${attr(service.id)}">${escapeHtml(service.label)}</option>`)
    .join('')}</select></label><div class="modes" role="group" aria-label="新出现的模式">${network.addedModes
    .map(
      (mode) =>
        `<button type="button" class="mode" data-net-mode="${attr(mode)}" aria-pressed="${mode === firstMode ? 'true' : 'false'}">${escapeHtml(MODE_LABELS[mode] ?? mode)}</button>`,
    )
    .join(
      '',
    )}</div>${firstMode ? '' : '<p class="check-gap">diff 只删除模式，没有可切换的新模式。</p>'}<p class="copy">新增模式：${network.addedModes.map((mode) => escapeHtml(mode)).join('、') || '无'}。删除模式：${network.removedModes.map((mode) => escapeHtml(mode)).join('、') || '无'}。默认值只在 diff 明确提供时显示。</p></div><aside class="impact" aria-labelledby="impact-title"><h2 class="section-title" id="impact-title">${escapeHtml(first.label)} · ${escapeHtml(firstMode ? (MODE_LABELS[firstMode] ?? firstMode) : '无')}</h2><dl><div><dt>应用路径</dt><dd data-impact-app>${escapeHtml(network.rules[firstMode]?.app ?? '以 diff 为准')}</dd></div><div><dt>宿主规则</dt><dd data-impact-host>${escapeHtml(network.rules[firstMode]?.host ?? '以 diff 为准')}</dd></div></dl><p class="copy">只判断应用层路径，不发请求，也不代表 HTTP 200 或 403。</p><ul class="evidence">${network.evidence.map((path) => `<li><code>${escapeHtml(path)}</code></li>`).join('')}</ul></aside></div><p class="summary" data-network-result aria-live="polite">选择服务与模式后更新说明。</p></section>`;
}

function renderDiffItems(model) {
  if (!model.items.length) return emptyState('没有可展示的文件。');
  const missingPatch = model.items.find((item) => item.patchMissing);
  const first = model.items.find((item) => item.patchChars) ?? model.items[0];
  const preview = patchPreview(first.patchEncoded, first.patchMissing);
  return `<section aria-labelledby="diff-title"><h2 class="section-title" id="diff-title">逐项前后对照</h2><p class="copy">选择文件并切换前后或并排视图。展示内容只来自真实 patch；缺失、截断或输入不完整时会保留提示。</p>${missingPatch ? `<p class="check-gap" data-patch-missing>${escapeHtml(missingPatch.filename)} 未提供 patch，无法生成前后内容。</p>` : ''}<div class="toolbar"><div class="segmented" role="group" aria-label="对照方式"><button type="button" data-diff-mode="before" aria-pressed="false">仅前</button><button type="button" data-diff-mode="after" aria-pressed="true">仅后</button><button type="button" data-diff-mode="split" aria-pressed="false">并排</button></div><span class="count">${model.items.length} / ${model.meta.total} 项</span></div><div class="file-options" role="group" aria-label="选择文件">${model.items
    .map(
      (item) =>
        `<button type="button" class="file-pick" data-diff-pick="${item.index}" aria-pressed="${item === first ? 'true' : 'false'}"><span>${escapeHtml(item.filename)}</span><small>${escapeHtml(item.statusLabel)} · +${item.additions}/-${item.deletions}${item.patchMissing ? ' · 未提供 patch' : ''}${item.patchTruncated || item.aggregateTruncated ? ' · 已截断' : ''}</small></button>`,
    )
    .join(
      '',
    )}</div><article class="diff-card" data-diff-item data-index="${first.index}"><header class="diff-head"><span class="diff-title" data-diff-title>${escapeHtml(first.filename)}${first.previousFilename ? ` ← ${escapeHtml(first.previousFilename)}` : ''}</span><span class="meta-row" data-diff-tags><span class="tag">${escapeHtml(first.statusLabel)}</span><span class="tag">+${first.additions}/-${first.deletions}</span>${first.patchMissing ? '<span class="tag config" data-patch-missing>未提供 patch</span>' : ''}${first.patchTruncated || first.aggregateTruncated ? '<span class="tag config">已截断</span>' : ''}</span></header><div class="diff-body"><section class="diff-side" data-diff-before><h3>前</h3><pre data-diff-before-pre>${escapeHtml(preview.before)}</pre></section><section class="diff-side" data-diff-after><h3>后</h3><pre data-diff-after-pre>${escapeHtml(preview.after)}</pre></section></div><div class="links" data-diff-links>${sourceLink('查看当前源码', first.sourceUrl)}</div></article></section>`;
}

function renderTourGroups(model) {
  return `<aside class="tour-side" aria-label="导览筛选"><label class="copy" for="moduleFilter">模块</label><select id="moduleFilter" data-filter-module><option value="all">全部模块</option>${model.modules
    .map((module) => `<option value="${attr(module.id)}">${escapeHtml(module.label)} · ${module.files}</option>`)
    .join(
      '',
    )}</select><label class="copy" for="riskFilter">风险线索</label><select id="riskFilter" data-filter-risk><option value="all">全部风险</option>${RISK_ORDER.map(
    (risk) => `<option value="${attr(risk)}">${escapeHtml(RISK_LABELS[risk])}</option>`,
  ).join(
    '',
  )}</select><label class="copy" for="fileSearch">搜索</label><input id="fileSearch" type="search" data-search placeholder="路径或模块"><div class="toolbar"><div class="segmented" role="group" aria-label="分组"><button type="button" data-group-by="module" aria-pressed="true">按模块</button><button type="button" data-group-by="risk" aria-pressed="false">按风险</button></div></div><div class="summary"><span id="tourCount" aria-live="polite">${model.items.length} / ${model.meta.total} 项</span><div class="progress-track" role="progressbar" aria-label="核对进度" aria-valuemin="0" aria-valuemax="${model.items.length}" aria-valuenow="0"><div class="progress-fill" id="progressFill"></div></div><span id="progressText">0 / ${model.items.length} 项已核对</span><button type="button" class="btn" data-reset-progress>重置进度</button></div><ul class="risk-summary">${RISK_ORDER.map(
    (risk) => {
      const total = model.items.filter((item) => item.risks.some((entry) => entry.id === risk)).length;
      return total ? `<li><span>${escapeHtml(RISK_LABELS[risk])}</span><strong>${total}</strong></li>` : '';
    },
  ).join('')}</ul><p class="copy">核对完成只表示阅读过当前文件，不表示测试通过。权威结果见 PR 的 <code>01. Checks</code>。</p></aside>`;
}

function renderTourItems(model) {
  if (!model.items.length) return emptyState('没有可展示的文件。');
  return `<div data-tour-list>${model.items
    .map(
      (item) =>
        `<article class="tour-item" data-tour-item data-index="${item.index}" data-module="${attr(item.module)}" data-risks="${attr(item.risks.map((risk) => risk.id).join(' '))}" tabindex="-1" aria-labelledby="tour-${item.index}-title"><div class="tour-head"><span class="tour-path" id="tour-${item.index}-title">${escapeHtml(item.filename)}</span><span class="tag">${escapeHtml(item.statusLabel)}</span></div><div class="meta-row"><span class="tag">${escapeHtml(item.moduleLabel)}</span>${item.risks.map((risk) => `<span class="tag ${attr(risk.id)}">${escapeHtml(risk.label)}</span>`).join('')}<span class="tag">+${item.additions}/-${item.deletions}</span></div><p class="copy">${item.patchMissing ? '输入没有提供 patch，无法核对逐行差异。' : `真实 patch ${item.patchChars} 字符${item.patchTruncated || item.aggregateTruncated ? '，已按边界截断' : ''}。`}</p>${item.patchChars ? '' : '<p class="check-gap" data-patch-missing>未提供可核对的 patch。</p>'}<div class="links">${sourceLink('当前源码', item.sourceUrl)}${sourceLink('基线源码', item.baseUrl)}${model.meta.prUrl ? linkOrText('PR', model.meta.prUrl) : ''}<button type="button" class="btn" data-show-patch="${item.index}">查看差异</button></div><label class="check-label"><input type="checkbox" data-reviewed><span class="check-title">已在当前文件停靠点核对</span></label></article>`,
    )
    .join('')}</div>`;
}

function interactionScript() {
  return `(function(){
'use strict';
var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
var scrollMode=reduce?'auto':'smooth';
function q(selector,root){return(root||document).querySelector(selector)}
function qa(selector,root){return Array.from((root||document).querySelectorAll(selector))}
var tabs=qa('.tab'),panels=qa('.panel');
function setView(name){
var panelId='panel'+name.charAt(0).toUpperCase()+name.slice(1);
tabs.forEach(function(tab){var on=tab.dataset.view===name;tab.setAttribute('aria-selected',String(on));tab.tabIndex=on?0:-1});
panels.forEach(function(panel){panel.hidden=panel.id!==panelId});
}
tabs.forEach(function(tab,index,list){
tab.addEventListener('click',function(){setView(tab.dataset.view)});
tab.addEventListener('keydown',function(event){
if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
event.preventDefault();var next=index;
if(event.key==='ArrowRight')next=(index+1)%list.length;
if(event.key==='ArrowLeft')next=(index-1+list.length)%list.length;
if(event.key==='Home')next=0;
if(event.key==='End')next=list.length-1;
list[next].focus();list[next].click();
});
});
var data=JSON.parse(q('#render-data').textContent);
var patchById=new Map(data.items.map(function(item){return [String(item.index),item.patchEncoded||'']}));
function decodePatch(value){
if(!value)return '';
try{return new TextDecoder().decode(Uint8Array.from(atob(value),function(char){return char.charCodeAt(0)}))}catch(error){return ''}
}
function sides(patch){
var before=[],after=[];
String(patch||'').split('\\n').forEach(function(line){
if(line.startsWith('@@')||line.startsWith('+++')||line.startsWith('---')||line.startsWith('diff '))return;
if(line.startsWith('-'))before.push(line.slice(1));
else if(line.startsWith('+'))after.push(line.slice(1));
else{before.push(line.slice(1));after.push(line.slice(1))}
});
return {before:before.join('\\n'),after:after.join('\\n')};
}
var diffViewer=q('[data-diff-item]'),diffMode='after';
function makeTag(container,label,extra){
var element=document.createElement('span');element.className='tag'+(extra?' '+extra:'');element.textContent=label;container.appendChild(element);return element;
}
function paintDiff(item){
if(!diffViewer||!item)return;
diffViewer.dataset.index=String(item.index);
q('[data-diff-title]',diffViewer).textContent=item.filename+(item.previousFilename?' ← '+item.previousFilename:'');
var tags=q('[data-diff-tags]',diffViewer);tags.replaceChildren();
makeTag(tags,item.statusLabel);makeTag(tags,'+'+item.additions+'/-'+item.deletions);
if(item.patchMissing){var missing=makeTag(tags,'未提供 patch','config');missing.dataset.patchMissing=''}
if(item.patchTruncated||item.aggregateTruncated)makeTag(tags,'已截断','config');
var before=q('[data-diff-before]',diffViewer),after=q('[data-diff-after]',diffViewer);
var beforePre=q('[data-diff-before-pre]',diffViewer),afterPre=q('[data-diff-after-pre]',diffViewer);
var encoded=patchById.get(String(item.index))||'';
if(!encoded||item.patchMissing){beforePre.textContent=item.patchMissing?'未提供 patch。':'该文件没有可展示的前值。';afterPre.textContent=item.patchMissing?'未提供 patch。':'该文件没有可展示的后值。'}
else{var parts=sides(decodePatch(encoded));beforePre.textContent=parts.before||'（该 patch 没有可显示的前值）';afterPre.textContent=parts.after||'（该 patch 没有可显示的后值）'}
before.hidden=diffMode==='after';after.hidden=diffMode==='before';
diffViewer.querySelector('.diff-body').style.gridTemplateColumns=diffMode==='split'?'repeat(2,minmax(0,1fr))':'1fr';
qa('[data-diff-mode]').forEach(function(button){button.setAttribute('aria-pressed',String(button.dataset.diffMode===diffMode))});
var links=q('[data-diff-links]',diffViewer);links.replaceChildren();
function addLink(label,url){if(!url)return;var link=document.createElement('a');link.href=url;link.textContent=label;links.appendChild(link)}
addLink('查看当前源码',item.sourceUrl);addLink('查看基线源码',item.baseUrl);
}
var pickButtons=qa('[data-diff-pick]');
function pickDiff(index){
var item=data.items.find(function(candidate){return String(candidate.index)===String(index)})||data.items[0];
if(!item)return;
pickButtons.forEach(function(button){button.setAttribute('aria-pressed',String(String(button.dataset.diffPick)===String(item.index)))});
paintDiff(item);
}
pickButtons.forEach(function(button){button.addEventListener('click',function(){pickDiff(button.dataset.diffPick)})});
qa('[data-diff-mode]').forEach(function(button){button.addEventListener('click',function(){diffMode=button.dataset.diffMode;var active=pickButtons.find(function(candidate){return candidate.getAttribute('aria-pressed')==='true'})||pickButtons[0];if(active)pickDiff(active.dataset.diffPick)})});
if(diffViewer&&data.items.length){var initial=pickButtons.find(function(candidate){return candidate.getAttribute('aria-pressed')==='true'})||pickButtons[0];pickDiff(initial?initial.dataset.diffPick:data.items[0].index)}
qa('[data-module-choice]').forEach(function(button){button.addEventListener('click',function(){qa('[data-module-choice]').forEach(function(candidate){candidate.setAttribute('aria-pressed',String(candidate===button))});var module=data.modules.find(function(candidate){return candidate.id===button.dataset.moduleChoice});var out=q('[data-module-result]');if(out&&module)out.textContent='已选择 '+module.label+'：'+module.files+' 个文件，'+module.patches+' 个可对照 patch。建议先看 '+module.trials.join('、')+'。'})});
var net=q('.network-layout');
if(net){
function paintNet(){
var select=q('[data-net-service]',net);var serviceId=select?select.value:(data.network.services[0]||{}).id||'';
var modes=qa('[data-net-mode]',net);var active=modes.find(function(button){return button.getAttribute('aria-pressed')==='true'})||modes[0];
var mode=active?active.dataset.netMode:(data.network.addedModes[0]||'');var rule=(data.network.rules||{})[mode];
var service=(data.network.services||[]).find(function(item){return item.id===serviceId})||{};var label=service.label||serviceId||'变更条目';
var title=q('#impact-title',net),app=q('[data-impact-app]',net),host=q('[data-impact-host]',net),out=q('[data-network-result]',net);
if(title)title.textContent=label+' · '+((rule&&rule.label)||mode||'无');
if(app)app.textContent=rule?rule.app:'以 diff 为准';
if(host)host.textContent=rule?rule.host:'以 diff 为准';
if(out)out.textContent=mode?'正在查看 '+label+' · '+mode+'。只展示应用层路径，不发请求。':'diff 没有新增可切换模式。';
}
var serviceSelect=q('[data-net-service]',net);if(serviceSelect)serviceSelect.addEventListener('change',paintNet);
qa('[data-net-mode]',net).forEach(function(button){button.addEventListener('click',function(){qa('[data-net-mode]',net).forEach(function(candidate){candidate.setAttribute('aria-pressed',String(candidate===button))});paintNet()})});
paintNet();
}
var moduleFilter=q('[data-filter-module]'),riskFilter=q('[data-filter-risk]'),search=q('[data-search]'),tourItems=qa('[data-tour-item]'),tourCount=q('#tourCount'),tourList=q('[data-tour-list]'),groupMode='module';
function groupKey(item){return groupMode==='risk'?(item.dataset.risks.split(' ')[0]||'docs'):(item.dataset.module||'core')}
function groupLabel(key){if(groupMode==='risk')return(data.riskLabels||{})[key]||key;var found=(data.modules||[]).find(function(module){return module.id===key});return found?found.label:key}
function orderTour(){
if(!tourList)return;
var fragment=document.createDocumentFragment(),previous='';
tourItems.slice().sort(function(left,right){return groupKey(left).localeCompare(groupKey(right))||Number(left.dataset.index)-Number(right.dataset.index)}).forEach(function(item){
var key=groupKey(item);
if(key!==previous){var heading=document.createElement('h3');heading.className='section-title group-heading';heading.dataset.groupHeading='';heading.textContent=groupLabel(key);fragment.appendChild(heading);previous=key}
fragment.appendChild(item);
});
tourList.replaceChildren(fragment);
}
function filterTour(){
var moduleValue=moduleFilter?moduleFilter.value:'all',riskValue=riskFilter?riskFilter.value:'all',query=search?search.value.trim().toLowerCase():'',visible=0;
tourItems.forEach(function(item){var ok=(moduleValue==='all'||item.dataset.module===moduleValue)&&(riskValue==='all'||item.dataset.risks.split(' ').includes(riskValue))&&(!query||item.textContent.toLowerCase().includes(query));item.hidden=!ok;if(ok)visible++});
var current=null,count=0;
qa('[data-tour-list] > *').forEach(function(node){if(node.dataset.groupHeading!==undefined){if(current)current.hidden=count===0;current=node;count=0}else if(!node.hidden)count++});
if(current)current.hidden=count===0;
if(tourCount)tourCount.textContent=visible+' / '+data.meta.total+' 项';
}
orderTour();filterTour();
if(moduleFilter)moduleFilter.addEventListener('change',filterTour);
if(riskFilter)riskFilter.addEventListener('change',filterTour);
if(search)search.addEventListener('input',filterTour);
qa('[data-group-by]').forEach(function(button){button.addEventListener('click',function(){groupMode=button.dataset.groupBy;qa('[data-group-by]').forEach(function(candidate){candidate.setAttribute('aria-pressed',String(candidate===button))});orderTour();filterTour()})});
var checks=qa('[data-reviewed]'),fill=q('#progressFill'),progressText=q('#progressText'),track=fill&&fill.parentElement;
function updateProgress(){
var done=checks.filter(function(input){return input.checked}).length;
if(fill)fill.style.width=(checks.length?done/checks.length*100:0)+'%';
if(track)track.setAttribute('aria-valuenow',String(done));
if(progressText)progressText.textContent=done+' / '+checks.length+' 项已核对';
checks.forEach(function(input){var item=input.closest('[data-tour-item]');if(item)item.dataset.complete=String(input.checked)});
}
checks.forEach(function(input){input.addEventListener('change',updateProgress)});
var reset=q('[data-reset-progress]');if(reset)reset.addEventListener('click',function(){checks.forEach(function(input){input.checked=false});updateProgress()});
updateProgress();
qa('[data-show-patch]').forEach(function(button){button.addEventListener('click',function(){var item=button.closest('[data-tour-item]');if(!item)return;var pre=item.querySelector('[data-tour-patch]');if(!pre){pre=document.createElement('pre');pre.className='patch';pre.dataset.tourPatch='';item.appendChild(pre)}var encoded=patchById.get(String(button.dataset.showPatch))||'';pre.textContent=encoded?decodePatch(encoded):'未提供 patch。';pre.scrollIntoView({behavior:scrollMode,block:'nearest'})})});
qa('[data-jump]').forEach(function(button){button.addEventListener('click',function(event){var item=document.getElementById(button.dataset.jump);if(!item)return;event.preventDefault();item.scrollIntoView({behavior:scrollMode,block:'start'});item.focus({preventScroll:true})})});
})();`;
}

function page(title, model, body, pageType) {
  return `${shellHead(title, model.meta)}<body ${pageType}>
<a class="skip-link" href="#main">跳到正文</a>
${topbar(model.meta, title)}
<main class="wrap doc" id="main">${body}</main>
<script type="application/json" id="render-data">${safeJson({
    meta: model.meta,
    items: model.items,
    modules: model.modules,
    network: model.network,
    warnings: model.warnings,
    riskLabels: RISK_LABELS,
  })}</script>
<script>${interactionScript()}</script>
</body>
</html>`;
}

function demoBody(model) {
  const props = [
    ['提交', `<code>${escapeHtml(shortSha(model.meta.sha))}</code>`],
    ['基线', `<code>${escapeHtml(shortSha(model.meta.base))}</code>`],
    ...(model.meta.localPreview ? [] : [['运行', `<code>${escapeHtml(model.meta.dshRun)}</code>`]]),
  ];
  const networkLab = renderNetworkLab(model);
  const overview = `<section class="panel" id="panelDemo" role="tabpanel" aria-labelledby="tabDemo">${networkLab ? `<section data-network-lab>${networkLab}</section>` : renderGenericLab(model)}${summaryCard(model)}${warningsHtml(model.warnings)}</section>`;
  const files = `<section class="panel" id="panelFiles" role="tabpanel" aria-labelledby="tabFiles" hidden>${renderDiffItems(model)}</section>`;
  return `${pageHead(
    '<path d="M8 10h20M8 18h14M8 26h18"></path><circle cx="27" cy="9" r="2"></circle><circle cx="24" cy="26" r="2"></circle>',
    'PR 交互演示',
    '从真实 diff 出发，试用受影响模块并逐项查看前后变化。',
    props,
  )}${tabs()}${overview}${files}<footer class="footer"><p>${model.meta.localPreview ? '本地预览' : `PR #${model.number}`} · head <code>${escapeHtml(shortSha(model.meta.sha))}</code> · 自包含页面，不联网。</p></footer>`;
}

function tourBody(model) {
  const props = [
    ['覆盖', `${model.items.length} / ${model.meta.total} 个文件`],
    ['风险', `${model.items.filter((item) => item.primaryRisk !== 'docs').length} 个代码或验证文件`],
    ...(model.meta.localPreview ? [] : [['运行', `<code>${escapeHtml(model.meta.dshRun)}</code>`]]),
  ];
  const externalLinks = [
    model.meta.prUrl ? linkOrText('打开 PR', model.meta.prUrl) : '',
    model.meta.runUrl ? linkOrText('运行详情', model.meta.runUrl) : '',
    model.meta.commitUrl ? linkOrText('当前提交', model.meta.commitUrl) : '',
  ]
    .filter(Boolean)
    .join('');
  return `${pageHead(
    '<path d="M8 7h20v22H8z"></path><path d="M12 12h8M12 17h12M12 22h9"></path><circle cx="25" cy="11" r="2"></circle>',
    'PR 代码导览',
    '按模块、风险线索与真实文件定位改动。核对完成不等于测试通过。',
    props,
  )}${summaryCard(model)}${warningsHtml(model.warnings)}<section class="toolbar" aria-label="导览工具"><span class="count">按模块或风险筛选</span>${externalLinks || '<span>本地预览 · 无外部运行链接</span>'}</section><div class="tour-layout">${renderTourGroups(model)}<div><h2 class="section-title">真实文件</h2><p class="copy">每个停靠点包含真实增删行、模块、风险线索与固定提交源码链接。缺失 patch 的文件只保留可核对事实。</p>${renderTourItems(model)}</div></div><footer class="footer"><p>${model.meta.localPreview ? '本地预览' : `PR #${model.number}`} · 报告绑定 head <code>${escapeHtml(shortSha(model.meta.sha))}</code> · 不授予合并或发布权限。</p></footer>`;
}

function attachDerived(model) {
  const repo = parseRepository(model.meta.repo);
  const derived = { ...model, repoParsed: repo };
  derived.items = model.items.map((item) => ({
    ...item,
    sourceUrl: item.status === 'removed' || item.filenameTruncated ? undefined : sourceUrl(repo, model.meta.sha, item.filename),
    baseUrl:
      item.status === 'added' || item.filenameTruncated || (item.status === 'renamed' && item.previousFilenameTruncated)
        ? undefined
        : sourceUrl(repo, model.meta.base, item.status === 'renamed' && item.previousFilename ? item.previousFilename : item.filename),
  }));
  derived.modules = groupModules(derived.items);
  return derived;
}

export function render(input) {
  const model = attachDerived(normalize(input));
  return {
    demo: page('PR 交互演示', model, demoBody(model), 'data-demo-page'),
    tour: page('PR 代码导览', model, tourBody(model), 'data-tour-page'),
  };
}
