import { createServer } from 'node:http';

type ModelMessage = Record<string, unknown>;
type ModelRequest = {
  model: string;
  tools: string[];
  system: string[];
  roles: string[];
  stream: boolean;
};
export type MockModel = {
  origin: string;
  requests: ModelRequest[];
  close: () => Promise<void>;
};

export type MockToolCall = { name: 'web_fetch' | 'web_search'; arguments: Record<string, unknown> };

export type MockScenario = {
  match: string;
  calls: MockToolCall[];
};

function record(value: unknown): ModelMessage | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const result: ModelMessage = {};
  for (const [key, entry] of Object.entries(value)) result[key] = entry;
  return result;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      const value = record(part)?.text;
      return typeof value === 'string' ? value : '';
    })
    .filter(Boolean)
    .join(' ');
}

function userTask(messages: unknown[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = record(messages[index]);
    if (message?.role !== 'user') continue;
    const text = textOf(message.content);
    if (text.includes('web_fetch') || text.includes('web_search')) return text;
  }
  return '';
}

function toolContent(messages: unknown[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = record(messages[index]);
    if (message?.role === 'tool') return textOf(message.content);
  }
  return '';
}

function finalContent(content: string): string {
  if (content.includes('private or reserved address')) {
    return '请求未成功。目标是私有或保留地址，web_fetch 已在发出请求前拦截。';
  }
  if (content.includes('WEB_BLOCKED_URL') || content.includes('Error:')) {
    return '工具调用返回了错误，未成功获取目标内容。';
  }
  if (content.includes('HTTP 200') && content.includes('satisfies')) {
    return '已通过 web_fetch 获取 TypeScript 4.9 发行说明（HTTP 200）。satisfies 会检查表达式是否匹配类型，同时保留更具体的类型。来源：TypeScript 4.9 发行说明。';
  }
  if (content.includes('Sources:')) {
    return '我使用 web_search 查询了 TypeScript satisfies operator official documentation。前三个 HTTPS 来源是 TypeScript 4.9 文档、TypeScript 4.9 发布公告和 JSDoc Reference，均包含 satisfies 的相关说明。';
  }
  return '工具返回了意外内容，不能判定成功。';
}

function toolCall(task: string, scenarios: readonly MockScenario[]): { name: string; arguments: string } {
  for (const scenario of scenarios) {
    if (!task.includes(scenario.match)) continue;
    const first = scenario.calls[0];
    if (first !== undefined) {
      return { name: first.name, arguments: JSON.stringify(first.arguments) };
    }
  }
  if (task.includes('web_search')) {
    return {
      name: 'web_search',
      arguments: JSON.stringify({
        queries: ['site:typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html satisfies operator'],
        maxResults: 3,
      }),
    };
  }
  return {
    name: 'web_fetch',
    arguments: JSON.stringify({
      url: task.includes('127.0.0.1')
        ? 'http://127.0.0.1:1/'
        : 'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html',
    }),
  };
}

function responseFor(body: ModelMessage, index: number, scenarios: readonly MockScenario[]): ModelMessage {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const model = typeof body.model === 'string' ? body.model : 'e2e-mock-model';
  if (tools.length === 0) {
    return {
      id: `chatcmpl-${index}`,
      object: 'chat.completion',
      created: 0,
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'E2E' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
  }
  const content = toolContent(messages);
  const task = userTask(messages);
  const scenario = scenarios.find((entry) => task.includes(entry.match));
  const completedCalls = messages.filter((message) => record(message)?.role === 'tool').length;
  const nextCall = scenario?.calls[completedCalls];
  if (content !== '' && nextCall === undefined) {
    return {
      id: `chatcmpl-${index}`,
      object: 'chat.completion',
      created: 0,
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: finalContent(content) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
  }
  const direct =
    nextCall === undefined ? toolCall(task, scenarios) : { name: nextCall.name, arguments: JSON.stringify(nextCall.arguments) };
  const names = tools.map((entry) => record(record(entry)?.function)?.name);
  const call =
    !names.includes(direct.name) && names.includes('run_code')
      ? {
          name: 'run_code',
          arguments: JSON.stringify({
            description: direct.name,
            code: `inspect(await tools[${JSON.stringify(direct.name)}](${direct.arguments}))`,
          }),
        }
      : direct;
  return {
    id: `chatcmpl-${index}`,
    object: 'chat.completion',
    created: 0,
    model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: `call_${index}`, type: 'function', function: call }],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

function streamChunks(response: ModelMessage): ModelMessage[] {
  const first = record(Array.isArray(response.choices) ? response.choices[0] : undefined);
  const message = record(first?.message);
  const finish = typeof first?.finish_reason === 'string' ? first.finish_reason : 'stop';
  const deltas: ModelMessage[] = [{ role: 'assistant', content: message?.content }];
  const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  for (const [index, call] of calls.entries()) {
    const entry = record(call);
    const fn = record(entry?.function);
    deltas.push({
      tool_calls: [
        {
          index,
          id: entry?.id,
          type: 'function',
          function: { name: fn?.name, arguments: fn?.arguments },
        },
      ],
    });
  }
  return deltas.map((delta, index) => ({
    id: response.id,
    object: 'chat.completion.chunk',
    created: 0,
    model: response.model,
    choices: [{ index: 0, delta, finish_reason: index === deltas.length - 1 ? finish : null }],
  }));
}

function writeJson(response: import('node:http').ServerResponse, value: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

export async function startMockModel(scenarios: readonly MockScenario[] = []): Promise<MockModel> {
  const listenPort = process.env.MOCK_MODEL_PORT === undefined ? 0 : Number(process.env.MOCK_MODEL_PORT);
  const requests: ModelRequest[] = [];
  const listener = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404);
      response.end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      if (body === undefined) throw new Error('invalid model request');
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const tools = Array.isArray(body.tools) ? body.tools : [];
      requests.push({
        model: typeof body.model === 'string' ? body.model : '',
        tools: tools.flatMap((entry) => {
          const fn = record(record(entry)?.function);
          return typeof fn?.name === 'string' ? [fn.name] : [];
        }),
        system: messages
          .filter((message) => {
            const role = record(message)?.role;
            return role === 'system' || role === 'developer';
          })
          .map((message) => textOf(message.content))
          .filter((text) => text.length > 0),
        roles: messages.flatMap((message) => {
          const role = record(message)?.role;
          return typeof role === 'string' ? [role] : [];
        }),
        stream: body.stream === true,
      });
      const result = responseFor(body, requests.length, scenarios);
      if (body.stream === true) {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        for (const chunk of streamChunks(result)) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        response.end('data: [DONE]\n\n');
      } else {
        writeJson(response, result);
      }
    } catch {
      response.writeHead(400);
      response.end('invalid model request');
    }
  });
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(listenPort, '127.0.0.1', () => {
      listener.off('error', reject);
      resolve();
    });
  });
  const address = listener.address();
  if (address === null || typeof address === 'string') throw new Error('mock model has no port');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        listener.closeAllConnections();
        listener.close((error) => (error === undefined ? resolve() : reject(error)));
      }),
  };
}
