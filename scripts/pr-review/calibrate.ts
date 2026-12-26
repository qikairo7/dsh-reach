import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { classifyPullPaths } from '../green-zone.ts';
import { assertSha } from './collect.ts';
import { CLEANUP_PROBABILITY, judge } from './jev.ts';
import { MIN_REVIEW_PERCENT } from './merge-policy.ts';
import { inspect } from './quality.ts';
import { jevModel } from '../../config/jev.ts';

type Trial = Awaited<ReturnType<typeof judge>> & { ms: number };
interface Sample {
  pr: number;
  sha: string;
  base: string;
  signals: ReturnType<typeof inspect>['signals'];
  trials: Trial[];
}
interface Feedback {
  sha: string;
  regression: boolean;
  evidence: string;
  minutes?: number;
}
function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024, stdio: 'pipe' });
}
async function replay(revision: string) {
  assertSha(revision, 'revision');
  const model = jevModel.modelId;
  const rows: Sample[] = [];
  const excluded = { red: 0, blocked: 0, unanalyzed: 0, root: 0 };
  const history = git('log', '--reverse', '--first-parent', '--format=%H%x00%P%x00%s', revision, '--');
  for (const line of history.split(/\r?\n/u)) {
    const pr = Number(line.match(/\(#(\d+)\)$/u)?.[1]);
    if (!pr) continue;
    const [sha, parents] = line.split('\0');
    const [base] = parents.split(' ');
    if (!/^[a-f0-9]{40}$/u.test(base)) {
      excluded.root++;
      continue;
    }
    const paths = git('diff', '--no-renames', '--name-only', '-z', base, sha, '--').split('\0');
    if (!classifyPullPaths(paths).eligible) {
      excluded.red++;
      continue;
    }
    try {
      const change = inspect(base, sha);
      if (!change.zone.eligible) {
        excluded.red++;
        continue;
      }
      if (change.problems.length) {
        excluded.blocked++;
        continue;
      }
      rows.push({ sha, base, pr, signals: change.signals, trials: [] });
    } catch {
      excluded.unanalyzed++;
    }
  }
  let errors = 0;
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[(i + round) % rows.length];
      const start = Date.now();
      try {
        const decision = await judge(row.signals);
        row.trials.push({ ...decision, ms: Date.now() - start });
      } catch {
        errors++;
        if (errors >= 3) return { revision, model, excluded, errors, rows };
      }
    }
  }
  return { revision, model, excluded, errors, rows };
}
function ratio(n: number, d: number) {
  return d ? n / d : null;
}
function report(data: Awaited<ReturnType<typeof replay>>, feedback: Feedback[]) {
  assertSha(data.revision, 'revision');
  if (data.model !== jevModel.modelId || !Number.isSafeInteger(data.errors) || data.errors < 0) throw new Error('Invalid replay');
  const labels = new Map<string, Feedback>();
  const seen = new Set<string>();
  for (const row of data.rows) {
    assertSha(row.sha, 'sample');
    assertSha(row.base, 'base');
    if (
      seen.has(row.sha) ||
      !Number.isSafeInteger(row.pr) ||
      row.pr <= 0 ||
      !Number.isSafeInteger(row.signals.trailingBareReturns) ||
      row.signals.trailingBareReturns < 0 ||
      row.trials.length > 3 ||
      row.trials.some(
        (t) =>
          t.model !== data.model ||
          !Number.isFinite(t.score) ||
          t.score < 0 ||
          t.score > 2 ||
          t.remove !== t.probability >= CLEANUP_PROBABILITY ||
          !Number.isSafeInteger(t.ms) ||
          t.ms < 0 ||
          [t.inputTokens, t.outputTokens].some((n) => n !== undefined && (!Number.isSafeInteger(n) || n < 0)) ||
          !Number.isFinite(t.probability) ||
          t.probability < 0 ||
          t.probability > 1,
      )
    )
      throw new Error('Invalid trial');
    seen.add(row.sha);
  }
  for (const f of feedback) {
    if (
      !seen.has(f.sha) ||
      labels.has(f.sha) ||
      typeof f.regression !== 'boolean' ||
      typeof f.evidence !== 'string' ||
      !f.evidence.trim() ||
      (f.minutes !== undefined && (!Number.isFinite(f.minutes) || f.minutes < 0))
    )
      throw new Error('Invalid review feedback');
    labels.set(f.sha, f);
  }
  const complete = data.rows.filter((r) => r.trials.length === 3);
  const minutes = complete.flatMap((row) => {
    const time = labels.get(row.sha)?.minutes;
    return time === undefined ? [] : [time];
  });
  const thresholds = [...new Set([50, 60, 70, MIN_REVIEW_PERCENT, 80, 90, 95])].sort((a, b) => a - b);
  function evaluate(rows: Sample[], threshold: number) {
    let tp = 0,
      fp = 0,
      fn = 0,
      tn = 0,
      vetoes = 0,
      disagreements = 0;
    for (const r of rows) {
      const count = r.trials.filter((t) => t.score * 50 < threshold).length;
      if (count > 0 && count < 3) disagreements++;
      const veto = count >= 2;
      if (veto) vetoes++;
      const label = labels.get(r.sha);
      if (!label) continue;
      if (label.regression) {
        if (veto) tp++;
        else fn++;
      } else if (veto) fp++;
      else tn++;
    }
    return {
      threshold,
      vetoes,
      disagreements,
      tp,
      fp,
      fn,
      tn,
      precision: ratio(tp, tp + fp),
      recall: ratio(tp, tp + fn),
      falsePositiveRate: ratio(fp, tn + fp),
      missRate: ratio(fn, fn + tp),
      f1: ratio(2 * tp, 2 * tp + fp + fn),
    };
  }
  const metrics = thresholds.map((t) => evaluate(complete, t));
  const split = Math.floor((complete.length * 2) / 3);
  const calibration = thresholds.map((t) => evaluate(complete.slice(0, split), t));
  const holdout = thresholds.map((t) => evaluate(complete.slice(split), t));
  const current = thresholds.indexOf(MIN_REVIEW_PERCENT);
  const sufficientEvidence = [calibration[current], holdout[current]].every((m) => m.tp + m.fn >= 10 && m.tn + m.fp >= 10);
  const best = calibration.reduce((prior, m, i) => ((m.f1 ?? -1) > (calibration[prior].f1 ?? -1) ? i : prior), current);
  const recommend =
    sufficientEvidence &&
    [calibration, holdout].every((part) => part[best].fn <= part[current].fn && (part[best].f1 ?? 0) >= (part[current].f1 ?? 0) + 0.05);
  const trials = data.rows.flatMap((r) => r.trials);
  function total(key: 'ms' | 'inputTokens' | 'outputTokens') {
    return trials.some((t) => t[key] === undefined) ? null : trials.reduce((sum, t) => sum + (t[key] ?? 0), 0);
  }
  const candidates = complete.filter((r) => r.signals.trailingBareReturns > 0);
  return {
    revision: data.revision,
    model: data.model,
    excluded: data.excluded,
    errors: data.errors,
    complete: complete.length,
    incomplete: data.rows.length - complete.length,
    unknown: complete.filter((r) => !labels.has(r.sha)).length,
    reviewMinutes: minutes.length ? minutes.reduce((a, b) => a + b, 0) : null,
    timedReviews: minutes.length,
    usage: { calls: trials.length, ms: total('ms'), inputTokens: total('inputTokens'), outputTokens: total('outputTokens') },
    decision: { sufficientEvidence, recommendedThreshold: recommend ? thresholds[best] : thresholds[current] },
    calibration: { size: split, metrics: calibration },
    holdout: { size: complete.length - split, metrics: holdout },
    cleanupCandidates: candidates.length,
    cleanupApproved: candidates.filter((r) => r.trials.filter((t) => t.remove).length >= 2).length,
    metrics,
  };
}
const [mode, source, option] = process.argv.slice(2);
if (mode === 'replay' && source && !option) {
  const result = await replay(source);
  console.log(JSON.stringify(result, null, 2));
  if (result.errors) process.exitCode = 1;
} else if (mode === 'report' && source) {
  console.log(
    JSON.stringify(report(JSON.parse(readFileSync(source, 'utf8')), option ? JSON.parse(readFileSync(option, 'utf8')) : []), null, 2),
  );
} else throw new Error('Use replay <revision> or report <sample.json> [feedback.json].');
