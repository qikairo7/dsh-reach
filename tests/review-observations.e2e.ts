import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test } from 'e2e';

test.describe('独立回归反馈', { platforms: ['node'], tags: ['smoke', 'green-zone'] }, () => {
  test('只接纳同一次审查、同一提交上独立维护者的明确结论，冲突与缺证保留未知', () => {
    function observe(scenario: string) {
      const source = `
        import cp from 'node:child_process';
        import {syncBuiltinESMExports} from 'node:module';
        import {writeFileSync} from 'node:fs';
        import {join} from 'node:path';
        const mode=process.env.SCENARIO;
        const head='a'.repeat(40),base='b'.repeat(40);
        const repo={full_name:'owner/repo'};
        const label={id:2,user:{id:3,type:'User'},author_association:'MEMBER',state:'COMMENTED',commit_id:head,body:'DSH-Reach: regression'+String.fromCharCode(10)+'Reproduced with the original input.'};
        let count=0;
        cp.execFileSync=(cmd,args)=>{
          if(cmd!=='gh')throw Error('unexpected command');
          const endpoint=args.at(-1);
          if(args[0]==='run'){
            writeFileSync(join(endpoint,'decision.json'),JSON.stringify({pr:42,run:9,attempt:1,base,head,model:'jev-1.16.0',score:1,confidence:0.9,threshold:75,patch:null}));
            return '';
          }
          if(endpoint.endsWith('/runs/9'))return JSON.stringify({id:9,head_sha:head,event:'pull_request',path:'.github/workflows/green-zone.yml',status:'completed',head_repository:repo,run_attempt:mode==='rerun'?++count:1});
          if(endpoint.endsWith('/pulls/42'))return JSON.stringify({user:{id:1},base:{ref:'main'},head:{repo}});
          if(endpoint.includes('/commits?'))return JSON.stringify([{sha:head}]);
          if(endpoint.includes('/compare/'))return JSON.stringify({merge_base_commit:{sha:base}});
          if(!endpoint.includes('/reviews?'))throw Error('unexpected path');
          const negative={...label,id:5,body:label.body.replace('regression','no-regression')};
          return JSON.stringify(mode==='conflict'?[label,negative]:mode==='verified'?[negative]:mode==='positive'?[label]:
            [{...label,commit_id:base},{...label,user:{id:1,type:'User'}},{...label,state:'APPROVED',body:'LGTM'},{...label,author_association:'NONE'}]);
        };
        syncBuiltinESMExports();
        process.argv=['node','observe','owner/repo','9'];
        await import('./scripts/pr-review/observations.ts');
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
        cwd: resolve(import.meta.dirname, '..'),
        encoding: 'utf8',
        timeout: 12000,
        env: { ...process.env, GH_TOKEN: 'offline', SCENARIO: scenario },
      });
      if (scenario === 'rerun') {
        expect(result.status).toBe(1);
        return result.stderr;
      }
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout);
    }
    expect(observe('unknown').outcome).toBe(null);
    expect(observe('conflict')).toMatchObject({ outcome: null, ambiguous: true });
    expect(observe('positive').outcome).toMatchObject({ regression: true, evidence: 'review:2' });
    expect(observe('verified').outcome).toMatchObject({ regression: false, evidence: 'review:5' });
    expect(observe('rerun')).toContain('Stale review evidence');
  });
});
