import { createTypeSafeAi } from '@ai-sdk/typesafe-ai';

const typeSafe = createTypeSafeAi({ baseURL: 'https://api.typesafe.ai/v1' });

export const jevModel = typeSafe.decisionModel('jev-1.16.0');
export const jevPreview = typeSafe.decisionModel('jev-preview');
