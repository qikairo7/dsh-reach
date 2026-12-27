#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkEntry } from './check-build.ts';

const PACKAGE_NAME = '@qikairo7/dsh-reach';

interface TarballManifest {
  readonly name?: unknown;
  readonly version?: unknown;
}

export async function verifyTarball(packageDir: string, expectedVersion: string): Promise<string[]> {
  const root = resolve(packageDir);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as TarballManifest;
  const problems: string[] = [];
  if (manifest.name !== PACKAGE_NAME) problems.push(`tarball 包名必须为 ${PACKAGE_NAME}`);
  if (manifest.version !== expectedVersion) problems.push(`tarball 版本必须为 ${expectedVersion}`);
  return [...problems, ...(await checkEntry(root))];
}

const invokedPath = process.argv[1];
const isMain = invokedPath !== undefined && resolve(invokedPath) === fileURLToPath(import.meta.url);
if (isMain) {
  const packageDir = process.argv[2];
  const expectedVersion = process.argv[3];
  if (packageDir === undefined || expectedVersion === undefined)
    throw new Error('usage: node scripts/verify-tarball.ts <package-dir> <version>');
  const problems = await verifyTarball(packageDir, expectedVersion);
  if (problems.length > 0) {
    console.error(`verify-tarball failed:\n- ${problems.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log('verify-tarball: passed');
  }
}
