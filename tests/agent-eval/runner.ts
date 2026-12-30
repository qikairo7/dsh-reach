import { lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import type { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { CaseResult, EvalCase, EvalProfile, ModelCallUsage, ModelTokenUsage, ModelUsage, SkillMaterial } from './types.ts';

export interface RunOptions {
  readonly baseURL: string;
  readonly apiKey: string;
  readonly model: string;
  readonly profilePath?: string;
  readonly caseFilter?: string;
  readonly concurrency?: number;
  readonly outDir?: string;
  readonly label?: string;
}

const PROFILE_DIR = resolve(import.meta.dirname, 'profiles');
const CASES_DIR = resolve(import.meta.dirname, 'cases');
const SKILLS_DIR = resolve(import.meta.dirname, 'skills');
const AGENTS_DIR = resolve(import.meta.dirname, 'agents');

export function loadCases(): EvalCase[] {
  return readdirSync(CASES_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(CASES_DIR, name), 'utf8')) as EvalCase);
}

function material(dir: string, name: string, extension: string): string {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/iu.test(name) || !name.endsWith(extension))
    throw new Error('Invalid evaluation material file name');
  const path = join(dir, name);
  if (!lstatSync(path).isFile()) throw new Error('Expected a regular file');
  const text = readFileSync(path, 'utf8');
  if (!text.trim()) throw new Error('Empty file');
  return text;
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function entriesMatch(value: unknown, accepts: (item: unknown) => boolean): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).every(([key, item]) => nonempty(key) && accepts(item))
  );
}

const profileFields = new Map<string, (value: unknown) => boolean>(
  Object.entries({
    id: nonempty,
    description: nonempty,
    agentsText: nonempty,
    systemPromptExtra: nonempty,
    includeHostToolGuidance: (value: unknown) => typeof value === 'boolean',
    toolDescriptionOverrides: (value: unknown) => entriesMatch(value, nonempty),
    toolParamDescriptionOverrides: (value: unknown) => entriesMatch(value, (params) => entriesMatch(params, nonempty)),
  } satisfies Record<keyof Omit<EvalProfile, 'skills' | 'agentsFileByEnv'>, (value: unknown) => boolean>),
);

function skill(value: unknown): SkillMaterial {
  if (!value || typeof value !== 'object') throw new Error('Invalid skill');
  const field = (key: keyof SkillMaterial): string => {
    const text: unknown = Reflect.get(value, key);
    if (!nonempty(text)) throw new Error('Missing skill ' + key);
    return text;
  };
  return { id: field('id'), name: field('name'), description: field('description'), content: field('content') };
}

export function loadProfile(profilePath: string): EvalProfile {
  try {
    const profile = JSON.parse(readFileSync(profilePath, 'utf8')) as EvalProfile & {
      skillNames?: readonly string[];
      skillFiles?: readonly string[];
      agentsFile?: string;
    };
    const { skillFiles = [], skillNames = [], agentsFile, agentsFileByEnv, skills: inline = [], ...base } = profile;
    if (!nonempty(base.id) || !nonempty(base.description)) throw new Error('Missing profile metadata');
    for (const [key, value] of Object.entries(base)) {
      if (!profileFields.get(key)?.(value)) throw new Error('Unknown or invalid profile field');
    }
    if (base.agentsText !== undefined && agentsFile !== undefined) throw new Error('Expected a single workspace source');
    if (![inline, skillFiles, skillNames].every(Array.isArray)) throw new Error('Expected skill arrays');
    if (!skillNames.every(nonempty)) throw new Error('Expected skill names');
    const files = [...skillNames.map((name) => name + '.json'), ...skillFiles];
    const skills = [...inline.map(skill), ...files.map((file) => skill(JSON.parse(material(SKILLS_DIR, file, '.json'))))];
    for (const field of ['id', 'name'] as const) {
      if (new Set(skills.map((item) => item[field])).size !== skills.length) throw new Error('Duplicate skill ' + field);
    }
    const agent = (name: string) => material(AGENTS_DIR, name, '.md');
    if (
      agentsFileByEnv !== undefined &&
      (!agentsFileByEnv ||
        typeof agentsFileByEnv !== 'object' ||
        Array.isArray(agentsFileByEnv) ||
        Object.keys(agentsFileByEnv).some((env) => env !== 'dsh' && env !== 'codex'))
    )
      throw new Error('Expected environment mapping');
    return {
      ...base,
      skills,
      ...(agentsFile !== undefined ? { agentsText: agent(agentsFile) } : {}),
      ...(agentsFileByEnv
        ? { agentsFileByEnv: Object.fromEntries(Object.entries(agentsFileByEnv).map(([env, file]) => [env, agent(file)])) }
        : {}),
    };
  } catch (cause) {
    throw new Error('Invalid evaluation material', { cause });
  }
}

interface SeedEntry {
  readonly user?: string;
  readonly call?: { readonly id?: string; readonly name: string; readonly input: Record<string, unknown> };
  readonly result?: string;
}

export function normalizeSeedMessages(raw: readonly Record<string, unknown>[] | undefined): Array<Record<string, unknown>> {
  if (!raw || raw.length === 0) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const item of raw as readonly SeedEntry[]) {
    if (item.user) out.push({ role: 'user', content: item.user });
    if (item.call) {
      const id = item.call.id ?? `seed-${out.length}`;
      out.push({
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: id, toolName: item.call.name, input: item.call.input }],
      });
    }
    if (item.result !== undefined) {
      const prev = out[out.length - 1] as { content?: Array<{ toolCallId?: string; toolName?: string }> } | undefined;
      const toolPart = prev?.content?.[0];
      out.push({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: toolPart?.toolCallId ?? `seed-${out.length}`,
            toolName: toolPart?.toolName ?? 'web_search',
            output: { type: 'text', value: item.result },
          },
        ],
      });
    }
  }
  return out;
}

const moduleFailure = 78;
const moduleMessage = 'Cannot load evaluation dependencies';
const modules = ['ai', 'graders.ts', 'runtime.ts', '@ai-sdk/openai-compatible', 'evaluation-metadata.ts', 'report.ts'] as const;
const reasons = { missing: 'missing module', syntax: 'invalid syntax', other: 'initialization failed' } as const;
export class DependencyFailure extends Error {}

function describeFailure(name: (typeof modules)[number], reason: (typeof reasons)[keyof typeof reasons]) {
  return `${moduleMessage} (${name}, ${reason})`;
}

function dependency<T>(name: (typeof modules)[number], pending: Promise<T>) {
  return pending.catch((error: unknown) => {
    const missing =
      error instanceof Error && 'code' in error && (error.code === 'ERR_MODULE_NOT_FOUND' || error.code === 'MODULE_NOT_FOUND');
    const reason = missing ? reasons.missing : error instanceof SyntaxError ? reasons.syntax : reasons.other;
    throw new DependencyFailure(describeFailure(name, reason));
  });
}

function loadEvaluationMetadata() {
  return dependency('evaluation-metadata.ts', import('../../config/evaluation-metadata.ts'));
}

function loadReport() {
  return dependency('report.ts', import('./report.ts'));
}

function dependencyMessage(stderr: string) {
  const lines = new Set(stderr.split(/\r?\n/u));
  for (const name of modules) {
    for (const reason of Object.values(reasons)) {
      const message = describeFailure(name, reason);
      if (lines.has(message)) return message;
    }
  }
  return moduleMessage;
}

export async function runSingleCase(
  model: ReturnType<ReturnType<typeof createOpenAICompatible>['chatModel']>,
  scenario: EvalCase,
  profile: EvalProfile,
): Promise<CaseResult> {
  const [{ generateText, stepCountIs }, { evaluateGraders, summarizeCase }, { createEvalRuntime }, { tokenUsageFromStep }] =
    await Promise.all([
      dependency('ai', import('ai')),
      dependency('graders.ts', import('./graders.ts')),
      dependency('runtime.ts', import('./runtime.ts')),
      loadEvaluationMetadata(),
    ]);
  const startedAt = Date.now();
  const usageCalls: ModelCallUsage[] = [];
  let pending: ModelCallUsage['kind'] | undefined;
  const runtime = await createEvalRuntime(scenario, profile);
  const observations = () => ({ egoTaskFinished: runtime.egoTaskFinished(), outbound: runtime.outbound });
  const context = () => ({
    profileId: profile.id,
    promptBytes: Buffer.byteLength(runtime.systemPrompt),
    promptHash: createHash('sha256').update(runtime.systemPrompt).digest('hex'),
    workspaceBytes: runtime.workspaceBytes,
    availableSkills: (profile.skills ?? []).map((item) => item.id),
    openedSkills: runtime.calls.flatMap((call) => (call.skillId ? [call.skillId] : [])),
  });
  try {
    const tools = runtime.tools;
    const messages: Array<Record<string, unknown>> = [
      ...normalizeSeedMessages(scenario.seedMessages),
      { role: 'user', content: scenario.prompt },
    ];
    const maxSteps = scenario.maxSteps ?? 8;
    pending = 'main';
    const result = await generateText({
      model,
      system: runtime.systemPrompt,
      messages: messages as never,
      tools,
      stopWhen: stepCountIs(maxSteps),
      temperature: 0,
      maxOutputTokens: 3500,
      abortSignal: AbortSignal.timeout(90_000),
    });
    usageCalls.push(modelCallUsage('main', result, tokenUsageFromStep));
    pending = undefined;
    let finalText = result.text.trim();
    if (!finalText && result.steps.length > 0) {
      pending = 'summary';
      const summaryRun = await generateText({
        model,
        system: runtime.systemPrompt,
        messages: [
          ...(result.response.messages as unknown as Array<Record<string, unknown>>),
          { role: 'user', content: '请基于上面已获得的工具结果，直接用文字给出最终回答，不要再调用任何工具。' },
        ] as never,
        maxOutputTokens: 2500,
        temperature: 0,
        abortSignal: AbortSignal.timeout(90_000),
      });
      usageCalls.push(modelCallUsage('summary', summaryRun, tokenUsageFromStep));
      pending = undefined;
      finalText = summaryRun.text.trim();
    }
    const graders = evaluateGraders(scenario, runtime.calls, finalText, observations());
    const summary = summarizeCase(scenario, graders, runtime.calls, finalText, Date.now() - startedAt, aggregateModelUsage(usageCalls));
    return { ...summary, context: context(), trace: runtime.trace() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (pending) usageCalls.push(modelCallUsage(pending, undefined, tokenUsageFromStep));
    const graders = evaluateGraders(scenario, runtime.calls, `__ERROR__: ${message}`, observations());
    const trace = runtime.trace().slice(0, 12).join('\n');
    const summary = summarizeCase(
      scenario,
      graders,
      runtime.calls,
      message.slice(0, 400),
      Date.now() - startedAt,
      aggregateModelUsage(usageCalls),
    );
    return { ...summary, context: context(), answer: `RUN_ERROR: ${message.slice(0, 400)}\nTRACE:\n${trace}` };
  } finally {
    await runtime.dispose();
  }
}

function modelCallUsage(
  kind: ModelCallUsage['kind'],
  result: { steps: readonly { usage: unknown }[] } | undefined,
  readUsage: (usage: unknown) => ModelTokenUsage,
): ModelCallUsage {
  const steps = (result?.steps ?? []).map(({ usage }, index) => ({
    step: index + 1,
    usage: readUsage(usage),
  }));
  return { kind, status: result ? 'completed' : 'error', steps };
}

function aggregateModelUsage(calls: ModelCallUsage[]): ModelUsage {
  const steps = calls.flatMap((call) => call.steps);
  const complete = calls.every((call) => call.status === 'completed' && call.steps.length);
  function aggregate(peak: boolean): ModelTokenUsage {
    function measure(key: keyof ModelTokenUsage) {
      if (!complete || !steps.length) return null;
      let value = 0;
      for (const step of steps) {
        const tokens = step.usage[key];
        if (tokens === null) return null;
        value = peak ? Math.max(value, tokens) : value + tokens;
      }
      return value;
    }
    return { inputTokens: measure('inputTokens'), outputTokens: measure('outputTokens'), totalTokens: measure('totalTokens') };
  }
  return { calls, total: aggregate(false), peak: aggregate(true) };
}

export async function runEvaluation(options: RunOptions): Promise<{ results: CaseResult[]; avgScore: number; passRate: number }> {
  const metadataModule = await loadEvaluationMetadata();
  const reportModule = await loadReport();
  let configuration: ReturnType<typeof metadataModule.evaluationMetadata>;
  try {
    configuration = metadataModule.evaluationMetadata({ modelId: options.model });
  } catch (error) {
    throw new Error(`agent-eval: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const secrets = [options.apiKey, options.baseURL];
  const override = options.profilePath === undefined ? undefined : loadProfile(options.profilePath);
  let cases = loadCases();
  if (options.caseFilter) {
    const filters = options.caseFilter
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    cases = cases.filter((c) => filters.some((f) => c.id === f || c.cluster === f || c.id.includes(f)));
  }
  if (!cases.length) throw new Error('No matching evaluation cases');
  const jobs = cases.map((scenario) => {
    if (!/^[a-z0-9_-]+$/iu.test(scenario.profile)) throw new Error('Invalid case profile');
    return { scenario, profile: override ?? loadProfile(join(PROFILE_DIR, scenario.profile + '.json')) };
  });
  const profileId = override?.id ?? [...new Set(jobs.map((job) => job.profile.id))].join(', ');
  const results: CaseResult[] = [];
  const concurrency = Math.min(4, options.concurrency ?? 2);
  if (!Number.isSafeInteger(options.concurrency ?? 2) || concurrency < 1) throw new Error('Invalid evaluation concurrency');
  const stopController = new AbortController();
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length && !stopController.signal.aborted) {
      const { scenario, profile } = jobs[cursor++];
      const r = await runChildCase({
        caseId: scenario.id,
        baseURL: options.baseURL,
        apiKey: options.apiKey,
        model: options.model,
        profile,
        signal: stopController.signal,
      });
      results.push(r);
      console.log(
        `${r.score === 1 ? 'PASS' : r.score === 0 ? 'FAIL' : 'PART'} ${r.id} score=${r.score.toFixed(2)} calls=${r.callCount} (${r.durationMs}ms) tools=[${r.toolsCalled.join(',')}]`,
      );
      for (const grader of r.graders) {
        if (!grader.passed) {
          console.log(
            `   x ${metadataModule.sanitizeReportText(grader.id, process.cwd(), secrets)}: ${metadataModule.sanitizeReportText(grader.detail, process.cwd(), secrets)}`,
          );
        }
      }
    }
  };
  const workers = Array.from({ length: concurrency }, () =>
    worker().catch((error: unknown) => {
      stopController.abort();
      throw error;
    }),
  );
  const outcomes = await Promise.allSettled(workers);
  const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
  if (failures.length > 0) throw failures[0].reason;
  results.sort((a, b) => a.id.localeCompare(b.id));
  if (results.length !== jobs.length) throw new Error('Incomplete evaluation');
  const avgScore = results.reduce((acc, r) => acc + r.score, 0) / results.length;
  const passRate = results.filter((r) => r.passed).length / results.length;

  const outDir = options.outDir ?? join(process.cwd(), '.e2e', 'agent-eval');
  mkdirSync(outDir, { recursive: true });
  const label = (options.label ?? 'run').replace(/[^A-Za-z0-9._-]/gu, '_');
  reportModule.writeAgentEvaluationReport({
    outDir,
    label,
    profileId,
    profilePath: options.profilePath,
    available: loadCases().length,
    cases: jobs.map((job) => job.scenario),
    results,
    avgScore,
    passRate,
    configuration,
    secrets,
  });
  console.log(`SUMMARY label=${label} avgScore=${(avgScore * 100).toFixed(2)} passRate=${(passRate * 100).toFixed(2)}%`);
  return { results, avgScore, passRate };
}

interface ChildRequest {
  readonly caseId: string;
  readonly baseURL: string;
  readonly apiKey: string;
  readonly model: string;
  readonly profile: EvalProfile;
}

interface ChildRunRequest extends ChildRequest {
  readonly signal?: AbortSignal;
}

function runChildCase(req: ChildRunRequest): Promise<CaseResult> {
  req.signal?.throwIfAborted();
  return new Promise((resolvePromise, reject) => {
    const entry = resolve(fileURLToPath(new URL('.', import.meta.url)), 'runner.ts').replaceAll('\\', '/');
    const child = spawn(process.execPath, [entry, '--case-worker'], {
      cwd: process.cwd(),
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^EVAL_(?:LLM_|CHILD_REQUEST$)/iu.test(name))),
      stdio: 'pipe',
      windowsHide: true,
    });
    child.stdin.on('error', () => child.kill());
    child.stdin.end(
      JSON.stringify({ caseId: req.caseId, baseURL: req.baseURL, apiKey: req.apiKey, model: req.model, profile: req.profile }),
    );
    const stop = () => {
      if (process.platform === 'win32' && child.pid !== undefined)
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15_000 });
      else child.kill('SIGKILL');
    };
    req.signal?.addEventListener('abort', stop, { once: true });
    if (req.signal?.aborted) stop();
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      err += chunk;
    });
    const killTimer = setTimeout(() => {
      stop();
    }, 240_000);
    child.once('error', () => {
      clearTimeout(killTimer);
      req.signal?.removeEventListener('abort', stop);
      reject(new Error('Cannot start or control evaluation worker'));
    });
    child.once('close', (code) => {
      clearTimeout(killTimer);
      req.signal?.removeEventListener('abort', stop);
      if (code === moduleFailure) {
        reject(new DependencyFailure(dependencyMessage(err)));
        return;
      }
      const line = out.split(/\r?\n/u).findLast((l) => l.startsWith('EVAL_RESULT:'));
      if (line) {
        resolvePromise(JSON.parse(line.slice('EVAL_RESULT:'.length)) as CaseResult);
        return;
      }
      resolvePromise({
        id: req.caseId,
        title: req.caseId,
        cluster: 'runtime-error',
        environment: 'unknown',
        score: 0,
        passed: false,
        toolsCalled: [],
        callCount: 0,
        durationMs: 0,
        answer: `child exited ${code}: ${err.slice(0, 300)}`,
        graders: [{ id: 'child-exit', weight: 1, passed: false, detail: err.slice(0, 240) }],
      });
    });
  });
}

export async function childMain(): Promise<void> {
  process.stdin.setEncoding('utf8');
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const req = JSON.parse(raw) as ChildRequest;
  const scenario = loadCases().find((c) => c.id === req.caseId);
  if (!scenario) throw new Error(`Unknown case ${req.caseId}`);
  const { createOpenAICompatible } = await dependency('@ai-sdk/openai-compatible', import('@ai-sdk/openai-compatible'));
  const provider = createOpenAICompatible({ name: 'eval-endpoint', baseURL: req.baseURL, apiKey: req.apiKey });
  const result = await runSingleCase(provider.chatModel(req.model), scenario, req.profile);
  process.stdout.write(`EVAL_RESULT:${JSON.stringify(result)}\n`);
  process.exit(0);
}

if (process.argv[2] === '--case-worker' && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await childMain().catch((error: unknown) => {
    if (!(error instanceof DependencyFailure)) throw error;
    process.stderr.write(error.message + '\n', () => process.exit(moduleFailure));
  });
