#!/usr/bin/env node
import { runEvaluation } from './runner.ts';

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const baseURL = process.env.EVAL_LLM_BASE_URL;
if (!baseURL) throw new Error('Set EVAL_LLM_BASE_URL to an OpenAI-compatible endpoint.');
const apiKey = process.env.EVAL_LLM_API_KEY ?? 'local-eval';
const model = argValue('--model') ?? process.env.EVAL_LLM_MODEL;
if (!model) throw new Error('Set EVAL_LLM_MODEL or pass --model <model-id>.');
const profilePath = argValue('--profile');
const caseFilter = argValue('--case');
const label = argValue('--label') ?? 'run';
const concurrency = Number(argValue('--concurrency') ?? '2');
const outDir = argValue('--out');

await runEvaluation({ baseURL, apiKey, model, profilePath, caseFilter, label, concurrency, outDir });
