import { jevModel } from '../../config/jev.ts';
import { experimental_decide } from 'ai';

export const CLEANUP_PROBABILITY = 0.9;

export async function judge(signals: Record<string, number>) {
  if (!process.env.TYPESAFE_AI_API_KEY?.trim()) throw new Error('Missing Jev credentials. Manual review required.');
  try {
    const { answers, response, usage, providerMetadata } = await experimental_decide({
      model: jevModel,
      state: signals,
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
      return {
        score: answers.quality.score,
        confidence,
        remove: probability >= CLEANUP_PROBABILITY,
        probability,
        model: response.modelId,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      };
    }
  } catch {
    throw new Error('Jev decision unavailable or invalid. Manual review required.');
  }
  throw new Error('Unexpected Jev model or invalid decision. Manual review required.');
}
