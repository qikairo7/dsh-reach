import { execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const scripts = resolve(import.meta.dirname, '../scripts');
const repo = 'owner/repository';
const fixture = String.raw`import cp from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const exec = cp.execFileSync;
const { BASE, HEAD_SHA, GITHUB_REPOSITORY, MISSING } = process.env;
const jobs = new Map([['check.yml','check'],['e2e-agent.yml','agent-e2e'],['green-zone.yml','green-zone'],['compatibility.yml','host-compatibility'],['qa-security.yml','qa-security']]);
const names = [...jobs.keys(), 'wiki.yml'];
function evidence(file, main) {
  return { id: names.indexOf(file) + 1, path: '.github/workflows/' + file, head_branch: 'main',
    head_repository: { full_name: GITHUB_REPOSITORY }, head_sha: main ? BASE : HEAD_SHA,
    event: main ? 'push' : 'pull_request', run_attempt: 1, status: 'completed',
    conclusion: main && MISSING === 'main' ? 'failure' : 'success' };
}
cp.execFileSync = (command, args, options) => {
  if (command === 'git') return exec(command, args, options);
  if (command !== 'gh' || args[0] !== 'api' || args.some(arg => ['--method','-X','--input'].includes(arg))) {
    writeFileSync('unexpected-write','blocked');
    throw new Error('Unexpected command or write');
  }
  const endpoint = args.find(arg => arg.startsWith('repos/')).slice(('repos/' + GITHUB_REPOSITORY + '/').length);
  const json = value => options.encoding ? JSON.stringify(value) : Buffer.from(JSON.stringify(value));
  if (endpoint === 'pulls/42') return json({state:'open', draft:false, base:{ref:'main',sha:BASE},
    head:{sha: MISSING === 'head' ? BASE : HEAD_SHA,repo:{full_name:GITHUB_REPOSITORY}},mergeable:true,mergeable_state:'clean'});
  const parts = endpoint.split('/');
  if (parts[1] === 'workflows') return json({workflow_runs:[evidence(parts[2],endpoint.includes('branch=main'))]});
  if (parts[1] !== 'runs') throw new Error('Unexpected read: '+endpoint);
  const file = names[Number(parts[2])-1];
  const run = evidence(file,false);
  if (parts.length === 3) return json(run);
  return json({jobs:[{...run,run_id:run.id,name:jobs.get(file),conclusion:MISSING === 'job' ? 'failure':'success',
    steps:[{name:'Full E2E verified',conclusion:'success'}]}]});
};
syncBuiltinESMExports();`;

test(
  '主线交付命令仅接受当前绿区签名和一致计划，安全审查与完整验收不能代替授权',
  { platforms: ['node'], tags: ['green-zone', 'smoke'] },
  () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-delivery-guard-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15_000,
        }).trim();
      git('init', '--quiet', '--template=');
      git('commit', '--allow-empty', '-qm', 'base');
      const base = git('rev-parse', 'HEAD');
      const service = join(cwd, 'service.mjs');
      writeFileSync(service, fixture);
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const env = {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        REVIEW_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      };
      const options = { cwd, env, timeout: 15_000, encoding: 'utf8', windowsHide: true } as const;
      const plan = join(cwd, 'plan.json');
      mkdirSync(join(cwd, 'src'));
      const snapshot = (path: string) => {
        const target = join(cwd, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, 'export const value = 1;\n');
        git('add', '--', path);
        git('commit', '-qm', 'change');
        const head = git('rev-parse', 'HEAD');
        const identity = [repo, '42', base, head];
        const cli = join(scripts, 'pr-review/independent.ts');
        const revision = JSON.parse(execFileSync(process.execPath, [cli, 'request', ...identity], options));
        const reports = revision.roles.map((role: string) => ({
          role,
          status: 'PASS',
          findings: [],
          missing: [],
          unread: [],
          evidence: revision.paths.map((file: string) => file + ':1 confirmed change'),
        }));
        const body = Buffer.from(JSON.stringify({ revision, reports, prior: null, timestamp: Date.now() })).toString('base64url');
        const receipt = body + '.' + sign(null, Buffer.from(body), privateKey).toString('base64url');
        execFileSync(process.execPath, [cli, 'verify', ...identity], { ...options, input: receipt });
        writeFileSync(join(cwd, 'paths.json'), JSON.stringify(revision.paths));
        const decision = JSON.parse(
          execFileSync(process.execPath, [join(scripts, 'green-zone.ts'), 'paths.json', base, head], { ...options }),
        );
        function guard(override: object = {}, missing = '') {
          writeFileSync(plan, JSON.stringify({ ...decision, ...override }));
          const result = spawnSync(
            process.execPath,
            ['--import', pathToFileURL(service).href, join(scripts, 'main-gate.ts'), 'guard', base, plan, 'partial'],
            {
              ...options,
              input: receipt,
              env: { ...env, BASE: base, HEAD_SHA: head, GITHUB_REPOSITORY: repo, GH_TOKEN: 'offline', PR_NUMBER: '42', MISSING: missing },
            },
          );
          expect(existsSync(join(cwd, 'unexpected-write'))).toBe(false);
          return result;
        }
        return guard;
      };
      const green = snapshot('src/results.ts');
      const accepted = green();
      expect(accepted.status, accepted.stderr).toBe(0);
      for (const reason of ['head', 'job', 'main']) expect(green({}, reason).status, reason).toBe(1);
      const mixed = snapshot('src/quota.ts');
      for (const change of [{}, { eligible: true, redLinePaths: [] }]) {
        const blocked = mixed(change);
        expect(blocked.status).toBe(1);
        expect(blocked.stderr).toContain('Automatic merge not authorized');
      }
      const workflow = snapshot('.github/workflows/delivery-extra.yml');
      const blockedWorkflow = workflow();
      expect(blockedWorkflow.status).toBe(1);
      expect(blockedWorkflow.stderr).toContain('explicit verification against the trusted');
      for (const change of [{ eligible: false }, { e2e: 'logic' }, { redLinePaths: ['src/quota.ts'] }])
        expect(green(change).status).toBe(1);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
