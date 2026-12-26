import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test } from 'e2e';

test.describe('增量测试隐私', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('筛选只发送匿名计数，保留直接触及和不确定的用例，模型出错时保留所有候选', () => {
    const probe = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      const {default:config}=await import('./e2e.config.ts');
      const requests=[];
      let probability=0;
      globalThis.fetch=async(url,options)=>{
        const body=JSON.parse(options.body);
        requests.push(!/sensitive|\\\\.ts|private-title|PRIVATE_CODE|secret-tag/i.test(options.body) &&
          Object.keys(body.state).length>0 && Object.values(body.state).every(Number.isSafeInteger));
        if(probability<0) return Response.json({error:'private-title'},{status:503});
        return Response.json({model:body.model,answers:Object.fromEntries(Object.keys(body.questions).map(id=>[id,{type:'noul',noul:probability}]))});
      };
      const tests=['smoke','direct','normal'].map(id=>({file:id==='direct'?'tests/wiki.e2e.ts':'tests/jev-privacy.e2e.ts',id,tags:[id,'secret-tag'],titlePath:['private-title']}));
      const context={changes:{base:'HEAD',root:process.cwd(),files:['sensitive.ts','tests/wiki.e2e.ts']},projectRoot:process.cwd(),signal:AbortSignal.timeout(15000),log:()=>{},redact:x=>x};
      const results=[];
      for (probability of [0,0.5,-1]) {
        const result=await config.filters[0].filter(tests,context);
        results.push(Object.keys(result.exclude));
      }
      console.log(JSON.stringify({requests,results}));
    `,
      ],
      {
        cwd: resolve(import.meta.dirname, '..'),
        encoding: 'utf8',
        timeout: 20000,
        env: { ...process.env, TYPESAFE_AI_API_KEY: 'offline' },
      },
    );
    expect(JSON.parse(probe)).toEqual({ requests: [true, true, true], results: [['normal'], [], []] });
  });
});
