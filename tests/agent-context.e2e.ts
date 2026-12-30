import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Screen } from 'e2e';
import { dismissDialogs } from './support/dsh.ts';

test.describe('开发指令与离线评测的边界', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('离线查看逻辑测试命令不依赖 pnpm 或 Corepack 缓存', () => {
    const root = mkdtempSync(join(tmpdir(), 'reach-offline-'));
    try {
      const runner = join(import.meta.dirname, '../scripts/e2e-run.ts');
      const result = spawnSync(process.execPath, [runner, '--target', 'logic', '--help'], {
        cwd: root,
        env: { ...process.env, PNPM_BIN: join(root, 'missing-pnpm'), COREPACK_ENABLE_NETWORK: '0', COREPACK_HOME: root },
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('--target');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('逻辑测试隔离放行回环解析并阻止自定义解析返回的非回环地址', () => {
    const root = mkdtempSync(join(tmpdir(), 'reach-network-guard-'));
    const log = join(root, 'network.jsonl');
    const module = pathToFileURL(join(import.meta.dirname, 'support/logic-network.ts')).href;
    const probe = `
      import net from 'node:net';
      const { isolateLogicWorker } = await import(process.env.REACH_NETWORK_MODULE);
      isolateLogicWorker(process.env.REACH_NETWORK_LOG);
      const allowed = await new Promise((resolve, reject) => {
        const server = net.createServer(socket => socket.end());
        server.listen(0, '127.0.0.1', () => {
          const port = server.address().port;
          const socket = net.connect({
            host: 'localhost',
            port,
            lookup(_hostname, options, callback) {
              callback(null, options.all ? [{ address: '127.0.0.1', family: 4 }] : '127.0.0.1', 4);
            },
          });
          socket.once('connect', () => {
            socket.end();
            server.close(() => resolve(true));
          });
          socket.once('error', reject);
        });
      });
      const blocked = await new Promise(resolve => {
        const socket = net.connect({
          host: 'localhost',
          port: 9,
          lookup(_hostname, options, callback) {
            callback(null, options.all ? [{ address: 'not-an-ip', family: 4 }] : 'not-an-ip', 4);
          },
        });
        socket.once('error', error => resolve(error.message));
      });
      console.log(allowed, blocked);
    `;
    try {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
        cwd: root,
        env: { ...process.env, REACH_NETWORK_LOG: log, REACH_NETWORK_MODULE: module },
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('true Offline logic test blocked a non-loopback tcp request');
      expect(readFileSync(log, 'utf8')).toContain('"kind":"external"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('对话框关闭后在模式按钮或任务输入框任一可见时完成就绪判断', async () => {
    const calls: string[] = [];
    type FakeLocator = {
      isVisible: () => Promise<boolean>;
      first: () => FakeLocator;
      or: (other: FakeLocator) => { isVisible: () => Promise<boolean> };
    };
    const makeLocator = (name: string, visible: () => boolean): FakeLocator => {
      const locator = {
        isVisible: async () => {
          calls.push(name);
          return visible();
        },
        first: () => locator,
        or(other: ReturnType<typeof makeLocator>) {
          return {
            isVisible: async () => {
              const own = await locator.isVisible();
              return own || (await other.isVisible());
            },
          };
        },
      };
      return locator;
    };
    const screenWith = (presetVisible: boolean, inputVisible: boolean, dialogVisible: boolean) =>
      ({
        getByRole(role: string, options?: { name?: RegExp }) {
          const label = options?.name?.source ?? '';
          if (label.includes('预览版说明')) {
            return makeLocator('preview', () => dialogVisible);
          }
          if (label.includes('开始使用') || label.includes('添加一个 API Key')) return makeLocator('other-dialog', () => false);
          if (label.includes('标准模式')) return makeLocator('preset', () => presetVisible);
          if (label.includes('描述你想要构建的内容')) return makeLocator('input', () => inputVisible);
          return makeLocator('other', () => false);
        },
      }) as unknown as Screen;

    const presetOnly = screenWith(true, false, false);
    await dismissDialogs(presetOnly);
    calls.length = 0;
    await dismissDialogs(screenWith(false, true, false));
    expect(calls.filter((name) => name === 'input').length).toBeLessThan(10);
    expect(calls[0]).toBe('preview');
    expect(calls.at(-1)).toBe('input');
    expect(calls.length).toBeLessThan(15);
    calls.length = 0;
    const originalSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((callback: (...args: unknown[]) => void, ...args: unknown[]) => {
      void args;
      queueMicrotask(() => callback());
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    try {
      await dismissDialogs(screenWith(false, false, false));
    } finally {
      globalThis.setTimeout = originalSetTimeout;
    }
    expect(calls.filter((name) => name === 'preview')).toHaveLength(150);
    expect(calls.filter((name) => name === 'input').length).toBeLessThanOrEqual(150);
  });
});
