#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { runEvaluation } from './runner.ts';

const text = { type: 'string' } as const;
const { values, tokens } = parseArgs({
  options: { model: text, profile: text, case: text, label: text, concurrency: text, out: text },
  tokens: true,
});
if (tokens.length !== Object.keys(values).length || Object.values(values).some((value) => !value?.trim()))
  throw new Error('Each evaluation option requires a single non-empty value');

const baseURL = process.env.EVAL_LLM_BASE_URL;
if (!baseURL) throw new Error('Set EVAL_LLM_BASE_URL to an OpenAI-compatible endpoint.');
const apiKey = process.env.EVAL_LLM_API_KEY ?? 'local-eval';
const model = values.model ?? process.env.EVAL_LLM_MODEL;
if (!model) throw new Error('Set EVAL_LLM_MODEL or pass --model <model-id>.');

await runEvaluation({
  baseURL,
  apiKey,
  model,
  profilePath: values.profile,
  caseFilter: values.case,
  label: values.label,
  concurrency: Number(values.concurrency ?? '2'),
  outDir: values.out,
});
