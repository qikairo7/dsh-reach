import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { assertSha } from './collect.ts';
import { confident, MIN_REVIEW_PERCENT } from './merge-policy.ts';
import { jevModel } from '../../config/jev.ts';

export const historyPath = 'config/review-history.json';

interface Decision {
  pr: number;
  run: number;
  attempt: number;
  base: string;
  head: string;
  model: string;
  score: number;
  confidence?: number;
  threshold: number;
  patch: string | null;
}

interface Outcome {
  head: string;
  evidence: string;
  regression?: boolean;
  fix?: string;
  minutes?: number;
  cleanup?: 'accepted' | 'rejected' | 'reverted' | 'restored';
}

interface Entry {
  decision: Decision;
  outcome: Outcome;
}

function fields(row: object, allowed: string[]) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some((key) => !allowed.includes(key)))
    throw new Error('Unexpected review fields');
}

export function reviewScore({ score, confidence }: Pick<Decision, 'score' | 'confidence'>) {
  if (confidence === undefined) return score;
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new Error('Invalid review confidence');
  return confident(confidence * 100) ? score : 0;
}

export function validateDecision(d: Decision) {
  fields(d, ['pr', 'run', 'attempt', 'base', 'head', 'model', 'score', 'confidence', 'threshold', 'patch']);
  reviewScore(d);
  if (
    ![d.pr, d.run, d.attempt].every((n) => Number.isSafeInteger(n) && n > 0) ||
    typeof d.head !== 'string' ||
    typeof d.base !== 'string' ||
    assertSha(d.head, 'head') === assertSha(d.base, 'base') ||
    d.model !== jevModel.modelId ||
    !Number.isFinite(d.score) ||
    d.score < 0 ||
    d.score > 2 ||
    !Number.isInteger(d.threshold) ||
    d.threshold < MIN_REVIEW_PERCENT ||
    d.threshold > 100 ||
    (d.patch !== null && (typeof d.patch !== 'string' || !/^[a-f0-9]{64}$/u.test(d.patch)))
  )
    throw new Error('Invalid review decision');
  return d;
}

function observations(history: Entry[]) {
  if (!Array.isArray(history)) throw new Error('Expected review history array');
  const samples = new Map<number, Entry>();
  const heads = new Set<string>();
  const runs = new Set<number>();
  const evidence = new Set<string>();
  for (const entry of history) {
    fields(entry, ['decision', 'outcome']);
    const d = validateDecision(entry.decision);
    const f = entry.outcome;
    fields(f, ['head', 'evidence', 'regression', 'fix', 'minutes', 'cleanup']);
    if (
      f.head !== d.head ||
      typeof f.evidence !== 'string' ||
      !/^(?:(?:issue|review|discussion):[1-9]\d*|commit:[a-f0-9]{40})$/u.test(f.evidence) ||
      (f.regression !== undefined && typeof f.regression !== 'boolean') ||
      (f.fix !== undefined && (f.regression !== true || typeof f.fix !== 'string' || assertSha(f.fix, 'fix') === d.head)) ||
      (f.minutes !== undefined && (!Number.isFinite(f.minutes) || f.minutes < 0)) ||
      (f.cleanup !== undefined && (!d.patch || !['accepted', 'rejected', 'reverted', 'restored'].includes(f.cleanup))) ||
      (f.regression === undefined && f.minutes === undefined && f.cleanup === undefined)
    )
      throw new Error('Invalid independent outcome');
    const prior = samples.get(d.pr);
    const key = d.head + ':' + f.evidence;
    if (evidence.has(key) || (prior ? !isDeepStrictEqual(prior.decision, d) : heads.has(d.head) || runs.has(d.run)))
      throw new Error('Duplicate or conflicting review evidence');
    if (
      prior?.outcome.cleanup &&
      f.cleanup &&
      f.cleanup !== prior.outcome.cleanup &&
      !(prior.outcome.cleanup === 'accepted' && (f.cleanup === 'reverted' || f.cleanup === 'restored'))
    )
      throw new Error('An adverse cleanup cannot be overwritten');
    if (prior?.outcome.regression !== undefined && f.regression !== undefined && prior.outcome.regression !== f.regression)
      throw new Error('Conflicting regression label');
    heads.add(d.head);
    runs.add(d.run);
    evidence.add(key);
    samples.set(d.pr, { decision: d, outcome: { ...prior?.outcome, ...f } });
  }
  return [...samples.values()].sort((a, b) => a.decision.run - b.decision.run);
}

function ratio(n: number, d: number) {
  return d ? n / d : null;
}
interface Observation {
  scores: number[];
  regression?: boolean;
}

export function calibrationMetrics(complete: Observation[]) {
  const thresholds = [...new Set([50, 60, 70, MIN_REVIEW_PERCENT, 80, 90, 95])].sort((a, b) => a - b);
  function evaluate(rows: readonly Observation[], threshold: number) {
    let tp = 0,
      fp = 0,
      fn = 0,
      tn = 0,
      vetoes = 0,
      disagreements = 0;
    for (const r of rows) {
      const count = r.scores.filter((score) => score * 50 < threshold).length;
      if (count > 0 && count < r.scores.length) disagreements++;
      const veto = count > r.scores.length / 2;
      if (veto) vetoes++;
      const label = r.regression;
      if (label === undefined) continue;
      if (label) {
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
  const best = calibration.reduce(
    (prior, m, i) => (m.threshold >= MIN_REVIEW_PERCENT && (m.f1 ?? -1) > (calibration[prior].f1 ?? -1) ? i : prior),
    current,
  );
  const recommend =
    sufficientEvidence &&
    [calibration, holdout].every((part) => part[best].fn <= part[current].fn && (part[best].f1 ?? 0) >= (part[current].f1 ?? 0) + 0.05);

  return {
    decision: { sufficientEvidence, recommendedThreshold: recommend ? thresholds[best] : thresholds[current] },
    calibration: { size: split, metrics: calibration },
    holdout: { size: complete.length - split, metrics: holdout },
    metrics,
  };
}

export function reviewPolicy(history: Entry[]) {
  const rows = observations(history);
  const labeled = rows.filter((r) => r.outcome.regression !== undefined);
  const stats = calibrationMetrics(labeled.map((r) => ({ scores: [reviewScore(r.decision)], regression: r.outcome.regression })));
  const timed = rows.flatMap((r) => (r.outcome.minutes === undefined ? [] : [r.outcome.minutes]));
  const lastAdverse = history.findLastIndex((r) => r.outcome.cleanup !== undefined && r.outcome.cleanup !== 'accepted');
  const cutoff = history.slice(0, lastAdverse + 1).reduce((latest, r) => Math.max(latest, r.decision.run), 0);
  const recovered = rows.filter((r) => r.decision.run > cutoff && r.outcome.cleanup === 'accepted').length;
  const autoCleanup = lastAdverse < 0 || recovered >= 20;
  return {
    count: rows.length,
    labeled: labeled.length,
    timedReviews: timed.length,
    reviewMinutes: timed.length ? timed.reduce((total, n) => total + n, 0) : null,
    falsePositives: labeled.filter((r) => !r.outcome.regression && reviewScore(r.decision) * 50 < r.decision.threshold).length,
    missedRegressions: labeled.filter((r) => r.outcome.regression && reviewScore(r.decision) * 50 >= r.decision.threshold).length,
    threshold: stats.decision.recommendedThreshold,
    autoCleanup,
    acceptedSinceLastAdverse: recovered,
    calibration: stats.calibration,
    holdout: stats.holdout,
  };
}

if (import.meta.main) {
  const [mode, decisionFile, outcomeFile] = process.argv.slice(2);
  if (mode === 'summary') {
    console.log(JSON.stringify(reviewPolicy(JSON.parse(readFileSync(historyPath, 'utf8')))));
  } else if (mode === 'record' && decisionFile && outcomeFile) {
    const next = historyPath + '.lock';
    writeFileSync(next, '', { flag: 'wx' });
    try {
      const rows: Entry[] = JSON.parse(readFileSync(historyPath, 'utf8'));
      const entry: Entry = {
        decision: JSON.parse(readFileSync(decisionFile, 'utf8')),
        outcome: JSON.parse(readFileSync(outcomeFile, 'utf8')),
      };
      const repeated = rows.some((r) => isDeepStrictEqual(r, entry));
      if (!repeated) rows.push(entry);
      const summary = reviewPolicy(rows);
      const { format, resolveConfig } = await import('prettier');
      const content = await format(JSON.stringify(rows), { ...(await resolveConfig(historyPath)), parser: 'json' });
      writeFileSync(next, content);
      renameSync(next, historyPath);
      console.log(JSON.stringify(summary));
    } catch (error) {
      unlinkSync(next);
      throw error;
    }
  } else throw new Error('Use summary or record <decision.json> <outcome.json>');
}
