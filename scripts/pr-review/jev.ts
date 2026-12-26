import { jevModel } from '../../config/jev.ts';
import { experimental_decide } from 'ai';
import { MIN_REVIEW_PERCENT, confident } from './merge-policy.ts';

export const CLEANUP_PROBABILITY = 0.9;

const SIGNAL_KEYS = [
  'files',
  'sourceAdded',
  'sourceDeleted',
  'testsAdded',
  'testsDeleted',
  'functions',
  'forwarders',
  'emptyCatches',
  'trailingBareReturns',
] as const;

const REVIEW_REASON_CRITERIA = {
  forwarding_wrappers: 'Added functions mainly forward their parameters unchanged to another call.',
  empty_catches: 'Added empty catch blocks may swallow errors or hide failure handling gaps.',
  test_coverage_shift: 'Tests were deleted or source changes are not matched by test changes.',
  trailing_bare_returns: 'Candidate trailing bare returns account for the cleanup or review signal.',
  broad_source_churn: 'Source additions, deletions or file counts are large without a narrower count pattern.',
  unclear_from_counts: 'Counts are mixed or too small to attribute the review need to one specific cause.',
} as const;

type ReviewReason = keyof typeof REVIEW_REASON_CRITERIA;

function isReviewReason(value: string): value is ReviewReason {
  return Object.hasOwn(REVIEW_REASON_CRITERIA, value);
}

function summaryCounts(signals: Record<string, number>) {
  const counts: Record<string, number> = {};
  for (const key of SIGNAL_KEYS) {
    const value = signals[key];
    if (Number.isSafeInteger(value) && value >= 0) counts[key] = value;
  }
  if (!Object.keys(counts).length) throw new Error('Summary counts are required for review reason classification.');
  return counts;
}

export async function classifyReviewReason(signals: Record<string, number>) {
  if (!process.env.TYPESAFE_AI_API_KEY?.trim()) throw new Error('Missing Jev credentials. Manual review required.');
  const state = summaryCounts(signals);
  try {
    const { answers, response, providerMetadata } = await experimental_decide({
      model: jevModel,
      state,
      questions: {
        reviewReason: {
          type: 'choice',
          instructions:
            'Classify the primary reason this change needs manual review using only the summary counts. These counts are signals, not proof of a defect.',
          criteria: REVIEW_REASON_CRITERIA,
        },
      },
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(20000),
    });
    const answer = answers.reviewReason;
    if (response.modelId === jevModel.modelId && answer?.type === 'choice' && isReviewReason(answer.choice)) {
      const metadata = providerMetadata?.typesafe?.confidence;
      const reported = metadata && typeof metadata === 'object' && 'reviewReason' in metadata ? metadata.reviewReason : undefined;
      const confidence = reported !== undefined ? reported : answer.probabilities ? answer.probabilities[answer.choice] : 0;
      if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1)
        throw new Error('Invalid review reason confidence');
      return {
        reason: answer.choice,
        confidence,
        model: response.modelId,
      };
    }
  } catch {
    throw new Error('Jev review reason classification unavailable or invalid. Manual review required.');
  }
  throw new Error('Unexpected Jev model or invalid review reason. Manual review required.');
}

export async function judge(signals: Record<string, number>, explainBelow: number | null = MIN_REVIEW_PERCENT) {
  if (!process.env.TYPESAFE_AI_API_KEY?.trim()) throw new Error('Missing Jev credentials. Manual review required.');
  try {
    const { answers, response, usage, providerMetadata } = await experimental_decide({
      model: jevModel,
      state: summaryCounts(signals),
      questions: {
        quality: {
          type: 'score',
          instructions:
            'Assess incremental maintainability from counts only. Consider forwarding wrappers, silent catches, runtime churn and test changes. These are signals, not proof of a regression. Documentation alone is low risk.',
          criteria: [
            'High risk of avoidable complexity or lost safeguards',
            'Ambiguous, needs human review',
            'Low risk of unnecessary complexity',
          ],
        },
        remove: {
          type: 'boolean',
          instructions:
            'Remove the verified redundant standalone trailing bare returns in ordinary functions if there are candidates. Keep them when uncertain.',
        },
      },
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(20000),
    });
    if (
      response.modelId === jevModel.modelId &&
      answers.quality.type === 'score' &&
      answers.remove.type === 'boolean' &&
      answers.remove.probability >= 0 &&
      answers.remove.probability <= 1 &&
      answers.quality.score >= 0 &&
      answers.quality.score <= 2 &&
      answers.quality.probabilities
    ) {
      const values = Object.values(answers.quality.probabilities);
      const mode = values.indexOf(Math.max(...values));
      const metadata = providerMetadata?.typesafe?.confidence;
      const reported = metadata && typeof metadata === 'object' && 'quality' in metadata ? metadata.quality : undefined;
      const confidence =
        reported === undefined ? Math.max(0, 1 - 1.5 * values.reduce((total, p, i) => total + p * Math.abs(i - mode), 0)) : reported;
      if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1)
        throw new Error('Invalid quality confidence');
      const probability = signals.trailingBareReturns ? answers.remove.probability : 0;
      const decision = {
        score: answers.quality.score,
        confidence,
        remove: probability >= CLEANUP_PROBABILITY,
        probability,
        model: response.modelId,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      };
      if (explainBelow !== null && (decision.score * 50 < explainBelow || !confident(decision.confidence * 100))) {
        const reviewReason = await classifyReviewReason(signals).catch(() => null);
        return { ...decision, reviewReason };
      }
      return decision;
    }
  } catch {
    throw new Error('Jev decision unavailable or invalid. Manual review required.');
  }
  throw new Error('Unexpected Jev model or invalid decision. Manual review required.');
}
