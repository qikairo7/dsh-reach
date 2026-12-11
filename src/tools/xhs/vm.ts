import * as nodeCrypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { webError } from '../../errors.ts';

const SCRIPT_DIR = resolve(fileURLToPath(new URL('./static/xhs_core/js/', import.meta.url)));

export const SANDBOX_LOAD_TIMEOUT_MS = 10_000;

const READABLE = new Set(['mns_keystreams.json', 'mns_0101_keystream.json']);

type Exports = Record<string, unknown>;

let context: vm.Context | null = null;
const modules = new Map<string, { exports: Exports }>();

const sandboxFs = Object.freeze({
  readFileSync(file: string, encoding: BufferEncoding = 'utf8'): string {
    const target = resolve(String(file));
    if (dirname(target) !== SCRIPT_DIR || !READABLE.has(basename(target))) {
      throw new Error('签名沙箱只能读取自带的 keystream 文件');
    }
    return readFileSync(target, encoding);
  },
});

const sandboxPath = Object.freeze({ join: (...parts: string[]): string => join(...parts) });

const sandboxCrypto = Object.freeze({
  createHash: (algorithm: string) => nodeCrypto.createHash(algorithm),
  randomBytes: (size: number) => nodeCrypto.randomBytes(size),
});

const sandboxVm = Object.freeze({
  runInNewContext(): never {
    throw new Error('签名的隔离上下文不执行服务端下发的程序');
  },
});

function assertInside(file: string): void {
  if (file !== SCRIPT_DIR && !file.startsWith(`${SCRIPT_DIR}${sep}`)) {
    throw new Error(`平台脚本路径越界：${file}`);
  }
}

function makeRequire(dir: string): (id: string) => unknown {
  return (id: string): unknown => {
    if (id === 'crypto') return sandboxCrypto;
    if (id === 'path') return sandboxPath;
    if (id === 'fs') return sandboxFs;
    if (id === 'vm') return sandboxVm;
    if (id.startsWith('.')) {
      const target = resolve(dir, id);
      return loadScript(/\.js$/u.test(target) ? target : `${target}.js`);
    }
    throw new Error(`签名沙箱拒绝 require('${id}')`);
  };
}

export function evalInSandbox(source: string, filename: string): unknown {
  return vm.runInContext(source, (context ??= vm.createContext({ Buffer })), { filename, timeout: SANDBOX_LOAD_TIMEOUT_MS });
}

function loadScript(file: string): Exports {
  const cached = modules.get(file);
  if (cached !== undefined) return cached.exports;
  assertInside(file);
  const fileModule: { exports: Exports } = { exports: {} };
  const dir = dirname(file);
  const wrapper = evalInSandbox(`(function (exports, require, module, __filename, __dirname) {${readFileSync(file, 'utf8')}\n})`, file) as (
    exports: Exports,
    require: (id: string) => unknown,
    module: { exports: Exports },
    filename: string,
    dirname: string,
  ) => void;
  wrapper(fileModule.exports, makeRequire(dir), fileModule, file, dir);
  modules.set(file, fileModule);
  return fileModule.exports;
}

export function loadPlatformModule(file: string): Exports {
  try {
    return loadScript(join(SCRIPT_DIR, file));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw webError(`签名脚本载入失败：${detail}`, 'WEB_INVALID_RESPONSE', { cause: error });
  }
}

export function sandboxGlobalType(name: string): string {
  const ctx = (context ??= vm.createContext({ Buffer }));
  return String(vm.runInContext(`typeof ${name}`, ctx));
}

export function sandboxRequireThrows(id: string): boolean {
  try {
    makeRequire(SCRIPT_DIR)(id);
    return false;
  } catch {
    return true;
  }
}

export function sandboxReadThrows(file: string): boolean {
  try {
    sandboxFs.readFileSync(file);
    return false;
  } catch {
    return true;
  }
}
