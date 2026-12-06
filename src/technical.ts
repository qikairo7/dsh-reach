export const TECH_PATTERN =
  /(api|sdk|npm|node|python|javascript|typescript|代码|编程|开发|插件|文档|框架|部署|安装|报错|错误|bug|error|github|docs|documentation|config|配置|接口|\breact\b|\bvue|\bsvelte\b|\bhooks?\b|\bcss\d*\b|\bhtml\d*\b|\bsql\b|\bdocker\b|\bk8s\b|\bkubernetes\b|\bnginx\b|\bgit\b|\bregex\b)/iu;

const HOOK_PATTERN = /\buse[A-Z]\w*/u;

export function isTechnicalQuery(query: string): boolean {
  return TECH_PATTERN.test(query) || HOOK_PATTERN.test(query);
}

export const TECHNICAL_MARKERS =
  /(?:```|`[^`]+`|\b(?:function|class|const|let|var|import|export|interface|type|enum|return|async|await)\b|\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/|参数|返回值|示例|用法|example|usage|reference|api)/iu;

const SOURCE_HINT_PATTERN = /(?:\b(?:api|reference|docs?|tutorial|guide|sdk)\b)/iu;

export function isTechnicalText(text: unknown): boolean {
  const value = typeof text === 'string' ? text : '';
  return SOURCE_HINT_PATTERN.test(value) || isTechnicalQuery(value) || TECHNICAL_MARKERS.test(value);
}

const ERROR_MARKERS =
  /(?:\b[A-Z][A-Za-z]*Error\b|\bERR_[A-Z0-9_]+\b|\b(?:EPERM|ENOENT|EACCES|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNRESET|EADDRINUSE)\b|Traceback|Cannot find module|ModuleNotFoundError|Error:\s|报错|错误|异常)/u;
const GITHUB_QUALIFIER = /\b(?:site|lang|after|before|in|language|stars|created|repo|label|is|type|user|org):\S*/giu;
const REPO_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const PACKAGE_NAME = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)+$/u;
const STANDARD_ID = /^[a-z]+[-_]\d+$/u;
const GENERIC_WORDS = new Set([
  'input',
  'output',
  'and',
  'or',
  'a',
  'b',
  'npm',
  'pnpm',
  'tcp',
  'ip',
  'http',
  'https',
  'how',
  'to',
  'read',
  'me',
  'e',
  'mail',
  'vs',
]);

function wordParts(token: string): string[] {
  return token
    .toLowerCase()
    .split(/[._/-]+/u)
    .filter((part) => part.length > 0);
}

function allGeneric(token: string): boolean {
  const parts = wordParts(token);
  return parts.length > 0 && parts.every((part) => GENERIC_WORDS.has(part));
}

function isRepoTarget(token: string): boolean {
  if (!REPO_SLUG.test(token)) return false;
  const slash = token.indexOf('/');
  const left = token.slice(0, slash);
  const right = token.slice(slash + 1);
  if (left.includes('.') || right.length === 0) return false;
  return !(allGeneric(left) && allGeneric(right));
}

function isBarePackage(token: string): boolean {
  if (!PACKAGE_NAME.test(token)) return false;
  if (token.includes('.')) return false;
  if (STANDARD_ID.test(token)) return false;
  return !allGeneric(token);
}

export function parseRepoSlug(query: unknown): { owner: string; repo: string } | undefined {
  const text = String(query ?? '').trim();
  if (text.length === 0 || /[\s:]/u.test(text)) return undefined;
  if (!isRepoTarget(text)) return undefined;
  const slash = text.indexOf('/');
  return { owner: text.slice(0, slash), repo: text.slice(slash + 1) };
}

export function looksLikeErrorText(text: unknown): boolean {
  return ERROR_MARKERS.test(String(text ?? ''));
}

export function wantsGithub(query: unknown): boolean {
  const text = String(query ?? '').trim();
  if (/\bgithub(?:\.com)?\b/iu.test(text)) return true;
  if (looksLikeErrorText(text)) return true;
  const tokens = text
    .replace(GITHUB_QUALIFIER, ' ')
    .split(/\s+/u)
    .filter((token) => token.length > 0);
  if (tokens.some((token) => isRepoTarget(token))) return true;
  return tokens.length === 1 && isBarePackage(tokens[0]);
}
