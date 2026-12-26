import { createTypeSafeAi } from '@ai-sdk/typesafe-ai';

export const jevModel = createTypeSafeAi({ baseURL: 'https://api.typesafe.ai/v1' }).decisionModel('jev-1.16.0');
