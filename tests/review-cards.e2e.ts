import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

test.describe('PR 审查摘要', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('只使用指定版本的证据，基线、文件总数或运行尝试变化时停止发布', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'pr-cards-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
      git('init', '-q');
      git('config', 'core.autocrlf', 'false');
      const commit = () => {
        git('add', 'README.md');
        git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'snapshot');
        return git('rev-parse', 'HEAD');
      };
      writeFileSync(join(cwd, 'README.md'), 'base\n');
      const base = commit();
      writeFileSync(join(cwd, 'README.md'), 'updated\n');
      const head = commit();
      writeFileSync(
        join(cwd, 'github.mjs'),
        `
        import cp from 'node:child_process';
        import {syncBuiltinESMExports} from 'node:module';
        const exec=cp.execFileSync;
        const {HEAD_SHA,BASE,SCENARIO}=process.env;
        let reads=0;
        function data(path){
          if(path.endsWith('/pulls/1')){
            reads++;
            return {number:1,base:{sha:reads>1&&SCENARIO==='base'?HEAD_SHA:BASE,ref:'main'},head:{sha:HEAD_SHA,ref:'topic',repo:{full_name:'owner/project'}},changed_files:reads>1&&SCENARIO==='files'?2:1,state:reads>1&&SCENARIO==='closed'?'closed':'open'};
          }
          if(path.includes('/files?'))return [{filename:'README.md',additions:1,deletions:1,status:'modified'}];
          if(path.includes('/workflows/e2e-agent.yml/runs?'))return {workflow_runs:path.includes(HEAD_SHA)?[{id:54,run_attempt:2,status:'completed',head_sha:HEAD_SHA}]:[]};
          if(path.includes('/runs/54/artifacts?'))return {artifacts:[{name:'agent-e2e-54-1',id:24}]};
          if(path.endsWith('/actions/runs/54'))return {id:54,head_sha:HEAD_SHA,status:'completed',conclusion:'success',run_attempt:SCENARIO==='attempt'?3:2};
          if(path.includes('/check-runs?'))return {check_runs:SCENARIO==='unavailable'?[{name:'check',status:'completed',conclusion:'failure',html_url:'https://github.com/owner/project/actions/runs/57/job/808'}]:[]};
          if(path.endsWith('/actions/runs/57'))throw new Error('private-error-message');
          if(path.includes('/pulls?'))return [];
          throw new Error('unexpected endpoint');
        }
        cp.execFileSync=(cmd,args,opts)=>{
          if(cmd==='git' && !args.includes('fetch'))return exec(cmd,args,opts);
          if(cmd!=='gh'||args[0]!=='api'||args.includes('--method')||args.some(a=>a.endsWith('/zip')))process.exit(77);
          return Buffer.from(JSON.stringify(data(args.at(-1))));
        };
        syncBuiltinESMExports();
      `,
      );
      for (const scenario of ['valid', 'base', 'files', 'attempt', 'unavailable', 'closed']) {
        const dir = join(cwd, scenario);
        const run = spawnSync(process.execPath, ['--import', './github.mjs', resolve(import.meta.dirname, '../scripts/pr-review/run.ts')], {
          cwd,
          encoding: 'utf8',
          timeout: 15000,
          env: {
            ...process.env,
            REPO: 'owner/project',
            PR_NUMBER: '1',
            BASE: base,
            HEAD_SHA: head,
            SCENARIO: scenario,
            GH_TOKEN: 'fake',
            GITHUB_TOKEN: '',
            DRY_RUN: '1',
            RUNNER_TEMP: cwd,
            OUT_DIR: dir,
          },
        });
        const summary = join(dir, 'review-summary.md');
        const evidence = join(dir, 'review-evidence.json');
        if (scenario !== 'valid' && scenario !== 'unavailable') {
          expect(run.status, scenario).toBe(1);
          expect(existsSync(summary)).toBe(false);
          expect(existsSync(evidence)).toBe(false);
          continue;
        }
        expect(run.status, run.stderr).toBe(0);
        expect(JSON.parse(readFileSync(evidence, 'utf8'))).toMatchObject({
          schemaVersion: 1,
          scope: { baseTip: base, mergeBase: base, head, files: [{ path: 'README.md', state: 'skipped' }] },
        });
        const body = readFileSync(summary, 'utf8');
        expect(body).toContain('审查证据');
        expect(body).toContain('merge-base');
        expect(body).toContain(base);
        expect(body).toContain(head);
        expect(body).toContain('缺少');
        if (scenario === 'unavailable') {
          expect(body).toContain('运行 #57 的诊断证据不可用');
          expect(body + run.stderr).not.toContain('private-error-message');
        }
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
