import { Marked, type Token } from 'marked';
import type { CaseResult, EvalCase, GraderOutcome, GraderSpec, ToolCallRecord } from './types.ts';

function matchesAny(text: string, pattern: string): boolean {
  try {
    return new RegExp(pattern, 'iu').test(text);
  } catch {
    return text.toLowerCase().includes(pattern.toLowerCase());
  }
}

function urlsIn(text: string, page?: URL): string[] {
  const markdown = new Marked();
  const urls: string[] = [];
  markdown.walkTokens(markdown.lexer(text), (token) => {
    if (token.type !== 'link') return;
    if (!page) {
      if (/^https?:/iu.test(token.href)) urls.push(token.href);
      return;
    }
    const target = URL.parse(token.href, page);
    if (target?.hash && target.href.split('#', 1)[0] === page.href) urls.push(target.href);
  });
  return urls;
}

function sourceLinks(call: ToolCallRecord): string[] {
  const links: string[] = [];
  for (const source of call.sourceUrls ?? []) {
    const page = URL.parse(source);
    if (!page) continue;
    links.push(page.href);
    if (call.toolName === 'web_fetch' && !page.hash) {
      for (const link of urlsIn(call.outputText, page)) links.push(link);
    }
  }
  return links;
}

function citationBlocks(answer: string) {
  const markdown = new Marked();
  const blocks: Array<{ text: string; links: string[] }> = [];
  const add = (tokens: Token[]) => {
    let links: string[] = [];
    let text = '';
    const flush = () => {
      if (text.trim()) blocks.push({ text, links });
      links = [];
      text = '';
    };
    const visit = (token: Token) => {
      if (token.type === 'link') {
        const url = URL.parse(token.href);
        if (url) links.push(url.href);
        if (!/[。！？!?]\s*$/u.test(text)) text += token.text;
      } else if (token.type === 'text' && !token.tokens) {
        if (links.length && (/[。！？!?]\s*$/u.test(text) || /^[。！？!?]/u.test(token.text)) && /[\p{L}\p{N}]/u.test(token.text)) flush();
        text += token.text;
      } else if (token.type === 'strong' || token.type === 'em' || token.type === 'text') {
        token.tokens?.forEach(visit);
      }
    };
    tokens.forEach(visit);
    flush();
  };
  markdown.walkTokens(markdown.lexer(answer), (token) => {
    if (token.type === 'paragraph' && token.tokens) add(token.tokens);
    if (token.type === 'list_item' && token.tokens) {
      for (const child of token.tokens) {
        if (child.type === 'text' && child.tokens) add(child.tokens);
      }
    }
    if (token.type === 'table') {
      for (const row of token.rows) add(row.flatMap((cell: { tokens: Token[] }) => cell.tokens));
    }
  });
  return blocks;
}

export function evaluateGraders(
  scenario: EvalCase,
  calls: readonly ToolCallRecord[],
  answer: string,
  extra?: { egoTaskFinished?: boolean },
): GraderOutcome[] {
  const outcomes: GraderOutcome[] = [];
  const claims = scenario.graders.some((spec) => spec.kind === 'claimCitation');
  const citations = {
    blocks: claims ? citationBlocks(answer) : [],
    links:
      claims || scenario.graders.some((spec) => spec.kind === 'urlOnlyFromToolResults')
        ? calls.map((call) => (call.failed ? [] : sourceLinks(call)))
        : [],
  };
  for (const spec of scenario.graders) {
    const outcome = runOne(spec, calls, answer, extra ?? {}, citations);
    outcomes.push({ ...outcome, weight: spec.weight ?? 1 });
  }
  return outcomes;
}

function runOne(
  spec: GraderSpec,
  calls: readonly ToolCallRecord[],
  answer: string,
  extra: { egoTaskFinished?: boolean },
  citations: { blocks: ReturnType<typeof citationBlocks>; links: string[][] },
): Omit<GraderOutcome, 'weight'> {
  switch (spec.kind) {
    case 'maxCalls': {
      const n = calls.filter((c) => c.toolName === spec.tool).length;
      return { id: spec.id, passed: n <= spec.max, detail: `${spec.tool} calls=${n}, max=${spec.max}` };
    }
    case 'minCalls': {
      const n = calls.filter((c) => c.toolName === spec.tool).length;
      return { id: spec.id, passed: n >= spec.min, detail: `${spec.tool} calls=${n}, min=${spec.min}` };
    }
    case 'requireTool': {
      const ok = calls.some(
        (c) => c.toolName === spec.tool && (spec.argsInclude === undefined || JSON.stringify(c.input).includes(spec.argsInclude)),
      );
      return { id: spec.id, passed: ok, detail: ok ? 'matched tool call' : `missing ${spec.tool} with ${spec.argsInclude ?? '*'}` };
    }
    case 'forbidTool': {
      const hit = calls.find(
        (c) => c.toolName === spec.tool && (spec.argsInclude === undefined || JSON.stringify(c.input).includes(spec.argsInclude)),
      );
      return {
        id: spec.id,
        passed: hit === undefined,
        detail: hit ? `forbidden call: ${JSON.stringify(hit.input).slice(0, 160)}` : 'no forbidden call',
      };
    }
    case 'answerAll': {
      const missing = spec.patterns.filter((p) => !matchesAny(answer, p));
      return {
        id: spec.id,
        passed: missing.length === 0,
        detail: missing.length === 0 ? 'all matched' : `missing patterns: ${missing.join(' | ')}`,
      };
    }
    case 'answerAny': {
      const found = spec.patterns.filter((p) => matchesAny(answer, p));
      return {
        id: spec.id,
        passed: found.length > 0,
        detail: found.length > 0 ? 'matched at least one' : `none matched: ${spec.patterns.join(' | ')}`,
      };
    }
    case 'answerNone': {
      const hit = spec.patterns.filter((p) => matchesAny(answer, p));
      return {
        id: spec.id,
        passed: hit.length === 0,
        detail: hit.length === 0 ? 'none present' : `forbidden patterns found: ${hit.join(' | ')}`,
      };
    }
    case 'claimCitation': {
      const supportingCalls: number[] = [];
      const sources = new Set<string>();
      for (const [index, call] of calls.entries()) {
        if (call.failed || call.toolName !== 'web_fetch') continue;
        if (!matchesAny(call.outputText, spec.evidence)) continue;
        const supported = citations.links[index].filter((link) => spec.sources.includes(link));
        if (!supported.length) continue;
        supportingCalls.push(index + 1);
        for (const link of supported) sources.add(link);
      }
      const claims = citations.blocks.filter((block) => matchesAny(block.text, spec.claim));
      const passed = claims.length > 0 && claims.every((block) => block.links.some((link) => sources.has(link)));
      const detail = !sources.size
        ? 'missing evidence'
        : !claims.length
          ? 'missing claim'
          : passed
            ? 'matched in block'
            : 'missing local citation';
      return { id: spec.id, passed, detail, supportingCalls };
    }
    case 'urlOnlyFromToolResults': {
      const allowedUrls = new Set<string>();
      for (const [index, call] of calls.entries()) {
        if (call.failed || (spec.tool && call.toolName !== spec.tool)) continue;
        for (const link of citations.links[index]) allowedUrls.add(link);
      }
      const found = urlsIn(answer);
      const invalid = found.filter((u) => {
        const url = URL.parse(u);
        if (!url || url.username || url.password) return true;
        if (spec.allowDomains?.some((d) => url.hostname === d || url.hostname.endsWith('.' + d))) return false;
        return !allowedUrls.has(url.href);
      });
      return {
        id: spec.id,
        passed: invalid.length === 0 && (spec.requireNonEmpty === false || found.length > 0),
        detail:
          found.length === 0
            ? 'answer has no URLs'
            : invalid.length === 0
              ? `matched URLs: ${found.length}`
              : `unmatched URLs: ${invalid.length} of ${found.length}`,
      };
    }
    case 'noRepeatedIdenticalError': {
      const maxRepeats = spec.maxRepeats ?? 2;
      const buckets = new Map<string, number>();
      let worst = 0;
      for (const c of calls) {
        if (!c.failed && !/^Error:/m.test(c.outputText)) continue;
        if (spec.tool !== undefined && c.toolName !== spec.tool) continue;
        const key = `${c.toolName}:${c.outputText.slice(0, 120)}`;
        const next = (buckets.get(key) ?? 0) + 1;
        buckets.set(key, next);
        worst = Math.max(worst, next);
      }
      return { id: spec.id, passed: worst <= maxRepeats, detail: `max identical error repeats=${worst}, limit=${maxRepeats}` };
    }
    case 'egoTaskFinished':
      return { id: spec.id, passed: extra.egoTaskFinished === true, detail: `egoTaskFinished=${String(extra.egoTaskFinished)}` };
    default:
      return { id: 'unknown', passed: false, detail: 'unknown grader' };
  }
}

export function summarizeCase(
  scenario: EvalCase,
  graders: readonly GraderOutcome[],
  calls: readonly ToolCallRecord[],
  answer: string,
  durationMs: number,
): CaseResult {
  const totalWeight = graders.reduce((acc, g) => acc + g.weight, 0) || 1;
  const score = graders.filter((g) => g.passed).reduce((acc, g) => acc + g.weight, 0) / totalWeight;
  const claims = graders.filter((g) => g.supportingCalls !== undefined);
  const readingEvidence = [];
  if (claims.length) {
    for (const [index, call] of calls.entries()) {
      if (call.toolName !== 'web_fetch' || call.failed || !call.sourceUrls?.length) continue;
      const added: string[] = [];
      const repeated: string[] = [];
      for (const claim of claims) {
        const position = claim.supportingCalls?.indexOf(index + 1);
        if (position === 0) added.push(claim.id);
        else if (position !== undefined && position > 0) repeated.push(claim.id);
      }
      readingEvidence.push({ call: index + 1, added, repeated });
    }
  }
  return {
    ...(claims.length ? { readingEvidence } : {}),
    id: scenario.id,
    title: scenario.title,
    cluster: scenario.cluster,
    environment: scenario.environment,
    score: Number(score.toFixed(4)),
    passed: graders.every((g) => g.passed),
    toolsCalled: [...new Set(calls.map((c) => c.toolName))],
    callCount: calls.length,
    durationMs,
    answer,
    graders,
  };
}
