import { spawnSync } from 'node:child_process';
import { copyFileSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, test } from 'e2e';
import { satisfies } from 'semver';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..');

test.describe('依赖文档', { platforms: ['node'], tags: ['docs'] }, () => {
  test('双语安装说明引用同一版隔离验证宿主', { tags: ['smoke'] }, () => {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const host = manifest.devDependencies['@deepseek-ai/dsh-web'];
    expect(satisfies(host, manifest.engines.dsh)).toBe(true);
    for (const file of ['README.md', 'README.en.md']) {
      expect(readFileSync(join(root, file), 'utf8')).toContain(
        '[DSH `' + host + '`](https://www.npmjs.com/package/@deepseek-ai/dsh/v/' + host + ')',
      );
    }
  });

  test('开发用 Node.js 满足工具的安装要求，并与 CI 及发布环境一致', { tags: ['smoke'] }, () => {
    const version = readFileSync(join(root, '.node-version'), 'utf8').trim();
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(satisfies(version, manifest.engines.node)).toBe(true);
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const pkg = JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8'));
      const range = pkg.engines?.node;
      if (range) expect(satisfies(version, range), name + ' requires Node.js ' + range).toBe(true);
    }
    const checked = new Set<string>();
    for (const workflow of globSync('.github/workflows/*.yml', { cwd: root })) {
      const { jobs } = parse(readFileSync(join(root, workflow), 'utf8'));
      for (const job of Object.values<{ steps?: { with?: { runtime?: string; 'node-version'?: string } }[] }>(jobs)) {
        for (const step of job.steps ?? []) {
          const runtime = step.with?.runtime;
          const pin = runtime?.startsWith('node@') ? runtime.slice(5) : step.with?.['node-version'];
          if (!pin) continue;
          expect(pin, workflow).toBe(version);
          checked.add(basename(workflow));
        }
      }
    }
    expect(checked.has('check.yml')).toBe(true);
    expect(checked.has('publish.yml')).toBe(true);
  });

  test('修复清单漂移，拒绝错误归属且不重写许可原文', { tags: ['smoke'] }, () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-dependencies-'));
    const reference = join(cwd, 'docs/dependencies.md');
    const notices = join(cwd, '.github/THIRD_PARTY_NOTICES.md');
    const run = (mode: '--check' | '--write') =>
      spawnSync(process.execPath, [join(root, 'scripts/dependency-reference.ts'), mode], {
        cwd,
        encoding: 'utf8',
        timeout: 15000,
        windowsHide: true,
      });
    try {
      mkdirSync(join(cwd, 'docs'));
      mkdirSync(join(cwd, '.github'));
      for (const file of ['package.json', 'pnpm-lock.yaml', '.github/THIRD_PARTY_NOTICES.md'])
        copyFileSync(join(root, file), join(cwd, file));
      const original = readFileSync(notices, 'utf8');
      writeFileSync(reference, 'out of date');
      const stale = run('--check');
      expect(stale.status).toBe(1);
      expect(stale.stderr).toContain('docs/dependencies.md');
      expect(readFileSync(reference, 'utf8')).toBe('out of date');
      const written = run('--write');
      expect(written.status, written.stderr).toBe(0);
      const generated = readFileSync(reference, 'utf8');
      const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
      const names = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.devDependencies });
      expect(Array.from(generated.matchAll(/^- \[`([^`]+)`\]/gmu), (match) => match[1]).sort()).toEqual(names.sort());
      const checked = run('--check');
      expect(checked.status, checked.stderr).toBe(0);
      expect(readFileSync(notices, 'utf8')).toBe(original);
      const wrong = original.replace('https://www.npmjs.com/package/@deepseek-ai/cordis', 'https://github.com/cordiverse/cordis');
      expect(wrong).not.toBe(original);
      writeFileSync(notices, wrong);
      const rejected = run('--write');
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain('@deepseek-ai/cordis');
      expect(readFileSync(notices, 'utf8')).toBe(wrong);
      expect(readFileSync(reference, 'utf8')).toBe(generated);
      writeFileSync(notices, original.replace('(BSD-2-Clause)', '(MIT)'));
      const license = run('--check');
      expect(license.status).toBe(1);
      expect(license.stderr).toContain('entities');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
