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
const PATCH_GAP = '\n… [截断：省略部分差异] …\n';
const MAX_KEY_BLOCKS = 6;
const MAX_KEY_CHARS = 420;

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

function patchBlockScore(lines) {
  const content = lines.map((line) => line.text.slice(1)).join('\n');
  const signals =
    content.match(
      /(?<![A-Za-z0-9_$])(?:if|else|for|while|switch|return|throw|catch|assert|expect|test)(?![A-Za-z0-9_$])|&&|\|\||===|!==|==|!=|>=|<=|=>|[<>]/gu,
    ) ?? [];
  return (
    10 +
    Math.min(lines.length, 8) +
    Math.min(signals.length, 8) * 2 +
    (lines.some((line) => line.text.startsWith('+')) ? 1 : 0) +
    (lines.some((line) => line.text.startsWith('-')) ? 1 : 0)
  );
}

function patchExcerpt(value, limit) {
  if (value.length <= limit) return value;
  const gap = PATCH_GAP;
  if (limit < gap.length + 3) return value.slice(0, limit);
  const edge = Math.floor(limit / 3);
  const safeEdge = Math.floor(limit / 2);
  const budget = limit - edge * 2 - (MAX_KEY_BLOCKS + 1) * gap.length;
  const pool = [];
  if (budget > 0) {
    let unit = [];
    let start = 0;
    const flush = () => {
      const length = unit.length ? unit.at(-1).end - unit[0].start : 0;
      if (length && length <= MAX_KEY_CHARS && length <= budget)
        pool.push({ start: unit[0].start, end: unit.at(-1).end, length, score: patchBlockScore(unit) });
      unit = [];
    };
    for (const text of value.split('\n')) {
      const end = start + text.length + (start + text.length < value.length ? 1 : 0);
      const sign = text[0];
      const content = (sign === '+' || sign === '-') && !/^(?:\+\+\+|---)/u.test(text) ? text.slice(1).trim() : '';
      const changed = Boolean(content) && !/^(?:\/\/|\/\*|\*)/u.test(content) && start >= safeEdge && end <= value.length - safeEdge;
      if (changed) unit.push({ start, end, text });
      else flush();
      start = end;
    }
    flush();
  }
  pool.sort((left, right) => right.score - left.score || left.start - right.start);
  const blocks = [];
  let used = 0;
  for (const item of pool) {
    if (blocks.length >= MAX_KEY_BLOCKS) break;
    if (used + item.length <= budget) {
      blocks.push(item);
      used += item.length;
    }
  }
  blocks.sort((left, right) => left.start - right.start);
  if (!blocks.length) {
    const available = limit - gap.length;
    const head = Math.floor(available / 2);
    return `${value.slice(0, head)}${gap}${value.slice(value.length - (available - head))}`;
  }
  const extra = Math.max(0, limit - edge * 2 - used - (blocks.length + 1) * gap.length);
  const head = edge + Math.floor(extra / 2);
  const tail = edge + extra - Math.floor(extra / 2);
  let result = value.slice(0, head);
  for (const block of blocks) result += gap + value.slice(block.start, block.end);
  return `${result}${gap}${value.slice(value.length - tail)}`;
}

function normalizeFile(raw, index, patchBudget, warnings) {
  const source = raw !== null && typeof raw === 'object' ? raw : {};
  const filename = text(source.filename, MAX_FIELD_CHARS);
  const previous = text(source.previous_filename, MAX_FIELD_CHARS);
  const fullPatch = text(source.patch, Number.MAX_SAFE_INTEGER).value;
  const additions = count(source.additions);
  const deletions = count(source.deletions);
  const status = STATUSES.has(source.status) ? source.status : 'modified';
  const perFileTruncated = fullPatch.length > MAX_PATCH_CHARS;
  const pageLimit = patchBudget.remaining > 0 ? Math.min(MAX_PATCH_CHARS, patchBudget.remaining) : 0;
  const excerpt = pageLimit > 0 && fullPatch ? patchExcerpt(fullPatch, pageLimit) : undefined;
  const retention = excerpt && excerpt.length > PATCH_GAP.length + 2 ? '，保留关键变更与尾部' : '';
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
    patchTruncated: perFileTruncated,
    aggregateTruncated: false,
    aggregateOmitted: false,
    patchMissing: !fullPatch || !/^@@ /mu.test(fullPatch),
  };
  if (perFileTruncated) warnings.push(`第 ${index + 1} 个文件的 patch 超过 ${MAX_PATCH_CHARS} 字符，已截断${retention}。`);
  if (item.filenameTruncated || item.previousFilenameTruncated)
    warnings.push(`第 ${index + 1} 个文件的路径超过 ${MAX_FIELD_CHARS} 字符，已截断。`);
  if (item.patchMissing) warnings.push(`第 ${index + 1} 个文件未提供 patch，导览保留路径、状态和行数。`);
  if (excerpt) {
    item.patchEncoded = encodePatch(excerpt);
    item.patchChars = excerpt.length;
    item.aggregateTruncated = excerpt.length < Math.min(fullPatch.length, MAX_PATCH_CHARS);
    patchBudget.remaining -= excerpt.length;
    if (item.aggregateTruncated)
      warnings.push(`第 ${index + 1} 个文件的 patch 因累计 ${MAX_PAGE_PATCH_CHARS} 字符上限被截断${retention}。`);
  } else if (fullPatch) {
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

const ICON_PATHS = {
  globe:
    '<circle cx="12" cy="12" r="9"></circle><path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9M12 3c-2.5 2.5-3.8 5.5-3.8 9s1.3 6.5 3.8 9"></path>',
  search: '<circle cx="11" cy="11" r="6"></circle><path d="m16 16 4 4"></path>',
  flame: '<path d="M12 3c1.7 3.2 5.5 5 5.5 10a5.5 5.5 0 0 1-11 0c0-2.2 1-4 2.5-5.4.2 1.6 1 2.7 2 3.4C11 8.7 10.7 5.8 12 3Z"></path>',
  book: '<path d="M5 5.5A2.5 2.5 0 0 1 7.5 3H19v16H7.5A2.5 2.5 0 0 0 5 21.5v-16Z"></path><path d="M5 19a2.5 2.5 0 0 1 2.5-2.5H19"></path>',
  spark:
    '<path d="m12 3 1.6 4.7L18 9.5l-4.4 1.8L12 16l-1.6-4.7L6 9.5l4.4-1.8L12 3Z"></path><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"></path>',
  terminal: '<path d="m5 7 5 5-5 5M12 17h7"></path>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"></path><path d="m3 12 9 5 9-5M3 16l9 5 9-5"></path>',
  branch:
    '<circle cx="6" cy="5" r="2"></circle><circle cx="18" cy="7" r="2"></circle><circle cx="6" cy="19" r="2"></circle><path d="M6 7v10M8 17c4 0 8-2 8-8"></path>',
  shield: '<path d="M12 3 5 6v5c0 4.6 2.9 8 7 10 4.1-2 7-5.4 7-10V6l-7-3Z"></path><path d="m9 12 2 2 4-5"></path>',
  code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"></path>',
  file: '<path d="M6 3h8l4 4v14H6V3Z"></path><path d="M14 3v5h4"></path>',
  grid: '<rect x="4" y="4" width="6" height="6" rx="1"></rect><rect x="14" y="4" width="6" height="6" rx="1"></rect><rect x="4" y="14" width="6" height="6" rx="1"></rect><rect x="14" y="14" width="6" height="6" rx="1"></rect>',
  check: '<path d="m5 12 4 4L19 6"></path>',
  chevronDown: '<path d="m6 9 6 6 6-6"></path>',
  arrowLeft: '<path d="m14 6-6 6 6 6"></path>',
  arrowRight: '<path d="m10 6 6 6-6 6"></path>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"></path>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"></path><path d="M18.4 9A7 7 0 0 0 6 6.6L4 9M5.6 15A7 7 0 0 0 18 17.4l2-2.4"></path>',
  external: '<path d="M14 5h5v5M19 5l-8 8"></path><path d="M19 14v5H5V5h5"></path>',
  play: '<path d="m8 5 11 7-11 7V5Z"></path>',
  commit: '<circle cx="12" cy="12" r="3"></circle><path d="M3 12h6M15 12h6"></path>',
  repo: '<path d="M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2V4Z"></path><path d="M5 16h14M9 8h6"></path>',
  pr: '<circle cx="6" cy="5" r="2"></circle><circle cx="6" cy="19" r="2"></circle><circle cx="18" cy="19" r="2"></circle><path d="M6 7v10M18 17V9a4 4 0 0 0-4-4h-3"></path><path d="m13 3-2 2 2 2"></path>',
};

function icon(name, extra = '') {
  return `<svg class="icon${extra ? ` ${extra}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] ?? ICON_PATHS.file}</svg>`;
}

function branchMark() {
  return `<svg class="branch-mark" data-branch-mark viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect x="1" y="1" width="30" height="30" rx="9" stroke="currentColor" stroke-width="1.5"></rect><circle cx="10" cy="9" r="2.2" fill="currentColor"></circle><circle cx="22" cy="12" r="2.2" fill="currentColor"></circle><circle cx="11" cy="23" r="2.2" fill="currentColor"></circle><path d="M10 11v10M12 21c5 0 10-2.5 10-9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"></path></svg>`;
}

function serviceIcon(id) {
  const value = String(id ?? '').toLowerCase();
  if (/fire|crawl/u.test(value)) return 'flame';
  if (/search|any/u.test(value)) return 'search';
  if (/exa|radar|tavily/u.test(value)) return 'spark';
  if (/zhihu|book|read/u.test(value)) return 'book';
  if (/tiny|fish|code/u.test(value)) return 'terminal';
  return 'globe';
}

function serviceSymbols(suffix) {
  return ['globe', 'search', 'flame', 'book', 'spark', 'terminal', 'shield', 'branch']
    .map(
      (name) =>
        `<symbol id="svc-${name}-${suffix}" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name]}</g></symbol>`,
    )
    .join('');
}

function diagramDefs(suffix) {
  return `<defs>${serviceSymbols(suffix)}<marker id="arrow-ink-${suffix}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1 9 5 1 9Z" fill="#c8c1b4"></path></marker><marker id="arrow-blue-${suffix}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1 9 5 1 9Z" fill="#1f4fff"></path></marker></defs>`;
}

function svgRoute(variant, mode, d, activeMode) {
  return `<g class="net-route" data-route="${mode}" data-active="${mode === activeMode ? 'true' : 'false'}"><path class="route-base" d="${d}" marker-end="url(#arrow-ink-${variant})"></path><path class="route-flow" d="${d}" marker-end="url(#arrow-blue-${variant})"></path></g>`;
}

function networkDiagram(variant, service, activeMode) {
  const label = text(service.label ?? service.id, 24).value || '服务';
  const glyph = serviceIcon(service.id);
  if (variant === 'mobile') {
    return `<svg class="network-svg" data-network-diagram="mobile" viewBox="0 0 360 520" role="img" aria-hidden="true">${diagramDefs('mobile')}<g class="net-common" data-common-route data-active="true"><path class="route-base" d="M76 78 C118 90 132 128 158 140" marker-end="url(#arrow-ink-mobile)"></path><path class="route-flow" d="M76 78 C118 90 132 128 158 140" marker-end="url(#arrow-blue-mobile)"></path></g><g><circle class="diagram-node diagram-node-accent" cx="52" cy="58" r="24"></circle><use data-net-service-icon href="#svc-${glyph}-mobile" x="40" y="46" width="24" height="24" color="#191918"></use><text class="diagram-label" data-net-service-label x="88" y="54">${escapeHtml(label)}</text><text class="diagram-sub" x="88" y="72">服务入口</text></g><g><circle class="diagram-node" cx="180" cy="142" r="22"></circle><use href="#svc-shield-mobile" x="169" y="131" width="22" height="22" color="#191918"></use><text class="diagram-label" x="180" y="180" text-anchor="middle">公开地址校验</text></g>${svgRoute('mobile', 'auto', 'M196 132 C248 118 288 160 288 202', activeMode)}<text class="diagram-route-label" data-route-label="auto" x="22" y="216">自动</text><text class="diagram-sub" x="22" y="235">服务原路径</text><text class="diagram-sub" x="22" y="251">按原实现决定</text><g><circle class="diagram-node" cx="288" cy="226" r="20"></circle><use href="#svc-branch-mobile" x="278" y="216" width="20" height="20" color="#191918"></use></g>${svgRoute('mobile', 'direct', 'M196 152 C246 166 288 250 288 308', activeMode)}<text class="diagram-route-label" data-route-label="direct" x="22" y="324">应用直连</text><text class="diagram-sub" x="22" y="343">绕过宿主代理</text><g><circle class="diagram-node" cx="288" cy="332" r="20"></circle><use href="#svc-globe-mobile" x="278" y="322" width="20" height="20" color="#191918"></use></g>${svgRoute('mobile', 'host', 'M196 156 C244 224 288 350 288 412', activeMode)}<text class="diagram-route-label" data-route-label="host" x="22" y="428">跟随宿主</text><text class="diagram-sub" x="22" y="447">代理 / NO_PROXY</text><g><circle class="diagram-node" cx="288" cy="436" r="20"></circle><use href="#svc-shield-mobile" x="278" y="426" width="20" height="20" color="#191918"></use></g></svg>`;
  }
  return `<svg class="network-svg" data-network-diagram="desktop" viewBox="0 0 760 420" role="img" aria-hidden="true">${diagramDefs('desktop')}<g class="net-common" data-common-route data-active="true"><path class="route-base" d="M104 210 H222" marker-end="url(#arrow-ink-desktop)"></path><path class="route-flow" d="M104 210 H222" marker-end="url(#arrow-blue-desktop)"></path></g><g><circle class="diagram-node diagram-node-accent" cx="76" cy="210" r="28"></circle><use data-net-service-icon href="#svc-${glyph}-desktop" x="63" y="197" width="26" height="26" color="#191918"></use><text class="diagram-label" data-net-service-label x="76" y="258" text-anchor="middle">${escapeHtml(label)}</text><text class="diagram-sub" x="76" y="276" text-anchor="middle">服务入口</text></g><g><circle class="diagram-node" cx="248" cy="210" r="24"></circle><use href="#svc-shield-desktop" x="237" y="199" width="22" height="22" color="#191918"></use><text class="diagram-label" x="248" y="254" text-anchor="middle">公开地址校验</text></g>${svgRoute('desktop', 'auto', 'M272 196 C332 196 336 86 438 86 H576', activeMode)}<text class="diagram-route-label" data-route-label="auto" x="438" y="66" text-anchor="middle">自动 · 服务原路径</text><g><circle class="diagram-node" cx="604" cy="86" r="22"></circle><use href="#svc-branch-desktop" x="593" y="75" width="22" height="22" color="#191918"></use><text class="diagram-label" x="604" y="126" text-anchor="middle">取决于原实现</text><text class="diagram-sub" x="604" y="144" text-anchor="middle">不断言真实出口</text></g>${svgRoute('desktop', 'direct', 'M272 210 H576', activeMode)}<text class="diagram-route-label" data-route-label="direct" x="438" y="192" text-anchor="middle">应用直连</text><g><circle class="diagram-node" cx="604" cy="210" r="22"></circle><use href="#svc-globe-desktop" x="593" y="199" width="22" height="22" color="#191918"></use><text class="diagram-label" x="604" y="250" text-anchor="middle">目标主机</text><text class="diagram-sub" x="604" y="268" text-anchor="middle">绕过宿主代理</text></g>${svgRoute('desktop', 'host', 'M272 224 C332 224 336 334 438 334 H576', activeMode)}<text class="diagram-route-label" data-route-label="host" x="438" y="316" text-anchor="middle">跟随宿主</text><g><circle class="diagram-node" cx="604" cy="334" r="22"></circle><use href="#svc-shield-desktop" x="593" y="323" width="22" height="22" color="#191918"></use><text class="diagram-label" x="604" y="374" text-anchor="middle">宿主出口</text><text class="diagram-sub" x="604" y="392" text-anchor="middle">代理 / NO_PROXY</text></g></svg>`;
}

function patchCodeMarkup(encoded, side = 'all', missing = false) {
  const emptyLabel =
    side === 'before' ? '该文件没有可展示的前值。' : side === 'after' ? '该文件没有可展示的后值。' : '未提供可展示的 patch。';
  if (!encoded || missing) return `<div class="code-empty">${escapeHtml(missing ? '未提供 patch。' : emptyLabel)}</div>`;
  const lines = [];
  for (const raw of decodePatch(encoded).split('\n')) {
    const header = raw.startsWith('@@') || raw.startsWith('+++') || raw.startsWith('---') || raw.startsWith('diff ');
    if (side === 'all') {
      if (header) lines.push({ kind: 'meta', sign: '', text: raw });
      else if (raw.startsWith('+')) lines.push({ kind: 'add', sign: '+', text: raw.slice(1) });
      else if (raw.startsWith('-')) lines.push({ kind: 'del', sign: '-', text: raw.slice(1) });
      else lines.push({ kind: 'ctx', sign: ' ', text: raw.startsWith(' ') ? raw.slice(1) : raw });
      continue;
    }
    if (header) continue;
    if (side === 'before') {
      if (raw.startsWith('+')) continue;
      if (raw.startsWith('-')) lines.push({ kind: 'del', sign: '-', text: raw.slice(1) });
      else lines.push({ kind: 'ctx', sign: ' ', text: raw.startsWith(' ') ? raw.slice(1) : raw });
      continue;
    }
    if (raw.startsWith('-')) continue;
    if (raw.startsWith('+')) lines.push({ kind: 'add', sign: '+', text: raw.slice(1) });
    else lines.push({ kind: 'ctx', sign: ' ', text: raw.startsWith(' ') ? raw.slice(1) : raw });
  }
  if (!lines.length) return `<div class="code-empty">${escapeHtml(emptyLabel)}</div>`;
  return `<div class="code-lines">${lines
    .map(
      (line) =>
        `<span class="code-line code-${line.kind}"><span class="code-sign" aria-hidden="true">${escapeHtml(line.sign)}</span><code>${escapeHtml(line.text || ' ')}</code></span>`,
    )
    .join('')}</div>`;
}

function baseCss() {
  return `
:root{--paper:#fbf8f0;--paper-strong:#fffdf8;--surface:#ffffff;--warm:#f6f5f4;--warm2:#f8f5ed;--ink:#191918;--body:#2f2e2a;--muted:#66645e;--faint:#969187;--line:#ded9ce;--line-strong:#c8c1b4;--accent:#1f4fff;--accent-ink:#153cc7;--accent-soft:#e8edff;--green:#e6f2e9;--green-ink:#175b3a;--red:#fbe8e9;--red-ink:#8a2832;--amber:#fbf1d7;--amber-ink:#67501f;--radius-sm:6px;--radius-md:10px;--radius-lg:14px;--ease:cubic-bezier(.2,.7,.2,1);--out:cubic-bezier(.22,1,.36,1);--sans:ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box}html{scroll-behavior:smooth;-webkit-font-smoothing:antialiased}body{margin:0;background:var(--paper);color:var(--body);font:14px/1.55 var(--sans);font-variant-numeric:tabular-nums}button,input,select{font:inherit;color:inherit}button{cursor:pointer}[hidden]{display:none!important}code{font-family:var(--mono);font-size:.92em;background:var(--warm);border-radius:4px;padding:1px 4px;overflow-wrap:anywhere}a{color:var(--accent-ink);text-decoration-color:#9fb0ff;text-underline-offset:3px}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible,[tabindex]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.skip-link{position:fixed;left:12px;top:-64px;z-index:40;background:var(--ink);color:#fff;padding:10px 14px;border-radius:var(--radius-sm);text-decoration:none}.skip-link:focus{top:10px}
.wrap{width:min(100%,1100px);margin:auto;padding:0 22px}.doc{padding:16px 0 56px}
.topbar{position:sticky;top:0;z-index:30;background:rgba(251,248,240,.95);border-bottom:1px solid var(--line);backdrop-filter:blur(10px)}.topbar .wrap{min-height:56px;display:flex;align-items:center;justify-content:space-between;gap:12px}.topbar-left,.topbar-actions{display:flex;align-items:center;gap:8px;min-width:0}.branch-mark{width:32px;height:32px;flex:none;color:var(--accent)}.brand-copy{display:flex;align-items:baseline;gap:6px;white-space:nowrap}.brand-name{color:var(--ink);font-weight:760;letter-spacing:-.015em}.page-crumb{color:var(--muted);font-size:12px}.top-action,.repo-button,.rev-button{display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:0 10px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--paper-strong);color:var(--ink);text-decoration:none;font-size:12px;font-weight:650;transition:background-color 200ms var(--ease),border-color 200ms var(--ease),color 200ms var(--ease),transform 140ms var(--out)}.top-action:hover,.repo-button:hover,.rev-button:hover{border-color:var(--line-strong);background:var(--surface)}.top-action:active,.repo-button:active,.rev-button:active{transform:scale(.97)}.repo-name{max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.icon{width:18px;height:18px;flex:none}.workbench-head{display:flex;align-items:flex-end;justify-content:space-between;gap:18px;padding:4px 0 14px;border-bottom:1px solid var(--line)}.workbench-title{display:flex;align-items:center;gap:11px;min-width:0}.title-icon{width:38px;height:38px;display:grid;place-items:center;flex:none;border:1px solid var(--line);border-radius:11px;background:var(--paper-strong);color:var(--accent)}.page-title{margin:0;color:var(--ink);font-size:22px;line-height:1.2;letter-spacing:-.025em;font-weight:740}.lead{max-width:70ch;margin:4px 0 0;color:var(--muted);font-size:13px;text-wrap:pretty}.props{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;margin:0}.prop{display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:0 8px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--paper-strong);font-size:12px}.prop dt{color:var(--faint)}.prop dd{margin:0;color:var(--body);min-width:0;overflow-wrap:anywhere}
.tabs{margin-top:12px;max-width:360px}.segmented{position:relative;display:grid;grid-template-columns:repeat(var(--seg-count,2),minmax(0,1fr));padding:3px;border:1px solid var(--line);border-radius:var(--radius-md);background:var(--warm);overflow:hidden;isolation:isolate}.segmented::before{content:"";position:absolute;z-index:0;top:3px;bottom:3px;left:3px;width:calc((100% - 6px)/var(--seg-count,2));border-radius:7px;background:var(--accent);transform:translateX(calc(var(--seg-index,0)*100%));transition:transform 240ms var(--ease),background-color 200ms var(--ease)}.segmented button{position:relative;z-index:1;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;border:0;background:none;color:var(--muted);padding:0 10px;font-size:12px;font-weight:680;white-space:nowrap;transition:color 200ms var(--ease)}.segmented button[aria-pressed="true"],.segmented button[aria-selected="true"]{color:#fff}
.panel{padding-top:14px}.section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;margin-bottom:12px}.section-title{margin:0;color:var(--ink);font-size:18px;font-weight:720;line-height:1.3;letter-spacing:-.015em;text-wrap:balance}.copy{margin:4px 0 0;color:var(--muted);font-size:13px;text-wrap:pretty}.count{color:var(--muted);font-size:12px;white-space:nowrap}.status-strip{display:flex;gap:10px;align-items:flex-start;margin:12px 0;padding:10px 12px;border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:var(--radius-sm);background:var(--paper-strong)}.status-strip p{margin:0;font-size:13px}.status-strip strong{color:var(--ink)}.status-strip span{display:block;margin-top:2px;color:var(--muted);font-size:12px}
.warning{background:var(--amber);color:var(--amber-ink);border:1px solid #ead79e;border-radius:var(--radius-sm);margin:10px 0;padding:0 12px}.warning summary{display:flex;align-items:center;min-height:44px;font-weight:650;cursor:pointer;list-style:none}.warning summary::-webkit-details-marker{display:none}.warning summary::after{content:"+";margin-left:auto;font-size:18px;line-height:1;transition:transform 200ms var(--ease)}.warning[open] summary::after{transform:rotate(45deg)}.warning ul{margin:0 0 12px;padding-left:20px;font-size:13px}
.filter-drawer{border:1px solid var(--line);border-radius:var(--radius-md);background:var(--paper-strong);margin:8px 0}.filter-drawer>summary{display:flex;align-items:center;gap:8px;min-height:44px;padding:0 12px;color:var(--ink);font-weight:680;cursor:pointer;list-style:none}.filter-drawer>summary::-webkit-details-marker{display:none}.filter-drawer>summary::after{content:"";width:7px;height:7px;margin-left:8px;border-right:1.8px solid currentColor;border-bottom:1.8px solid currentColor;transform:rotate(45deg);transition:transform 200ms var(--ease)}.filter-drawer[open]>summary::after{transform:rotate(225deg)}.summary-note{margin-left:auto;color:var(--faint);font-size:12px;font-weight:500}.filter-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;padding:12px;border-top:1px solid var(--line)}details[open]>.disclosure-body{animation:reveal 200ms var(--ease)}@keyframes reveal{from{opacity:.35;transform:translateY(-4px)}to{opacity:1;transform:none}}
.field{display:grid;gap:5px;align-content:start;color:var(--muted);font-size:12px}.field-label{font-weight:620}.select-wrap,.search-wrap{position:relative;display:flex;align-items:center}.select-wrap>.icon,.search-wrap>.icon{position:absolute;left:10px;color:var(--faint);pointer-events:none}.select-wrap select,.search-wrap input{appearance:none;-webkit-appearance:none;width:100%;min-height:40px;border:1px solid var(--line-strong);border-radius:var(--radius-sm);background:var(--surface);padding:0 32px 0 34px;color:var(--ink);font-size:13px;transition:border-color 200ms var(--ease),background-color 200ms var(--ease)}.select-wrap select{padding-right:32px}.select-wrap .select-chevron{left:auto;right:9px}.select-wrap select:hover,.search-wrap input:hover{border-color:var(--accent)}.risk-summary{display:flex;flex-wrap:wrap;gap:6px 10px;grid-column:span 2;margin:0;padding:0;list-style:none}.risk-summary li{display:inline-flex;align-items:center;gap:5px;color:var(--muted);font-size:12px}.risk-summary strong{color:var(--ink)}.filter-note{grid-column:span 2;margin:0;color:var(--muted);font-size:12px}
.btn,.icon-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;padding:0 11px;border:1px solid var(--line-strong);border-radius:var(--radius-sm);background:var(--surface);color:var(--ink);font-size:12px;font-weight:680;transition:background-color 200ms var(--ease),border-color 200ms var(--ease),color 200ms var(--ease),transform 140ms var(--out)}.btn:hover,.icon-btn:hover:not(:disabled){border-color:var(--accent);background:var(--accent-soft);color:var(--accent-ink)}.btn:active,.icon-btn:active:not(:disabled),.module-choice:active,.service-option:active,.file-pick:active,.tour-file:active{transform:scale(.97)}.icon-btn:disabled{opacity:.4;cursor:not-allowed}
.module-workspace{display:grid;grid-template-columns:240px minmax(0,1fr);gap:14px;align-items:start}.module-list{display:grid;gap:4px}.module-choice{display:grid;grid-template-columns:32px minmax(0,1fr);gap:9px;align-items:center;width:100%;min-height:56px;padding:8px 10px;border:1px solid transparent;border-radius:var(--radius-sm);background:transparent;text-align:left;color:var(--body);transition:background-color 200ms var(--ease),border-color 200ms var(--ease),color 200ms var(--ease),transform 140ms var(--out)}.module-choice:hover{border-color:var(--line);background:var(--paper-strong)}.module-choice[aria-pressed="true"]{border-color:#b9c6ff;background:var(--accent-soft);color:var(--ink)}.choice-icon{width:30px;height:30px;display:grid;place-items:center;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--accent)}.module-choice strong{display:block;font-size:13px}.module-choice small{display:block;margin-top:2px;color:var(--muted);font-size:11px}.module-preview{border:1px solid var(--line);border-radius:var(--radius-md);background:var(--paper-strong);overflow:hidden}.preview-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-bottom:1px solid var(--line)}.preview-title{min-width:0;color:var(--ink);font-size:14px;font-weight:680;overflow-wrap:anywhere}.preview-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.code-panel{min-width:0;background:var(--warm2)}.code-panel+.code-panel{border-left:1px solid var(--line)}.code-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:34px;padding:0 10px;border-bottom:1px solid var(--line);background:var(--paper-strong);color:var(--muted);font-size:12px;font-weight:620}.code-lines{max-height:360px;overflow:auto;padding:6px 0;font:12px/1.65 var(--mono)}.code-line{display:grid;grid-template-columns:20px minmax(0,1fr);gap:8px;padding:0 10px;white-space:pre-wrap;overflow-wrap:anywhere}.code-sign{color:var(--faint);text-align:center;user-select:none}.code-line code{font:inherit;background:none;padding:0;color:inherit}.code-add{background:var(--green);color:var(--green-ink)}.code-del{background:var(--red);color:var(--red-ink)}.code-meta{color:var(--faint)}.code-ctx{color:var(--body)}.code-empty{padding:18px 12px;color:var(--muted);font-size:13px}.live-note{margin:0;padding:9px 12px;border-top:1px solid var(--line);background:var(--paper-strong);color:var(--muted);font-size:12px}
.network-section{display:grid;gap:10px}.network-layout{display:grid;grid-template-columns:300px minmax(0,1fr);gap:16px;align-items:stretch}.network-controls{display:grid;gap:12px;align-content:start}.control-block,.impact-panel{border:1px solid var(--line);border-radius:var(--radius-md);background:var(--paper-strong)}.control-block{padding:12px}.control-label{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;color:var(--muted);font-size:12px;font-weight:650}.service-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;max-height:228px;overflow:auto}.service-option{display:flex;align-items:center;gap:8px;min-height:42px;padding:0 9px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--surface);color:var(--body);font-size:12px;font-weight:650;text-align:left;overflow-wrap:anywhere;transition:border-color 200ms var(--ease),background-color 200ms var(--ease),color 200ms var(--ease),transform 140ms var(--out)}.service-option:hover{border-color:var(--line-strong);background:var(--warm2)}.service-option[aria-pressed="true"]{border-color:var(--accent);background:var(--accent-soft);color:var(--ink)}.service-glyph{width:24px;height:24px;display:grid;place-items:center;flex:none;border:1px solid var(--line);border-radius:7px;background:var(--surface);color:var(--accent)}.service-glyph .icon{width:15px;height:15px}.mode-block{display:grid;gap:8px}.impact-panel{display:grid;gap:10px;padding:12px;border-left:3px solid var(--accent)}.impact-head{display:flex;align-items:center;gap:9px}.impact-glyph{width:34px;height:34px;display:grid;place-items:center;flex:none;border:1px solid var(--line);border-radius:9px;background:var(--surface);color:var(--accent)}.impact-head h3{margin:0;color:var(--ink);font-size:15px;line-height:1.25;overflow-wrap:anywhere}.meta-label{display:block;margin-bottom:2px;color:var(--faint);font-size:11px}.impact-list{display:grid;gap:8px;margin:0}.impact-list div{display:grid;gap:2px}.impact-list dt{color:var(--faint);font-size:11px}.impact-list dd{margin:0;color:var(--body);font-size:13px}.sim-note{display:flex;gap:7px;align-items:flex-start;margin:0;padding:8px 9px;border-radius:var(--radius-sm);background:var(--accent-soft);color:var(--accent-ink);font-size:12px}.sim-dot{width:7px;height:7px;margin-top:5px;border-radius:50%;background:var(--accent);flex:none}.evidence-details{border-top:1px solid var(--line);padding-top:8px}.evidence-details summary{display:flex;align-items:center;min-height:32px;color:var(--muted);font-size:12px;cursor:pointer;list-style:none}.evidence-details summary::-webkit-details-marker{display:none}.evidence-details summary::after{content:"+";margin-left:auto;transition:transform 200ms var(--ease)}.evidence-details[open] summary::after{transform:rotate(45deg)}.evidence-details ul{margin:2px 0 0;padding-left:18px;color:var(--muted);font-size:11px;overflow-wrap:anywhere}.network-stage{min-width:0;display:grid;grid-template-rows:auto 1fr auto;border:1px solid var(--line);border-radius:var(--radius-md);background:var(--paper-strong);overflow:hidden}.stage-top{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:40px;padding:0 12px;border-bottom:1px solid var(--line);color:var(--muted);font-size:12px}.stage-legend{display:flex;flex-wrap:wrap;gap:10px}.legend-item{display:inline-flex;align-items:center;gap:5px}.legend-line{width:16px;height:2px;background:var(--line-strong)}.legend-line.active{background:var(--accent)}.network-canvas{position:relative;min-height:360px;padding:8px;background-color:var(--paper);background-image:radial-gradient(circle,#d7d1c5 1.1px,transparent 1.2px);background-size:18px 18px}.network-svg{display:block;width:100%;height:auto;overflow:visible}.network-svg[data-network-diagram="mobile"]{display:none}.stage-caption{margin:0;padding:9px 12px;border-top:1px solid var(--line);background:var(--paper-strong);color:var(--muted);font-size:12px}
.diagram-node{fill:var(--paper-strong);stroke:var(--line-strong);stroke-width:1.5;transition:stroke 200ms var(--ease),fill 200ms var(--ease)}.diagram-node-accent{fill:var(--surface);stroke:var(--ink)}.diagram-label{fill:var(--ink);font:650 13px var(--sans)}.diagram-sub{fill:var(--muted);font:11px var(--sans)}.diagram-route-label{fill:var(--muted);font:680 12px var(--sans);transition:fill 200ms var(--ease)}.net-common .route-base,.net-route .route-base{fill:none;stroke:var(--line-strong);stroke-width:2;stroke-linecap:round;stroke-linejoin:round;transition:stroke 200ms var(--ease),stroke-width 200ms var(--ease)}.route-flow{fill:none;stroke:var(--accent);stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:7 13;opacity:0;pointer-events:none;transition:opacity 200ms var(--ease)}.net-common[data-active="true"] .route-base,.net-route[data-active="true"] .route-base{stroke:var(--accent);stroke-width:2.4}.net-common[data-active="true"] .route-flow,.net-route[data-active="true"] .route-flow{opacity:1;animation:route-flow 1.5s linear infinite}.net-route[data-active="true"] .diagram-route-label{fill:var(--accent-ink)}@keyframes route-flow{to{stroke-dashoffset:-40}}
.tour-controls{display:grid;gap:8px;margin:10px 0}.progress-panel{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 14px;align-items:center;padding:10px 12px;border:1px solid var(--line);border-radius:var(--radius-md);background:var(--paper-strong)}.progress-copy{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:12px}.progress-copy strong{color:var(--ink)}.progress-track{grid-column:1;height:6px;border-radius:999px;background:#e8e3d8;overflow:hidden}.progress-fill{height:100%;width:0;background:var(--accent);transition:width 240ms var(--out)}.progress-panel .btn{grid-row:1/3;grid-column:2;align-self:center}.tour-meta-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:10px 0}.tour-workspace{display:grid;grid-template-columns:310px minmax(0,1fr);gap:16px;align-items:start}.tour-nav,.file-nav{min-width:0;border:1px solid var(--line);border-radius:var(--radius-md);background:var(--paper-strong);overflow:hidden}.pane-head{display:flex;align-items:center;justify-content:space-between;min-height:38px;padding:0 12px;border-bottom:1px solid var(--line);color:var(--muted);font-size:12px;font-weight:650}.tour-list{display:grid;max-height:620px;overflow-y:auto;padding:4px}.group-heading{margin:10px 8px 4px;color:var(--faint);font-size:11px;font-weight:700;letter-spacing:.02em}.tour-item{display:grid;grid-template-columns:minmax(0,1fr) 44px;align-items:stretch;border-radius:var(--radius-sm);transition:background-color 200ms var(--ease)}.tour-item:hover{background:var(--warm2)}.tour-item[aria-current="true"]{background:var(--accent-soft)}.tour-file{display:grid;gap:5px;min-width:0;min-height:56px;padding:7px 8px;border:0;border-radius:var(--radius-sm);background:none;text-align:left;color:var(--body);transition:transform 140ms var(--out)}.tour-path{color:var(--ink);font-size:12px;font-weight:680;overflow-wrap:anywhere}.tour-sub{display:flex;align-items:center;flex-wrap:wrap;gap:5px;color:var(--muted);font-size:11px}.tour-check{position:relative;display:grid;place-items:center;min-width:44px;min-height:44px;cursor:pointer}.tour-check input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}.check-box{width:20px;height:20px;display:grid;place-items:center;border:1.5px solid var(--line-strong);border-radius:6px;background:var(--surface);color:#fff;transition:background-color 200ms var(--ease),border-color 200ms var(--ease),transform 140ms var(--out)}.check-box .icon{width:13px;height:13px;opacity:0;transform:scale(.5);transition:opacity 180ms var(--ease),transform 180ms var(--out)}.tour-check input:checked+.check-box{background:var(--accent);border-color:var(--accent)}.tour-check input:checked+.check-box .icon{opacity:1;transform:scale(1)}.tour-check input:focus-visible+.check-box{outline:2px solid var(--accent);outline-offset:2px}.tour-item[data-complete="true"] .tour-path{color:var(--accent-ink)}
.tour-reader,.diff-card{min-width:0;border:1px solid var(--line);border-radius:var(--radius-md);background:var(--paper-strong);overflow:hidden}.reader-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:12px 14px;border-bottom:1px solid var(--line)}.reader-title-wrap{min-width:0}.reader-kicker{display:block;margin-bottom:4px;color:var(--muted);font-size:11px;font-weight:620}.reader-title{margin:0;color:var(--ink);font-size:18px;line-height:1.3;letter-spacing:-.015em;overflow-wrap:anywhere}.meta-row{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}.reader-nav{display:flex;gap:6px;flex:none}.reader-summary{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 14px;border-bottom:1px solid var(--line);color:var(--muted);font-size:12px}.reader-summary p{margin:0}.links{display:flex;flex-wrap:wrap;gap:6px}.links a,.links span{display:inline-flex;align-items:center;gap:4px;min-height:32px;padding:0 8px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--surface);color:var(--accent-ink);text-decoration:none;font-size:12px;font-weight:650}.links span{color:var(--faint)}.links a:hover{border-color:var(--accent);background:var(--accent-soft)}.tag{display:inline-flex;align-items:center;min-height:22px;padding:1px 7px;border-radius:5px;background:var(--warm);color:var(--body);font-size:11px;font-weight:650;white-space:nowrap}.tag.network{background:#e7f0ff;color:#1745a8}.tag.config{background:var(--amber);color:var(--amber-ink)}.tag.release{background:var(--red);color:var(--red-ink)}.tag.tests{background:var(--green);color:var(--green-ink)}.tag.review-state{background:var(--accent-soft);color:var(--accent-ink)}.check-gap{padding:10px 12px;border-radius:var(--radius-sm);background:var(--amber);color:var(--amber-ink);font-size:13px}.tour-reader .code-panel,.diff-card .code-panel{border-radius:0}.tour-reader .code-lines,.diff-card .code-lines{max-height:540px}.code-panel-head{padding:0 14px}
.diff-workspace{display:grid;grid-template-columns:270px minmax(0,1fr);gap:16px;align-items:start}.file-pick-list{display:grid;gap:3px;max-height:560px;overflow-x:auto;overflow-y:auto;padding:4px}.file-pick{display:grid;gap:4px;min-height:54px;padding:8px 9px;border:1px solid transparent;border-radius:var(--radius-sm);background:none;text-align:left;color:var(--body);transition:background-color 200ms var(--ease),border-color 200ms var(--ease),color 200ms var(--ease),transform 140ms var(--out)}.file-pick:hover{border-color:var(--line);background:var(--warm2)}.file-pick[aria-pressed="true"]{border-color:#b9c6ff;background:var(--accent-soft);color:var(--ink)}.file-pick span{font-size:12px;font-weight:680;overflow-wrap:anywhere}.file-pick small{color:var(--muted);font-size:11px}.reader-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-bottom:1px solid var(--line)}.reader-toolbar .segmented{min-width:210px}.diff-body{display:grid;grid-template-columns:1fr;background:var(--warm2)}.diff-body[data-diff-layout="split"]{grid-template-columns:repeat(2,minmax(0,1fr))}.diff-side{min-width:0}.diff-side+.diff-side{border-left:1px solid var(--line)}.diff-side h3{margin:0}.empty{padding:32px 0;border-bottom:1px solid var(--line);color:var(--muted)}.footer{margin-top:24px;padding-top:12px;border-top:1px solid var(--line);color:var(--faint);font-size:12px}.noscript-note{margin:0 0 12px;padding:10px 12px;border:1px solid #c7d2ff;border-radius:var(--radius-sm);background:var(--accent-soft);color:var(--accent-ink);font-size:13px}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media(max-width:720px){.wrap{padding:0 14px}.doc{padding:10px 0 40px}.topbar .wrap{min-height:52px;gap:8px}.page-crumb{display:none}.repo-name{max-width:132px}.workbench-head{display:grid;gap:10px;padding-bottom:10px}.props{justify-content:flex-start}.page-title{font-size:20px}.segmented button,.btn,.icon-btn,.module-choice,.service-option,.file-pick,.tour-file,.select-wrap select,.search-wrap input,.filter-drawer>summary,.warning summary,.tour-check,.links a,.links span,.top-action,.repo-button,.rev-button{min-height:44px}.tabs{max-width:none}.module-workspace,.network-layout,.tour-workspace,.diff-workspace{grid-template-columns:1fr}.module-list{display:flex;gap:6px;overflow-x:auto;padding-bottom:4px}.module-choice{min-width:190px}.preview-grid{grid-template-columns:1fr}.code-panel+.code-panel{border-left:0;border-top:1px solid var(--line)}.network-svg[data-network-diagram="desktop"]{display:none}.network-svg[data-network-diagram="mobile"]{display:block}.network-canvas{min-height:0;padding:4px}.stage-top{min-height:44px}.service-grid{max-height:168px}.filter-grid{grid-template-columns:1fr}.risk-summary,.filter-note{grid-column:auto}.tour-list{display:flex;gap:6px;max-height:none;overflow-x:auto;overflow-y:hidden;padding:5px}.group-heading{display:none}.tour-item{flex:0 0 238px;border:1px solid var(--line);background:var(--surface)}.tour-item[aria-current="true"]{border-color:var(--accent)}.tour-file{min-height:64px}.file-pick-list{display:flex;gap:6px;max-height:none;overflow-x:auto;padding:5px}.file-pick{flex:0 0 230px;border-color:var(--line);background:var(--surface)}.diff-body[data-diff-layout="split"]{grid-template-columns:1fr}.diff-side+.diff-side{border-left:0;border-top:1px solid var(--line)}.reader-head{display:grid}.reader-nav{width:100%}.reader-nav .icon-btn{flex:1}.reader-summary{display:grid}.code-lines,.tour-reader .code-lines,.diff-card .code-lines{max-height:320px}.progress-panel{grid-template-columns:1fr}.progress-panel .btn{grid-row:auto;grid-column:auto;width:100%}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}*,*::before,*::after{animation:none!important;transition:none!important}button:active,.module-choice:active,.service-option:active,.file-pick:active,.tour-file:active{transform:none!important}}
html:not([data-js-ready]) [data-js-only]{display:none!important}html:not([data-js-ready]) .tour-workspace>[data-nojs-tour]{display:none}html[data-js-ready] [data-nojs],html[data-js-ready] [data-nojs-demo],html[data-js-ready] [data-nojs-tour]{display:none!important}.demo-switch>.panel{display:none}.demo-switch #view-demo:checked~#panelDemo,.demo-switch #view-files:checked~#panelFiles{display:block}.demo-switch>.tabs::before,.diff-fallback .segmented::before{display:none}.segmented label{position:relative;z-index:1;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;border-radius:7px;padding:0 10px;font-size:12px;font-weight:680;white-space:nowrap;cursor:pointer;color:var(--muted);transition:color 200ms var(--ease),background-color 200ms var(--ease)}.demo-switch #view-demo:checked~.tabs [data-view="demo"],.demo-switch #view-files:checked~.tabs [data-view="files"],.diff-fallback:has(#diff-mode-before:checked) [data-diff-mode="before"],.diff-fallback:has(#diff-mode-after:checked) [data-diff-mode="after"],.diff-fallback:has(#diff-mode-split:checked) [data-diff-mode="split"]{background:var(--accent);color:#fff}#view-demo:focus-visible~.tabs [data-view="demo"],#view-files:focus-visible~.tabs [data-view="files"],#diff-mode-before:focus-visible~[data-diff-mode="before"],#diff-mode-after:focus-visible~[data-diff-mode="after"],#diff-mode-split:focus-visible~[data-diff-mode="split"]{outline:2px solid var(--accent);outline-offset:2px}.diff-fallback{grid-column:2;min-width:0}.diff-fallback [data-nojs-demo],.diff-fallback:has(#diff-mode-before:checked) [data-nojs-demo] [data-diff-after],.diff-fallback:has(#diff-mode-after:checked) [data-nojs-demo] [data-diff-before]{display:none}.diff-fallback:has(#diff-mode-split:checked) [data-nojs-demo] .diff-body{grid-template-columns:repeat(2,minmax(0,1fr))}.nojs-patch{margin:0;padding:10px 14px;white-space:pre-wrap}.nojs-progress{margin:10px 0;color:var(--muted);font-size:12px}.tour-switch{counter-reset:reviewed}.tour-check input:checked{counter-increment:reviewed}.nojs-progress::before{content:counter(reviewed) " / " attr(data-total) " 项已核对"}.nojs-filter{display:flex;flex-wrap:wrap;gap:6px;padding:10px}.nojs-filter label{display:inline-flex;align-items:center;min-height:32px;padding:0 8px;border:1px solid var(--line);border-radius:var(--radius-sm);background:var(--surface);font-size:12px;cursor:pointer}.file-pick,.tour-file{cursor:pointer}.check-box{pointer-events:none}.filter-drawer:not([open])>:not(summary){display:none}@media(max-width:720px){.diff-fallback{grid-column:1}.diff-fallback:has(#diff-mode-split:checked) [data-nojs-demo] .diff-body{grid-template-columns:1fr}}
`;
}

function refinementCss() {
  return `
:root{--paper:#fffef9;--paper-strong:#ffffff;--surface:#ffffff;--warm:#f6f5f4;--warm2:#faf9f5;--ink:#121211;--body:#23221e;--muted:#55534d;--faint:#77736a;--line:#dcd7cc;--line-strong:#bdb6a8;--accent:#1f4fff;--accent-ink:#143bc4;--accent-soft:#edf1ff}
body{background:var(--paper);color:var(--body)}.topbar{background:rgba(255,254,249,.96)}.doc{padding:16px 22px 56px}.workbench-head{padding:2px 0 10px}.title-icon{width:34px;height:34px;border-radius:10px}.page-title{font-size:21px}.lead{font-size:12px}.tabs{margin-top:10px}.panel{padding-top:12px}.section-head{margin-bottom:8px}.network-layout{gap:12px}.network-controls{gap:10px}.control-block,.impact-panel{padding:10px}.control-label{margin-bottom:6px}.stage-top{min-height:36px}.live-note{padding:8px 10px}.tour-controls{display:block;margin:8px 0}.tour-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;min-height:44px;padding:6px 10px;border:1px solid var(--line);border-radius:var(--radius-md);background:var(--paper-strong)}.toolbar-summary{min-width:0;flex:1 1 240px;color:var(--body);font-size:12px;font-weight:600}.toolbar-summary strong{font-weight:650}.tour-toolbar .warning{flex:0 0 auto;margin:0;padding:0 5px;border:0;border-radius:var(--radius-sm);background:transparent;color:var(--muted);font-size:12px}.tour-toolbar .warning summary{min-height:32px;font-weight:600}.tour-toolbar .warning[open]{flex:1 0 100%;order:10;padding:0 8px;border-top:1px solid var(--line);background:var(--amber)}.toolbar-progress{display:flex;align-items:center;gap:6px;flex:0 0 auto;color:var(--muted);font-size:12px;white-space:nowrap}.toolbar-progress .progress-track{width:78px;height:5px;flex:none}.toolbar-progress .toolbar-reset{width:32px;min-height:32px;padding:0}.progress-sep{color:var(--faint)}.tour-toolbar .filter-drawer{flex:0 0 auto;margin:0;border:0;background:transparent}.tour-toolbar .filter-drawer>summary{min-height:32px;padding:0 7px;border:1px solid var(--line);border-radius:var(--radius-sm);color:var(--body);font-size:12px;font-weight:600}.tour-toolbar .filter-drawer[open]{flex:1 0 100%;order:11;padding-top:6px;border-top:1px solid var(--line)}.tour-toolbar .filter-drawer[open]>summary{border:0;padding:0}.tour-toolbar .filter-grid{grid-template-columns:repeat(4,minmax(0,1fr));padding:8px 0 0;border-top:0}.toolbar-links{display:flex;align-items:center;gap:6px;margin-left:auto}.toolbar-links .top-action{min-height:32px;padding:0 8px;font-size:11px}.toolbar-links .count{font-size:11px}
@media(max-width:720px){.wrap{padding-left:16px;padding-right:16px}.doc{padding:10px 16px 40px}.topbar .wrap{padding-left:16px;padding-right:16px}.workbench-head{gap:4px;padding-bottom:8px}.workbench-title{gap:9px}.title-icon{width:32px;height:32px}.page-title{font-size:20px}.lead{font-size:12px}.props{gap:4px}.prop{min-height:28px}.tabs{margin-top:8px}.section-head{gap:8px}.section-head .count{display:none}.network-layout{display:flex;flex-direction:column;gap:10px}.network-stage{order:1}.network-controls{order:2}.network-canvas{min-height:0;padding:2px}.stage-top{min-height:36px;padding:0 10px}.service-grid{display:flex;max-height:none;overflow-x:auto;gap:6px;padding:0 0 4px}.service-option{flex:0 0 auto;min-width:132px;min-height:44px}.impact-list{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 10px}.impact-panel{padding:10px}.impact-head h3{font-size:14px}.tour-controls{margin:6px 0}.tour-toolbar{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:4px 6px;min-height:0;padding:5px 8px}.toolbar-summary{grid-column:1;grid-row:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px}.tour-toolbar .warning{grid-column:2;grid-row:1;padding:0}.tour-toolbar .warning summary{min-height:44px;padding:0 4px;font-size:11px}.tour-toolbar .warning summary::after{display:none}.tour-toolbar .filter-drawer{grid-column:3;grid-row:1}.tour-toolbar .filter-drawer>summary{min-height:44px;padding:0 7px;font-size:11px}.tour-toolbar .filter-drawer>summary::after{display:none}.tour-toolbar .warning[open],.tour-toolbar .filter-drawer[open]{grid-column:1/-1;grid-row:3;flex-basis:auto}.toolbar-progress{grid-column:1/3;grid-row:2;min-width:0;gap:5px;font-size:11px}.toolbar-progress .progress-track{width:58px}.toolbar-progress .toolbar-reset{width:44px;min-height:44px}.progress-sep{display:none}.toolbar-links{grid-column:3;grid-row:2;justify-self:end;margin-left:0}.toolbar-links .top-action{width:44px;min-height:44px;padding:0;justify-content:center}.toolbar-links .top-action span{display:none}.tour-toolbar .filter-grid{grid-template-columns:1fr;gap:10px}.tour-workspace{gap:10px}.reader-head{padding:10px 12px}.reader-title{font-size:17px}.tour-list{gap:6px}.tour-item{flex-basis:232px}}
`;
}

function shellHead(title, meta) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
${metaTags(meta, title)}
<style>${baseCss()}${refinementCss()}</style>
</head>`;
}

function topbar(meta, pageName) {
  const repoLabel = meta.repo === '不可用' ? '仓库不可用' : meta.repo;
  const repo =
    meta.repoOwner && meta.repoName
      ? `<a class="top-action repo-button" data-topbar-repo href="https://github.com/${attr(meta.repoOwner)}/${attr(meta.repoName)}" target="_blank" rel="noreferrer">${icon('repo')}<span class="repo-name">${escapeHtml(repoLabel)}</span></a>`
      : `<span class="top-action repo-button" data-topbar-repo>${icon('repo')}<span class="repo-name">${escapeHtml(repoLabel)}</span></span>`;
  const revision = meta.commitUrl
    ? `<a class="top-action rev-button" data-topbar-revision href="${attr(meta.commitUrl)}" target="_blank" rel="noreferrer">${icon('commit')}<span>${escapeHtml(shortSha(meta.sha))}</span></a>`
    : `<span class="top-action rev-button" data-topbar-revision>${icon('commit')}<span>${escapeHtml(meta.localPreview ? '本地预览' : shortSha(meta.sha))}</span></span>`;
  const pull =
    meta.prUrl && !meta.localPreview
      ? `<a class="top-action" data-topbar-pr href="${attr(meta.prUrl)}" target="_blank" rel="noreferrer">${icon('pr')}<span>PR #${meta.number}</span></a>`
      : '';
  return `<header class="topbar"><div class="wrap"><div class="topbar-left">${branchMark()}<span class="brand-copy"><span class="brand-name">DSH-Reach</span><span class="page-crumb">/ ${escapeHtml(pageName)}</span></span>${repo}</div><div class="topbar-actions">${pull}${revision}</div></div></header>`;
}

function workbenchHead(iconName, title, lead, props) {
  const details = props.length
    ? `<dl class="props">${props
        .map(([label, value]) => `<div class="prop"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`)
        .join('')}</dl>`
    : '';
  return `<header class="workbench-head"><div class="workbench-title"><span class="title-icon">${icon(iconName)}</span><div><h1 class="page-title" id="page-title">${escapeHtml(title)}</h1><p class="lead">${escapeHtml(lead)}</p></div></div>${details}</header>`;
}

function warningsHtml(warnings) {
  if (!warnings.length) return '';
  return `<details class="warning" data-truncation aria-label="输入与截断提示"><summary>读取边界 · ${warnings.length} 项提示</summary><ul>${warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul></details>`;
}

function summaryCard(model) {
  return `<section class="status-strip" aria-label="变更摘要">${icon('layers')}<p><strong data-change-summary>${escapeHtml(model.meta.summaryText)}</strong><span>${model.meta.localPreview ? '本地预览，不生成 PR 或运行链接。' : '结果绑定当前 head，仅记录输入事实，不授予合并或发布权限。'}</span></p></section>`;
}

function tabs() {
  return `<nav class="tabs segmented" data-segmented role="tablist" aria-label="页面视图" style="--seg-count:2;--seg-index:0"><label class="tab" id="tabDemo" for="view-demo" data-segment-item role="tab" aria-controls="panelDemo" aria-selected="true" tabindex="-1" data-view="demo">${icon('play')}<span>交互演示</span></label><label class="tab" id="tabFiles" for="view-files" data-segment-item role="tab" aria-controls="panelFiles" aria-selected="false" tabindex="-1" data-view="files">${icon('code')}<span>逐项对照</span></label></nav>`;
}

function emptyState(label) {
  return `<div class="empty">${escapeHtml(label)}</div>`;
}

function renderGenericLab(model) {
  if (!model.items.length) return emptyState('没有可展示的文件。');
  const firstModule = model.modules[0];
  const firstItem =
    model.items.find((item) => item.module === firstModule.id && item.patchChars) ??
    model.items.find((item) => item.module === firstModule.id) ??
    model.items[0];
  const before = patchCodeMarkup(firstItem.patchEncoded, 'before', firstItem.patchMissing);
  const after = patchCodeMarkup(firstItem.patchEncoded, 'after', firstItem.patchMissing);
  return `<section class="generic-lab" data-generic-lab aria-labelledby="generic-title"><div class="section-head"><div><h2 class="section-title" id="generic-title">按模块试用</h2><p class="copy">选择真实改动模块，直接查看对应文件的前后代码，不执行 PR 代码。</p></div><span class="count">${model.modules.length} 个模块</span></div><div class="module-workspace"><div class="module-list" role="group" aria-label="选择模块" data-js-only>${model.modules
    .map(
      (module) =>
        `<button type="button" class="module-choice" data-module-choice="${attr(module.id)}" aria-pressed="${module === firstModule}"><span class="choice-icon">${icon('layers')}</span><span><strong>${escapeHtml(module.label)}</strong><small>${module.files} 个文件 · +${module.additions}/-${module.deletions} · ${module.patches} 个 patch</small></span></button>`,
    )
    .join(
      '',
    )}</div><div class="module-preview" data-module-preview><div class="preview-head"><span class="preview-title" data-module-preview-title>${escapeHtml(firstItem.filename)}${firstItem.previousFilename ? ` ← ${escapeHtml(firstItem.previousFilename)}` : ''}</span><span class="meta-row" data-module-preview-meta><span class="tag">${escapeHtml(firstItem.statusLabel)}</span><span class="tag">+${firstItem.additions}/-${firstItem.deletions}</span></span></div><div class="preview-grid"><section class="code-panel"><div class="code-panel-head"><span>前</span><span>${firstItem.patchMissing ? '未提供 patch' : `${firstItem.deletions} 行删除`}</span></div><div data-module-preview-before>${before}</div></section><section class="code-panel"><div class="code-panel-head"><span>后</span><span>${firstItem.patchMissing ? '未提供 patch' : `${firstItem.additions} 行新增`}</span></div><div data-module-preview-after>${after}</div></section></div><p class="live-note" data-module-result aria-live="polite">已选择 ${escapeHtml(firstModule.label)}：${firstModule.files} 个文件，${firstModule.patches} 个可对照 patch。当前预览 ${escapeHtml(firstItem.filename)}。</p></div></div></section>`;
}

function renderNetworkLab(model) {
  const network = model.network;
  if (!network) return '';
  const firstService = network.services[0] ?? { id: '', label: '变更条目' };
  const firstMode = network.addedModes[0] ?? '';
  const firstRule = network.rules[firstMode];
  const firstGlyph = serviceIcon(firstService.id);
  const initialSummary = firstMode
    ? `${firstService.label} · ${firstRule?.label ?? firstMode} 已选中。本地模拟，不发起请求。`
    : '当前 diff 没有可切换的新增模式。本地模拟，不发起请求。';
  const modeControl = network.addedModes.length
    ? `<div class="segmented" data-segmented data-net-modes style="--seg-count:${network.addedModes.length};--seg-index:0">${network.addedModes
        .map(
          (mode) =>
            `<button type="button" data-net-mode="${attr(mode)}" aria-pressed="${mode === firstMode}">${escapeHtml(MODE_LABELS[mode] ?? mode)}</button>`,
        )
        .join('')}</div>`
    : '<p class="check-gap">diff 只删除模式，没有可切换的新模式。</p>';
  const removedNote = network.removedModes.length
    ? `<p class="copy">删除记录：${network.removedModes.map((mode) => escapeHtml(mode)).join('、')}。</p>`
    : '';
  return `<section class="network-section" data-network-lab aria-labelledby="network-title"><div class="section-head"><div><h2 class="section-title" id="network-title">网络路径模拟</h2><p class="copy">切换服务或模式查看应用层路径；不发起请求。</p></div></div><div class="network-layout"><div class="network-controls" data-js-only><div class="control-block"><div class="control-label"><span>服务</span></div><div class="service-grid" role="group" aria-label="选择服务">${network.services
    .map(
      (service, index) =>
        `<button type="button" class="service-option" data-service="${attr(service.id)}" data-net-service-option aria-pressed="${index === 0}"><span class="service-glyph">${icon(serviceIcon(service.id))}</span><span>${escapeHtml(service.label)}</span></button>`,
    )
    .join(
      '',
    )}</div></div><div class="control-block mode-block"><div class="control-label"><span>网络模式</span></div>${modeControl}${removedNote}</div><aside class="impact-panel" aria-labelledby="impact-title"><div class="impact-head"><span class="impact-glyph"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use data-impact-icon href="#svc-${firstGlyph}-desktop"></use></svg></span><div><h3 id="impact-title">${escapeHtml(firstService.label)} · ${escapeHtml(firstMode ? (MODE_LABELS[firstMode] ?? firstMode) : '无')}</h3></div></div><dl class="impact-list"><div><dt>应用路径</dt><dd data-impact-app>${escapeHtml(firstRule?.app ?? '以 diff 为准')}</dd></div><div><dt>宿主规则</dt><dd data-impact-host>${escapeHtml(firstRule?.host ?? '以 diff 为准')}</dd></div></dl><p class="sim-note"><span class="sim-dot"></span><span>本地模拟：不发起请求，也不代表真实出口或 HTTP 状态。</span></p><p class="live-note" data-network-result aria-live="polite" aria-atomic="true">${escapeHtml(initialSummary)}</p><details class="evidence-details"><summary>证据文件 ${network.evidence.length}</summary><ul>${network.evidence.map((path) => `<li><code>${escapeHtml(path)}</code></li>`).join('')}</ul></details></aside></div><div class="network-stage"><div class="stage-top"><span>路径拓扑</span><span class="stage-legend"><span class="legend-item"><span class="legend-line active"></span>当前路径</span><span class="legend-item"><span class="legend-line"></span>其他路径</span></span></div><div class="network-canvas" data-dot-grid>${networkDiagram('desktop', firstService, firstMode)}${networkDiagram('mobile', firstService, firstMode)}</div><p class="sr-only" data-net-diagram-description aria-live="polite">${escapeHtml(initialSummary)}</p></div></div></section>`;
}

function diffTitle(item) {
  return `${item.filename}${item.previousFilename ? ` ← ${item.previousFilename}` : ''}`;
}

function patchText(item, side, limit) {
  if (item.patchMissing) return '未提供 patch。';
  const lines = decodePatch(item.patchEncoded)
    .split('\n')
    .filter((raw) => {
      if (/^(?:@@|\+\+\+|---|diff )/u.test(raw)) return side === 'all';
      return side === 'before' ? !raw.startsWith('+') : side === 'after' ? !raw.startsWith('-') : true;
    });
  const value = lines.join('\n');
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function diffFallback(model) {
  const limit = model.items.length > 40 ? 20 : 3000;
  const cards = model.items
    .map(
      (item) =>
        `<article class="diff-card" data-nojs-demo="${item.index}"><header class="reader-head"><h3 class="reader-title">${escapeHtml(text(diffTitle(item), limit > 100 ? MAX_FIELD_CHARS : 32).value)}</h3></header><div class="diff-body"><section class="diff-side code-panel" data-diff-before><div class="code-panel-head"><span>前</span></div><pre class="code-lines nojs-patch">${escapeHtml(patchText(item, 'before', limit))}</pre></section><section class="diff-side code-panel" data-diff-after><div class="code-panel-head"><span>后</span></div><pre class="code-lines nojs-patch">${escapeHtml(patchText(item, 'after', limit))}</pre></section></div></article>`,
    )
    .join('');
  const style = model.items
    .map((item) => `#demo-file-${item.index}:checked~.diff-fallback [data-nojs-demo="${item.index}"]{display:block}`)
    .join('');
  return `<div class="diff-fallback" data-nojs><style>${style}</style><div class="segmented" role="group" aria-label="对照方式" style="--seg-count:3;--seg-index:1"><input class="sr-only" type="radio" name="diff-mode" id="diff-mode-before"><input class="sr-only" type="radio" name="diff-mode" id="diff-mode-after" checked><input class="sr-only" type="radio" name="diff-mode" id="diff-mode-split"><label for="diff-mode-before" data-diff-mode="before">仅前</label><label for="diff-mode-after" data-diff-mode="after">仅后</label><label for="diff-mode-split" data-diff-mode="split">并排</label></div>${cards}</div>`;
}

function tourFallback(model) {
  const limit = model.items.length > 40 ? 20 : 3000;
  const modules = [...new Set(model.items.map((item) => item.module))];
  const risks = RISK_ORDER.filter((risk) => model.items.some((item) => item.risks.some((entry) => entry.id === risk)));
  const selected = model.items.find((item) => item.patchChars) ?? model.items[0];
  const radios =
    model.items
      .map(
        (item) =>
          `<input class="sr-only" type="radio" name="tour-file" id="tour-file-${item.index}" data-nojs${item.index === selected?.index ? ' checked' : ''}>`,
      )
      .join('') +
    '<input class="sr-only" type="radio" name="tour-module" id="tour-module-all" data-nojs checked>' +
    modules.map((id) => `<input class="sr-only" type="radio" name="tour-module" id="tour-module-${attr(id)}" data-nojs>`).join('') +
    '<input class="sr-only" type="radio" name="tour-risk" id="tour-risk-all" data-nojs checked>' +
    risks.map((id) => `<input class="sr-only" type="radio" name="tour-risk" id="tour-risk-${attr(id)}" data-nojs>`).join('');
  const style =
    model.items.map((item) => `#tour-file-${item.index}:checked~.tour-workspace [data-nojs-tour="${item.index}"]{display:block}`).join('') +
    modules
      .map(
        (id) =>
          `#tour-module-${attr(id)}:checked~.tour-workspace [data-tour-item]:not([data-module="${attr(id)}"]),#tour-module-${attr(id)}:checked~.tour-workspace [data-nojs-tour]:not([data-module="${attr(id)}"]){display:none}#tour-module-${attr(id)}:checked~.tour-controls [for="tour-module-${attr(id)}"]{background:var(--accent);color:#fff}`,
      )
      .join('') +
    risks
      .map(
        (id) =>
          `#tour-risk-${attr(id)}:checked~.tour-workspace [data-tour-item]:not([data-risks~="${attr(id)}"]),#tour-risk-${attr(id)}:checked~.tour-workspace [data-nojs-tour]:not([data-risks~="${attr(id)}"]){display:none}#tour-risk-${attr(id)}:checked~.tour-controls [for="tour-risk-${attr(id)}"]{background:var(--accent);color:#fff}`,
      )
      .join('');
  const filters = `<div class="nojs-filter" data-nojs><span>模块</span>${['all', ...modules].map((id) => `<label for="tour-module-${attr(id)}">${id === 'all' ? '全部' : escapeHtml(MODULE_LABELS[id] ?? id)}</label>`).join('')}<span>风险</span>${['all', ...risks].map((id) => `<label for="tour-risk-${attr(id)}">${id === 'all' ? '全部' : escapeHtml(RISK_LABELS[id])}</label>`).join('')}</div>`;
  const readers = model.items
    .map((item, index) => {
      const prev = model.items[index - 1];
      const next = model.items[index + 1];
      return `<article class="tour-reader" data-nojs-tour="${item.index}" data-module="${attr(item.module)}" data-risks="${attr(item.risks.map((risk) => risk.id).join(' '))}"><header class="reader-head"><h2 class="reader-title">${escapeHtml(text(diffTitle(item), limit > 100 ? MAX_FIELD_CHARS : 32).value)}</h2><div class="reader-nav">${prev ? `<label class="icon-btn" for="tour-file-${prev.index}">← 上一项</label>` : ''}${next ? `<label class="icon-btn" for="tour-file-${next.index}">下一项 →</label>` : ''}</div></header><pre class="code-lines nojs-patch">${escapeHtml(patchText(item, 'all', limit))}</pre></article>`;
    })
    .join('');
  return { radios, style, filters, readers };
}

function renderDiffItems(model) {
  if (!model.items.length) return emptyState('没有可展示的文件。');
  const missingPatch = model.items.find((item) => item.patchMissing);
  const first = model.items.find((item) => item.patchChars) ?? model.items[0];
  const before = patchCodeMarkup(first.patchEncoded, 'before', first.patchMissing);
  const after = patchCodeMarkup(first.patchEncoded, 'after', first.patchMissing);
  const radios = model.items
    .map(
      (item) =>
        `<input class="sr-only" type="radio" name="demo-file" id="demo-file-${item.index}" data-nojs${item === first ? ' checked' : ''}>`,
    )
    .join('');
  return `<section class="diff-section" aria-labelledby="diff-title"><div class="section-head"><div><h2 class="section-title" id="diff-title">逐项前后对照</h2><p class="copy">选择文件并切换前后或并排视图。展示内容只来自真实 patch；缺失、截断或输入不完整时会保留提示。</p></div><span class="count">${model.items.length} / ${model.meta.total} 项</span></div>${missingPatch ? `<p class="check-gap" data-patch-missing>${escapeHtml(missingPatch.filename)} 未提供 patch，无法生成前后内容。</p>` : ''}<div class="diff-workspace">${radios}<aside class="file-nav" data-diff-nav aria-label="选择文件"><div class="pane-head"><span>文件</span><span>${model.items.length} 项</span></div><div class="file-pick-list">${model.items
    .map(
      (item) =>
        `<label class="file-pick" for="demo-file-${item.index}" data-diff-pick="${item.index}" aria-pressed="${item === first}"><span>${escapeHtml(item.filename)}</span><small>${escapeHtml(item.statusLabel)} · +${item.additions}/-${item.deletions}${item.patchMissing ? ' · 未提供 patch' : ''}${item.patchTruncated || item.aggregateTruncated ? ' · 已截断' : ''}</small></label>`,
    )
    .join(
      '',
    )}</div></aside><article class="diff-card" data-diff-item data-js-only data-index="${first.index}"><header class="reader-head"><div class="reader-title-wrap"><span class="reader-kicker">${escapeHtml(first.moduleLabel)} · ${escapeHtml(first.statusLabel)}</span><h3 class="reader-title" data-diff-title>${escapeHtml(diffTitle(first))}</h3><div class="meta-row" data-diff-tags><span class="tag">${escapeHtml(first.statusLabel)}</span><span class="tag">+${first.additions}/-${first.deletions}</span>${first.patchMissing ? '<span class="tag config" data-patch-missing>未提供 patch</span>' : ''}${first.patchTruncated || first.aggregateTruncated ? '<span class="tag config">已截断</span>' : ''}</div></div><div class="links" data-diff-links>${sourceLink('查看当前源码', first.sourceUrl)}${sourceLink('查看基线源码', first.baseUrl)}</div></header><div class="reader-toolbar"><div class="segmented" data-segmented role="group" aria-label="对照方式" style="--seg-count:3;--seg-index:1"><button type="button" data-diff-mode="before" aria-pressed="false">仅前</button><button type="button" data-diff-mode="after" aria-pressed="true">仅后</button><button type="button" data-diff-mode="split" aria-pressed="false">并排</button></div><span class="count">真实 patch ${first.patchChars} 字符${first.patchTruncated || first.aggregateTruncated ? '，已按边界截断' : ''}</span></div><div class="diff-body" data-diff-layout="after"><section class="diff-side code-panel" data-diff-before><div class="code-panel-head"><span>前</span><span data-diff-before-count>${first.deletions} 行删除</span></div><div data-diff-before-pre>${before}</div></section><section class="diff-side code-panel" data-diff-after><div class="code-panel-head"><span>后</span><span data-diff-after-count>${first.additions} 行新增</span></div><div data-diff-after-pre>${after}</div></section></div></article>${diffFallback(model)}</div></section>`;
}

function renderTourControls(model, externalLinks = '', filters = '') {
  const compactSummary = model.items.length
    ? `实际变动：+${model.additions}/-${model.deletions} 行 · ${model.modules.length} 个模块`
    : '实际变动：没有可展示的文件明细。';
  return `<section class="tour-controls" aria-label="导览工具栏"><form id="tourForm" hidden></form><div class="tour-toolbar"><div class="toolbar-summary"><strong data-change-summary>${escapeHtml(compactSummary)}</strong></div>${warningsHtml(model.warnings)}<div class="toolbar-progress"><span id="tourCount" aria-live="polite">${model.items.length} / ${model.meta.total} 项</span><span class="progress-sep" aria-hidden="true">·</span><span id="progressText" aria-live="polite" data-js-only>0 / ${model.items.length} 项已核对</span><div class="progress-track" data-progress-track role="progressbar" aria-label="核对进度" aria-valuemin="0" aria-valuemax="${model.items.length}" aria-valuenow="0" data-js-only><div class="progress-fill" id="progressFill"></div></div><button type="reset" class="icon-btn toolbar-reset" form="tourForm" data-reset-progress aria-label="重置核对进度" title="重置进度">${icon('refresh')}</button></div><details class="filter-drawer" data-tour-filters><summary>${icon('filter')}<span>筛选</span></summary>${filters}<div class="disclosure-body filter-grid" data-js-only><label class="field"><span class="field-label">模块</span><span class="select-wrap">${icon('layers')}<select id="moduleFilter" data-filter-module><option value="all">全部模块</option>${model.modules
    .map((module) => `<option value="${attr(module.id)}">${escapeHtml(module.label)} · ${module.files}</option>`)
    .join(
      '',
    )}</select><span class="select-chevron">${icon('chevronDown')}</span></span></label><label class="field"><span class="field-label">风险线索</span><span class="select-wrap">${icon('shield')}<select id="riskFilter" data-filter-risk><option value="all">全部风险</option>${RISK_ORDER.map(
    (risk) => `<option value="${attr(risk)}">${escapeHtml(RISK_LABELS[risk])}</option>`,
  ).join(
    '',
  )}</select><span class="select-chevron">${icon('chevronDown')}</span></span></label><label class="field"><span class="field-label">搜索</span><span class="search-wrap">${icon('search')}<input id="fileSearch" type="search" data-search placeholder="路径或模块"></span></label><div class="field"><span class="field-label">分组</span><div class="segmented" data-segmented role="group" aria-label="分组" style="--seg-count:2;--seg-index:0"><button type="button" data-group-by="module" aria-pressed="true">按模块</button><button type="button" data-group-by="risk" aria-pressed="false">按风险</button></div></div><ul class="risk-summary">${RISK_ORDER.map(
    (risk) => {
      const total = model.items.filter((item) => item.risks.some((entry) => entry.id === risk)).length;
      return total ? `<li><span>${escapeHtml(RISK_LABELS[risk])}</span><strong>${total}</strong></li>` : '';
    },
  ).join(
    '',
  )}</ul><p class="filter-note">核对完成只表示阅读过当前文件，不表示测试通过。权威结果见 PR 的 <code>01. Checks</code>。</p></div></details><div class="toolbar-links">${externalLinks || '<span class="count">本地预览</span>'}</div></div></section>`;
}

function renderTourItems(model, selectedIndex) {
  if (!model.items.length) return emptyState('没有可展示的文件。');
  return `<div class="tour-list" data-tour-list>${model.items
    .map(
      (item) =>
        `<article class="tour-item" data-tour-item data-index="${item.index}" data-module="${attr(item.module)}" data-risks="${attr(item.risks.map((risk) => risk.id).join(' '))}" tabindex="-1" aria-labelledby="tour-${item.index}-title" aria-current="${item.index === selectedIndex}"><label class="tour-file" for="tour-file-${item.index}" data-tour-select="${item.index}" aria-pressed="${item.index === selectedIndex}"><span class="tour-path" id="tour-${item.index}-title">${escapeHtml(item.filename)}</span><span class="tour-sub"><span class="tag">${escapeHtml(item.statusLabel)}</span><span>+${item.additions}/-${item.deletions}</span>${item.patchMissing ? '<span>未提供 patch</span>' : ''}</span></label><label class="tour-check" aria-label="核对 ${attr(item.filename)}"><input type="checkbox" form="tourForm" data-reviewed data-index="${item.index}"><span class="check-box">${icon('check')}</span></label></article>`,
    )
    .join('')}</div>`;
}

function renderTourReader(model, first) {
  if (!first) return `<article class="tour-reader" data-tour-reader data-js-only>${emptyState('没有可展示的文件。')}</article>`;
  const position = model.items.findIndex((item) => item.index === first.index);
  const tags = [
    `<span class="tag">${escapeHtml(first.statusLabel)}</span>`,
    ...first.risks.map((risk) => `<span class="tag ${attr(risk.id)}">${escapeHtml(risk.label)}</span>`),
    `<span class="tag">+${first.additions}/-${first.deletions}</span>`,
    ...(first.patchMissing ? ['<span class="tag config">未提供 patch</span>'] : []),
    ...(first.patchTruncated || first.aggregateTruncated ? ['<span class="tag config">已截断</span>'] : []),
    '<span class="tag review-state" data-tour-reader-state>未核对</span>',
  ].join('');
  const summary = first.patchMissing
    ? '输入没有提供 patch，无法核对逐行差异。'
    : `真实 patch ${first.patchChars} 字符${first.patchTruncated || first.aggregateTruncated ? '，已按边界截断' : ''}。`;
  return `<article class="tour-reader" data-tour-reader data-js-only data-current-index="${first.index}"><header class="reader-head"><div class="reader-title-wrap"><span class="reader-kicker">${escapeHtml(first.moduleLabel)} · ${escapeHtml(first.statusLabel)}</span><h2 class="reader-title" data-tour-reader-title>${escapeHtml(diffTitle(first))}</h2><div class="meta-row" data-tour-reader-tags>${tags}</div></div><div class="reader-nav"><button type="button" class="icon-btn" data-tour-prev ${position <= 0 ? 'disabled' : ''}>${icon('arrowLeft')}<span>上一项</span></button><button type="button" class="icon-btn" data-tour-next ${position < 0 || position >= model.items.length - 1 ? 'disabled' : ''}><span>下一项</span>${icon('arrowRight')}</button></div></header><div class="reader-summary"><p data-tour-reader-summary>${escapeHtml(summary)}</p><div class="links" data-tour-reader-links>${sourceLink('当前源码', first.sourceUrl)}${sourceLink('基线源码', first.baseUrl)}</div></div><p class="check-gap" data-tour-reader-gap ${first.patchMissing ? '' : 'hidden'}>未提供可核对的 patch。</p><div class="code-panel"><div class="code-panel-head"><span>真实差异</span><span data-tour-code-meta>${first.patchMissing ? '未提供 patch' : `patch ${first.patchChars} 字符`}</span></div><div data-tour-code>${patchCodeMarkup(first.patchEncoded, 'all', first.patchMissing)}</div></div></article>`;
}

function renderTourWorkspace(model, readers = '') {
  if (!model.items.length) return emptyState('没有可展示的文件。');
  const first = model.items.find((item) => item.patchChars) ?? model.items[0];
  return `<div class="tour-workspace" data-tour-workspace><aside class="tour-nav" data-tour-nav aria-label="文件导航"><div class="pane-head"><span>文件</span><span data-tour-nav-count>${model.items.length} 项</span></div>${renderTourItems(model, first.index)}</aside>${renderTourReader(model, first)}${readers}</div>`;
}

function interactionScript() {
  return `(function(){
'use strict';
function q(selector,root){return(root||document).querySelector(selector)}
function qa(selector,root){return Array.from((root||document).querySelectorAll(selector))}
var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
var scrollMode=reduce?'auto':'smooth';
function setSegment(button){
var group=button&&button.closest('[data-segmented]');if(!group)return;
var buttons=Array.from(group.querySelectorAll('button,[data-segment-item]')),index=buttons.indexOf(button);if(index<0)return;
group.style.setProperty('--seg-count',String(buttons.length));group.style.setProperty('--seg-index',String(index));
}
qa('[data-segmented]').forEach(function(group){var active=group.querySelector('[aria-pressed="true"],[aria-selected="true"]')||group.querySelector('button,[data-segment-item]');if(active)setSegment(active)});
var tabs=qa('.tab'),panels=qa('.panel');
function setView(name){
var panelId='panel'+name.charAt(0).toUpperCase()+name.slice(1);
tabs.forEach(function(tab){var on=tab.dataset.view===name;tab.setAttribute('aria-selected',String(on));tab.tabIndex=-1;if(on)setSegment(tab)});
panels.forEach(function(panel){panel.hidden=panel.id!==panelId});
qa('[data-view-radio]').forEach(function(radio){radio.checked=radio.dataset.viewRadio===name});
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
qa('[data-view-radio]').forEach(function(radio){radio.addEventListener('change',function(){if(radio.checked)setView(radio.dataset.viewRadio)})});
var initialTab=tabs.find(function(tab){return tab.getAttribute('aria-selected')==='true'})||tabs[0];if(initialTab)setView(initialTab.dataset.view);
var data=JSON.parse(q('#render-data').textContent);
var patchById=new Map(data.items.map(function(item){return [String(item.index),item.patchEncoded||'']}));
function decodePatch(value){
if(!value)return '';
try{return new TextDecoder().decode(Uint8Array.from(atob(value),function(char){return char.charCodeAt(0)}))}catch(error){return ''}
}
function makeTag(container,label,extra){
var element=document.createElement('span');element.className='tag'+(extra?' '+extra:'');element.textContent=label;container.appendChild(element);return element;
}
function addCodeLine(container,kind,sign,text){
var line=document.createElement('span');line.className='code-line code-'+kind;
var gutter=document.createElement('span');gutter.className='code-sign';gutter.setAttribute('aria-hidden','true');gutter.textContent=sign;
var code=document.createElement('code');code.textContent=text||' ';
line.appendChild(gutter);line.appendChild(code);container.appendChild(line);
}
function renderCode(container,encoded,missing,side){
if(!container)return;
container.replaceChildren();
if(!encoded||missing){var empty=document.createElement('div');empty.className='code-empty';empty.textContent=missing?'未提供 patch。':side==='before'?'该文件没有可展示的前值。':side==='after'?'该文件没有可展示的后值。':'未提供可展示的 patch。';container.appendChild(empty);return}
var count=0;
decodePatch(encoded).split('\\n').forEach(function(raw){
var header=raw.startsWith('@@')||raw.startsWith('+++')||raw.startsWith('---')||raw.startsWith('diff ');
if(side==='all'){
if(header){addCodeLine(container,'meta','',raw);count++}
else if(raw.startsWith('+')){addCodeLine(container,'add','+',raw.slice(1));count++}
else if(raw.startsWith('-')){addCodeLine(container,'del','-',raw.slice(1));count++}
else{addCodeLine(container,'ctx',' ',raw.startsWith(' ')?raw.slice(1):raw);count++}
return;
}
if(header)return;
if(side==='before'){
if(raw.startsWith('+'))return;
if(raw.startsWith('-')){addCodeLine(container,'del','-',raw.slice(1));count++}
else{addCodeLine(container,'ctx',' ',raw.startsWith(' ')?raw.slice(1):raw);count++}
return;
}
if(raw.startsWith('-'))return;
if(raw.startsWith('+')){addCodeLine(container,'add','+',raw.slice(1));count++}
else{addCodeLine(container,'ctx',' ',raw.startsWith(' ')?raw.slice(1):raw);count++}
});
if(!count){var blank=document.createElement('div');blank.className='code-empty';blank.textContent=side==='before'?'该文件没有可展示的前值。':side==='after'?'该文件没有可展示的后值。':'未提供可展示的 patch。';container.appendChild(blank)}
}
var diffViewer=q('[data-diff-item]'),diffMode='after';
function paintDiff(item){
if(!diffViewer||!item)return;
diffViewer.dataset.index=String(item.index);
var title=q('[data-diff-title]',diffViewer);if(title)title.textContent=item.filename+(item.previousFilename?' ← '+item.previousFilename:'');
var tags=q('[data-diff-tags]',diffViewer);if(tags){tags.replaceChildren();makeTag(tags,item.statusLabel);makeTag(tags,'+'+item.additions+'/-'+item.deletions);if(item.patchMissing)makeTag(tags,'未提供 patch','config');if(item.patchTruncated||item.aggregateTruncated)makeTag(tags,'已截断','config')}
var before=q('[data-diff-before]',diffViewer),after=q('[data-diff-after]',diffViewer),beforeBody=q('[data-diff-before-pre]',diffViewer),afterBody=q('[data-diff-after-pre]',diffViewer);
var encoded=patchById.get(String(item.index))||'';
renderCode(beforeBody,encoded,item.patchMissing,'before');renderCode(afterBody,encoded,item.patchMissing,'after');
var beforeCount=q('[data-diff-before-count]',diffViewer),afterCount=q('[data-diff-after-count]',diffViewer);if(beforeCount)beforeCount.textContent=item.deletions+' 行删除';if(afterCount)afterCount.textContent=item.additions+' 行新增';
if(before)before.hidden=diffMode==='after';if(after)after.hidden=diffMode==='before';
var body=q('.diff-body',diffViewer);if(body)body.dataset.diffLayout=diffMode;
qa('[data-diff-mode]',diffViewer).forEach(function(button){button.setAttribute('aria-pressed',String(button.dataset.diffMode===diffMode));var active=qa('[data-diff-mode]',diffViewer).find(function(candidate){return candidate.getAttribute('aria-pressed')==='true'});if(active)setSegment(active)});
var links=q('[data-diff-links]',diffViewer);if(links){links.replaceChildren();function addLink(label,url){if(!url)return;var link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noreferrer';link.textContent=label;links.appendChild(link)}addLink('查看当前源码',item.sourceUrl);addLink('查看基线源码',item.baseUrl)}
}
var pickButtons=qa('[data-diff-pick]');
function pickDiff(index){
var item=data.items.find(function(candidate){return String(candidate.index)===String(index)})||data.items[0];if(!item)return;
pickButtons.forEach(function(button){button.setAttribute('aria-pressed',String(String(button.dataset.diffPick)===String(item.index)))});paintDiff(item);
}
pickButtons.forEach(function(button){button.addEventListener('click',function(){pickDiff(button.dataset.diffPick)})});
qa('[data-diff-mode]').forEach(function(button){button.addEventListener('click',function(){diffMode=button.dataset.diffMode;var active=pickButtons.find(function(candidate){return candidate.getAttribute('aria-pressed')==='true'})||pickButtons[0];if(active)pickDiff(active.dataset.diffPick)})});
if(diffViewer&&data.items.length){var initialDiff=pickButtons.find(function(candidate){return candidate.getAttribute('aria-pressed')==='true'})||pickButtons[0];pickDiff(initialDiff?initialDiff.dataset.diffPick:data.items[0].index)}
var moduleChoices=qa('[data-module-choice]');
function paintModule(id){
var module=(data.modules||[]).find(function(candidate){return candidate.id===id});if(!module)return;
moduleChoices.forEach(function(button){button.setAttribute('aria-pressed',String(button.dataset.moduleChoice===id))});
var files=data.items.filter(function(item){return item.module===id}),item=files.find(function(candidate){return candidate.patchChars})||files[0];if(!item)return;
var title=q('[data-module-preview-title]'),meta=q('[data-module-preview-meta]'),before=q('[data-module-preview-before]'),after=q('[data-module-preview-after]'),out=q('[data-module-result]');
if(title)title.textContent=item.filename+(item.previousFilename?' ← '+item.previousFilename:'');
if(meta){meta.replaceChildren();makeTag(meta,item.statusLabel);makeTag(meta,'+'+item.additions+'/-'+item.deletions);if(item.patchMissing)makeTag(meta,'未提供 patch','config');if(item.patchTruncated||item.aggregateTruncated)makeTag(meta,'已截断','config')}
var encoded=patchById.get(String(item.index))||'';renderCode(before,encoded,item.patchMissing,'before');renderCode(after,encoded,item.patchMissing,'after');
if(out)out.textContent='已选择 '+module.label+'：'+module.files+' 个文件，'+module.patches+' 个可对照 patch。当前预览 '+item.filename+'。';
}
moduleChoices.forEach(function(button){button.addEventListener('click',function(){paintModule(button.dataset.moduleChoice)})});
if(moduleChoices.length){var initialModule=moduleChoices.find(function(button){return button.getAttribute('aria-pressed')==='true'})||moduleChoices[0];paintModule(initialModule.dataset.moduleChoice)}
var net=q('.network-section');
if(net){
var serviceButtons=qa('[data-net-service-option]',net),modeButtons=qa('[data-net-mode]',net);
function serviceGlyph(id){var value=String(id||'').toLowerCase();if(/fire|crawl/u.test(value))return 'flame';if(/search|any/u.test(value))return 'search';if(/exa|radar|tavily/u.test(value))return 'spark';if(/zhihu|book|read/u.test(value))return 'book';if(/tiny|fish|code/u.test(value))return 'terminal';return 'globe'}
function paintNet(){
var serviceButton=serviceButtons.find(function(button){return button.getAttribute('aria-pressed')==='true'})||serviceButtons[0];
var serviceId=serviceButton?serviceButton.dataset.service:'';
var service=(data.network.services||[]).find(function(item){return item.id===serviceId})||{label:serviceId||'变更条目'};
var modeButton=modeButtons.find(function(button){return button.getAttribute('aria-pressed')==='true'})||modeButtons[0];
var mode=modeButton?modeButton.dataset.netMode:'',rule=(data.network.rules||{})[mode]||null,label=service.label||serviceId||'变更条目';
qa('[data-net-service-label]',net).forEach(function(node){node.textContent=label});
var glyph=serviceGlyph(serviceId);
qa('[data-net-service-icon]',net).forEach(function(use){var diagram=use.closest('[data-network-diagram]'),suffix=diagram?diagram.dataset.networkDiagram:'desktop';use.setAttribute('href','#svc-'+glyph+'-'+suffix)});
var impact=q('[data-impact-icon]',net);if(impact)impact.setAttribute('href','#svc-'+glyph+'-desktop');
qa('[data-route]',net).forEach(function(route){route.setAttribute('data-active',String(route.dataset.route===mode))});
if(modeButton)setSegment(modeButton);
var title=q('#impact-title',net),app=q('[data-impact-app]',net),host=q('[data-impact-host]',net),out=q('[data-network-result]'),desc=q('[data-net-diagram-description]',net),summary='';
if(mode&&rule){if(title)title.textContent=label+' · '+rule.label;if(app)app.textContent=rule.app;if(host)host.textContent=rule.host;summary=label+' · '+rule.label+' 已选中。本地模拟，不发起请求。'}
else{if(title)title.textContent=label+' · 无';if(app)app.textContent='以 diff 为准';if(host)host.textContent='以 diff 为准';summary='当前 diff 没有可切换的新增模式。本地模拟，不发起请求。'}
if(out)out.textContent=summary;if(desc)desc.textContent=summary;
}
serviceButtons.forEach(function(button){button.addEventListener('click',function(){serviceButtons.forEach(function(candidate){candidate.setAttribute('aria-pressed',String(candidate===button))});paintNet()})});
modeButtons.forEach(function(button){button.addEventListener('click',function(){modeButtons.forEach(function(candidate){candidate.setAttribute('aria-pressed',String(candidate===button))});paintNet()})});
paintNet();
}
var tourList=q('[data-tour-list]'),tourItems=qa('[data-tour-item]'),reader=q('[data-tour-reader]');
var moduleFilter=q('[data-filter-module]'),riskFilter=q('[data-filter-risk]'),search=q('[data-search]'),tourCount=q('#tourCount'),navCount=q('[data-tour-nav-count]'),groupMode='module',currentIndex=reader?reader.dataset.currentIndex:'';
var checks=qa('[data-reviewed]'),fill=q('#progressFill'),progressText=q('#progressText'),track=q('[data-progress-track]');
function groupKey(item){return groupMode==='risk'?(item.dataset.risks.split(' ')[0]||'docs'):(item.dataset.module||'core')}
function groupLabel(key){if(groupMode==='risk')return(data.riskLabels||{})[key]||key;var found=(data.modules||[]).find(function(module){return module.id===key});return found?found.label:key}
function visibleTourItems(){return tourItems.filter(function(item){return !item.hidden}).sort(function(left,right){return Number(left.dataset.index)-Number(right.dataset.index)})}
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
function updateReaderState(){
if(!reader)return;
var input=checks.find(function(candidate){return String(candidate.dataset.index)===String(currentIndex)});
var state=q('[data-tour-reader-state]',reader);if(state)state.textContent=input&&input.checked?'已核对':'未核对';
}
function updateNavButtons(){
var prev=q('[data-tour-prev]',reader),next=q('[data-tour-next]',reader);if(!prev||!next)return;
var visible=visibleTourItems(),position=visible.findIndex(function(item){return String(item.dataset.index)===String(currentIndex)});
prev.disabled=position<=0;next.disabled=position<0||position>=visible.length-1;
}
function selectTour(index,focus){
var item=tourItems.find(function(candidate){return String(candidate.dataset.index)===String(index)});if(!item)return;
currentIndex=String(item.dataset.index);
tourItems.forEach(function(candidate){candidate.setAttribute('aria-current',String(candidate===item))});
qa('[data-tour-select]').forEach(function(button){button.setAttribute('aria-pressed',String(String(button.dataset.tourSelect)===currentIndex))});
if(reader)reader.dataset.currentIndex=currentIndex;
var info=data.items.find(function(candidate){return String(candidate.index)===currentIndex})||data.items[0];if(!info)return;
if(reader){
var title=q('[data-tour-reader-title]',reader),kicker=q('.reader-kicker',reader),tags=q('[data-tour-reader-tags]',reader),links=q('[data-tour-reader-links]',reader),summary=q('[data-tour-reader-summary]',reader),gap=q('[data-tour-reader-gap]',reader),code=q('[data-tour-code]',reader),meta=q('[data-tour-code-meta]',reader);
if(title)title.textContent=info.filename+(info.previousFilename?' ← '+info.previousFilename:'');
if(kicker)kicker.textContent=info.moduleLabel+' · '+info.statusLabel;
if(tags){tags.replaceChildren();makeTag(tags,info.statusLabel);(info.risks||[]).forEach(function(risk){makeTag(tags,risk.label,risk.id)});makeTag(tags,'+'+info.additions+'/-'+info.deletions);if(info.patchMissing)makeTag(tags,'未提供 patch','config');if(info.patchTruncated||info.aggregateTruncated)makeTag(tags,'已截断','config');var stateTag=makeTag(tags,'未核对','review-state');stateTag.dataset.tourReaderState=''}
if(summary)summary.textContent=info.patchMissing?'输入没有提供 patch，无法核对逐行差异。':'真实 patch '+info.patchChars+' 字符'+(info.patchTruncated||info.aggregateTruncated?'，已按边界截断':'')+'。';
if(gap)gap.hidden=!info.patchMissing;
if(meta)meta.textContent=info.patchMissing?'未提供 patch':'patch '+info.patchChars+' 字符';
renderCode(code,patchById.get(String(info.index))||'',info.patchMissing,'all');
if(links){links.replaceChildren();function addLink(label,url){if(!url)return;var link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noreferrer';link.textContent=label;links.appendChild(link)}addLink('当前源码',info.sourceUrl);addLink('基线源码',info.baseUrl)}
updateReaderState();updateNavButtons();
}
if(focus){var button=q('[data-tour-select]',item);if(button)button.focus()}
}
function filterTour(){
var moduleValue=moduleFilter?moduleFilter.value:'all',riskValue=riskFilter?riskFilter.value:'all',query=search?search.value.trim().toLowerCase():'',visible=0;
tourItems.forEach(function(item){var ok=(moduleValue==='all'||item.dataset.module===moduleValue)&&(riskValue==='all'||item.dataset.risks.split(' ').includes(riskValue))&&(!query||item.textContent.toLowerCase().includes(query));item.hidden=!ok;if(ok)visible++});
var current=null,count=0;
qa('[data-tour-list] > *').forEach(function(node){if(node.dataset.groupHeading!==undefined){if(current)current.hidden=count===0;current=node;count=0}else if(!node.hidden)count++});
if(current)current.hidden=count===0;
if(tourCount)tourCount.textContent=visible+' / '+data.meta.total+' 项';
if(navCount)navCount.textContent=visible+' 项';
var visibleItems=visibleTourItems();if(visibleItems.length&&!visibleItems.some(function(item){return String(item.dataset.index)===String(currentIndex)}))selectTour(visibleItems[0].dataset.index,false);else updateNavButtons();
}
if(tourList&&tourItems.length){orderTour();filterTour();selectTour(currentIndex,false)}
if(moduleFilter)moduleFilter.addEventListener('change',filterTour);
if(riskFilter)riskFilter.addEventListener('change',filterTour);
if(search)search.addEventListener('input',filterTour);
qa('[data-group-by]').forEach(function(button){button.addEventListener('click',function(){groupMode=button.dataset.groupBy;qa('[data-group-by]').forEach(function(candidate){candidate.setAttribute('aria-pressed',String(candidate===button))});setSegment(button);orderTour();filterTour()})});
qa('[data-tour-select]').forEach(function(button){button.addEventListener('click',function(){selectTour(button.dataset.tourSelect,false)})});
function updateProgress(){
var done=checks.filter(function(input){return input.checked}).length;
if(fill)fill.style.width=(checks.length?done/checks.length*100:0)+'%';
if(track)track.setAttribute('aria-valuenow',String(done));
if(progressText)progressText.textContent=done+' / '+checks.length+' 项已核对';
checks.forEach(function(input){var item=input.closest('[data-tour-item]');if(item)item.dataset.complete=String(input.checked)});
updateReaderState();
}
checks.forEach(function(input){input.addEventListener('change',updateProgress)});
var reset=q('[data-reset-progress]');if(reset)reset.addEventListener('click',function(){checks.forEach(function(input){input.checked=false});updateProgress()});
var prev=q('[data-tour-prev]',reader),next=q('[data-tour-next]',reader);
function moveTour(step){var visible=visibleTourItems(),position=visible.findIndex(function(item){return String(item.dataset.index)===String(currentIndex)}),target=visible[position+step];if(target)selectTour(target.dataset.index,true)}
if(prev)prev.addEventListener('click',function(){moveTour(-1)});
if(next)next.addEventListener('click',function(){moveTour(1)});
updateProgress();
document.documentElement.dataset.jsReady='true';
})();`;
}

function page(title, model, body, pageType) {
  return `${shellHead(title, model.meta)}<body ${pageType}>
<a class="skip-link" href="#main">跳到正文</a>
<noscript><div class="noscript-note" role="status">当前为无脚本视图：说明与首个真实阅读内容仍可查看，切换、筛选、进度与模拟交互需启用 JavaScript。</div></noscript>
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
    ['基线', `<code>${escapeHtml(shortSha(model.meta.base))}</code>`],
    ...(model.meta.localPreview ? [] : [['运行', `<code>${escapeHtml(model.meta.dshRun)}</code>`]]),
  ];
  const networkLab = renderNetworkLab(model);
  const overview = `<section class="panel" id="panelDemo" role="tabpanel" aria-labelledby="tabDemo">${networkLab || renderGenericLab(model)}${summaryCard(model)}${warningsHtml(model.warnings)}</section>`;
  const files = `<section class="panel" id="panelFiles" role="tabpanel" aria-labelledby="tabFiles">${renderDiffItems(model)}</section>`;
  const views = `<input class="sr-only" type="radio" name="demo-view" id="view-demo" data-view-radio="demo" checked><input class="sr-only" type="radio" name="demo-view" id="view-files" data-view-radio="files">${tabs()}${overview}${files}`;
  return `${workbenchHead('grid', 'PR 交互演示', '真实 diff 驱动的交互演示。', props)}<div class="demo-switch">${views}</div><footer class="footer"><p>${model.meta.localPreview ? '本地预览' : `PR #${model.meta.number}`} · head <code>${escapeHtml(shortSha(model.meta.sha))}</code> · 自包含页面，不联网。</p></footer>`;
}

function tourBody(model) {
  const externalLinks = [
    model.meta.prUrl
      ? `<a class="top-action" href="${attr(model.meta.prUrl)}" target="_blank" rel="noreferrer">${icon('pr')}<span>打开 PR</span></a>`
      : '',
    model.meta.runUrl
      ? `<a class="top-action" href="${attr(model.meta.runUrl)}" target="_blank" rel="noreferrer">${icon('play')}<span>运行详情</span></a>`
      : '',
    model.meta.commitUrl
      ? `<a class="top-action" href="${attr(model.meta.commitUrl)}" target="_blank" rel="noreferrer">${icon('commit')}<span>当前提交</span></a>`
      : '',
  ]
    .filter(Boolean)
    .join('');
  const fallback = tourFallback(model);
  return `${workbenchHead('code', 'PR 代码导览', '按模块、风险与真实文件定位改动。', [])}<div class="tour-switch">${fallback.radios}<style>${fallback.style}</style>${renderTourControls(model, externalLinks, fallback.filters)}${renderTourWorkspace(model, fallback.readers)}<p class="nojs-progress" data-nojs data-total="${model.items.length}"></p></div><footer class="footer"><p>${model.meta.localPreview ? '本地预览' : `PR #${model.meta.number}`} · 报告绑定 head <code>${escapeHtml(shortSha(model.meta.sha))}</code> · 不授予合并或发布权限。</p></footer>`;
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
