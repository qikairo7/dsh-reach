import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

test('GitHub 源码忽略无关脚本与注释中的伪造行，保留代码字面量', { platforms: ['node'], tags: ['smoke'] }, async () => {
  const url = 'https://github.com/example/project/blob/main/src/index.ts';
  const body =
    '<html><body><main><p>File source</p></main><script>{"rawLines":["unrelated"]}</script>' +
    '<!-- <script type="application/json" data-target="react-app.embeddedData">{"rawLines":["decoy"]}</script> -->' +
    '<table><tr><td id="L1" data-line-number="1"></td><td id="LC1"><code><span>const</span> name = &quot;&lt;tag&gt;&quot;;<script>sideEffect()</script\t x><br>return name;</code></td></tr></table></body></html>';
  await withPublicToolRuntime(
    {
      pluginConfig: { httpEnabled: true, fetchMode: 'fast', fetchOrder: 'http', fetchViaHostProxy: true },
      fixtures: [{ url, method: 'GET', headers: { 'content-type': 'text/html; charset=utf-8' }, body }],
    },
    async ({ execute, runtime }) => {
      const result = await execute('web_fetch', { url: url + '#L1' });
      expect(result).toContain('const name = "<tag>";\nreturn name;');
      expect(result).not.toMatch(/unrelated|decoy|sideEffect/u);
      expect(runtime.outbound.map((request) => request.target)).toEqual([url]);
    },
  );
});
