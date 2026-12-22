import { execFileSync } from 'node:child_process';

const REPOSITORY = 'qikairo7/dsh-reach';
const REPOSITORY_ID = 1495172634;
const REPOSITORY_NAME = 'dsh-reach';
const REPOSITORY_API_URL = `https://api.github.com/repos/${REPOSITORY}`;
const API_VERSION = '2026-03-10';
const BOT = 'github-actions[bot]';
const SHA_PATTERN = /^[0-9a-f]{40}$/u;
const ARTIFACT_SPECS = [
  ['checks', 'generic'],
  ['demo', 'embedded_html'],
  ['tour', 'embedded_html'],
];
const MAX_ARTIFACT_BODY = 2 * 1024 * 1024;
const GH_OUTPUT_LIMIT = 64 * 1024 * 1024;

function reject(message) {
  throw new Error(`拒审：${message}`);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function parseJson(output, label, path) {
  if (typeof output === 'object' && output !== null) return output;
  try {
    return JSON.parse(output);
  } catch {
    return reject(`${label} 返回的 JSON 无效：${path}`);
  }
}

function ghGet(path, paginate = false) {
  const args = ['api'];
  if (paginate) args.push('--paginate', '--slurp');
  args.push('-H', `X-GitHub-Api-Version: ${API_VERSION}`, `repos/${REPOSITORY}/${path}`);
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      maxBuffer: path.startsWith('git/blobs/') ? 144 * 1024 * 1024 : GH_OUTPUT_LIMIT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const failure =
      error?.code === 'ENOBUFS' ? 'ENOBUFS' : Number.isSafeInteger(error?.status) && error.status !== 0 ? 'gh 非零退出' : 'gh 调用错误';
    return reject(`gh api GET 失败（${failure}）：${path}`);
  }
}

const RUN_GH = ghGet;

function sameRepository(repository) {
  return repository?.id === REPOSITORY_ID && repository?.full_name === REPOSITORY;
}

function sameWorkflowRepository(repository) {
  if (!isRecord(repository) || repository.id !== REPOSITORY_ID) return false;
  if (repository.full_name !== undefined) return repository.full_name === REPOSITORY;
  return repository.url === REPOSITORY_API_URL && repository.name === REPOSITORY_NAME;
}

function verifyPull(pull, number) {
  if (
    !isRecord(pull) ||
    pull.number !== number ||
    pull.state !== 'open' ||
    !SHA_PATTERN.test(pull.head?.sha ?? '') ||
    !SHA_PATTERN.test(pull.base?.sha ?? '') ||
    !sameRepository(pull.head?.repo) ||
    !sameRepository(pull.base?.repo)
  ) {
    reject('PR 不是本仓当前开放提交');
  }
  return {
    number,
    state: pull.state,
    title: typeof pull.title === 'string' ? pull.title : '',
    headSha: pull.head.sha,
    baseSha: pull.base.sha,
  };
}

function verifyRun(run, pull, number) {
  const links = run?.pull_requests;
  const link = links?.[0];
  if (
    !isRecord(run) ||
    !positiveInteger(run.id) ||
    !positiveInteger(run.run_attempt) ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    run.event !== 'pull_request' ||
    run.path !== '.github/workflows/check.yml' ||
    run.head_sha !== pull.headSha ||
    !sameRepository(run.repository) ||
    !sameRepository(run.head_repository) ||
    !Array.isArray(links) ||
    links.length !== 1 ||
    link?.number !== number ||
    link?.head?.sha !== pull.headSha ||
    !sameWorkflowRepository(link?.head?.repo) ||
    link?.base?.sha !== pull.baseSha ||
    !sameWorkflowRepository(link?.base?.repo)
  ) {
    reject('当前 head 没有唯一的成功 check.yml pull_request run');
  }
  return { id: run.id, attempt: run.run_attempt };
}

function verifyRuns(response, pull, number) {
  if (
    !isRecord(response) ||
    !Array.isArray(response.workflow_runs) ||
    !Number.isSafeInteger(response.total_count) ||
    response.total_count < 1 ||
    response.workflow_runs.length !== response.total_count
  ) {
    reject('workflow runs API 响应不完整');
  }
  const candidates = response.workflow_runs.filter(
    (run) =>
      Array.isArray(run?.pull_requests) &&
      run.pull_requests.length === 1 &&
      run.pull_requests[0]?.number === number &&
      run.head_sha === pull.headSha,
  );
  if (candidates.length === 0) reject('当前 head 没有匹配的 workflow run');
  candidates.sort((left, right) => right.id - left.id);
  if (candidates.length > 1 && candidates[0].id === candidates[1].id) reject('最新 workflow run 不唯一');
  return verifyRun(candidates[0], pull, number);
}

function verifyArtifact(item, expectedName, expectedType, pull) {
  if (
    !isRecord(item) ||
    item.name !== expectedName ||
    item.type !== expectedType ||
    item.commit_oid !== pull.headSha ||
    item.creator?.login !== BOT ||
    item.updated_by_actor?.login !== BOT ||
    typeof item.body !== 'string' ||
    item.body.length === 0 ||
    Buffer.byteLength(item.body, 'utf8') > MAX_ARTIFACT_BODY
  ) {
    reject(`${expectedName} Artifact 身份、类型或内容不符`);
  }
  return item.body;
}

function verifyArtifactVersion(response, item) {
  if (
    !isRecord(response) ||
    typeof response.has_next_page !== 'boolean' ||
    !Array.isArray(response.versions) ||
    response.versions.length === 0
  ) {
    reject(`${item.name} Artifact 详情响应不完整`);
  }
  for (let index = 0; index < response.versions.length; index += 1) {
    const version = response.versions[index];
    if (
      !isRecord(version) ||
      !positiveInteger(version.version) ||
      version.name !== item.name ||
      typeof version.body !== 'string' ||
      version.body.length === 0 ||
      (version.commit_oid !== null && !SHA_PATTERN.test(version.commit_oid ?? '')) ||
      typeof version.created_at !== 'string' ||
      version.created_at.length === 0 ||
      !isRecord(version.actor) ||
      typeof version.actor.login !== 'string' ||
      version.actor.login.length === 0
    ) {
      reject(`${item.name} Artifact 版本字段不完整`);
    }
    if (index > 0 && version.version >= response.versions[index - 1].version) {
      reject(`${item.name} Artifact 版本顺序不符`);
    }
  }
  const current = response.versions[0];
  if (current.body !== item.body || current.commit_oid !== item.commit_oid || current.actor.login !== BOT) {
    reject(`${item.name} Artifact 当前版本与列表不一致`);
  }
}

function verifyArtifacts(response, pull, specs = ARTIFACT_SPECS) {
  if (!Array.isArray(response) || response.length === 0) reject('PR Artifacts API 分页响应不完整');
  const items = [];
  for (const page of response) {
    if (!Array.isArray(page)) reject('PR Artifacts API 分页响应不是列表');
    items.push(...page);
  }
  const result = {};
  for (const [name, type] of specs) {
    const matches = items.filter((item) => item?.name === name);
    if (matches.length !== 1 || !positiveInteger(matches[0].number)) reject(`${name} Artifact 必须恰好一份`);
    const listed = verifyArtifact(matches[0], name, type, pull);
    const detailPath = `pulls/${pull.number}/artifacts/${matches[0].number}` + (specs === ARTIFACT_SPECS ? '' : '?per_page=1');
    const detail = parseJson(RUN_GH(detailPath), `${name} Artifact`, detailPath);
    if (!isRecord(detail)) reject(`${name} Artifact 详情不是对象`);
    if (specs !== ARTIFACT_SPECS && detail.artifact?.number !== matches[0].number) reject(name + ' Artifact 详情编号与列表不符');
    result[name] = verifyArtifact(detail.artifact, name, type, pull);
    if (result[name] !== listed) reject(`${name} Artifact 列表与详情正文不一致`);
    verifyArtifactVersion(detail, matches[0]);
  }
  return result;
}

function decodeEntities(value) {
  const named = new Map([
    ['amp', '&'],
    ['lt', '<'],
    ['gt', '>'],
    ['quot', '"'],
    ['apos', "'"],
    ['#39', "'"],
  ]);
  return value.replace(/&(amp|lt|gt|quot|apos|#39);/gu, (_, key) => named.get(key));
}

function textContent(html) {
  return decodeEntities(
    html
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ')
      .replace(/<[^>]*>/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim(),
  );
}

function elementText(html, pattern) {
  const match = pattern.exec(html);
  return match ? textContent(match[1]) : null;
}

function openingTag(html, name) {
  return new RegExp(`<${name}\\b(?:"[^"]*"|'[^']*'|[^'">])*>`, 'iu').exec(html)?.[0] ?? '';
}

function hasAttribute(tag, attribute) {
  const unquoted = tag.replace(/"[^"]*"|'[^']*'/gu, '""');
  return new RegExp(`\\s${attribute}(?=\\s|=|/?>)`, 'iu').test(unquoted);
}

function withoutCode(html) {
  return html.replace(/<!--[\s\S]*?-->/gu, ' ').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ');
}

function metaContent(html, name) {
  for (const match of html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^'">])*>/giu)) {
    const tag = match[0];
    const nameMatch = /(?:^|\s)name\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(tag);
    if ((nameMatch?.[1] ?? nameMatch?.[2]) !== name) continue;
    const contentMatch = /(?:^|\s)content\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(tag);
    if (contentMatch) return decodeEntities(contentMatch[1] ?? contentMatch[2]);
  }
  return null;
}

function readRenderData(html) {
  const opening = '<script type="application/json" id="render-data">';
  const closing = '</script>';
  const prefix = '</script';
  let lower = '';
  for (const character of html) {
    const code = character.charCodeAt(0);
    lower += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : character;
  }
  let cursor = 0;
  while ((cursor = lower.indexOf(prefix, cursor)) >= 0) {
    const next = html[cursor + prefix.length] ?? '';
    if (html.slice(cursor, cursor + closing.length) === closing) {
      cursor += closing.length;
      continue;
    }
    if (next === '>' || next === '/' || next === ' ' || next === '\t' || next === '\n' || next === '\f' || next === '\r') {
      reject('页面存在歧义脚本结束标记');
    }
    cursor += prefix.length;
  }
  const start = html.indexOf(opening);
  if (start < 0) return null;
  if (html.indexOf(opening, start + opening.length) >= 0) reject('页面 render-data 数据块不唯一');
  const bodyStart = start + opening.length;
  const end = html.indexOf(closing, bodyStart);
  if (end < 0) reject('页面 render-data 缺少规范脚本结束标记');
  let data;
  try {
    data = JSON.parse(html.slice(bodyStart, end));
  } catch {
    reject('页面 render-data JSON 无效');
  }
  if (!isRecord(data)) reject('页面 render-data 不是对象');
  return data;
}

function visibleWarnings(html) {
  const warnings = [];
  for (const details of html.matchAll(/<details\b[^>]*\bdata-truncation\b[^>]*>([\s\S]*?)<\/details\s*>/giu)) {
    for (const item of details[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/giu)) {
      const warning = textContent(item[1]);
      if (warning) warnings.push(warning);
    }
  }
  return warnings;
}

function pageEvidence(html, data) {
  const meta = data?.meta;
  if (data && !isRecord(meta)) reject('页面 render-data 缺少 meta');
  if (data && (!Array.isArray(data.items) || !data.items.every(isRecord))) reject('页面 render-data 缺少有效 items');
  if (data && (!Array.isArray(data.warnings) || !data.warnings.every((warning) => typeof warning === 'string'))) {
    reject('页面 render-data 缺少有效 warnings');
  }
  if (meta && meta.total !== undefined && (!Number.isSafeInteger(meta.total) || meta.total < 0)) reject('页面 total 字段无效');
  if (meta && meta.shown !== undefined && (!Number.isSafeInteger(meta.shown) || meta.shown < 0)) reject('页面 shown 字段无效');
  if (meta && meta.localPreview !== undefined && typeof meta.localPreview !== 'boolean') reject('页面 localPreview 字段无效');
  const warnings = [...new Set([...(data?.warnings ?? []), ...visibleWarnings(html)])];
  const missingPatches = (data?.items ?? [])
    .filter((item) => item.patchMissing === true)
    .map((item) => (typeof item.filename === 'string' && item.filename ? item.filename : '（未提供路径）'));
  return {
    changeSummary: metaContent(html, 'dsh-change-summary') ?? (typeof meta?.summaryText === 'string' ? meta.summaryText : null),
    total: Number.isSafeInteger(meta?.total) ? meta.total : null,
    shown: Number.isSafeInteger(meta?.shown) ? meta.shown : null,
    localPreview: meta?.localPreview === true,
    warnings,
    missingPatches,
  };
}

function extractPage(html, kind, run) {
  const marker = /<meta\s+name="dsh-run"\s+content="([^"]*)">/giu;
  const markers = [...html.matchAll(marker)].map((match) => decodeEntities(match[1]));
  const expected = `${run.id}:${run.attempt}`;
  if (markers.length !== 1 || markers[0] !== expected) reject(`${kind} 的 dsh-run 绑定不符`);
  const root = kind === 'demo' ? 'data-demo-page' : 'data-tour-page';
  if (!hasAttribute(openingTag(withoutCode(html), 'body'), root)) reject(`${kind} HTML 类型不符`);
  const title = elementText(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/iu);
  if (!title) reject(`${kind} HTML 缺少标题`);
  const sectionPattern = /<section\b(?![^>]*\bdata-(?:diff|tour)-item\b)[^>]*>[\s\S]*?<h2\b[^>]*>([\s\S]*?)<\/h2>[\s\S]*?<\/section>/giu;
  const itemPattern =
    /<(article|section)\b[^>]*data-(?:diff|tour)-item\b[^>]*>[\s\S]*?(?:<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>|<span\b[^>]*class="[^"]*\b(?:diff-title|tour-path)\b[^"]*"[^>]*>([\s\S]*?)<\/span>)[\s\S]*?<\/\1>/giu;
  const sections = [...html.matchAll(sectionPattern)].map((match) => textContent(match[1])).filter(Boolean);
  const itemRanges = [...html.matchAll(/<(?:article|section)\b[^>]*data-(?:diff|tour)-item\b[^>]*>[\s\S]*?<\/(?:article|section)>/giu)].map(
    (match) => [match.index, match.index + match[0].length],
  );
  for (const match of html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/giu)) {
    if (itemRanges.some(([start, end]) => match.index >= start && match.index < end)) continue;
    const heading = textContent(match[1]);
    if (heading && !sections.includes(heading)) sections.push(heading);
  }
  const items = [...html.matchAll(itemPattern)].map((match) => textContent(match[2] ?? match[3])).filter(Boolean);
  return { title, sections, items, ...pageEvidence(html, readRenderData(html)) };
}

function verifyChecks(body, run) {
  const expected = `https://github.com/${REPOSITORY}/actions/runs/${run.id}/attempts/${run.attempt}`;
  const match = /^[ \t]*##[ \t]+01\.[ \t]+Checks[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*\[[^\]\r\n]+\]\(([^)\s]+)\)/u.exec(body);
  if (!match || match[1] !== expected) reject('checks 报告主运行链接未绑定当前 run attempt');
  return body;
}

async function review(number, archive) {
  const pullPath = `pulls/${number}`;
  const fetchPage = (path) => parseJson(RUN_GH(path), 'GitHub', path);
  const read = (path) => {
    const response = fetchPage(path);
    if (!path.startsWith('actions/') || !isRecord(response) || !Number.isSafeInteger(response.total_count) || response.total_count <= 100)
      return response;
    const key = path.includes('/jobs?') ? 'jobs' : 'workflow_runs';
    const rows = [];
    const ids = new Set();
    for (let index = 1; rows.length < response.total_count; index++) {
      const page = index === 1 ? response : fetchPage(path + '&page=' + index);
      if (
        page?.total_count !== response.total_count ||
        !Array.isArray(page[key]) ||
        page[key].length !== Math.min(100, response.total_count - rows.length)
      )
        reject('检查记录分页不完整');
      for (const item of page[key]) {
        if (!positiveInteger(item?.id) || ids.has(item.id)) reject('检查记录分页重复或无效');
        ids.add(item.id);
        rows.push(item);
      }
    }
    return { ...response, [key]: rows };
  };
  const raw = read(pullPath);
  const pull = verifyPull(raw, number);
  const runsPath = `actions/workflows/check.yml/runs?event=pull_request&head_sha=${pull.headSha}&per_page=100`;
  const runs = read(runsPath);
  const run = verifyRuns(runs, pull, number);
  const artifactsPath = `pulls/${number}/artifacts?per_page=100`;
  const identity = {
    repository: REPOSITORY,
    number,
    state: pull.state,
    title: pull.title,
    headSha: pull.headSha,
    baseSha: pull.baseSha,
    runId: run.id,
    attempt: run.attempt,
  };
  if (!archive) {
    const { expectedArtifacts } = await import('./native-review.ts');
    const pages = [];
    const seen = new Set();
    for (let index = 1; ; index++) {
      const page = read('pulls/' + number + '/artifacts?per_page=4&page=' + index);
      if (!Array.isArray(page) || page.length > 4 || page.some((item) => !positiveInteger(item?.number) || seen.has(item.number)))
        reject('产物分页无效');
      for (const item of page) seen.add(item.number);
      pages.push(page);
      if (page.length < 4) break;
    }
    const all = pages.flat();
    const numbers = new Map();
    for (const item of all) {
      if (typeof item.name !== 'string' || !item.name) reject('产物分页无效');
      if (numbers.has(item.name)) reject(`${item.name} Artifact 必须恰好一份`);
      numbers.set(item.name, item.number);
    }
    const summary = all.find((item) => item.name === 'Review Summary');
    if (typeof summary?.body !== 'string') reject('未收到 Review Summary');
    const { expected, files } = expectedArtifacts(
      {
        repo: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        number,
        sha: pull.headSha,
        base: pull.baseSha,
        runId: run.id,
        attempt: run.attempt,
        title: raw.title,
        body: raw.body,
        target: raw.base.ref,
        total: raw.changed_files,
      },
      read,
      summary.body,
      numbers,
    );
    const specs = Array.from(expected.keys(), (name) => [name, /^Review Summary(?: [0-9]+)?$/u.test(name) ? 'generic' : 'embedded_html']);
    const verified = verifyArtifacts(pages, pull, specs);
    const records = [];
    for (const [name, content] of expected) {
      if (verified[name] !== content) reject(name + ' 内容有缺失或与当前提交不一致');
      const item = all.find((value) => value.name === name);
      records.push({
        name,
        type: item.type,
        number: item.number,
        commit: item.commit_oid,
        bytes: Buffer.byteLength(content),
        url: 'https://github.com/' + REPOSITORY + '/pull/' + number + '/artifacts/' + item.number,
      });
    }
    for (const item of all) {
      if (
        item.commit_oid === pull.headSha &&
        /^(?:Review Summary|Visual Diff|Behavior Diff|Code Tour|PR Collision Detector)(?: [0-9]+)?$/u.test(item.name) &&
        !expected.has(item.name)
      )
        reject('同一提交混入额外或旧分卷');
    }
    const final = read(pullPath);
    const current = verifyPull(final, number);
    const latest = verifyRuns(read(runsPath), current, number);
    if (
      current.headSha !== pull.headSha ||
      current.baseSha !== pull.baseSha ||
      current.title !== pull.title ||
      raw.body !== final.body ||
      raw.base.ref !== final.base.ref ||
      raw.changed_files !== final.changed_files ||
      latest.id !== run.id ||
      latest.attempt !== run.attempt
    )
      reject('复核期间 PR 或检查发生变化');
    return {
      identity,
      report: summary.body,
      artifacts: records,
      files,
      untrusted: true,
      grantsAuthority: false,
      limitations: ['仅用可信生成器和只读证据核对内容，未执行产物中的脚本'],
    };
  }
  const artifacts = verifyArtifacts(parseJson(RUN_GH(artifactsPath, true), 'PR Artifacts', artifactsPath), pull);
  return {
    identity,
    report: verifyChecks(artifacts.checks, run),
    demo: extractPage(artifacts.demo, 'demo', run),
    tour: extractPage(artifacts.tour, 'tour', run),
    untrusted: true,
    limitations: ['HTML 仅作不可信文本解析，未执行脚本、加载资源或跟随链接'],
    grantsAuthority: false,
  };
}

async function main(args) {
  const archive = args.length === 2 && args[1] === '--legacy';
  const identityOnly = args.length === 2 && args[1] === '--identity';
  if ((!archive && !identityOnly && args.length !== 1) || !/^[1-9]\d*$/u.test(args[0]) || !Number.isSafeInteger(Number(args[0]))) {
    throw new Error('用法：node scripts/pr-artifacts/review.mjs PR号');
  }
  const output = await review(Number(args[0]), archive);
  process.stdout.write(`${JSON.stringify(identityOnly ? { identity: output.identity } : output)}\n`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message.startsWith('用法：') || message.startsWith('拒审：') ? message : `拒审：${message}`}\n`);
  process.exitCode = 1;
}
