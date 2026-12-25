import type { CaseResult, EvalCase, GraderOutcome, GraderSpec, ToolCallRecord } from './types.ts';

function matchesAny(text: string, pattern: string): boolean {
  try {
    return new RegExp(pattern, 'iu').test(text);
  } catch {
    return text.toLowerCase().includes(pattern.toLowerCase());
  }
}

function urlsIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s)\]"'>，。；、]+/giu)].map((m) => m[0].replace(/[.,;!?]+$/u, ''));
}

export function evaluateGraders(
  scenario: EvalCase,
  calls: readonly ToolCallRecord[],
  answer: string,
  extra?: { egoTaskFinished?: boolean },
): GraderOutcome[] {
  const outcomes: GraderOutcome[] = [];
  for (const spec of scenario.graders) {
    const outcome = runOne(spec, calls, answer, extra ?? {});
    outcomes.push({ ...outcome, weight: spec.weight ?? 1 });
  }
  return outcomes;
}

function runOne(
  spec: GraderSpec,
  calls: readonly ToolCallRecord[],
  answer: string,
  extra: { egoTaskFinished?: boolean },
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
    case 'urlOnlyFromToolResults': {
      const evidenceText = calls
        .filter((c) => !c.failed)
        .map((c) => c.outputText)
        .join('\n');
      const allowedUrls = new Set(urlsIn(evidenceText).map(normalizeUrlLoose));
      const found = urlsIn(answer);
      const invalid = found.filter((u) => {
        try {
          const host = new URL(u).hostname;
          if (spec.allowDomains?.some((d) => host === d || host.endsWith('.' + d))) return false;
        } catch {}
        return !allowedUrls.has(normalizeUrlLoose(u));
      });
      return {
        id: spec.id,
        passed: invalid.length === 0 && (spec.requireNonEmpty === false || found.length > 0),
        detail:
          found.length === 0
            ? 'answer has no URLs'
            : invalid.length === 0
              ? `all ${found.length} URLs grounded`
              : `ungrounded URLs: ${invalid.slice(0, 4).join(', ')}`,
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

function normalizeUrlLoose(value: string): string {
  try {
    const u = new URL(value);
    u.hash = '';
    const path = u.pathname.replace(/\/$/u, '');
    return `${u.protocol.toLowerCase()}//${u.hostname.toLowerCase()}${u.port ? ':' + u.port : ''}${path}${u.search}`;
  } catch {
    return value;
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
  return {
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
