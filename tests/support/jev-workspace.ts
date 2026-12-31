import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
export const e2eCli = join(root, 'node_modules/e2e/dist/cli/bin.js');

function put(cwd: string, path: string, contents: string) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

export function createJevWorkspace(decisionIntercept: string, files: Readonly<Record<string, string>>) {
  const cwd = mkdtempSync(join(tmpdir(), 'reach-jev-'));
  try {
    for (const path of ['e2e.config.ts', 'config/jev.ts', 'config/e2e-agent.ts', 'tests/support/logic-network.ts']) {
      const file = join(cwd, path);
      mkdirSync(dirname(file), { recursive: true });
      copyFileSync(join(root, path), file);
    }
    put(cwd, 'package.json', '{"private":true,"type":"module"}\n');
    put(cwd, '.gitignore', 'node_modules\n.e2e/\nrequest-log.json\n');
    for (const [path, contents] of Object.entries(files)) put(cwd, path, contents);
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }).trim();
    git('init', '-q', '--template=');
    git('config', 'core.autocrlf', 'false');
    git('add', '.');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'snapshot');
    symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'junction');
    put(cwd, '.git/decision.mjs', decisionIntercept);
    const log = join(cwd, 'request-log.json');
    return {
      cwd,
      log,
      put(path: string, contents: string) {
        put(cwd, path, contents);
      },
      dispose() {
        rmSync(cwd, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(cwd, { recursive: true, force: true });
    throw error;
  }
}
