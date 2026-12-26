import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, test } from 'e2e';

test.describe('Jev 增量筛选', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('本地与 Actions 的增量筛选请求固定模型，冒烟用例永远保留', () => {
    for (const CI of ['true', 'false']) {
      const response = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          [
            "const {default:config}=await import('./e2e.config.ts');",
            'const requests=[];',
            "globalThis.fetch=async(url,opts)=>{const {model,questions}=JSON.parse(opts.body); requests.push([new URL(url).origin,model,Object.keys(questions).length]); return Response.json({model,answers:Object.fromEntries(Object.keys(questions).map(key=>[key,{type:'noul',noul:0}]))});};",
            "const tests=['smoke','normal'].map(id=>({file:'tests/jev-selection.e2e.ts',id,tags:[id],titlePath:[id]}));",
            "const result=await config.filters[0].filter(tests,{changes:{base:'HEAD',root:process.cwd(),files:['example.ts']},projectRoot:process.cwd(),signal:AbortSignal.timeout(8000),log:()=>{},redact:x=>x});",
            'console.log(JSON.stringify({requests,excluded:Object.keys(result.exclude)}));',
          ].join('\n'),
        ],
        {
          encoding: 'utf8',
          cwd: resolve(import.meta.dirname, '..'),
          timeout: 16000,
          env: { ...process.env, CI, TYPESAFE_AI_API_KEY: 'offline', TYPESAFE_AI_BASE_URL: 'https://unexpected.invalid' },
        },
      );
      expect(JSON.parse(response)).toEqual({ requests: [['https://api.typesafe.ai', 'jev-1.16.0', 1]], excluded: ['normal'] });
    }
  });
});
