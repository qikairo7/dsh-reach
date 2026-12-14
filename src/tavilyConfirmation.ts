import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { HealthSettings } from './probe.ts';
import { isValidQuotaSlot, quotaSlotRef } from './quota.ts';
import { TAVILY_OFFICIAL_BASE_URL } from './quotaIdentity.ts';
import { providerSettings } from './settings.ts';

export const TAVILY_CONFIRMATION_REF_PREFIX = 'DSH_REACH_TAVILY_PAYGO_OFF_';
export const TAVILY_CONFIRMATION_PATH = '/dsh-reach/tavily-confirmation';

const CONFIRMATION_DOMAIN = 'dsh-reach-tavily-paygo-confirmation-v1';
const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export interface DetailedCredential {
  readonly value: string;
  readonly source?: string;
}

export type DetailedKeyResolver = (reference: string | undefined) => Promise<DetailedCredential | undefined>;

export function tavilyConfirmationRef(slot: number): string {
  return `${TAVILY_CONFIRMATION_REF_PREFIX}${slot}`;
}

export function parseTavilyConfirmationSlot(value: unknown): number | null {
  return isValidQuotaSlot(value) ? value : null;
}

function canonicalRef(baseReference: string, slot: number): string | undefined {
  const base = baseReference.trim();
  return REF_PATTERN.test(base) ? quotaSlotRef(base, slot) : undefined;
}

function hmacHex(apiKey: string, slot: number, canonical: string, nonce: string): string {
  const message = [CONFIRMATION_DOMAIN, TAVILY_OFFICIAL_BASE_URL, String(slot), canonical, nonce].join('\n');
  return createHmac('sha256', apiKey).update(message).digest('hex');
}

export function mintTavilyConfirmationToken(apiKey: string, slot: number, canonical: string): string {
  const nonce = randomBytes(16).toString('hex');
  return `${nonce}.${hmacHex(apiKey, slot, canonical, nonce)}`;
}

export function verifyTavilyConfirmationToken(token: string, apiKey: string, slot: number, canonical: string): boolean {
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const nonce = token.slice(0, dot);
  const presented = token.slice(dot + 1);
  if (!/^[0-9a-f]+$/u.test(nonce) || !/^[0-9a-f]{64}$/u.test(presented)) return false;
  const expected = Buffer.from(hmacHex(apiKey, slot, canonical, nonce), 'hex');
  const actual = Buffer.from(presented, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function credentialValue(resolved: DetailedCredential | undefined): string | undefined {
  if (resolved === undefined) return undefined;
  return resolved.value.length > 0 ? resolved.value : undefined;
}

function markerValue(resolved: DetailedCredential | undefined): string | undefined {
  if (resolved?.source !== 'file') return undefined;
  return resolved.value.length > 0 ? resolved.value : undefined;
}

async function resolveCredential(resolveDetailed: DetailedKeyResolver, reference: string): Promise<string | undefined> {
  try {
    return credentialValue(await resolveDetailed(reference));
  } catch {
    return undefined;
  }
}

async function resolveMarker(resolveDetailed: DetailedKeyResolver, reference: string): Promise<string | undefined> {
  try {
    return markerValue(await resolveDetailed(reference));
  } catch {
    return undefined;
  }
}

export async function findConfirmedTavilySlot({
  resolveDetailed,
  baseReference,
  apiKey,
}: {
  readonly resolveDetailed?: DetailedKeyResolver;
  readonly baseReference: string;
  readonly apiKey: string;
}): Promise<{ readonly slot: number; readonly credentialRef: string } | null> {
  if (resolveDetailed === undefined || apiKey.trim().length === 0) return null;
  for (let slot = 1; slot <= 8; slot += 1) {
    const canonical = canonicalRef(baseReference, slot);
    if (canonical === undefined) return null;
    if ((await resolveCredential(resolveDetailed, canonical)) !== apiKey) continue;
    const marker = await resolveMarker(resolveDetailed, tavilyConfirmationRef(slot));
    if (marker !== undefined && verifyTavilyConfirmationToken(marker, apiKey, slot, canonical)) {
      return { slot, credentialRef: canonical };
    }
  }
  return null;
}

export async function issueTavilyConfirmation({
  resolveDetailed,
  settings,
  slot,
}: {
  readonly resolveDetailed?: DetailedKeyResolver;
  readonly settings: () => HealthSettings;
  readonly slot: number;
}): Promise<{ readonly confirmed: boolean; readonly token: string }> {
  const denied = { confirmed: false, token: '' };
  if (resolveDetailed === undefined) return denied;
  const config = providerSettings(settings(), 'tavily');
  if (config?.enabled === false) return denied;
  const baseURL = typeof config?.baseURL === 'string' ? config.baseURL.replace(/\/+$/u, '') : '';
  if (baseURL !== TAVILY_OFFICIAL_BASE_URL) return denied;
  const baseReference = typeof config?.apiKeyEnv === 'string' ? config.apiKeyEnv : '';
  const canonical = canonicalRef(baseReference, slot);
  if (canonical === undefined) return denied;
  const apiKey = await resolveCredential(resolveDetailed, canonical);
  if (apiKey === undefined) return denied;
  const marker = await resolveMarker(resolveDetailed, tavilyConfirmationRef(slot));
  const confirmed = marker !== undefined && verifyTavilyConfirmationToken(marker, apiKey, slot, canonical);
  return { confirmed, token: mintTavilyConfirmationToken(apiKey, slot, canonical) };
}
