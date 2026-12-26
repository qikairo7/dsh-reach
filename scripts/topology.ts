import { readFileSync, readdirSync } from 'node:fs';
import { parseSync, Visitor } from 'rolldown/utils';
import { parse } from 'yaml';
import { PROVIDER_CATALOG, PROVIDER_IDS } from '../src/catalog.ts';
import { DEFAULT_SETTINGS, providerSettings } from '../src/settings.ts';
import { CLOUD_FETCH_PROVIDERS } from '../src/cloudPolicy.ts';
import { name, inject } from '../src/index.ts';
import { KEENABLE_OFFICIAL_BASE_URL, TAVILY_OFFICIAL_BASE_URL, TINYFISH_OFFICIAL_SEARCH_BASE_URL } from '../src/quotaIdentity.ts';

type Step = { uses?: string; with?: { cache?: boolean | string } };
type Job = { uses?: string; needs?: string | string[]; permissions?: unknown; steps?: Step[]; 'runs-on'?: string };
type Workflow = {
  on: string | string[] | Record<string, { inputs?: Record<string, { default?: unknown }> } | null>;
  permissions?: unknown;
  jobs: Record<string, Job>;
};
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

function workflows(violations: string[]) {
  const pnpmWriters = new Map<string, string>();
  return readdirSync(new URL('../.github/workflows/', import.meta.url))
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
      const jobs = Object.entries(workflow.jobs).map(([id, job]) => {
        for (const step of job.steps ?? []) {
          if (!step.uses?.toLowerCase().startsWith('pnpm/setup@') || String(step.with?.cache ?? false).toLowerCase() === 'false') continue;
          const platform = /^(ubuntu|windows|macos)-/u.exec(job['runs-on'] ?? '')?.[1];
          const writer = path + ' ' + id;
          if (!platform) {
            violations.push('pnpm-cache-unknown-platform ' + writer);
            continue;
          }
          const owner = pnpmWriters.get(platform);
          if (owner) violations.push(`pnpm-cache-conflict ${platform}: ${owner}, ${writer}`);
          else pnpmWriters.set(platform, writer);
        }
        const uses = [job.uses, ...(job.steps ?? []).map((step) => step.uses)].filter((ref): ref is string => ref !== undefined);
        for (const ref of uses)
          if (!ref.startsWith('./') && !/@[\da-f]{40}$/iu.test(ref)) violations.push('workflow-unpinned-action ' + path + ' ' + id);
        return { id, needs: job.needs ?? [], runner: job['runs-on'], permissions: job.permissions ?? workflow.permissions, uses };
      });
      return { path, triggers, secrets, jobs, evidence: path };
    });
}

function inspectRegistration(violations: string[]) {
  const factories: string[] = [];
  const tools = new Set<string>();
  const paths = new Map<string, string>();
  const routes: { path: string; method: string; evidence: string }[] = [];
  for (const file of ['src/index.ts', 'src/routes.ts']) {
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
  if (!/!isOfficialEndpoint\(id,\s*config\)/u.test(read('src/index.ts'))) violations.push('credential-guard-missing src/index.ts');
  if (!/config\.baseURL[^;]+===\s*TAVILY_OFFICIAL_BASE_URL/u.test(read('src/providers/tavily.ts')))
    violations.push('credential-guard-missing tavily');
  if (!/await assertPublicHttpUrl\([^;]+env:\s*\{\s*\},?\s*\}\)/u.test(read('src/cloudPolicy.ts')))
    violations.push('cloud-private-isolation');
  const fixedEndpoints = [];
  for (const file of ['src/realtime.ts', 'src/quota.ts', 'src/providers/exa.ts']) {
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
