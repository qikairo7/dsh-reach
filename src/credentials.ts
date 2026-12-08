import { credentialRef } from '@deepseek-ai/dsh-credentials';
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials';
import { MAX_KEY_REFS } from './settings.ts';

export interface KeyResolver {
  (reference: string | undefined): Promise<string | undefined>;
  all(reference: string | undefined): Promise<string[]>;
}

interface CredentialContext {
  readonly credentials?: CredentialProvider | undefined;
  get?(name: string): CredentialProvider | undefined;
}

function singleLineValue(raw: string | undefined): string | undefined {
  const collapsed = (raw ?? '').replace(/[\r\n]+/gu, ' ').trim();
  return collapsed.length > 0 ? collapsed : undefined;
}

export function createKeyResolver(ctx: CredentialContext): KeyResolver {
  const resolveOne = async (reference: string | undefined): Promise<string | undefined> => {
    const name = typeof reference === 'string' ? reference.trim() : '';
    if (name.length === 0) return undefined;

    const credentials = ctx.credentials ?? (typeof ctx.get === 'function' ? ctx.get('credentials') : undefined);
    if (credentials !== null && credentials !== undefined && typeof credentials.resolve === 'function') {
      try {
        const resolved = await credentials.resolve(credentialRef(name));
        const value = singleLineValue(resolved?.value);
        if (value !== undefined) return value;
      } catch {}
    }

    return singleLineValue(process.env[name]);
  };

  const resolve = async (reference: string | undefined): Promise<string | undefined> => resolveOne(reference);
  resolve.all = async (reference: string | undefined): Promise<string[]> => {
    const base = typeof reference === 'string' ? reference.trim() : '';
    if (base.length === 0) return [];
    const keys: string[] = [];
    for (let index = 1; index <= MAX_KEY_REFS; index += 1) {
      const value = await resolveOne(index === 1 ? base : `${base}_${index}`);
      if (value === undefined) break;
      keys.push(value);
    }
    return keys;
  };
  return resolve;
}
