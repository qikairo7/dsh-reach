import { credentialRef } from '@deepseek-ai/dsh-credentials';
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials';
import { credentialReferenceKind, MAX_KEY_REFS } from './settings.ts';

export interface DetailedCredential {
  readonly value: string;
  readonly source?: string;
}

export interface KeyResolver {
  (reference: string | undefined): Promise<string | undefined>;
  all(reference: string | undefined): Promise<string[]>;
  resolveDetailed?: (reference: string | undefined) => Promise<DetailedCredential | undefined>;
}

type CredentialReader = Pick<CredentialProvider, 'resolve'>;

interface CredentialContext {
  readonly credentials?: CredentialReader | undefined;
  get?(name: string): CredentialReader | undefined;
}

function singleLineValue(raw: string | undefined): string | undefined {
  const collapsed = (raw ?? '').replace(/[\r\n]+/gu, ' ').trim();
  return collapsed.length > 0 ? collapsed : undefined;
}

export function createKeyResolver(ctx: CredentialContext): KeyResolver {
  const resolveOne = async (reference: string | undefined): Promise<DetailedCredential | undefined> => {
    const name = typeof reference === 'string' ? reference.trim() : '';
    if (credentialReferenceKind(name) !== 'valid') return undefined;

    const credentials = ctx.credentials ?? (typeof ctx.get === 'function' ? ctx.get('credentials') : undefined);
    if (credentials !== null && credentials !== undefined && typeof credentials.resolve === 'function') {
      try {
        const resolved = await credentials.resolve(credentialRef(name));
        const value = singleLineValue(resolved?.value);
        if (value !== undefined) {
          return resolved?.source === undefined ? { value } : { value, source: resolved.source };
        }
      } catch {}
    }

    const fallback = singleLineValue(process.env[name]);
    return fallback === undefined ? undefined : { value: fallback, source: 'env' };
  };

  const resolve = async (reference: string | undefined): Promise<string | undefined> => (await resolveOne(reference))?.value;
  resolve.resolveDetailed = resolveOne;
  resolve.all = async (reference: string | undefined): Promise<string[]> => {
    const base = typeof reference === 'string' ? reference.trim() : '';
    if (credentialReferenceKind(base) !== 'valid') return [];
    const keys: string[] = [];
    for (let index = 1; index <= MAX_KEY_REFS; index += 1) {
      const resolved = await resolveOne(index === 1 ? base : `${base}_${index}`);
      if (resolved === undefined) break;
      keys.push(resolved.value);
    }
    return keys;
  };
  return resolve;
}
