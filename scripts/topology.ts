import { readFileSync, readdirSync } from 'node:fs';
import { parseSync, Visitor } from 'rolldown/utils';
import { parse } from 'yaml';
import { PROVIDER_CATALOG, PROVIDER_IDS } from '../src/catalog.ts';
import { DEFAULT_SETTINGS, providerSettings } from '../src/settings.ts';
import { CLOUD_FETCH_PROVIDERS } from '../src/cloudPolicy.ts';
import { name, inject } from '../src/index.ts';
import { KEENABLE_OFFICIAL_BASE_URL, TAVILY_OFFICIAL_BASE_URL, TINYFISH_OFFICIAL_SEARCH_BASE_URL } from '../src/quotaIdentity.ts';

type Step = {
  id?: string;
  uses?: string;
  if?: boolean | string;
  run?: string;
  env?: Record<string, unknown>;
  with?: { cache?: boolean | string; 'package-manager-cache'?: boolean | string; [key: string]: unknown };
};
type Job = {
  uses?: string;
  if?: boolean | string;
  needs?: string | string[];
  permissions?: unknown;
  steps?: Step[];
  'runs-on'?: unknown;
  strategy?: {
    'max-parallel'?: number | string;
    matrix?: Record<string, unknown>;
  } | null;
};
type Workflow = {
  on: string | string[] | Record<string, { inputs?: Record<string, { default?: unknown }> } | null>;
  permissions?: unknown;
  jobs: Record<string, Job>;
};
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

function expressionBody(value: unknown) {
  if (typeof value !== 'string') return value;
  return /^\s*\$\{\{\s*([\s\S]*?)\s*\}\}\s*$/u.exec(value)?.[1]?.trim() ?? value.trim();
}

function staticallyDisabled(value: unknown) {
  return /^false$/iu.test(String(expressionBody(value)));
}

function cacheWriters(job: Job) {
  const active = (job.steps ?? []).filter((step) => !staticallyDisabled(step.if));
  const pnpmCache = active.some((step) => {
    if (step.uses?.toLowerCase().startsWith('pnpm/setup@') !== true) return false;
    return step.with?.cache !== undefined && !staticallyDisabled(step.with.cache);
  });
  const nodeCache = active.some((step) => {
    if (step.uses?.toLowerCase().startsWith('actions/setup-node@') !== true) return false;
    if (step.with?.cache !== undefined) return !staticallyDisabled(step.with.cache);
    return step.with?.['package-manager-cache'] !== false && !staticallyDisabled(step.with?.['package-manager-cache']);
  });
  const caches = pnpmCache || nodeCache;
  if (staticallyDisabled(job.if) || !caches) return;
  const matrix = job.strategy?.matrix;
  if (job.strategy !== undefined && (!matrix || typeof matrix !== 'object' || Array.isArray(matrix))) return 'matrix';
  let instances = 1;
  for (const [key, values] of Object.entries(matrix ?? {})) {
    if (key === 'include' || key === 'exclude' || !Array.isArray(values) || !values.length) return 'matrix';
    instances *= values.length;
    if (!Number.isSafeInteger(instances)) return 'matrix';
  }
  const parallel = expressionBody(job.strategy?.['max-parallel']);
  if (parallel !== undefined && !/^[1-9]\d*$/u.test(String(parallel))) return 'concurrency';
  const limit = parallel === undefined ? instances : Number(parallel);
  const runner = job['runs-on'];
  const axis = typeof runner === 'string' ? /^\s*\$\{\{\s*matrix\.([\w-]+)\s*\}\}\s*$/iu.exec(runner)?.[1] : undefined;
  const runners = axis ? matrix?.[axis] : [runner];
  if (!Array.isArray(runners)) return 'matrix';
  const platforms = new Map<string, number>();
  for (const value of runners) {
    const platform = typeof value === 'string' ? /^(ubuntu|windows|macos)-[\w.-]+$/iu.exec(value)?.[1].toLowerCase() : undefined;
    if (!platform) return 'platform';
    const count = (platforms.get(platform) ?? 0) + instances / runners.length;
    platforms.set(platform, Math.min(count, limit));
  }
  return platforms;
}

function jobNeeds(job: Job) {
  return typeof job.needs === 'string'
    ? [job.needs]
    : Array.isArray(job.needs)
      ? job.needs.filter((need): need is string => typeof need === 'string')
      : [];
}

function dependsOn(jobs: Map<string, Job>, job: Job, target: string, seen = new Set<string>()): boolean {
  for (const need of jobNeeds(job)) {
    if (need === target) return true;
    if (seen.has(need)) continue;
    seen.add(need);
    const dependency = jobs.get(need);
    if (dependency !== undefined && dependsOn(jobs, dependency, target, seen)) return true;
  }
  return false;
}

function dependencyWorkflowProblems(path: string, jobId: string, job: Job, violations: string[]): void {
  const runners = Array.isArray(job['runs-on']) ? job['runs-on'] : [job['runs-on']];
  if (!runners.length || runners.some((runner) => runner !== 'windows-latest'))
    violations.push(`dependency-runner-invalid ${path} ${jobId}`);
  for (const step of job.steps ?? []) {
    const uses = step.uses?.toLowerCase() ?? '';
    if (uses.startsWith('pnpm/setup')) violations.push(`dependency-pnpm-setup ${path} ${jobId}`);
    if (uses.startsWith('actions/cache')) violations.push(`dependency-cache-action ${path} ${jobId}`);
    if (
      uses.startsWith('actions/setup-node@') &&
      (step.with?.cache !== undefined || !staticallyDisabled(step.with?.['package-manager-cache']))
    )
      violations.push(`dependency-node-cache ${path} ${jobId}`);
  }
  const bootstrap = (job.steps ?? []).find((step) => step.run?.includes('node scripts/bootstrap-dependency-pnpm.ts'));
  const audit = (job.steps ?? []).find((step) => step.run?.includes('node scripts/dependency-channels.ts'));
  const run = bootstrap?.run ?? '';
  const bound =
    /\$pnpm\s*=\s*&\s*node scripts\/bootstrap-dependency-pnpm\.ts[^\r\n]*--destination/u.test(run) &&
    /if\s*\(\s*\$LASTEXITCODE\s+-ne\s+0\s*\)\s*\{\s*exit\s+\$LASTEXITCODE\s*\}/u.test(run) &&
    /"pnpm-bin=\$pnpm"\s*\|\s*Out-File\b[^\r\n]*\$env:GITHUB_OUTPUT/u.test(run);
  if (!bootstrap || !/^[A-Za-z_][\w-]*$/u.test(bootstrap.id ?? '')) violations.push(`dependency-bootstrap-missing ${path} ${jobId}`);
  if (!audit || !bound || audit.env?.PNPM_BIN !== `\${{ steps.${bootstrap?.id}.outputs.pnpm-bin }}`)
    violations.push(`dependency-pnpm-binding ${path} ${jobId}`);
}

function workflows(violations: string[]) {
  const pnpmWriters: { path: string; id: string; job: Job; jobs: Map<string, Job>; platforms: Map<string, number> }[] = [];
  const result = readdirSync(new URL('../.github/workflows/', import.meta.url))
    .filter((file) => /\.ya?ml$/u.test(file))
    .sort()
    .map((file) => {
      const path = '.github/workflows/' + file;
      const workflow: Workflow = parse(read(path));
      const events = workflow.on;
      const triggers = typeof events === 'string' ? [events] : Array.isArray(events) ? events : Object.keys(events);
      const secrets = [
        ...new Set(Array.from(JSON.stringify(workflow).matchAll(/\bsecrets\s*(?:\.\s*|\[\s*['"])([\w-]+)/giu), (m) => m[1])),
      ].sort();
      if (triggers.includes('pull_request_target') && secrets.length) violations.push('workflow-untrusted-secret ' + path);
      if (file === 'publish.yml') {
        const inputs = typeof events === 'object' && !Array.isArray(events) ? events.workflow_dispatch?.inputs : undefined;
        if (inputs?.publish?.default !== false || triggers.length !== 1) violations.push('publish-default-enabled ' + path);
      }
      const jobsById = new Map(Object.entries(workflow.jobs));
      const jobs = Object.entries(workflow.jobs).map(([id, job]) => {
        const platforms = cacheWriters(job);
        if (file === 'dependency-channels.yml') dependencyWorkflowProblems(path, id, job, violations);
        if (typeof platforms === 'string') violations.push('pnpm-cache-unknown-' + platforms + ' ' + path + ' ' + id);
        else if (platforms) {
          for (const [platform, count] of platforms) {
            if (count > 1) violations.push(`pnpm-cache-conflict ${platform}: ${path} ${id}[${count}]`);
          }
          pnpmWriters.push({ path, id, job, jobs: jobsById, platforms });
        }
        const uses = [job.uses, ...(job.steps ?? []).map((step) => step.uses)].filter((ref): ref is string => ref !== undefined);
        for (const ref of uses)
          if (!ref.startsWith('./') && !/@[\da-f]{40}$/iu.test(ref)) violations.push('workflow-unpinned-action ' + path + ' ' + id);
        return { id, needs: job.needs ?? [], runner: job['runs-on'], permissions: job.permissions ?? workflow.permissions, uses };
      });
      return { path, triggers, secrets, jobs, evidence: path };
    });
  for (const [index, writer] of pnpmWriters.entries()) {
    for (const other of pnpmWriters.slice(index + 1)) {
      if (writer.path === other.path && (dependsOn(writer.jobs, writer.job, other.id) || dependsOn(other.jobs, other.job, writer.id)))
        continue;
      for (const platform of writer.platforms.keys()) {
        const count = other.platforms.get(platform);
        if (count === undefined) continue;
        const writerCount = writer.platforms.get(platform);
        const owner = writer.path + ' ' + writer.id + (writerCount === 1 ? '' : `[${writerCount}]`);
        const candidate = other.path + ' ' + other.id + (count === 1 ? '' : `[${count}]`);
        violations.push(`pnpm-cache-conflict ${platform}: ${owner}, ${candidate}`);
      }
    }
  }
  return result;
}

function inspectRegistration(violations: string[]) {
  const factories: string[] = [];
  const tools = new Set<string>();
  const paths = new Map<string, string>();
  const routes: { path: string; method: string; evidence: string }[] = [];
  for (const file of ['src/index.ts', 'src/providers/registry.ts', 'src/routes.ts']) {
    const source = read(file);
    const parsed = parseSync(file, source);
    if (parsed.errors.length) throw new Error('Cannot parse ' + file);
    new Visitor({
      VariableDeclarator(node) {
        if (node.id.type !== 'Identifier') return;
        if (node.init?.type === 'Literal' && typeof node.init.value === 'string') paths.set(node.id.name, node.init.value);
        if (node.id.name !== 'factories' || node.init?.type !== 'ObjectExpression') return;
        for (const prop of node.init.properties) {
          if (prop.type !== 'Property' || prop.computed) throw new Error('Dynamic provider factory key');
          if (prop.key.type === 'Identifier') factories.push(prop.key.name);
          if (prop.key.type === 'Literal') factories.push(String(prop.key.value));
        }
      },
      CallExpression(node) {
        const callee = source.slice(node.callee.start, node.callee.end);
        const tool = callee.match(/^ctx\.web\.register(Search|Fetch)Provider$/u);
        if (tool) tools.add('web_' + tool[1].toLowerCase());
        if (callee !== 'webCtx.webServer.register') return;
        const body = source.slice(node.start, node.end);
        const key = body.match(/\bpath:\s*(\w+)/u)?.[1];
        const path = key && paths.get(key);
        if (!path || !/\bif\s*\(!allowPost\(req,\s*res,\s*trust\)\)\s*return;/u.test(body))
          violations.push('route-trust-guard-missing ' + (path ?? file));
        else routes.push({ path, method: 'POST', evidence: file });
      },
    }).visit(parsed.program);
  }
  if (factories.sort().join() !== [...PROVIDER_IDS].sort().join()) violations.push('catalog-factory-mismatch');
  if (tools.size !== 2 || !routes.length) violations.push('incomplete-registration');
  return { tools: [...tools].sort().map((name) => ({ name, evidence: 'src/index.ts' })), routes };
}

export function topology() {
  const violations: string[] = [];
  const manifest = JSON.parse(read('package.json'));
  const patch: { insert?: { name: string; id: string }[] }[] = parse(read(manifest.dsh.bundle.patch));
  if (!patch.some((entry) => entry.insert?.some((item) => item.name === manifest.name && item.id === name)))
    violations.push('bundle-registration-mismatch');
  const origins = new Map([
    ['keenable', KEENABLE_OFFICIAL_BASE_URL],
    ['tavily', TAVILY_OFFICIAL_BASE_URL],
    ['tinyfish', TINYFISH_OFFICIAL_SEARCH_BASE_URL],
  ]);
  const providers = PROVIDER_CATALOG.map(({ id, settingsKey, capabilities }) => {
    const config = providerSettings(DEFAULT_SETTINGS, id);
    const credential = typeof config?.apiKeyEnv === 'string';
    const baseURL = config?.baseURL;
    const fetchBaseURL = config?.fetchBaseURL;
    for (const value of [baseURL, fetchBaseURL]) {
      if (value === undefined) continue;
      if (typeof value !== 'string' || new URL(value).protocol !== 'https:' || new URL(value).origin !== value)
        violations.push('invalid-credential-origin ' + id);
    }
    if (credential && (!baseURL || (origins.has(id) && origins.get(id) !== baseURL))) violations.push('provider-endpoint-mismatch ' + id);
    if (credential && capabilities.includes('fetch') !== CLOUD_FETCH_PROVIDERS.has(id)) violations.push('cloud-fetch-guard-coverage ' + id);
    return { id, settingsKey, credential, baseURL, fetchBaseURL, evidence: 'src/settings.ts' };
  });
  if (!/!isOfficialEndpoint\(id,\s*config\)/u.test(read('src/providers/registry.ts')))
    violations.push('credential-guard-missing src/providers/registry.ts');
  if (!/config\.baseURL[^;]+===\s*TAVILY_OFFICIAL_BASE_URL/u.test(read('src/providers/tavily.ts')))
    violations.push('credential-guard-missing tavily');
  if (!/await assertPublicHttpUrl\([^;]+env:\s*\{\s*\},?\s*\}\)/u.test(read('src/cloudPolicy.ts')))
    violations.push('cloud-private-isolation');
  const fixedEndpoints = [];
  for (const file of ['src/quota.ts', 'src/providers/exa.ts', 'src/providers/x.ts']) {
    const literals = read(file).matchAll(/(?:requestJSON(?:<[^>]+>)?\(\s*|const \w+_URL\s*=\s*)['"](https?:\/\/[^'"]+)/gu);
    for (const [, url] of literals) fixedEndpoints.push({ origin: new URL(url).origin, evidence: file });
  }
  const orders = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).filter(([key]) => key.endsWith('Order')));
  return {
    schemaVersion: 1,
    host: { name, inject, evidence: 'src/index.ts' },
    ...inspectRegistration(violations),
    providers: PROVIDER_CATALOG.map((provider) => ({ ...provider, evidence: 'src/catalog.ts' })),
    routing: { orders, cloudFetchProviders: [...CLOUD_FETCH_PROVIDERS], evidence: ['src/settings.ts', 'src/cloudPolicy.ts'] },
    egress: { providers, fixedEndpoints },
    deployment: {
      package: manifest.name,
      engines: manifest.engines,
      hostBundle: manifest.dsh,
      workflows: workflows(violations),
      evidence: ['package.json', manifest.dsh.bundle.patch],
    },
    check: { ok: !violations.length, violations },
  };
}
if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) throw new Error('Usage: topology [--check]');
  const report = topology();
  if (!args.length) console.log(JSON.stringify(report, null, 2));
  if (!report.check.ok) {
    console.error(report.check.violations.join('\n'));
    process.exitCode = 1;
  }
}
