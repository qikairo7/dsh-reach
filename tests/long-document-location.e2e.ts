import assert from 'node:assert/strict';
import { test } from 'e2e';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

const url = 'https://example.org/api/fs.html';
const chapter =
  '<h3 id="promises">Promises</h3><p>Concurrent writes require caution.</p>' +
  '<h4 id="open">Open</h4><p>' +
  'Details. '.repeat(7000) +
  '</p>' +
  '<h4>Read<span><a class=mark id=readfile href=#readfile>#</a></span></h4><p>Abort a read.</p>' +
  '<h4 id="writefile">Write</h4><p>Abort a write.</p><h3 id="other">Other API</h3>';

test.describe('长手册的定位与续读', { platforms: ['node'], tags: ['smoke', 'fetch'] }, () => {
  test('无法留存原文时，过长章节仍给出可验证的子节入口', async () => {
    for (const fetchViaHostProxy of [false, true]) {
      let requests = 0;
      const provider = new HttpFetchProvider({
        settings: () => ({ ...DEFAULT_SETTINGS, fetchViaHostProxy, maxFetchChars: 50_000 }),
        lookup: async () => ['203.0.113.42'],
        fetch: async () => {
          requests++;
          return new Response(chapter, { headers: { 'content-type': 'text/html', 'cache-control': 'no-store' } });
        },
      });
      const result = await provider.fetch({ url: url + '#promises' });
      assert.equal(result.truncated, true);
      assert.ok(result.body.content.includes('Concurrent writes require caution.'));
      assert.ok(result.body.content.includes(url + '#readfile'));
      assert.ok(result.body.content.includes(url + '#writefile'));
      assert.ok(!result.body.content.includes(url + '#other'));
      const read = await provider.fetch({ url: url + '#readfile' });
      assert.match(read.body.content, /Abort a read/u);
      assert.doesNotMatch(read.body.content, /Abort a write/u);
      assert.equal(requests, 2);
    }
  });
});
