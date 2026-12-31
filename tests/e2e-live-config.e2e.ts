import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { expect, test } from 'e2e';
import {
  DEFAULT_MAGPIE_MODEL,
  buildHostForwardEnv,
  desktopAppUrl,
  localAgents,
  modelPatchYaml,
  ownsActivePointer,
  resolveMagpieConnection,
} from '../config/e2e-agent.ts';

const root = resolve(import.meta.dirname, '..');
const script = join(root, 'scripts/e2e-live.ts');

function runCli(args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    env: { ...process.env, MAGPIE_API_KEY: '', ...env },
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function expectThrowsMessage(run: () => unknown, pattern: RegExp): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught instanceof Error ? caught.message : '').toMatch(pattern);
}

test.describe('E2E magpie 模型与隔离宿主配置', { platforms: ['node'], tags: ['e2e-cli'] }, () => {
  test('默认模型固定为 magpie 网关 auto/minimax-m3.1-flash，并支持显式覆盖与非法端口报错修法', () => {
    expect(resolveMagpieConnection({}, {})).toEqual({
      port: 3425,
      baseURL: 'http://127.0.0.1:3425/v1',
      model: DEFAULT_MAGPIE_MODEL,
    });
    expect(DEFAULT_MAGPIE_MODEL).toBe('auto/minimax-m3.1-flash');
    expect(resolveMagpieConnection({ E2E_MAGPIE_PORT: '13425' }, { E2E_MAGPIE_PORT: '23425', E2E_MAGPIE_MODEL: 'x' })).toMatchObject({
      port: 13425,
    });
    expect(resolveMagpieConnection({}, { E2E_MAGPIE_MODEL: 'custom/model' }).model).toBe('custom/model');
    expectThrowsMessage(() => resolveMagpieConnection({ E2E_MAGPIE_PORT: '0' }), /修法/u);
    expectThrowsMessage(() => resolveMagpieConnection({ E2E_MAGPIE_PORT: 'abc' }), /E2E_MAGPIE_PORT/u);
  });

  test('普通确定性运行与 CI 不暴露外部模型，只有 live/record/explore/mcp 显式入口启用模型', () => {
    const missing = join(tmpdir(), `no-such-env-${Date.now()}.env`);
    const base = { CI: 'false', MAGPIE_API_KEY: 'synthetic-magpie-key-value' };
    expect(localAgents(base, missing, ['run'])).toEqual({});
    expect(localAgents({ ...base, CI: 'true' }, missing, ['explore'])).toEqual({});
    expect(Object.keys(localAgents(base, missing, ['explore']))).toEqual(['default']);
    expect(Object.keys(localAgents(base, missing, ['mcp']))).toEqual(['default']);
    expect(Object.keys(localAgents({ ...base, DSH_E2E_AGENT: 'live' }, missing, ['run']))).toEqual(['default']);
    expect(Object.keys(localAgents({ ...base, DSH_E2E_AGENT: 'record' }, missing, ['run']))).toEqual(['default']);
    expect(localAgents(base, missing, ['run', '--grep', 'mcp'])).toEqual({});
    expect(localAgents(base, missing, ['run', 'tests/explore-helper.e2e.ts'])).toEqual({});
    expect(localAgents(base, missing, ['run', '--config', 'explore.config.ts'])).toEqual({});
  });

  test('live 模型请求会把会话 token 与本地路径脱敏后才发往网关', async () => {
    const sessionDir = mkdtempSync(join(tmpdir(), 'e2e-agent-token-'));
    const token = 'synthetic-session-token-123456';
    const sessionPath = join(sessionDir, 'session.json');
    writeFileSync(
      sessionPath,
      JSON.stringify({
        loginUrl: `http://127.0.0.1:19437/?token=${token}`,
        origin: 'http://127.0.0.1:19437',
        profileDir: join(sessionDir, 'profile'),
      }),
    );
    const received: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-1',
            object: 'chat.completion',
            created: 0,
            model: DEFAULT_MAGPIE_MODEL,
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('server address unavailable');
    const previousSession = process.env.DSH_E2E_SESSION_FILE;
    process.env.DSH_E2E_SESSION_FILE = sessionPath;
    try {
      const agents = localAgents(
        { CI: 'false', MAGPIE_API_KEY: 'synthetic-key', DSH_E2E_AGENT: 'live', E2E_MAGPIE_PORT: String(address.port) },
        join(sessionDir, 'missing.env'),
      );
      const model = agents.default?.model;
      expect(model).toBeDefined();
      if (!model) throw new Error('default model missing');
      await model.doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: `open http://127.0.0.1:19437/?token=${token} under ${root}` }] }],
      } as never);
      expect(received).toHaveLength(1);
      expect(received[0]).not.toContain(token);
      expect(received[0]).not.toContain(root);
      expect(received[0]).toContain('[session]');
    } finally {
      if (previousSession === undefined) delete process.env.DSH_E2E_SESSION_FILE;
      else process.env.DSH_E2E_SESSION_FILE = previousSession;
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      rmSync(sessionDir, { recursive: true, force: true });
    }
  });

  test('desktop 目标只在合法临时隔离会话存在时采用其回环 origin，其余回退默认端口', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-desktop-url-'));
    try {
      const missingEnv = { DSH_E2E_SESSION_FILE: join(dir, 'absent.json') };
      expect(desktopAppUrl(missingEnv)).toBe('http://127.0.0.1:19317');
      const sessionFile = join(dir, 'session.json');
      writeFileSync(
        sessionFile,
        JSON.stringify({
          loginUrl: 'http://127.0.0.1:19445/?token=abc',
          origin: 'http://127.0.0.1:19445',
          profileDir: join(dir, 'profile'),
        }),
      );
      expect(desktopAppUrl({ DSH_E2E_SESSION_FILE: sessionFile }, ['run'])).toBe('http://127.0.0.1:19317');
      expect(desktopAppUrl({ DSH_E2E_SESSION_FILE: sessionFile }, ['mcp'])).toBe('http://127.0.0.1:19445');
      expect(desktopAppUrl({ DSH_E2E_SESSION_FILE: sessionFile, DSH_E2E_AGENT: 'live' }, ['run'])).toBe('http://127.0.0.1:19445');
      writeFileSync(
        sessionFile,
        JSON.stringify({ loginUrl: 'http://example.com/?token=abc', origin: 'http://example.com', profileDir: join(dir, 'p') }),
      );
      expect(desktopAppUrl({ DSH_E2E_SESSION_FILE: sessionFile }, ['mcp'])).toBe('http://127.0.0.1:19317');
      writeFileSync(
        sessionFile,
        JSON.stringify({
          loginUrl: 'http://127.0.0.1:19445/?token=abc',
          origin: 'http://127.0.0.1:19445',
          profileDir: process.env.SystemRoot || 'C:\\Windows',
        }),
      );
      expect(desktopAppUrl({ DSH_E2E_SESSION_FILE: sessionFile }, ['mcp'])).toBe('http://127.0.0.1:19317');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('magpie 模型 patch 指向回环网关、声明凭据引用且不写入密钥值', () => {
    const secret = 'synthetic-super-secret-magpie-key';
    const text = modelPatchYaml({
      model: 'magpie',
      modelId: DEFAULT_MAGPIE_MODEL,
      baseURL: 'http://127.0.0.1:3425/v1',
      searchProviders: ['anysearch', 'tavily'],
    });
    expect(text).not.toContain(secret);
    const doc = parse(text) as Array<{ id: string; config: Record<string, unknown> }>;
    const llm = doc.find((entry) => entry.id === 'llm-pi-ai');
    expect(llm).toBeDefined();
    const provider = ((llm as { config: Record<string, unknown> }).config.providers as Record<string, Record<string, unknown>>)[
      'magpie-e2e'
    ];
    expect(provider.baseURL).toBe('http://127.0.0.1:3425/v1');
    expect(provider.apiKeyEnv).toBe('MAGPIE_API_KEY');
    expect((provider.models as Array<{ id: string }>)[0]?.id).toBe(DEFAULT_MAGPIE_MODEL);
    const agentDefault = doc.find((entry) => entry.id === 'agent-default-model');
    expect(agentDefault?.config).toMatchObject({ provider: 'magpie-e2e', model: DEFAULT_MAGPIE_MODEL });
    const router = doc.find((entry) => entry.id === 'web-search-router');
    expect(router?.config).toMatchObject({ fastPrimaryProvider: 'anysearch', defaultSearchOrder: 'anysearch,tavily' });
    expectThrowsMessage(
      () => modelPatchYaml({ model: 'magpie', modelId: DEFAULT_MAGPIE_MODEL, baseURL: 'https://evil.example/v1', searchProviders: [] }),
      /回环/u,
    );
  });

  test('旧断点脚本 e2e-inspect.ts 已删除，统一入口 e2e-live.ts 通过 CLI 校验参数与凭据门禁', () => {
    expect(existsSync(join(root, 'scripts/e2e-inspect.ts'))).toBe(false);
    const mock = runCli(['--preflight']);
    expect(mock.code, mock.stderr).toBe(0);
    expect(mock.stdout.trim()).toBe('preflight ok mode=mock port=19437 model=e2e-mock-model search=default credentialKeys=none');

    const noKey = runCli(['--model', 'magpie', '--preflight']);
    expect(noKey.code).toBe(1);
    expect(noKey.stderr).toContain('MAGPIE_API_KEY');
    expect(noKey.stderr).toContain('修法');
    const secret = 'synthetic-preflight-secret-abcdef';
    const tavilySecret = 'synthetic-tavily-secret-xyz';
    const ok = runCli(['--model', 'magpie', '--search', 'anysearch', '--preflight'], {
      MAGPIE_API_KEY: secret,
      TAVILY_API_KEY: tavilySecret,
      ANYSEARCH_API_KEY: 'synthetic-anysearch-secret',
    });
    expect(ok.code, ok.stderr).toBe(0);
    expect(ok.stdout).toContain(`model=${DEFAULT_MAGPIE_MODEL}`);
    expect(ok.stdout).toContain('search=anysearch');
    expect(ok.stdout + ok.stderr).not.toContain(secret);
    expect(ok.stdout + ok.stderr).not.toContain(tavilySecret);
    const forwardedLine = runCli(['--model', 'magpie', '--search', 'anysearch', '--preflight'], {
      MAGPIE_API_KEY: secret,
      TAVILY_API_KEY: tavilySecret,
      ANYSEARCH_API_KEY: 'synthetic-anysearch-key',
    }).stdout.trim();
    expect(forwardedLine.endsWith('credentialKeys=ANYSEARCH_API_KEY,MAGPIE_API_KEY')).toBe(true);
    const mockWithEnv = runCli(['--preflight'], { ANYSEARCH_API_KEY: 'synthetic-anysearch-key', TAVILY_API_KEY: tavilySecret });
    expect(mockWithEnv.stdout).toContain('credentialKeys=none');

    for (const args of [
      ['--model', 'bad', '--preflight'],
      ['--port', '80', '--preflight'],
      ['--slot', '1', '--preflight'],
      ['--search', '../bad', '--preflight'],
    ]) {
      const bad = runCli(args);
      expect(bad.code, `${args.join(' ')} must fail`).toBe(1);
      expect((bad.stdout + bad.stderr).length).toBeLessThan(600);
    }
  });

  test('隔离宿主凭据转发把白名单内的凭据值真实传给验证进程，非白名单与环境残留被剔除', () => {
    const base = { PATH: 'x', MAGPIE_API_KEY: 'must-be-cleared', OTHER_SECRET: 'keep' };
    const env = buildHostForwardEnv(
      base,
      { MAGPIE_API_KEY: ' magpie-secret-value ', ANYSEARCH_API_KEY: 'anysearch-value', UNLISTED_API_KEY: 'not-allowed' },
      ['MAGPIE_API_KEY'],
    );
    expect(env.MAGPIE_API_KEY).toBe('magpie-secret-value');
    expect(env.DSH_E2E_FORWARD_KEYS).toBe('MAGPIE_API_KEY');
    expect('ANYSEARCH_API_KEY' in env).toBe(false);
    expect('UNLISTED_API_KEY' in env).toBe(false);
    expect(env.OTHER_SECRET).toBe('keep');

    const probeDir = mkdtempSync(join(tmpdir(), 'e2e-host-spawn-probe-'));
    const capturePath = join(probeDir, 'capture.json');
    const probeScript = join(probeDir, 'probe.mjs');
    const scriptUrl = pathToFileURL(join(root, 'scripts/e2e-host.ts')).href;
    writeFileSync(
      probeScript,
      [
        "import cp from 'node:child_process';",
        "import { syncBuiltinESMExports } from 'node:module';",
        "import { mkdirSync, writeFileSync, existsSync } from 'node:fs';",
        "import { join } from 'node:path';",
        "import { tmpdir } from 'node:os';",
        "import { EventEmitter } from 'node:events';",
        `const capturePath = ${JSON.stringify(capturePath)};`,
        'const captured = [];',
        'const origSpawn = cp.spawn;',
        'cp.spawn = (command, args, options) => {',
        '  const s = (args || []).map(String);',
        '  if (s.some(a => /verify-live\\.ts$/u.test(a))) {',
        '    captured.push({ args: s, env: options.env });',
        '    writeFileSync(capturePath, JSON.stringify(captured));',
        "    const claimIdx = s.indexOf('--claim');",
        '    if (claimIdx >= 0) {',
        '      const claim = s[claimIdx + 1];',
        '      const sessionDir = join(tmpdir(), "dsh-reach-verify", claim);',
        '      mkdirSync(sessionDir, { recursive: true });',
        '      writeFileSync(join(sessionDir, "session.json"), JSON.stringify({ origin: "http://127.0.0.1:19991", loginUrl: "http://127.0.0.1:19991/?token=probe", pid: 999999 }));',
        '    }',
        '    const ee = new EventEmitter();',
        '    queueMicrotask(() => ee.emit("close", s.includes("--teardown") ? Number(process.env.PROBE_TEARDOWN_EXIT || 0) : 2));',
        '    return ee;',
        '  }',
        '  return origSpawn(command, args, options);',
        '};',
        'syncBuiltinESMExports();',
        `const { startIsolatedHost } = await import(${JSON.stringify(scriptUrl)});`,
        `const publicSessionPath = join(${JSON.stringify(probeDir)}, "public-session.json");`,
        'process.env.MAGPIE_API_KEY = "ambient-must-not-leak";',
        'const host = await startIsolatedHost({',
        '  slot: 61, modelPort: 19992, packagePath: "/tmp/fake.tgz", publicSessionPath,',
        '  hostCredentialEnv: { MAGPIE_API_KEY: "forwarded-explicit-secret" },',
        '  forwardEnvKeys: ["MAGPIE_API_KEY"],',
        '});',
        'process.env.PROBE_TEARDOWN_EXIT = "1";',
        'let stopFailed = false;',
        'try { await host.stop(); } catch { stopFailed = true; }',
        'console.log(JSON.stringify({ stopFailed, sessionKept: existsSync(publicSessionPath) }));',
      ].join('\n'),
      'utf8',
    );
    try {
      const r = spawnSync(process.execPath, [probeScript], { cwd: root, encoding: 'utf8', timeout: 30_000 });
      expect(r.status, (r.stdout ?? '') + (r.stderr ?? '')).toBe(0);
      const summary = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '{}') as {
        stopFailed: boolean;
        sessionKept: boolean;
      };
      expect(summary.stopFailed, 'teardown 非 0 必须报错').toBe(true);
      expect(summary.sessionKept, 'teardown 失败时必须保留会话清理句柄').toBe(true);
      const captured = JSON.parse(readFileSync(capturePath, 'utf8')) as Array<{ env: Record<string, string> }>;
      expect(captured[0]?.env.MAGPIE_API_KEY).toBe('forwarded-explicit-secret');
      expect(captured[0]?.env.DSH_E2E_FORWARD_KEYS).toBe('MAGPIE_API_KEY');
      expect(captured[1]?.env.MAGPIE_API_KEY).toBe('forwarded-explicit-secret');
      const artifactDir = join(tmpdir(), 'dsh-reach-verify', `agent-e2e-s61-${r.pid}`);
      rmSync(artifactDir, { recursive: true, force: true });
    } finally {
      rmSync(probeDir, { recursive: true, force: true });
    }
  });

  test('多槽位活动指针只允许所有者实例在退出时删除，且拒绝 .e2e 外路径', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-pointer-owner-'));
    const pointerPath = join(dir, 'pointer.json');
    const a = join(dir, 'a-session.json');
    const b = join(dir, 'b-session.json');
    writeFileSync(a, '{}');
    writeFileSync(b, '{}');
    try {
      writeFileSync(pointerPath, JSON.stringify({ sessionFile: b }));
      expect(ownsActivePointer(pointerPath, a)).toBe(false);
      expect(ownsActivePointer(pointerPath, b)).toBe(true);
      expect(ownsActivePointer(join(dir, 'missing-pointer.json'), b)).toBe(false);
      const fakeRoot = join(dir, 'project');
      mkdirSync(join(fakeRoot, '.e2e'), { recursive: true });
      const outsideSession = join(fakeRoot, 'outside-session.json');
      writeFileSync(
        outsideSession,
        JSON.stringify({
          loginUrl: 'http://127.0.0.1:19999/?token=outside',
          origin: 'http://127.0.0.1:19999',
          profileDir: join(tmpdir(), 'outside-profile'),
        }),
      );
      writeFileSync(join(fakeRoot, '.e2e/active-live-session.json'), JSON.stringify({ sessionFile: outsideSession }));
      expect(desktopAppUrl({}, ['mcp'], fakeRoot)).toBe('http://127.0.0.1:19317');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
