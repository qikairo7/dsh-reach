import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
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

const DEFAULT_PROFILE_PATH = resolve(import.meta.dirname, 'profiles/baseline.json');
const CASES_DIR = resolve(import.meta.dirname, 'cases');
const SKILLS_DIR = resolve(import.meta.dirname, 'skills');
const AGENTS_DIR = resolve(import.meta.dirname, 'agents');

export function loadCases(): EvalCase[] {
  return readdirSync(CASES_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(CASES_DIR, name), 'utf8')) as EvalCase);
}

function readSkillFile(name: string): SkillMaterial | undefined {
  const safe = name.replace(/[^A-Za-z0-9._-]/gu, '');
  const full = join(SKILLS_DIR, `${safe}.json`);
  try {
    return JSON.parse(readFileSync(full, 'utf8')) as SkillMaterial;
  } catch {
    return undefined;
  }
}

export function loadProfile(profilePath: string): EvalProfile {
  const raw = JSON.parse(readFileSync(profilePath, 'utf8')) as EvalProfile & {
    skillNames?: readonly string[];
    skillFiles?: readonly string[];
    agentsFile?: string;
    agentsFileByEnv?: Record<string, string>;
  };
  const skills: SkillMaterial[] = [...(raw.skills ?? [])];
  for (const name of raw.skillNames ?? []) {
    const s = readSkillFile(name);
    if (s) skills.push(s);
  }
  for (const fileName of raw.skillFiles ?? []) {
    const safe = fileName.replace(/[^A-Za-z0-9._-]/gu, '');
    try {
      skills.push(JSON.parse(readFileSync(join(SKILLS_DIR, safe), 'utf8')) as SkillMaterial);
    } catch {}
  }
  const readAgent = (file: string): string | undefined => {
    const safe = file.replace(/[^A-Za-z0-9._-]/gu, '');
    try {
      return readFileSync(join(AGENTS_DIR, safe), 'utf8');
    } catch {
      return undefined;
    }
  };
  const agentsText = raw.agentsFile ? readAgent(raw.agentsFile) : raw.agentsText;
  const agentsFileByEnv = raw.agentsFileByEnv
    ? Object.fromEntries(
        Object.entries(raw.agentsFileByEnv)
          .map(([k, f]) => [k, readAgent(f)])
          .filter((entry) => entry[1] !== undefined),
      )
    : undefined;
  return { ...raw, skills, agentsText, ...(agentsFileByEnv ? { agentsFileByEnv } : {}) };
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
const modules = ['ai', 'graders.ts', 'runtime.ts', '@ai-sdk/openai-compatible'] as const;
const reasons = { missing: 'missing module', syntax: 'invalid syntax', other: 'initialization failed' } as const;
class DependencyFailure extends Error {}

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
  const [{ generateText, stepCountIs }, { evaluateGraders, summarizeCase }, { createEvalRuntime }] = await Promise.all([
    dependency('ai', import('ai')),
    dependency('graders.ts', import('./graders.ts')),
    dependency('runtime.ts', import('./runtime.ts')),
  ]);
  const startedAt = Date.now();
  const usageCalls: ModelCallUsage[] = [];
  let pending: ModelCallUsage['kind'] | undefined;
  const runtime = await createEvalRuntime(scenario, profile);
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
    usageCalls.push(modelCallUsage('main', result));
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
      usageCalls.push(modelCallUsage('summary', summaryRun));
      pending = undefined;
      finalText = summaryRun.text.trim();
    }
    const graders = evaluateGraders(scenario, runtime.calls, finalText, { egoTaskFinished: runtime.egoTaskFinished() });
    const summary = summarizeCase(scenario, graders, runtime.calls, finalText, Date.now() - startedAt, aggregateModelUsage(usageCalls));
    return { ...summary, trace: runtime.trace() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (pending) usageCalls.push(modelCallUsage(pending));
    const graders = evaluateGraders(scenario, runtime.calls, `__ERROR__: ${message}`, { egoTaskFinished: runtime.egoTaskFinished() });
    const trace = runtime.trace().slice(0, 12).join('\n');
    const summary = summarizeCase(
      scenario,
      graders,
      runtime.calls,
      message.slice(0, 400),
      Date.now() - startedAt,
      aggregateModelUsage(usageCalls),
    );
    return { ...summary, answer: `RUN_ERROR: ${message.slice(0, 400)}\nTRACE:\n${trace}` };
  } finally {
    await runtime.dispose();
  }
}

function modelCallUsage(kind: ModelCallUsage['kind'], result?: { steps: readonly { usage: Partial<ModelTokenUsage> }[] }): ModelCallUsage {
  const steps = (result?.steps ?? []).map(({ usage }, index) => ({
    step: index + 1,
    usage: { inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null, totalTokens: usage.totalTokens ?? null },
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
  const profile = loadProfile(options.profilePath ?? DEFAULT_PROFILE_PATH);
  const resolvedProfilePath = options.profilePath ?? '__CASE_DEFAULT__';
  let cases = loadCases();
  if (options.caseFilter) {
    const filters = options.caseFilter
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    cases = cases.filter((c) => filters.some((f) => c.id === f || c.cluster === f || c.id.includes(f)));
  }
  const results: CaseResult[] = [];
  const concurrency = Math.max(1, Math.min(4, options.concurrency ?? 2));
  let cursor = 0;
  const worker = async () => {
    while (cursor < cases.length) {
      const scenario = cases[cursor++];
      if (!scenario) break;
      const r = await runChildCase({
        caseId: scenario.id,
        baseURL: options.baseURL,
        apiKey: options.apiKey,
        model: options.model,
        profilePath: resolvedProfilePath,
      });
      results.push(r);
      console.log(
        `${r.score === 1 ? 'PASS' : r.score === 0 ? 'FAIL' : 'PART'} ${r.id} score=${r.score.toFixed(2)} calls=${r.callCount} (${r.durationMs}ms) tools=[${r.toolsCalled.join(',')}]`,
      );
      for (const g of r.graders) {
        if (!g.passed) console.log(`   x ${g.id}: ${g.detail}`);
      }
    }
  };
  const workers = await Promise.allSettled(Array.from({ length: concurrency }, () => worker()));
  for (const outcome of workers) if (outcome.status === 'rejected') throw outcome.reason;
  results.sort((a, b) => a.id.localeCompare(b.id));
  const avgScore = results.length > 0 ? results.reduce((acc, r) => acc + r.score, 0) / results.length : 0;
  const passRate = results.length > 0 ? results.filter((r) => r.passed).length / results.length : 0;

  const outDir = options.outDir ?? join(process.cwd(), '.e2e', 'agent-eval');
  mkdirSync(outDir, { recursive: true });
  const label = (options.label ?? 'run').replace(/[^A-Za-z0-9._-]/gu, '_');
  writeFileSync(
    join(outDir, `${label}.json`),
    JSON.stringify({ profileId: profile.id, avgScore, passRate, results }, null, 2) + '\n',
    'utf8',
  );
  const md = [
    `# Agent 评测报告 · ${profile.id}`,
    '',
    `平均得分为 ${(avgScore * 100).toFixed(1)} 分。共 ${results.length} 项，全部检查通过的有 ${results.filter((r) => r.passed).length} 项。`,
    '',
    '事实按预设论断统计。只有明确标注的独立来源才计入核验。未匹配的调用可能提供了检索线索。',
    '',
    ...results.flatMap((r) => {
      const n = r.readingSummary?.counts;
      return [
        `## ${r.id} · ${r.passed ? '通过' : '未通过'}`,
        '',
        `- ${r.cluster} 组得分 ${r.score.toFixed(2)}，调用工具 ${r.callCount} 次（${r.toolsCalled.join('、') || '无'}）。`,
        ...(n
          ? [
              `- 新增事实 ${n.added} 项，独立核验 ${n.independent} 项，重复 ${n.repeated} 项，来源关系不明 ${n.unknown} 项。`,
              `- 无效请求 ${n.invalid} 次，未匹配论断的检索或阅读 ${n.unmatched} 次。`,
            ]
          : []),
        `- 输入合计 ${r.modelUsage?.total.inputTokens ?? '未知'}，单步输入峰值 ${r.modelUsage?.peak.inputTokens ?? '未知'}，输出合计 ${r.modelUsage?.total.outputTokens ?? '未知'}，单位为 token。`,
        '',
      ];
    }),
  ].join('\n');
  writeFileSync(join(outDir, `${label}.md`), md, 'utf8');
  console.log(`SUMMARY label=${label} avgScore=${(avgScore * 100).toFixed(2)} passRate=${(passRate * 100).toFixed(2)}%`);
  return { results, avgScore, passRate };
}

interface ChildRequest {
  readonly caseId: string;
  readonly baseURL: string;
  readonly apiKey: string;
  readonly model: string;
  readonly profilePath: string;
}

function runChildCase(req: ChildRequest): Promise<CaseResult> {
  return new Promise((resolvePromise, reject) => {
    const entry = resolve(fileURLToPath(new URL('.', import.meta.url)), 'runner.ts').replaceAll('\\', '/');
    const child = spawn(process.execPath, [entry], {
      cwd: process.cwd(),
      env: { ...process.env, EVAL_CHILD_REQUEST: JSON.stringify(req) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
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
      child.kill();
    }, 240_000);
    child.once('error', () => {
      clearTimeout(killTimer);
      reject(new Error('Cannot start or control evaluation worker'));
    });
    child.once('close', (code) => {
      clearTimeout(killTimer);
      if (code === moduleFailure) {
        reject(new Error(dependencyMessage(err)));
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
  const raw = process.env.EVAL_CHILD_REQUEST;
  if (!raw) throw new Error('EVAL_CHILD_REQUEST is required');
  const req = JSON.parse(raw) as ChildRequest;
  const scenario = loadCases().find((c) => c.id === req.caseId);
  if (!scenario) throw new Error(`Unknown case ${req.caseId}`);
  const overrideProfile = req.profilePath === '__CASE_DEFAULT__' ? null : loadProfile(req.profilePath);
  const baseProfile = loadProfile(resolve(CASES_DIR, '..', 'profiles', scenario.profile + '.json'));
  const { createOpenAICompatible } = await dependency('@ai-sdk/openai-compatible', import('@ai-sdk/openai-compatible'));
  const provider = createOpenAICompatible({ name: 'eval-endpoint', baseURL: req.baseURL, apiKey: req.apiKey });
  if (overrideProfile === null) {
    const result = await runSingleCase(provider.chatModel(req.model), scenario, baseProfile);
    process.stdout.write(`EVAL_RESULT:${JSON.stringify(result)}\n`);
    process.exit(0);
  }
  const hasOverrideContent = Boolean(
    overrideProfile.agentsText ||
    overrideProfile.agentsFileByEnv ||
    (overrideProfile.skills?.length ?? 0) > 0 ||
    overrideProfile.toolDescriptionOverrides,
  );
  const mergedSkills = [
    ...(baseProfile.skills ?? []).filter((s) => !(overrideProfile.skills ?? []).some((o) => o.name === s.name)),
    ...(overrideProfile.skills ?? []),
  ];
  const profile: EvalProfile = hasOverrideContent
    ? {
        ...baseProfile,
        id: overrideProfile.id,
        description: overrideProfile.description,
        agentsText: overrideProfile.agentsText ?? baseProfile.agentsText,
        ...(overrideProfile.agentsFileByEnv ? { agentsFileByEnv: overrideProfile.agentsFileByEnv } : {}),
        skills: mergedSkills,
        systemPromptExtra: [baseProfile.systemPromptExtra, overrideProfile.systemPromptExtra].filter(Boolean).join('\n\n'),
        toolDescriptionOverrides: { ...baseProfile.toolDescriptionOverrides, ...overrideProfile.toolDescriptionOverrides },
        toolParamDescriptionOverrides: { ...baseProfile.toolParamDescriptionOverrides, ...overrideProfile.toolParamDescriptionOverrides },
      }
    : overrideProfile;
  const result = await runSingleCase(provider.chatModel(req.model), scenario, profile);
  process.stdout.write(`EVAL_RESULT:${JSON.stringify(result)}\n`);
  process.exit(0);
}

if (process.env.EVAL_CHILD_REQUEST)
  void childMain().catch((error: unknown) => {
    if (!(error instanceof DependencyFailure)) throw error;
    process.stderr.write(error.message + '\n', () => process.exit(moduleFailure));
  });
