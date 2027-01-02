import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveInvocation, SERENA_TOOLS } from './check-agent-tools.ts';

function setupRoot(args: readonly string[]): string {
  if (args.length === 0) return resolve(import.meta.dirname, '..');
  if (args.length === 2 && args[0] === '--root' && args[1]) return resolve(args[1]);
  throw new Error('Usage: node scripts/setup-serena.ts [--root <project-root>]');
}

function setupSerena(root: string): void {
  const home = join(root, '.local', 'serena');
  const config = join(home, 'serena_config.yml');
  const version = JSON.parse(readFileSync(join(root, 'node_modules/typescript/package.json'), 'utf8')).version;
  const backend = 'typescript-' + process.platform + '-' + process.arch;
  const destination = join(
    home,
    'language_servers',
    'static',
    'TsgoLanguageServer',
    'typescript-' + version,
    'node_modules',
    '@typescript',
    backend,
    'lib',
  );
  const lib = join(root, 'node_modules', '.pnpm', '@typescript+' + backend + '@' + version, 'node_modules', '@typescript', backend, 'lib');
  const uv = resolveInvocation('uv', process.env);
  const command = execFileSync(uv.command, [...uv.prefix, 'tool', 'dir'], { encoding: 'utf8' }).trim();
  const serena = join(command, 'serena-agent', process.platform === 'win32' ? 'Scripts/serena.exe' : 'bin/serena');
  if (!existsSync(serena) || !existsSync(lib)) throw new Error('Install serena-agent 2.1.0 with uv and run pnpm install first.');
  mkdirSync(home, { recursive: true });
  if (!existsSync(destination)) cpSync(lib, destination, { recursive: true });
  if (!existsSync(config))
    writeFileSync(
      config,
      JSON.stringify({
        ls_specific_settings: { typescript_tsgo: { typescript_version: version } },
        fixed_tools: SERENA_TOOLS,
        base_modes: [],
        web_dashboard: false,
        gui_log_window: false,
        projects: [],
      }),
      { flag: 'wx' },
    );
  const local = join(root, '.codex', 'config.toml');
  const original = existsSync(local) ? readFileSync(local, 'utf8') : '';
  const args = [
    'start-mcp-server',
    '--project',
    root,
    '--agent-interface',
    'tools',
    '--mode',
    'no-onboarding',
    '--mode',
    'no-memories',
    '--enable-web-dashboard',
    'false',
    '--open-web-dashboard',
    'false',
    '--enable-gui-log-window',
    'false',
  ];
  const section = [
    '[mcp_servers.serena]',
    'command = ' + JSON.stringify(serena),
    'args = ' + JSON.stringify(args),
    'enabled_tools = ' + JSON.stringify(SERENA_TOOLS),
    'startup_timeout_sec = 60',
    '[mcp_servers.serena.env]',
    'SERENA_HOME = ' + JSON.stringify(home),
    'NPM_CONFIG_OFFLINE = "true"',
    'PYTHONUTF8 = "1"',
  ].join('\n');
  if (!original.includes(section)) {
    if (/^\s*\[mcp_servers\.serena(?:\.|\])/mu.test(original))
      throw new Error('Existing Serena configuration differs. Inspect it before setup.');
    mkdirSync(join(root, '.codex'), { recursive: true });
    if (original) writeFileSync(join(home, 'codex-config.before.toml'), original, { flag: 'wx' });
    writeFileSync(local, original.trimEnd() + '\n\n' + section + '\n');
  }
  console.log('Serena configured for this project with TypeScript ' + version);
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) setupSerena(setupRoot(process.argv.slice(2)));
