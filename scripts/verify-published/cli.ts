import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { asRecord, errorMessage, FULL_SHA, PublishedVerificationError, requireString } from './model.ts';
import { assertPackageVersionCompatible, verifyPublished } from './verify.ts';

const USAGE = 'usage: node scripts/verify-published.ts <repository> <tag> <sha> <version>';

function assertTrustedVerifierCheckout(): void {
  const expected = process.env.VERIFIER_SHA;
  if (expected === undefined || expected === '') {
    if (process.env.GITHUB_ACTIONS === 'true') throw new PublishedVerificationError('VERIFIER_SHA is required in GitHub Actions');
    return;
  }
  if (!FULL_SHA.test(expected)) throw new PublishedVerificationError('VERIFIER_SHA must be a full lowercase commit hash');
  const actual = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 10_000,
  }).trim();
  if (actual !== expected) throw new PublishedVerificationError(`VERIFIER_SHA ${expected} does not match trusted checkout HEAD ${actual}`);
}

async function readRootManifest(): Promise<{ name: string; version?: unknown }> {
  let raw: string;
  try {
    raw = await readFile(resolve(process.cwd(), 'package.json'), 'utf8');
  } catch {
    throw new PublishedVerificationError('package.json could not be read');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PublishedVerificationError('package.json is not valid JSON');
  }
  const manifest = asRecord(parsed, 'package.json');
  const name = requireString(manifest, 'name', 'package.json');
  return { name, version: manifest.version };
}

export async function main(argv: readonly string[]): Promise<void> {
  if (argv.length !== 4) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  assertTrustedVerifierCheckout();
  const repository = argv[0];
  const tag = argv[1];
  const sha = argv[2];
  const version = argv[3];
  const manifest = await readRootManifest();
  assertPackageVersionCompatible(manifest.version, version);
  const token = process.env.GH_TOKEN;
  const result = await verifyPublished({
    repository,
    packageName: manifest.name,
    tag,
    sha,
    version,
    token: token === undefined || token === '' ? undefined : token,
  });
  console.log(
    `published verification ok: ${result.packageName}@${result.version} ${result.tag} -> ${result.sha} tarball=${result.releaseTarballName} sha256=${result.tarballSha256} npm=${result.npmLatest}`,
  );
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath !== undefined && outputPath !== '') appendFileSync(outputPath, `artifact_digest=${result.tarballSha256}\n`, 'utf8');
}

export function reportFailure(error: unknown): void {
  console.error(`::error::${errorMessage(error)}`);
  console.error(
    '::error::no automatic republish or overwrite; verify and repair the tag, GitHub Release assets, or npm version manually before rerunning.',
  );
  process.exitCode = 1;
}
