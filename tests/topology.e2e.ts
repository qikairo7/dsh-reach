import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'e2e';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

function makeRepoCopy(): string {
  mkdirSync(join(REPO, 'tmp'), { recursive: true });
  const root = mkdtempSync(join(REPO, 'tmp', 'topology-e2e-'));
  for (const entry of ['src', 'config', '.github/workflows', '.ael', 'package.json']) {
    cpSync(join(REPO, entry), join(root, entry), { recursive: true });
  }
  mkdirSync(join(root, 'scripts'), { recursive: true });
  const script = join(REPO, 'scripts/topology.ts');
  cpSync(script, join(root, 'scripts/topology.ts'));
  return root;
}

function runCli(root: string, ...args: string[]) {
  return spawnSync(process.execPath, ['scripts/topology.ts', ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
}

function edit(root: string, rel: string, from: string | RegExp, to: string): void {
  const full = join(root, rel);
  const text = readFileSync(full, 'utf8').replaceAll('\r\n', '\n');
  const changed = text.replace(from, to);
  if (changed === text) throw new Error(`fixture anchor missing in ${rel}: ${from}`);
  writeFileSync(full, changed, 'utf8');
}

function evidencePaths(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) evidencePaths(item, out);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'evidence' && typeof item === 'string') out.push(item);
      else if (key === 'evidence' && Array.isArray(item)) out.push(...item.filter((x): x is string => typeof x === 'string'));
      else evidencePaths(item, out);
    }
  }
  return out;
}

test.describe('网络和部署拓扑', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('topology CLI exports real repository topology deterministically with source evidence', () => {
    const root = makeRepoCopy();
    try {
      const first = runCli(root);
      expect(first.status, first.stderr).toBe(0);
      const second = runCli(root);
      expect(second.status, second.stderr).toBe(0);
      expect(second.stdout).toBe(first.stdout);

      const topology = JSON.parse(first.stdout);
      expect(topology.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(['web_fetch', 'web_search']);
      expect(topology.host.name).toBe('web-search-router');
      expect(topology.host.inject).toContain('credentials');

      const providers = Object.fromEntries(topology.providers.map((p: { id: string }) => [p.id, p]));
      expect(providers.http.capabilities).toContain('fetch');
      expect(providers.http.capabilities).not.toContain('search');
      expect(providers.zhihu.capabilities).toContain('search');
      expect(providers.zhihu.capabilities).not.toContain('fetch');

      const endpoints = Object.fromEntries(topology.egress.providers.map((p: { id: string }) => [p.id, p]));
      expect(endpoints.keenable.baseURL).toBe('https://api.keenable.ai');
      expect(endpoints.tinyfish.fetchBaseURL).toBe('https://api.fetch.tinyfish.ai');
      const fixedHosts = topology.egress.fixedEndpoints.map((e: { origin: string }) => new URL(e.origin).host);
      expect(fixedHosts).toContain('api.exa.ai');
      for (const host of [
        'geocoding-api.open-meteo.com',
        'api.open-meteo.com',
        'open.er-api.com',
        'api.frankfurter.app',
        'www.frankfurter.app',
        'mcp.exa.ai',
      ]) {
        expect(fixedHosts).not.toContain(host);
      }

      expect(topology.routes.map((r: { path: string }) => r.path).sort()).toEqual(['/dsh-reach/health', '/dsh-reach/quotas']);
      const workflows = Object.fromEntries(topology.deployment.workflows.map((w: { path: string }) => [w.path, w]));
      expect(Object.keys(workflows).length).toBeGreaterThanOrEqual(6);
      expect(workflows['.github/workflows/publish.yml'].secrets).toContain('NPM_TOKEN');
      expect(first.stdout).not.toContain(process.env.PATH ?? '__never__');

      const paths = evidencePaths(topology);
      expect(paths.length).toBeGreaterThan(20);
      for (const p of paths) {
        expect(p.startsWith('/') || p.includes('..'), p).toBe(false);
        expect(existsSync(join(root, p)), p).toBe(true);
      }

      const checked = runCli(root, '--check');
      expect(checked.status, checked.stderr).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('topology --check rejects credential egress and cloud isolation violations', () => {
    const root = makeRepoCopy();
    try {
      edit(root, 'src/settings.ts', "baseURL: 'https://api.keenable.ai'", "baseURL: 'https://attacker.invalid'");
      const drifted = runCli(root, '--check');
      expect(drifted.status).not.toBe(0);
      expect(drifted.stderr).toContain('keenable');
      const observed = runCli(root);
      expect(observed.status, observed.stderr).toBe(1);
      expect(JSON.parse(observed.stdout).check.ok).toBe(false);

      const cleanRoot = makeRepoCopy();
      try {
        edit(
          cleanRoot,
          'src/providers/tavily.ts',
          /return this\.apiKey !== undefined && config\.baseURL.*TAVILY_OFFICIAL_BASE_URL;/u,
          'return this.apiKey !== undefined;',
        );
        const noGuard = runCli(cleanRoot, '--check');
        expect(noGuard.status).not.toBe(0);
        expect(noGuard.stderr).toContain('credential-guard-missing');
        expect(noGuard.stderr).toContain('tavily');
      } finally {
        rmSync(cleanRoot, { recursive: true, force: true });
      }

      const cloudRoot = makeRepoCopy();
      try {
        edit(cloudRoot, 'src/cloudPolicy.ts', '    env: {},\n', '');
        const privateCloud = runCli(cloudRoot, '--check');
        expect(privateCloud.status).not.toBe(0);
        expect(privateCloud.stderr).toContain('cloud-private-isolation');
      } finally {
        rmSync(cloudRoot, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('topology --check rejects catalog drift and unsafe workflow mutations', () => {
    const root = makeRepoCopy();
    try {
      edit(root, 'src/catalog.ts', "id: 'tavily'", "id: 'tavily-renamed'");
      const catalogDrift = runCli(root, '--check');
      expect(catalogDrift.status).not.toBe(0);
      expect(catalogDrift.stderr).toContain('catalog-factory-mismatch');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    const actionRoot = makeRepoCopy();
    try {
      edit(actionRoot, '.github/workflows/check.yml', /actions\/checkout@[a-f0-9]{40}/u, 'actions/checkout@main');
      const unpinned = runCli(actionRoot, '--check');
      expect(unpinned.status).not.toBe(0);
      expect(unpinned.stderr).toContain('workflow-unpinned-action');
    } finally {
      rmSync(actionRoot, { recursive: true, force: true });
    }

    const publishRoot = makeRepoCopy();
    try {
      edit(publishRoot, '.github/workflows/publish.yml', '        default: false', '        default: true');
      const publishDefault = runCli(publishRoot, '--check');
      expect(publishDefault.status).not.toBe(0);
      expect(publishDefault.stderr).toContain('publish-default-enabled');
    } finally {
      rmSync(publishRoot, { recursive: true, force: true });
    }

    const triggerRoot = makeRepoCopy();
    try {
      edit(triggerRoot, '.github/workflows/check.yml', 'on:\n', 'on:\n  pull_request_target:\n');
      edit(
        triggerRoot,
        '.github/workflows/check.yml',
        '      - uses: actions/checkout@',
        '      - env:\n          LEAK: ${{ secrets.NPM_TOKEN }}\n        run: echo test\n      - uses: actions/checkout@',
      );
      const target = runCli(triggerRoot, '--check');
      expect(target.status).not.toBe(0);
      expect(target.stderr).toContain('workflow-untrusted-secret');
    } finally {
      rmSync(triggerRoot, { recursive: true, force: true });
    }
  });
});
