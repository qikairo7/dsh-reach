import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'e2e';

test.describe('合并后补偿', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('只调度缺失的 Wiki，失败时保留可验证的补丁，敏感变更仅产出复核提案', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'delivery-recovery-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    function commit(file: string, content: string) {
      writeFileSync(join(cwd, file), content);
      git('add', file);
      git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'snapshot');
      return git('rev-parse', 'HEAD');
    }
    try {
      git('init', '-q');
      git('config', 'core.autocrlf', 'false');
      commit('README.md', 'original');
      const head = commit('README.md', 'change');
      const preload = join(cwd, 'service.mjs');
      writeFileSync(
        preload,
        `
        import cp from 'node:child_process';
        import {syncBuiltinESMExports} from 'node:module';
        const actual=cp.execFileSync;
        cp.execFileSync=(command,args,options)=>{
          if(command!=='gh') return actual(command,args,options);
          const {REVISION,FAILURE}=process.env;
          if(args[0]==='workflow'){
            process.stdout.write(JSON.stringify(args));
            return '';
          }
          if(args[1].endsWith('commits/main')) return REVISION;
          const url=new URL(args[1],'https://example.invalid/');
          const name=url.pathname.split('/').at(-2);
          const head_sha=url.searchParams.get('head_sha');
          const run={path:'.github/workflows/'+name,id:80,head_branch:'main',event:'push',head_sha,status:'completed',run_attempt:2,
            conclusion:FAILURE===name && head_sha===REVISION?'failure':'success'};
          return JSON.stringify({workflow_runs:!FAILURE&&name==='wiki.yml'?[]:[run]});
        };
        syncBuiltinESMExports();
      `,
      );
      function invoke(mode: string, sha: string, failure: string, dir: string) {
        return execFileSync(
          process.execPath,
          ['--import', './service.mjs', resolve(import.meta.dirname, '../scripts/main-gate.ts'), mode, sha, dir],
          {
            cwd,
            encoding: 'utf8',
            timeout: 15000,
            env: { ...process.env, GITHUB_REPOSITORY: 'owner/project', REVISION: sha, FAILURE: failure },
          },
        );
      }

      const dispatched = invoke('dispatch', head, '', 'unused').trim().split('\n');
      invoke('sweep', head, 'e2e-agent.yml', 'proposal');
      git('apply', '--check', 'proposal/revert.patch');
      git('apply', 'proposal/revert.patch');
      const restored = readFileSync(join(cwd, 'README.md'), 'utf8');
      const sensitive = commit('package.json', '{}');
      invoke('sweep', sensitive, 'check.yml', 'manual');

      expect(dispatched.length).toBe(2);
      expect(JSON.parse(dispatched[1])).toEqual([
        'workflow',
        'run',
        'wiki.yml',
        '--repo',
        'owner/project',
        '--ref',
        'main',
        '-f',
        'target_sha=' + head,
      ]);
      expect(restored).toBe('original');
      expect(readFileSync(join(cwd, 'proposal/PR.md'), 'utf8')).toContain('/runs/80/attempts/2');
      expect(readdirSync(join(cwd, 'manual')).sort()).toEqual(['PR.md', 'evidence.json']);
      expect(git('rev-parse', 'HEAD')).toBe(sensitive);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
