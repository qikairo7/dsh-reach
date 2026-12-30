import type { ChildProcess } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { packWithCache } from '../pack-cache.ts';
import { BUILD_TIMEOUT_MS, delay, type ResolvedPnpm } from './shared.ts';

const URL_LINE = /dsh web:\s*(https?:\/\/\S+)/u;
const LOOPBACK_URL = /(https?:\/\/127\.0\.0\.1:\d+\S*)/u;

export type PackResult = { failure: string; logPath: string } | { failure?: undefined; tarball: string; buildMs: number; packName: string };

export type AddressResult =
  | { url: string; exitCode?: undefined; text?: undefined }
  | { url?: undefined; exitCode: number; text: string }
  | { url?: undefined; exitCode?: undefined; text: string };

export async function buildAndPack(pnpm: ResolvedPnpm, logDir: string, packDir: string): Promise<PackResult> {
  await mkdir(packDir, { recursive: true });
  try {
    const packed = await packWithCache({ pnpm, logDir, packDir, timeoutMs: BUILD_TIMEOUT_MS });
    return { tarball: packed.tarball, buildMs: packed.buildMs, packName: packed.packName };
  } catch (error) {
    return { failure: error instanceof Error ? error.message : String(error), logPath: join(logDir, 'pack.log') };
  }
}

export async function waitForAddress(logPath: string, child: ChildProcess, timeoutMs: number): Promise<AddressResult> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const text = await readFile(logPath, 'utf8').catch(() => '');
    const found = URL_LINE.exec(text) ?? LOOPBACK_URL.exec(text);
    if (found !== null) return { url: found[1] };
    if (child.exitCode !== null && child.exitCode !== undefined) return { exitCode: child.exitCode, text };
    if (Date.now() > deadline) return { text };
    await delay(250);
  }
}

export function stopHeldChild(child: ChildProcess): Promise<boolean> {
  if (child.exitCode !== null && child.exitCode !== undefined) return Promise.resolve(true);
  return new Promise<boolean>((settle) => {
    const done = (stopped: boolean): void => {
      clearTimeout(timer);
      settle(stopped);
    };
    const timer = setTimeout(() => done(child.exitCode !== null && child.exitCode !== undefined), 2_000);
    child.once('exit', () => done(true));
    try {
      if (!child.kill()) done(child.exitCode !== null && child.exitCode !== undefined);
    } catch {
      done(child.exitCode !== null && child.exitCode !== undefined);
    }
  });
}
