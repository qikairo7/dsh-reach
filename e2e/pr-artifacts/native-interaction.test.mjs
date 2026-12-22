import test from 'node:test';
import assert from 'node:assert/strict';
import { render } from '../contracts/helpers/legacy-pr-artifacts.mjs';

const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);

function fixture() {
  return {
    repo: 'acme/dsh-reach',
    number: 6,
    sha: SHA,
    base: BASE,
    total: 2,
    runId: 50243921021,
    attempt: 1,
    files: [
      {
        filename: 'e2e/ui-settings.ts',
        status: 'modified',
        additions: 3,
        deletions: 1,
        patch: '@@ -1,2 +1,4 @@\n-old\n+new\n+next\n+tail',
      },
      {
        filename: 'docs/GUIDE.md',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: '@@ -1 +1 @@\n-old\n+new',
      },
    ],
  };
}

function footer(html) {
  return /<footer class="footer">([\s\S]*?)<\/footer>/u.exec(html)?.[1] ?? '';
}

function embeddedTagBlocks(html, tagName) {
  const source = html.toLowerCase();
  const name = tagName.toLowerCase();
  const blocks = [];
  let cursor = 0;
  while (cursor < source.length) {
    const open = source.indexOf(`<${name}`, cursor);
    if (open === -1) break;
    const attributesStart = open + name.length + 1;
    const boundary = source[attributesStart] ?? '';
    if (boundary !== '>' && boundary !== '/' && boundary.trim() !== '') {
      cursor = attributesStart;
      continue;
    }
    const openEnd = source.indexOf('>', attributesStart);
    if (openEnd === -1) break;
    const closeStart = source.indexOf(`</${name}`, openEnd + 1);
    if (closeStart === -1) break;
    const closeEnd = source.indexOf('>', closeStart + name.length + 2);
    if (closeEnd === -1) break;
    blocks.push({
      attributes: html.slice(attributesStart, openEnd),
      content: html.slice(openEnd + 1, closeStart),
      start: open,
      end: closeEnd + 1,
    });
    cursor = closeEnd + 1;
  }
  return blocks;
}

function styleText(html) {
  return embeddedTagBlocks(html, 'style')
    .map((block) => block.content)
    .join('\n');
}

function visibleMarkup(html) {
  const blocks = ['style', 'script'].flatMap((name) => embeddedTagBlocks(html, name)).sort((left, right) => left.start - right.start);
  const parts = [];
  let cursor = 0;
  for (const block of blocks) {
    if (block.start < cursor) continue;
    parts.push(html.slice(cursor, block.start));
    cursor = block.end;
  }
  parts.push(html.slice(cursor));
  return parts.join('');
}

function scriptBlocks(html) {
  return embeddedTagBlocks(html, 'script');
}

test('styleText reads mixed-case style blocks without matching longer tag names', () => {
  const markup = '<styles>keep</styles><StYlE>.leaked{display:block}</sTyLe >';
  assert.equal(styleText(markup), '.leaked{display:block}');
});

test('visibleMarkup excludes mixed-case style and script blocks without dropping similar names', () => {
  const markup =
    '<styles>keep</styles><StYlE>.leaked{display:block}</sTyLe ><ScRiPt type="application/json">{"css":"leak"}</sCrIpT><ScRiPt>paintDiff()</sCrIpT ><main>visible</main>';
  assert.equal(visibleMarkup(markup), '<styles>keep</styles><main>visible</main>');
});

test('scriptBlocks reads mixed-case script attributes and bodies without matching longer tag names', () => {
  const markup =
    '<scripture>keep</scripture><ScRiPt type="application/json" id="render-data">{"ok":true}</sCrIpT><ScRiPt>paintDiff()</sCrIpT >';
  const scripts = scriptBlocks(markup);
  assert.deepEqual(
    scripts.map(({ attributes, content }) => [attributes.trim(), content]),
    [
      ['type="application/json" id="render-data"', '{"ok":true}'],
      ['', 'paintDiff()'],
    ],
  );
});

test('both page footers show the real PR number', () => {
  const { demo, tour } = render(fixture());
  for (const html of [demo, tour]) {
    assert.match(footer(html), /PR #6/u);
    assert.doesNotMatch(html, /PR #undefined/u);
  }
});

test('demo tabs and diff modes have native radio fallback without JavaScript', () => {
  const { demo } = render(fixture());
  assert.match(demo, /type="radio"[^>]*name="demo-view"[^>]*id="view-demo"/u);
  assert.match(demo, /type="radio"[^>]*name="demo-view"[^>]*id="view-files"/u);
  assert.match(demo, /<label[^>]*class="tab"[^>]*for="view-demo"/u);
  assert.match(demo, /<label[^>]*class="tab"[^>]*for="view-files"/u);
  assert.match(demo, /#view-demo:checked\s*~\s*#panelDemo/u);
  assert.match(demo, /#view-files:checked\s*~\s*#panelFiles/u);
  assert.doesNotMatch(demo, /id="panelFiles"[^>]*\bhidden\b/u);

  assert.match(demo, /type="radio"[^>]*name="diff-mode"[^>]*id="diff-mode-before"/u);
  assert.match(demo, /type="radio"[^>]*name="diff-mode"[^>]*id="diff-mode-after"[^>]*checked/u);
  assert.match(demo, /type="radio"[^>]*name="diff-mode"[^>]*id="diff-mode-split"/u);
  assert.match(demo, /<label[^>]*for="diff-mode-before"[^>]*data-diff-mode="before"/u);
  assert.match(demo, /<label[^>]*for="diff-mode-after"[^>]*data-diff-mode="after"/u);
  assert.match(demo, /<label[^>]*for="diff-mode-split"[^>]*data-diff-mode="split"/u);
  assert.match(demo, /\.diff-fallback:has\(#diff-mode-before:checked\)[^{]*\[data-diff-after\]/u);
  assert.match(demo, /\.diff-fallback:has\(#diff-mode-after:checked\)[^{]*\[data-diff-before\]/u);
  assert.match(demo, /\.diff-fallback:has\(#diff-mode-split:checked\)[^}]*grid-template-columns/u);
  assert.doesNotMatch(demo, /data-diff-before\s+hidden/u);
});

test('tour checkboxes and reset work natively when scripts do not run', () => {
  const { tour } = render(fixture());
  assert.match(tour, /<form[^>]*id="tourForm"/u);
  assert.match(tour, /<input[^>]*type="checkbox"[^>]*form="tourForm"/u);
  assert.match(tour, /<button[^>]*type="reset"[^>]*form="tourForm"/u);
  assert.match(tour, /\.tour-check input:checked\+\.check-box/u);
  assert.match(tour, /\.check-box\{[^}]*pointer-events:none/u);
});

test('no-script fallback covers demo files and tour switching, filters, progress, and navigation', () => {
  const { demo, tour } = render(fixture());
  assert.match(demo, /type="radio"[^>]*name="demo-file"[^>]*id="demo-file-0"[^>]*checked/u);
  assert.match(demo, /type="radio"[^>]*name="demo-file"[^>]*id="demo-file-1"/u);
  assert.match(demo, /<label[^>]*for="demo-file-0"[^>]*data-diff-pick="0"/u);
  assert.match(demo, /<label[^>]*for="demo-file-1"[^>]*data-diff-pick="1"/u);
  assert.match(demo, /data-nojs-demo="0"/u);
  assert.match(demo, /data-nojs-demo="1"/u);
  assert.match(demo, /#demo-file-1:checked~\.diff-fallback \[data-nojs-demo="1"\]/u);

  assert.match(tour, /type="radio"[^>]*name="tour-file"[^>]*id="tour-file-0"[^>]*checked/u);
  assert.match(tour, /type="radio"[^>]*name="tour-file"[^>]*id="tour-file-1"/u);
  assert.match(tour, /<label[^>]*for="tour-file-0"[^>]*data-tour-select="0"/u);
  assert.match(tour, /<label[^>]*for="tour-file-1"[^>]*data-tour-select="1"/u);
  assert.match(tour, /data-nojs-tour="0"/u);
  assert.match(tour, /data-nojs-tour="1"/u);
  assert.match(tour, /name="tour-module"/u);
  assert.match(tour, /name="tour-risk"/u);
  assert.match(tour, /id="tour-module-all"[^>]*checked/u);
  assert.match(tour, /id="tour-risk-all"[^>]*checked/u);
  assert.match(tour, /counter-increment:reviewed/u);
  assert.match(tour, /counter\(reviewed\)/u);
  assert.match(tour, /for="tour-file-1"[^>]*>下一项|下一项[\s\S]*for="tour-file-1"/u);
});

test('no-script tour keeps generated CSS inside style elements instead of visible text', () => {
  const { tour } = render(fixture());
  const css = styleText(tour);
  assert.match(css, /#tour-file-0:checked~\.tour-workspace \[data-nojs-tour="0"\]\{display:block\}/u);
  assert.match(css, /#tour-file-1:checked~\.tour-workspace \[data-nojs-tour="1"\]\{display:block\}/u);
  assert.match(css, /#tour-module-[^:]+:checked~\.tour-workspace \[data-tour-item\]:not/u);
  assert.match(css, /#tour-risk-[^:]+:checked~\.tour-workspace \[data-tour-item\]:not/u);
  assert.doesNotMatch(visibleMarkup(tour), /#tour-file-\d+:checked|:checked~\.tour-workspace|\[data-nojs-tour=/u);
});

test('no-script tour hides unselected readers and closed filter content by default', () => {
  const { tour } = render(fixture());
  assert.match(tour, /html:not\(\[data-js-ready\]\) \.tour-workspace>\[data-nojs-tour\]\{display:none\}/u);
  assert.match(tour, /\.filter-drawer:not\(\[open\]\)>:not\(summary\)\{display:none\}/u);
});

test('diff viewer updates per-side line counts for the selected file', () => {
  const { demo } = render(fixture());
  assert.match(demo, /<span data-diff-before-count>1 行删除<\/span>/u);
  assert.match(demo, /<span data-diff-after-count>3 行新增<\/span>/u);
  const script = scriptBlocks(demo).find((block) => block.attributes.trim() === '')?.content ?? '';
  const paint = /function paintDiff\(item\)\{([\s\S]*?)\nvar pickButtons=/u.exec(script)?.[1] ?? '';
  assert.match(paint, /data-diff-before-count[\s\S]*item\.deletions\+' 行删除'/u);
  assert.match(paint, /data-diff-after-count[\s\S]*item\.additions\+' 行新增'/u);
});

test('interaction script stays syntactically valid and self-contained', () => {
  const { demo, tour } = render(fixture());
  for (const html of [demo, tour]) {
    const scripts = scriptBlocks(html);
    assert.equal(scripts.length, 2);
    assert.match(scripts[0].attributes, /application\/json/u);
    assert.doesNotThrow(() => JSON.parse(scripts[0].content));
    assert.doesNotThrow(() => new Function(scripts[1].content));
    assert.doesNotMatch(scripts[1].content, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|eval|Function)\b/u);
  }
});
