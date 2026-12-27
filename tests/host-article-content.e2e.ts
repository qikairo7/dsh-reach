import { expect, test } from 'e2e';
import { DEFAULT_SETTINGS } from '../src/settings.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }] as const;

function fetchScenario(body: string) {
  const calls: string[] = [];
  const settings = {
    ...DEFAULT_SETTINGS,
    fetchOrder: [...DEFAULT_SETTINGS.fetchOrder],
    cleanFetchOrder: [...DEFAULT_SETTINGS.cleanFetchOrder],
    firecrawl: { ...DEFAULT_SETTINGS.firecrawl, enabled: true },
    anysearch: { ...DEFAULT_SETTINGS.anysearch, enabled: false },
    keenable: { ...DEFAULT_SETTINGS.keenable, enabled: false },
  };
  const http = new HttpFetchProvider({
    settings: () => settings,
    lookup: publicLookup,
    fetch: async () => {
      calls.push('http');
      return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    },
  });
  const fetcher = http;
  return { fetcher, calls };
}

test.describe('文章内容公开入口回归', { platforms: ['node'], tags: ['smoke', 'host-article-content'] }, () => {
  test('移除文章外的密集站点链接，保留作者、日期、正文链接与附录入口', async () => {
    const menu = '<a href="/home">站点首页</a><a href="/download">下载应用</a><a href="/plans">会员订阅</a>';
    const story = '<article><h1>项目公告</h1><p>核验结果来自<a href="/record">原始记录</a>。</p></article>';
    const groups =
      '<footer><h2>站点资源</h2><ul><li>' + menu + '</li></ul><h2>服务</h2><ul><li>' + menu + '</li></ul><p>© 2026</p></footer>';
    const { fetcher, calls } = fetchScenario(
      '<header>' +
        menu +
        '</header><header><time>2026-12-27</time><a rel="author" href="/by">署名</a>' +
        menu +
        '</header>' +
        story +
        '<nav><a href="#appendix">附录</a>' +
        menu +
        '</nav>' +
        '<section id="appendix">附录保留</section><footer><a href="/jobs">招聘</a>' +
        menu +
        '</footer>' +
        groups,
    );
    const { body } = await fetcher.fetch({ url: 'https://example.org/notice' });
    expect(body.content.match(/站点首页/gu)?.length).toBe(2);
    expect(body.content).not.toContain('招聘');
    for (const item of ['2026-12-27', '署名', '附录保留', '#appendix', '[原始记录](https://example.org/record)'])
      expect(body.content).toContain(item);
    expect(calls).toEqual(['http']);
  });

  test('不按链接密度裁掉参考文献、页面标题、未闭合区域或文章内部的证据', async () => {
    const links = '<a href="/a">论文甲</a><a href="/b">论文乙</a><a href="/c">论文丙</a>';
    const article = '<article><p>研究主要结论。</p></article>';
    for (const html of [
      '<header><h1>论文汇编</h1>' + links + '</header>' + article,
      '<article><p>研究主要结论。</p><footer>' + links + '</footer></article>',
      article + '<footer role="doc-bibliography">' + links + '</footer>',
      article + '<footer>来源：' + links + '</footer>',
      '<header>By A. Lee' + links + '</header>' + article,
      article + '<footer><a id="ref-1" href="/report">报告</a>' + links + '</footer>',
      '<header>' + links + article,
      article + '<footer><table><tr><td>数据</td></tr></table>' + links + '</footer>',
    ]) {
      const { fetcher } = fetchScenario(html);
      const { body } = await fetcher.fetch({ url: 'https://example.org/paper' });
      expect(body.content).toContain('研究主要结论');
      expect(body.content).toContain('[论文乙](https://example.org/b)');
    }
  });

  test('密集链接中保留无锚点的标题、日期、来源和更正段落，仍移除纯菜单', async () => {
    const records = '<a href="/raw">原始观测记录</a><a href="/method">测量方法</a>';
    const menu = '<nav><p><a href="/home">首页</a> · <a href="/login">登录</a> · <a href="/help">帮助</a></p></nav>';
    const { fetcher, calls } = fetchScenario(
      menu +
        `<header><h2><a href="/report">观测报告</a></h2>${records}</header>` +
        `<header><a href="/issue">2024-06-13</a>${records}</header>` +
        '<article><p>测量结果已复核。</p></article>' +
        `<footer><a href="/source"><span>来源：</span>天文台</a>${records}</footer>` +
        `<footer><cite><a href="/paper">观测年鉴</a></cite>${records}</footer>` +
        `<footer><p>更正为 5 米</p><a href="/errata">勘误表</a>${records}</footer>`,
    );
    const { body } = await fetcher.fetch({ url: 'https://example.org/observations' });
    for (const item of [
      '## [观测报告](https://example.org/report)',
      '[2024-06-13](https://example.org/issue)',
      '测量结果已复核。',
      '[来源：天文台](https://example.org/source)',
      '[观测年鉴](https://example.org/paper)',
      '更正为 5 米',
      '[勘误表](https://example.org/errata)',
    ])
      expect(body.content).toContain(item);
    expect(body.content).not.toContain('登录');
    expect(calls).toEqual(['http']);
  });

  test('缺失的章节只返回有限预览和真实目录，显式整页请求仍可读取完整内容', async () => {
    const { fetcher, calls } = fetchScenario(
      '<main><p>Guide ' + 'Background. '.repeat(900) + '</p><section id="rules"><h2>Cache rules</h2><p>Actual rule.</p></section></main>',
    );
    const url = 'https://example.org/guide';
    const preview = await fetcher.fetch({ url: url + '#missing' });
    expect(preview).toMatchObject({ unresolvedSection: true, truncated: true });
    expect(preview.body.content.length).toBeLessThanOrEqual(4096);
    expect(preview.body.content).toContain('Guide');
    expect(preview.body.content).toContain('[Cache rules](https://example.org/guide#rules)');
    expect(preview.body.content).not.toMatch(/missing|Actual rule/u);
    expect(calls).toEqual(['http']);
    const whole = await fetcher.fetch({ url });
    expect(whole.body.content).toContain('Actual rule.');
  });

  test('独立文章保留署名、发布日期和正文链接，不携带评论与站点导航', async () => {
    const { fetcher, calls } = fetchScenario(
      '<nav>Site directory</nav><article class="post hentry"><h1>深空探测</h1><p>记者 王林</p>' +
        '<time datetime="2024-06-13">2024年6月13日</time><p>两台仪器在收到指令后恢复。</p>' +
        '<p>另外两台随后恢复，详见<a href="/data">观测数据</a>。</p></article>' +
        '<footer>Reader comments <time>2026年7月4日</time></footer>',
    );
    const { body } = await fetcher.fetch({ url: 'https://example.org/news' });
    expect(body.content).toContain('深空探测');
    expect(body.content).toContain('记者 王林');
    expect(body.content).toContain('2024年6月13日');
    expect(body.content).toContain('两台仪器在收到指令后恢复');
    expect(body.content).toContain('[观测数据](https://example.org/data)');
    expect(body.content).not.toMatch(/Site directory|Reader comments|2026年/u);
    expect(calls).toEqual(['http']);
  });

  test('带日期的文章摘要不能遮蔽同一主区域内的复核正文', async () => {
    const { fetcher, calls } = fetchScenario(
      '<nav>站点目录</nav><main><article class="post hentry"><h1>观测报告</h1>' +
        '<time>2024-06-13</time><p>初报称仪器失联。</p></article>' +
        '<nav><a href="/next">下一篇</a></nav><section><h2>复核记录</h2>' +
        '<p>2024-06-14 复核后排除了设备故障。</p><p>中断原因是地面站停电，详见<a href="/log">观测日志</a>。</p>' +
        '<p hidden>已撤回的推断</p><script>旧脚本</script><p><a href="javascript:void(0)">存档</a>仅供查阅。</p>' +
        '</section></main><footer>读者评论</footer>',
    );
    const { body } = await fetcher.fetch({ url: 'https://example.org/report' });
    expect(body.content).toContain('# 观测报告\n\n2024-06-13\n\n初报称仪器失联。');
    expect(body.content).toContain(
      '## 复核记录\n\n2024-06-14 复核后排除了设备故障。\n\n中断原因是地面站停电，详见[观测日志](https://example.org/log)。',
    );
    expect(body.content).toContain('存档仅供查阅。');
    expect(body.content).not.toMatch(/站点目录|下一篇|已撤回的推断|旧脚本|javascript:|读者评论/u);
    expect(calls).toEqual(['http']);
  });

  test('正文允许排版属性，主区域内的评论和推荐不作为续文', async () => {
    const intro = '<main><article class="hentry"><h1>航线通告</h1><time>2024-06-13</time><p>航班将延误。</p></article>';
    const paragraphs = '<p class="lead">机场正在除冰。</p><p lang="zh">预计中午恢复起降。</p>';
    const { fetcher } = fetchScenario(
      intro +
        '<section class="entry-content"><h2 class="subtitle">现场情况</h2>' +
        paragraphs +
        '</section><section class="comments"><h2>读者评论</h2><p>收到。</p><p>谢谢。</p></section></main>',
    );
    const { body } = await fetcher.fetch({ url: 'https://example.org/flight' });
    expect(body.content).toContain('## 现场情况\n\n机场正在除冰。\n\n预计中午恢复起降。');
    expect(body.content).not.toMatch(/读者评论|收到|谢谢/u);
    for (const section of [
      '<section><h2>读者评论</h2><p>收到。</p><p>谢谢。</p>',
      '<section><h2>相关推荐</h2><p>其他航线。</p><p>机场指南。</p>',
      '<section class="post-comments"><h2>最新动态</h2>' + paragraphs,
      '<section class="recommended-posts"><h2>更多航线</h2>' + paragraphs,
      '<section><h2>更多</h2><p><a href="/a">其他航线</a></p><p><a href="/b">机场指南</a></p>',
    ]) {
      const scenario = fetchScenario(intro + section + '</section></main>');
      const result = await scenario.fetcher.fetch({ url: 'https://example.org/flight' });
      expect(result.body.content).toEqual('# 航线通告\n\n2024-06-13\n\n航班将延误。');
    }
  });

  test('续文超限时保留初报和复核节选并明确标记截断', async () => {
    const { fetcher } = fetchScenario(
      '<main><article class="hentry"><h1>观测报告</h1><time>2024-06-13</time><p>初报已发布。</p></article>' +
        '<section><h2>观测记录</h2><p>逐日记录如下。</p><p>' +
        '晴'.repeat(DEFAULT_SETTINGS.maxFetchChars - 20) +
        '</p></section></main>',
    );
    const { body, truncated } = await fetcher.fetch({ url: 'https://example.org/weather' });
    expect(body.content).toContain('# 观测报告\n\n2024-06-13\n\n初报已发布。\n\n## 观测记录\n\n逐日记录如下。');
    expect(truncated).toBe(true);
    expect(body.content.length <= DEFAULT_SETTINGS.maxFetchChars).toBe(true);
  });

  test('多篇文章、外置日期、附录与表格不能按单篇文章裁剪', async () => {
    const article = '<article class="hentry"><h1>报告</h1><time>2024年6月13日</time><p>摘要</p><p>数据</p><p>结论</p></article>';
    for (const page of [
      article + '<article><p>另一项发现</p></article>',
      '<header>另一项发现</header>' + article.replace('<time>2024年6月13日</time>', ''),
      article + '<section id="appendix"><h2>另一项发现</h2></section>',
      article + '<table><tr><td>另一项发现</td></tr></table>',
    ]) {
      const { fetcher } = fetchScenario(page);
      const { body } = await fetcher.fetch({ url: 'https://example.org/report' });
      expect(body.content).toContain('另一项发现');
      expect(body.content).toContain('结论');
    }
  });

  test('嵌套导航与文章不混入正文，公式保留指数和比较关系', async () => {
    const { fetcher } = fetchScenario(
      '<article><p>Body</p><nav><article><p>Fake</p></article><nav>More</nav></nav>' +
        '<p>Tail <math><semantics><msup><mi>x</mi><mn>2</mn></msup><mo>&lt;</mo><mn>3</mn>' +
        '<annotation encoding="application/x-tex">x^2 &lt; 3</annotation></semantics></math></p></article>',
    );
    const { body } = await fetcher.fetch({ url: 'https://example.org/nested' });
    expect(body.content).toContain('Body');
    expect(body.content).not.toMatch(/Fake|More/u);
    expect(body.content).toContain('Tail x^2 < 3');
  });

  test('论文保留可见数值、公式指数与正文中的合法重复，排除注释副本', async () => {
    const { fetcher, calls } = fetchScenario(
      '<article><p>BLEU <math><semantics><mn>41.0</mn><annotation encoding="application/x-tex">41.0</annotation></semantics></math>.</p>' +
        '<p>Cost <math><semantics><mrow><mn>2.3</mn><mo>⋅</mo><msup><mn>10</mn><mn>19</mn></msup></mrow>' +
        '<annotation encoding="application/x-tex">2.3\\cdot 10^{19}</annotation></semantics></math>.</p>' +
        '<p>Check <math><semantics><mn>17</mn><annotation encoding="application/x-tex">999</annotation></semantics></math>.</p>' +
        '<p>11 33.033.0 <code>&lt;math&gt;11&lt;/math&gt;</code> <annotation>备注</annotation></p></article>',
    );
    const { body } = await fetcher.fetch({ url: 'https://example.org/paper' });
    expect(body.content).toContain('BLEU 41.0.');
    expect(body.content).toContain('2.3\\cdot 10^{19}');
    expect(body.content).not.toMatch(/1019|999/u);
    expect(body.content).toContain('Check 17.');
    expect(body.content).toContain('11 33.033.0');
    expect(body.content).toContain('<math>11</math>');
    expect(body.content).toContain('备注');
    expect(calls).toEqual(['http']);
  });

  test('原表锚点限定读取范围，跨行标题和共享数据不拆列、不复制', async () => {
    const { fetcher, calls } = fetchScenario(
      '<article><p>Outside</p><figure id="S6.T2"><figcaption>Table 2</figcaption><table>' +
        '<tr><th rowspan="2">Model</th><td colspan="2" onclick="unsafe()">BLEU</td></tr>' +
        '<tr><td>EN-DE</td><td>EN-FR</td></tr><tr><th>Big</th><td>28.4</td><td>41.8</td></tr>' +
        '<tr><th>Shared</th><td colspan="2">&lt;tag&gt; &amp; text</td></tr></table></figure><p>Other results</p></article>',
    );
    const url = 'https://example.org/paper#S6.T2';
    const result = await fetcher.fetch({ url });
    expect(result.url).toBe(url);
    expect(result.body.content).toContain('Table 2');
    expect(result.body.content).toContain('<th rowspan="2">Model</th><td colspan="2">BLEU</td>');
    expect(result.body.content).toContain('<td>EN-DE</td><td>EN-FR</td>');
    expect(result.body.content).toContain('<th>Big</th><td>28.4</td><td>41.8</td>');
    expect(result.body.content).toContain('<td colspan="2">&lt;tag&gt; &amp; text</td>');
    expect(result.body.content).not.toMatch(/unsafe|Outside|Other results/u);
    expect(calls).toEqual(['http']);
  });

  test('短页没有文章容器时仍返回单份公式，不从注释中提取链接', async () => {
    const { fetcher } = fetchScenario(
      '<main><p>Value <math><semantics><mn>17</mn><annotation-xml><a href="/bad">fake</a></annotation-xml></semantics></math>.</p>' +
        '<math><semantics><msub><mi>x</mi><mn>1</mn></msub><annotation encoding="application/x-tex">[fake](https://example.org/bad)</annotation></semantics></math></main>',
    );
    const { body } = await fetcher.fetch({ url: 'https://example.org/short' });
    expect(body.kind).toBe('text');
    expect(body.content).toContain('Value 17.');
    expect(body.content).not.toMatch(/fake|bad/u);
  });

  test('异常跨度不扩张输出，简单表仍能直接引用', async () => {
    const { fetcher } = fetchScenario(
      '<article><p>Results</p><table><tr><th colspan="999999999">Name</th><th>Score</th></tr>' +
        '<tr><td>A</td><td rowspan="1">17</td></tr></table></article>',
    );
    const { body } = await fetcher.fetch({ url: 'https://example.org/paper' });
    expect(body.content).toContain('| Name | Score |');
    expect(body.content).toContain('| A | 17 |');
    expect(body.content.length).toBeLessThan(120);
  });

  test('正文排除隐藏子树并保留相邻文字、实体和可继续阅读的链接', async () => {
    const article =
      '<article><div hidden><div>旧价格</div>内部备注</div><p aria-hidden="true">重复标题</p>' +
      '<p style="display: none !important">旧公告</p><input hidden><p data-label="hidden">现价 10&nbsp;&euro; &mdash; &#x2713;</p>' +
      '<span aria-hidden="false">有效期限</span><a href="./terms#fees">说明</a><code>&amp;lt;</code></article>';
    const { fetcher, calls } = fetchScenario(article);
    const result = await fetcher.fetch({ url: 'https://example.org/pricing' });
    expect(result.body.content).not.toMatch(/旧价格|内部备注|重复标题|旧公告/u);
    expect(result.body.content).toContain('现价 10 € — ✓');
    expect(result.body.content).toContain('有效期限');
    expect(result.body.content).toContain('[说明](https://example.org/terms#fees)');
    expect(result.body.content).toContain('&lt;');
    expect(calls).toEqual(['http']);
  });

  test('标题或占位段落不抵消动态正文请求', async () => {
    for (const paragraph of ['Untitled', 'Article', 'Title', '{{ title }}', 'Loading article...', '加载中...']) {
      const html =
        `<article><h1>Concert</h1><p id="content">${paragraph}</p></article>` +
        '<script>document.getElementById("content").innerHTML = "Tickets are on sale.";</script>';
      const { fetcher, calls } = fetchScenario(html);
      let code: string | undefined;
      try {
        await fetcher.fetch({ url: 'https://example.org/dynamic-article' });
      } catch (error) {
        code = (error as { code?: string }).code;
      }
      expect(code, paragraph).toBe('WEB_INVALID_RESPONSE');
      expect(calls, paragraph).toEqual(['http']);
    }
  });

  test('导航链接混入文章时不触发云端渲染，转换结果排除导航', async () => {
    const article = '<article><nav><a href="/news">News</a><a href="/events">Events</a></nav><p>开场时间为中午。</p></article>';
    const { fetcher, calls } = fetchScenario(`${article}<script>document.querySelector("nav a")?.focus()</script>`);
    const result = await fetcher.fetch({ url: 'https://example.org/static-article' });
    expect(calls).toEqual(['http']);
    expect(result.body.content).toContain('开场时间为中午。');
    expect(result.body.content).not.toContain('News');
    expect(result.body.content).not.toContain('Events');
  });

  test('真实短文与说明性占位文字保留为本地结果', async () => {
    for (const text of ['The event starts at noon.', 'An untitled entry.', '正文标题。', 'This page is loading.']) {
      const html = `<article><p>${text}</p></article><script>document.getElementById("counter")?.focus()</script>`;
      const { fetcher, calls } = fetchScenario(html);
      const result = await fetcher.fetch({ url: 'https://example.org/static-article' });
      expect(calls, text).toEqual(['http']);
      expect(result.body.content, text).toContain(text);
    }
  });
});
