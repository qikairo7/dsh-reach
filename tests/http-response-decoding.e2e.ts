import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { test } from 'e2e';
import { CloudFetchGuard } from '../src/cloudPolicy.ts';
import { requestJSON } from '../src/http.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

function read(
  body: string | Uint8Array<ArrayBufferLike>,
  contentType = 'text/html',
  encoding = 'identity',
  url = 'https://example.org/article',
) {
  const provider = new HttpFetchProvider({
    settings: () => DEFAULT_SETTINGS,
    lookup: async () => ['203.0.113.42'],
    fetch: async () =>
      new Response(typeof body === 'string' ? body : Uint8Array.from(body), {
        headers: { 'content-type': contentType, 'content-encoding': encoding },
      }),
  });
  return provider.fetch({ url });
}

test.describe('直连正文可读性', { platforms: ['node'], tags: ['smoke', 'fetch'] }, () => {
  test('仅保留网页明确声明的发布时间，区分修改日期，忽略冲突、正文伪标签和非法时间', async () => {
    const body = '<main><h1>新闻标题</h1><p>封河长度为 3 公里。</p></main>';
    for (const [key, value] of [
      ['name="publishdate"', '2026-12-27'],
      ['property="article:published_time"', '2025-05-19T15:58:38.000Z'],
      ['itemprop="datePublished"', '2026-12-27T20:45:03+08:00'],
    ]) {
      const meta = '<meta ' + key + ' content="' + value + '">';
      const result = await read('<head><meta property="article:modified_time" content="2026-12-28">' + meta + '</head>' + body);
      assert.equal(result.body.kind, 'text');
      assert.ok(result.body.content.includes('封河长度为 3 公里。'));
      assert.ok(result.body.content.includes('datePublished: ' + value));
      assert.doesNotMatch(result.body.content, /2026-12-28/u);
    }
    const blog = await read(
      '<head><meta property="article:published_time" content="2026-12-21T17:30:16.000Z"></head>' + body,
      'text/html',
      'identity',
      'https://blog.github.com/open-source/git/highlights-from-git-2-98/',
    );
    assert.ok(blog.body.content.includes('datePublished: 2026-12-21T17:30:16.000Z'));
    const valid = '<meta name="publishdate" content="2026-12-27">';
    for (const head of [
      valid + '<meta property="article:published_time" content="2026-12-28">',
      '<meta name="publishdate" content="2026-02-30">',
      '<meta name="publishdate" content="2026-12-27&amp;fake">',
      '<!--' + valid + '--><script>' + valid + '</script>',
      '<meta property="article:modified_time" content="2026-12-28">',
    ]) {
      const result = await read('<head>' + head + '</head>' + body + valid);
      assert.doesNotMatch(result.body.content, /datePublished:/u);
    }
  });

  test('中文旧编码按字节序标记、响应头和真实网页声明的顺序解码', async () => {
    const chinese = Buffer.from('d6d0cec4'.repeat(300), 'hex');
    for (const meta of [
      '<meta charset="gb2312">',
      '<!-- <meta charset=utf-8> --><meta charset=GB18030>',
      '<script>"<meta charset=utf-8>"</script><meta content="text/html; charset=gbk" http-equiv="Content-Type">',
    ]) {
      const page = await read(Buffer.concat([Buffer.from(meta), chinese]));
      assert.ok(page.body.content.includes('中文'.repeat(300)));
    }
    const header = await read(Buffer.concat([Buffer.from('<meta charset=utf-8>'), chinese]), 'text/html; charset=GBK');
    assert.ok(header.body.content.includes('中文'.repeat(300)));
    assert.equal((await read('\uFEFF中文', 'text/html;charset=gbk')).body.content, '中文');
    assert.equal((await read('<meta charset=gbk>中文', 'text/plain')).body.content, '<meta charset=gbk>中文');
    assert.equal((await read('<meta charset=unsupported><p>短文。</p>')).body.content, '<meta charset=unsupported><p>短文。</p>');
  });

  test('代理已解压和原始 gzip 返回相同正文，损坏或过大的压缩流不交付', async () => {
    const raw = Buffer.from('<p>黄河封河 3 公里。</p>');
    for (const data of [gzipSync(raw), raw]) {
      assert.equal((await read(data, 'text/html', 'gzip')).body.content, raw.toString());
    }
    await assert.rejects(read(gzipSync(raw).subarray(0, -5), 'text/html', 'gzip'), { code: 'WEB_INVALID_RESPONSE' });
    await assert.rejects(read(gzipSync('X'.repeat(5_000_001)), 'text/plain', 'gzip'), { code: 'WEB_FETCH_TOO_LARGE' });
    await assert.rejects(read(raw, 'application/octet-stream'), { code: 'WEB_UNSUPPORTED_CONTENT_TYPE' });
  });

  test('来源 API 的 gzip JSON 只解压一次，损坏响应不返回数据', async () => {
    const original = globalThis.fetch;
    const json = JSON.stringify({ text: '中文' });
    const gzip = gzipSync(json);
    const damaged = gzip.subarray(0, -4);
    const url = 'https://example.org/api';
    try {
      for (const bytes of [gzip, Buffer.from(json), damaged]) {
        globalThis.fetch = async () =>
          new Response(Uint8Array.from(bytes), { headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } });
        if (bytes === damaged) await assert.rejects(requestJSON(url), { code: 'WEB_INVALID_RESPONSE' });
        else assert.deepEqual((await requestJSON(url)).data, { text: '中文' });
      }
    } finally {
      globalThis.fetch = original;
    }
  });

  test('空壳、纯导航和严重损坏的正文不能作为成功材料，短文和偶发缺字保留', async () => {
    await assert.rejects(read(' \t\n', 'text/plain'), { code: 'WEB_INVALID_RESPONSE' });
    await assert.rejects(read('<head><title>新闻</title></head><body></body>'), { code: 'WEB_INVALID_RESPONSE' });
    await assert.rejects(read('<nav>' + '首页 目录 联系我们 '.repeat(12)), { code: 'WEB_INVALID_RESPONSE' });
    assert.ok((await read('<nav>首页<main><p>正文仍在。</p></main>')).body.content.includes('正文仍在'));
    for (const html of ['<body> </body>', '<head><title>新闻</title></head><nav>首页</nav>', '<p>' + '�'.repeat(100) + '</p>']) {
      await assert.rejects(read(html), { code: 'WEB_INVALID_RESPONSE' });
    }
    assert.equal((await read('短文。', 'text/plain')).body.content, '短文。');
    assert.ok((await read('<nav>首页</nav><p>缺字示例 �。</p>')).body.content.includes('缺字示例'));
  });

  test('云端返回长导航或损坏文本时，不能仅凭长度作为有效证据', async () => {
    const guard = new CloudFetchGuard<{ url: string }, unknown>({
      settings: () => ({ keenable: { enabled: true, fetchEnabled: true } }),
      lookup: async () => [{ address: '203.0.113.42', family: 4 }],
      env: {},
    });
    const url = 'https://example.org/article';
    const context = { provider: 'keenable', capability: 'fetch' as const, request: { url }, settings: {} };
    const permit = { source: 'cloud-policy', state: { cloud: true } };
    for (const content of ['<nav>' + '首页 导航 '.repeat(20), '�'.repeat(100)]) {
      const result = { url, statusCode: 200, body: { kind: 'html', content }, truncated: false };
      await assert.rejects(guard.commit(permit, result, context), { code: 'WEB_INVALID_RESPONSE' });
    }
  });
});
