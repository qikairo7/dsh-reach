import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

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
});
