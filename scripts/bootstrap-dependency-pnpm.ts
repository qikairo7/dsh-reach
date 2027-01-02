import { createHash } from 'node:crypto';
import { createWriteStream, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { get as httpsGet } from 'node:https';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { runProcess } from './dependency-channel-sandbox.ts';

const PNPM_VERSION = '12.31.0';
const PNPM_PACKAGE = '@pnpm/exe.win32-x64';
const PNPM_TARBALL = `https://registry.npmjs.org/@pnpm/exe.win32-x64/-/exe.win32-x64-${PNPM_VERSION}.tgz`;
const PNPM_INTEGRITY = `sha512-Nhj88NukbtfxL4tkH7S050ALVyNWASRIUnWaWccd4QRcDEansWbirYajrm/FeZt+VLz4gmi9lUGNi78wl0vT6Q==`;
const PNPM_SHASUM = 'a63290325fa80630057c666f72c15a6ddf24eae6';
const PNPM_EXECUTABLE_INTEGRITY = 'sha512-QsatpSGm2vzV9oJ6nhYI0u0pEwvVgm1662pglMtujj6R7ThDc7DBbP37mV99b0uoRxCSiNMq5E0zipHFerm74Q==';
const ARCHIVE_ENTRY = 'package/pnpm.exe';
const MAX_ARCHIVE_BYTES = 48 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 165_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function recordOf(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isMissingError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function parseDestination(args: readonly string[]): string {
  if (args.length !== 2 || args[0] !== '--destination' || !args[1]) {
    throw new Error('用法：node scripts/bootstrap-dependency-pnpm.ts --destination <runner 临时目录下的目标路径>');
  }
  return resolve(args[1]);
}

function verifyProjectPackageManager(root: string): void {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  } catch (error) {
    throw new Error(`无法读取项目 package.json：${errorMessage(error)}`);
  }
  const expected = `pnpm@${PNPM_VERSION}`;
  if (!recordOf(manifest) || manifest.packageManager !== expected) {
    throw new Error(`项目 packageManager 必须精确为 ${expected}，拒绝引导其他包管理器版本`);
  }
}

function resolveTemporaryDestination(requested: string): string {
  const runnerTemp = process.env.RUNNER_TEMP?.trim();
  if (!runnerTemp) throw new Error('缺少 RUNNER_TEMP，拒绝在 runner 临时目录之外引导 pnpm');
  let base: string;
  try {
    base = realpathSync.native(resolve(runnerTemp));
  } catch (error) {
    throw new Error(`RUNNER_TEMP 不可用：${errorMessage(error)}`);
  }
  if (!statSync(base).isDirectory()) throw new Error('RUNNER_TEMP 不是目录');
  let parent: string;
  try {
    parent = realpathSync.native(dirname(requested));
  } catch (error) {
    throw new Error(`目标父目录必须已存在于 RUNNER_TEMP 下：${errorMessage(error)}`);
  }
  const fromBase = relative(base, parent);
  if (fromBase === '..' || fromBase.startsWith('..\\') || fromBase.startsWith('../') || isAbsolute(fromBase)) {
    throw new Error('pnpm 引导目标必须位于 RUNNER_TEMP 内');
  }
  const target = join(parent, basename(requested));
  try {
    lstatSync(target);
    throw new Error('pnpm 引导目标已存在，拒绝覆盖或复用');
  } catch (error) {
    if (isMissingError(error)) return target;
    throw error;
  }
}

function digest(bytes: Buffer, algorithm: 'sha1' | 'sha512', encoding: 'hex' | 'base64'): string {
  return createHash(algorithm).update(bytes).digest(encoding);
}

async function downloadArchive(target: string): Promise<void> {
  await new Promise<void>((resolveDownload, rejectDownload) => {
    const request = httpsGet(
      PNPM_TARBALL,
      { headers: { 'user-agent': 'dsh-reach-dependency-channel-bootstrap' }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          rejectDownload(new Error(`下载 ${PNPM_PACKAGE}@${PNPM_VERSION} 失败：HTTP ${response.statusCode ?? '未知'}`));
          return;
        }
        const declared = Number(response.headers['content-length']);
        if (Number.isFinite(declared) && declared > MAX_ARCHIVE_BYTES) {
          response.resume();
          rejectDownload(new Error('pnpm 官方归档超过大小上限'));
          return;
        }
        let received = 0;
        const limiter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            received += chunk.length;
            if (received > MAX_ARCHIVE_BYTES) callback(new Error('pnpm 官方归档超过大小上限'));
            else callback(null, chunk);
          },
        });
        pipeline(response, limiter, createWriteStream(target, { flags: 'wx', mode: 0o600 })).then(() => {
          if (received === 0) rejectDownload(new Error('pnpm 官方归档为空'));
          else resolveDownload();
        }, rejectDownload);
      },
    );
    request.setTimeout(30_000, () => request.destroy(new Error('pnpm 官方归档下载超时')));
    request.on('error', rejectDownload);
  });
}

function extractArchiveEntry(archive: Buffer, expected: string): Buffer {
  const tar = gunzipSync(archive);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').split('\0', 1)[0] ?? '';
    const sizeText = (header.subarray(124, 136).toString('ascii').split('\0', 1)[0] ?? '').trim();
    if (!/^[0-7]+$/u.test(sizeText)) throw new Error('pnpm 官方归档包含无效的 tar 大小字段');
    const size = Number.parseInt(sizeText, 8);
    const start = offset + 512;
    const end = start + size;
    if (!Number.isSafeInteger(size) || end > tar.length) throw new Error('pnpm 官方归档的 tar 条目被截断');
    if (name === expected) {
      if (String.fromCharCode(header[156] ?? 0) !== '0') throw new Error('pnpm 可执行条目不是普通文件');
      return Buffer.from(tar.subarray(start, end));
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  throw new Error('pnpm 官方归档缺少 package/pnpm.exe');
}

async function verifyExecutable(executable: string, destination: string): Promise<void> {
  const probe = join(destination, 'probe');
  const home = join(probe, 'home');
  for (const directory of [
    home,
    join(home, 'AppData', 'Roaming'),
    join(home, 'AppData', 'Local'),
    join(probe, 'temp'),
    join(probe, 'pnpm-home'),
    join(probe, 'corepack'),
    join(probe, 'npm-cache'),
  ]) {
    mkdirSync(directory, { recursive: true });
  }
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows';
  const env: NodeJS.ProcessEnv = {
    SystemRoot: systemRoot,
    WINDIR: process.env.WINDIR ?? systemRoot,
    COMSPEC: process.env.COMSPEC ?? join(systemRoot, 'System32', 'cmd.exe'),
    PATH: join(systemRoot, 'System32'),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    TEMP: join(probe, 'temp'),
    TMP: join(probe, 'temp'),
    PNPM_HOME: join(probe, 'pnpm-home'),
    COREPACK_HOME: join(probe, 'corepack'),
    npm_config_cache: join(probe, 'npm-cache'),
    npm_config_manage_package_manager_versions: 'false',
    CI: 'true',
    NO_COLOR: '1',
  };
  const result = await runProcess(executable, ['--version'], { cwd: destination, env, timeoutMs: 30_000 });
  rmSync(probe, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  if (result.code !== 0 || result.timedOut || result.out.trim() !== PNPM_VERSION) {
    throw new Error(`校验后的 pnpm 可执行文件版本验证失败：退出码 ${result.code}，输出 ${result.out.trim() || result.err.trim() || '空'}`);
  }
}

async function bootstrap(args: readonly string[]): Promise<string> {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error(`仅支持 Windows x64 runner，当前为 ${process.platform}-${process.arch}`);
  }
  const requested = parseDestination(args);
  verifyProjectPackageManager(resolve(process.cwd()));
  const destination = resolveTemporaryDestination(requested);
  mkdirSync(destination);
  const archivePath = join(destination, `pnpm-${PNPM_VERSION}.tgz`);
  try {
    await downloadArchive(archivePath);
    const archive = readFileSync(archivePath);
    if (`sha512-${digest(archive, 'sha512', 'base64')}` !== PNPM_INTEGRITY) {
      throw new Error('pnpm 官方归档 SHA-512 完整性校验失败');
    }
    if (digest(archive, 'sha1', 'hex') !== PNPM_SHASUM) throw new Error('pnpm 官方归档 SHA-1 校验失败');
    const executable = extractArchiveEntry(archive, ARCHIVE_ENTRY);
    if (`sha512-${digest(executable, 'sha512', 'base64')}` !== PNPM_EXECUTABLE_INTEGRITY) {
      throw new Error('pnpm.exe SHA-512 完整性校验失败');
    }
    const target = join(destination, 'pnpm.exe');
    writeFileSync(target, executable, { mode: 0o700, flag: 'wx' });
    if (`sha512-${digest(readFileSync(target), 'sha512', 'base64')}` !== PNPM_EXECUTABLE_INTEGRITY) {
      throw new Error('写入后的 pnpm.exe 完整性校验失败');
    }
    await verifyExecutable(target, destination);
    rmSync(archivePath);
    if (lstatSync(join(destination, 'pnpm.exe')).isSymbolicLink()) throw new Error('pnpm.exe 不能是符号链接');
    return target;
  } catch (error) {
    rmSync(destination, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    throw error;
  }
}

try {
  process.stdout.write((await bootstrap(process.argv.slice(2))) + '\n');
} catch (error) {
  console.error(`bootstrap-dependency-pnpm failed: ${errorMessage(error)}`);
  process.exitCode = 1;
}
