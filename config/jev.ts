import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createTypeSafeAi } from '@ai-sdk/typesafe-ai';

const baseURL = 'https://api.typesafe.ai/v1';
const typeSafe = createTypeSafeAi({ baseURL });
const credentialFile = new URL('../.env', import.meta.url);

export const jevModel = typeSafe.decisionModel('jev-1.16.0');
export const jevPreview = typeSafe.decisionModel('jev-preview');
export const ci = process.env.GITHUB_ACTIONS === 'true' || !['', 'false', '0'].includes(process.env.CI?.trim().toLowerCase() ?? '');

export function hasDecisionSource() {
  return process.env.TYPESAFE_AI_API_KEY === undefined
    ? !ci && existsSync(credentialFile)
    : Boolean(process.env.TYPESAFE_AI_API_KEY.trim());
}

export function decisionModel(requested?: string) {
  const apiKey =
    process.env.TYPESAFE_AI_API_KEY?.trim() ??
    (!ci && existsSync(credentialFile) ? parseEnv(readFileSync(credentialFile, 'utf8')).TYPESAFE_AI_API_KEY?.trim() : undefined);
  if (!apiKey) throw new Error('Missing Jev credentials. Manual review required.');
  const id = !ci && requested === jevPreview.modelId ? jevPreview.modelId : jevModel.modelId;
  return createTypeSafeAi({ baseURL, apiKey }).decisionModel(id);
}
