import {
  DEFAULT_BUDGET_MS,
  DEFAULT_DELAY_MS,
  expectedReleaseTarballName,
  FULL_SHA,
  MAX_ATTEMPTS,
  MAX_DELAY_MS,
  PACKAGE_NAME,
  PublishedVerificationError,
  REPOSITORY,
  REQUEST_TIMEOUT_MS,
  STABLE_VERSION,
  type PublishedVerification,
  type VerifyFetch,
  type VerifyPublishedOptions,
} from './model.ts';
import { verifyOnce } from './remote.ts';

const defaultFetch: VerifyFetch = (url, init) => globalThis.fetch(url, init);
const defaultSleep = (milliseconds: number) =>
  new Promise<void>((resolvePromise) => {
    setTimeout(resolvePromise, milliseconds);
  });

function validateOptions(options: VerifyPublishedOptions): void {
  if (!REPOSITORY.test(options.repository)) throw new PublishedVerificationError('repository must be an owner/dsh-reach repository');
  if (!STABLE_VERSION.test(options.version)) throw new PublishedVerificationError('version must be a stable X.Y.Z version');
  if (options.tag !== `v${options.version}`) throw new PublishedVerificationError('tag must match v<version>');
  if (!FULL_SHA.test(options.sha)) throw new PublishedVerificationError('sha must be a full lowercase commit hash');
  if (!PACKAGE_NAME.test(options.packageName)) throw new PublishedVerificationError('packageName must be a valid npm package name');
  expectedReleaseTarballName(options.packageName, options.version);
  if (options.token !== undefined && /[\r\n\t ]/u.test(options.token))
    throw new PublishedVerificationError('GH_TOKEN contains invalid whitespace');
}

export async function verifyPublished(options: VerifyPublishedOptions): Promise<PublishedVerification> {
  validateOptions(options);
  const attempts = options.attempts ?? MAX_ATTEMPTS;
  const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > MAX_ATTEMPTS)
    throw new PublishedVerificationError(`attempts must be between 1 and ${MAX_ATTEMPTS}`);
  if (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS)
    throw new PublishedVerificationError(`delayMs must be between 0 and ${MAX_DELAY_MS}`);
  const token = options.token ?? '';
  const baseFetch = options.fetchImpl ?? defaultFetch;
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? (() => {});
  const now = options.now ?? Date.now;
  const deadline = now() + DEFAULT_BUDGET_MS;
  const remaining = () => deadline - now();
  const fetchImpl: VerifyFetch = async (url, init) => {
    const left = remaining();
    if (!Number.isFinite(left) || left <= 0) throw new PublishedVerificationError('published verification budget exhausted');
    try {
      return await baseFetch(url, {
        ...init,
        signal: AbortSignal.timeout(Math.max(1, Math.min(REQUEST_TIMEOUT_MS, Math.ceil(left)))),
      });
    } catch (error) {
      if (remaining() <= 0) throw new PublishedVerificationError('published verification budget exhausted');
      throw error;
    }
  };
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (remaining() <= 0) throw new PublishedVerificationError('published verification budget exhausted');
    try {
      return await verifyOnce(options, token, fetchImpl);
    } catch (error) {
      if (!(error instanceof PublishedVerificationError)) throw error;
      if (!error.retryable) throw error;
      if (attempt === attempts) throw new PublishedVerificationError(`${error.message} after ${attempts} attempts`);
      log(`published verification attempt ${attempt}/${attempts} not ready: ${error.message}`);
      const left = remaining();
      if (left <= 0) throw new PublishedVerificationError('published verification budget exhausted');
      await sleep(Math.min(delayMs, left));
    }
  }
  throw new PublishedVerificationError('published verification failed');
}

export function assertPackageVersionCompatible(manifestVersion: unknown, releaseVersion: string): void {
  if (!STABLE_VERSION.test(releaseVersion)) throw new PublishedVerificationError('release version must be a stable X.Y.Z version');
  if (manifestVersion !== undefined && manifestVersion !== null && typeof manifestVersion !== 'string') {
    throw new PublishedVerificationError('package.json version must be a string when present');
  }
}
