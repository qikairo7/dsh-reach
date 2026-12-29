#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import { main, reportFailure } from './verify-published/cli.ts';

export type { PublishedVerification, VerifyFetch, VerifyPublishedOptions } from './verify-published/model.ts';
export { assertPackageVersionCompatible, verifyPublished } from './verify-published/verify.ts';

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    reportFailure(error);
  });
}
