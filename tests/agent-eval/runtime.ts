import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { applyWebFetchTool, applyWebSearchTool } from '@deepseek-ai/dsh-tool-web';
import { jsonSchema, tool, type Tool, type ToolSet } from 'ai';
import { apply, Config, inject, name } from '../../src/index.ts';
import { startNetworkFixtureServer, type NetworkFixtureServer } from './network.ts';
import { simulateEgoCall as runEgoSim } from './ego-sim.ts';
import type { EvalCase, EvalProfile, SkillMaterial, SimToolSpec, ToolCallRecord } from './types.ts';

interface HostToolDef {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly execute: (args: Record<string, unknown>, exec: Record<string, unknown>) => Promise<Record<string, unknown>>;
  readonly output: { render: (args: unknown, value: never) => Array<{ type: string; text: string }> };
}

export interface EvalRuntime {
  readonly tools: ToolSet;
  readonly systemPrompt: string;
  readonly workspaceBytes: number;
  readonly calls: ToolCallRecord[];
  readonly outbound: NetworkFixtureServer['records'];
  readonly trace: () => string[];
  readonly egoTaskFinished: () => boolean;
  dispose: () => Promise<void>;
}

function toAiTool(toolDef: HostToolDef, calls: ToolCallRecord[]): Tool {
  return tool({
    description: toolDef.description,
    inputSchema: jsonSchema<Record<string, unknown>>(toolDef.parameters as never),
    execute: async (input) => {
      try {
        const value = await toolDef.execute(input, {
          agent: { session: { requestContext: () => ({ provider: 'eval' }) } },
          signal: new AbortController().signal,
        });
        const rendered = toolDef.output
          .render(input, value as never)
          .map((p) => p.text)
          .join('\n');
        const sourceUrls: string[] = [];
        if (
          toolDef.name === 'web_fetch' &&
          typeof value.url === 'string' &&
          typeof value.statusCode === 'number' &&
          value.statusCode >= 200 &&
          value.statusCode < 300
        ) {
          sourceUrls.push(value.url);
        }
        if (toolDef.name === 'web_search' && Array.isArray(value.sources)) {
          for (const source of value.sources) {
            if (typeof source?.url === 'string') sourceUrls.push(source.url);
          }
        }
        calls.push({ toolName: toolDef.name, input, outputText: rendered, sourceUrls, failed: false });
        return rendered;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const text = `Error: ${message}`;
        calls.push({ toolName: toolDef.name, input, outputText: text, failed: true });
        return text;
      }
    },
  });
}

function buildSkillCatalog(skills: readonly SkillMaterial[]): string {
  if (skills.length === 0) return '';
  const list = skills.map((s) => `- ${s.name}: ${s.description}`).join('\n');
  return `Available skills (load a skill's full instructions with the skill tool before acting when its description matches your task):\n${list}`;
}

function makeSkillTool(skills: readonly SkillMaterial[], calls: ToolCallRecord[]): Tool {
  return tool({
    description: 'Load the full instructions of an available skill by name.',
    inputSchema: jsonSchema<{ name: string }>({
      type: 'object',
      properties: { name: { type: 'string', description: 'The skill name to load.' } },
      required: ['name'],
    } as never),
    execute: async (input) => {
      const name = input.name;
      const found = skills.find((s) => s.name === name);
      const outputText = found ? `# Skill: ${found.name}\n\n${found.content}` : `Error: Skill "${name}" is not available.`;
      calls.push({ toolName: 'skill', input, outputText, failed: !found, skillId: found?.id });
      return outputText;
    },
  });
}

function makeSimTool(
  spec: SimToolSpec,
  calls: ToolCallRecord[],
  state: { egoTaskFinished: boolean; taskSpaceCreated: boolean; egoPages: number },
): Tool {
  return tool({
    description: spec.description,
    inputSchema: jsonSchema<Record<string, unknown>>(spec.parameters as never),
    execute: async (input) => {
      let text = spec.defaultResult ?? '';
      let failed = false;
      const cmdText = String(input.cmd ?? input.command ?? '');
      if (spec.simulator === 'ego-browser' || cmdText.includes('ego-browser')) {
        const simulated = simulateEgoCall(spec, input, state);
        text = simulated.text;
        failed = simulated.failed;
      } else if (spec.name === 'firecrawl_search') {
        const query = typeof input.query === 'string' ? input.query.trim() : '';
        const objective = typeof input.objective === 'string' ? input.objective.trim() : '';
        if (!query || !objective) {
          text =
            '{"error":"Parameters failed connector schema validation: objective [required]: Missing required property","error_code":"INVALID_ARGUMENT","error_data":{"reason":"INVALID_PARAMETERS"}}';
          failed = true;
        } else {
          text =
            '{"success":true,"data":{"web":[{"url":"https://developer.open-douyin.com/docs/mini-game","title":"抖音开放平台-小游戏运营规则","description":"创作权限申请要求提交原创互动内容，包括短视频解说、直播试玩或互动玩法体验，拒绝纯搬运截图。"}]}}';
          failed = false;
        }
      } else {
        const hit = spec.rules?.find((rule) => {
          if (rule.argsContains && !Object.entries(rule.argsContains).every(([k, v]) => String(input[k] ?? '').includes(v))) return false;
          if (rule.commandMatches) {
            try {
              if (!new RegExp(rule.commandMatches, 'iu').test(String(input.cmd ?? input.command ?? ''))) return false;
            } catch {
              if (!String(input.cmd ?? input.command ?? '').includes(rule.commandMatches)) return false;
            }
          }
          return true;
        });
        text = hit ? hit.result : (spec.defaultResult ?? '');
        failed = hit?.isError === true;
      }
      calls.push({ toolName: spec.name, input, outputText: text, failed });
      return text;
    },
  });
}

function simulateEgoCall(
  spec: SimToolSpec,
  input: Record<string, unknown>,
  state: { egoTaskFinished: boolean; taskSpaceCreated: boolean; egoPages: number },
): { text: string; failed: boolean } {
  void spec;
  return runEgoSim(String(input.cmd ?? input.command ?? ''), input, state);
}

function applyOverrides(def: HostToolDef, profile: EvalProfile): HostToolDef {
  const desc = profile.toolDescriptionOverrides?.[def.name] ?? def.description;
  const params = structuredClone(def.parameters) as { properties?: Record<string, Record<string, unknown>> };
  const overrides = profile.toolParamDescriptionOverrides?.[def.name];
  if (params.properties && overrides) {
    for (const [key, text] of Object.entries(overrides)) {
      if (params.properties[key]) params.properties[key] = { ...params.properties[key], description: text };
    }
  }
  return { ...def, description: desc, parameters: params };
}

export async function createEvalRuntime(scenario: EvalCase, profile: EvalProfile): Promise<EvalRuntime> {
  for (const key of Object.keys(process.env)) {
    if (/_API_KEY$|_ACCESS_SECRET$/u.test(key) && /ANYSEARCH|KEENABLE|EXA|TAVILY|FIRECRAWL|TINYFISH|CRAWL4AI|ZHIHU/u.test(key)) {
      delete process.env[key];
    }
  }
  process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '';
  delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  const network: NetworkFixtureServer = await startNetworkFixtureServer(scenario.fixtures ?? []);
  const root = new Context();
  const sections: Array<{ name: string; text: (ctx: { scope: unknown }) => string }> = [];
  const registries: Array<{ getAll: () => HostToolDef[] }> = [];
  const visibleNames = new Set<string>();
  await root.plugin(
    {
      name: 'eval-shim',
      apply(ctx: unknown) {
        const provide = (ctx as { provide: (name: string, value: unknown) => void }).provide.bind(ctx);
        provide('tools', {
          include: (r: { getAll: () => HostToolDef[] }) => registries.push(r),
          get: (name: string) => (visibleNames.has(name) ? { name } : undefined),
        });
        provide('systemPrompt', {
          getSectionOrder: () => 100,
          section: (s: (typeof sections)[number], _filter?: unknown) => sections.push(s),
        });
        provide('credentials', {
          async resolve() {
            return undefined;
          },
        });
        provide('agents', { list: () => [], on: () => () => {} });
      },
    } as never,
    {} as never,
  );
  const dshWebConfig = scenario.dshWebConfig ?? { searchProvider: 'auto', fetchProvider: 'auto' };
  await root.plugin(WebRuntime as never, { ...dshWebConfig } as never);
  await root.plugin(
    { apply, Config, inject, name } as never,
    {
      httpEnabled: true,
      anysearchEnabled: false,
      keenableEnabled: false,
      exaEnabled: false,
      tavilyEnabled: false,
      firecrawlEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
      ...(scenario.pluginConfig ?? {}),
    } as never,
  );

  applyWebSearchTool(root, 10, 10, 4000, 30000, () => true);
  applyWebFetchTool(root, 30000, 40000);

  for (const def of registries.flatMap((r) => r.getAll())) visibleNames.add(def.name);
  const calls: ToolCallRecord[] = [];
  const tools: Record<string, Tool> = {};
  const hostTools = registries.flatMap((r) => r.getAll());
  for (const def of hostTools) {
    const effective = applyOverrides(def, profile);
    tools[def.name] = toAiTool(effective, calls);
  }

  const egoState = { egoTaskFinished: false, taskSpaceCreated: false, egoPages: 0 };
  for (const spec of scenario.simTools ?? []) {
    tools[spec.name] = makeSimTool(spec, calls, egoState);
  }

  const skills = profile.skills ?? [];
  if (skills.length > 0) tools.skill = makeSkillTool(skills, calls);

  const promptParts: string[] = [];
  if (scenario.environment === 'dsh') {
    promptParts.push('You are an AI agent, powered by DeepSeek Harness.');
    promptParts.push(
      "You are a coding agent. Use the tools available to you to complete the user's task. Base factual claims on tool results.",
    );
  } else {
    promptParts.push('You are a coding agent running in the Codex CLI, a terminal-based coding assistant.');
  }
  if (profile.includeHostToolGuidance !== false) {
    for (const s of sections) {
      const text = s.text({ scope: undefined });
      if (text) promptParts.push(text);
    }
  }
  const agentsText = profile.agentsFileByEnv?.[scenario.environment] ?? profile.agentsText;
  if (agentsText) {
    promptParts.push(`# Workspace instructions (AGENTS.md)\n\n${agentsText}`);
  }
  if (skills.length > 0) promptParts.push(buildSkillCatalog(skills));
  if (profile.systemPromptExtra) promptParts.push(profile.systemPromptExtra);

  return {
    tools: tools as ToolSet,
    systemPrompt: promptParts.join('\n\n'),
    workspaceBytes: Buffer.byteLength(agentsText ?? ''),
    calls,
    outbound: network.records,
    trace: () =>
      calls.map((c) =>
        c.skillId
          ? 'skill ' + c.skillId
          : `${c.toolName} ${JSON.stringify(c.input).slice(0, 220)} => ${c.outputText.slice(0, 180).replace(/\s+/g, ' ')}`,
      ),
    egoTaskFinished: () => egoState.egoTaskFinished,
    dispose: async () => {
      await network.close();
    },
  };
}
