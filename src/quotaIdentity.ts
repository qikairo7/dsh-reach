import { createHash } from 'node:crypto';

export const TAVILY_OFFICIAL_BASE_URL = 'https://api.tavily.com';
export const KEENABLE_OFFICIAL_BASE_URL = 'https://api.keenable.ai';
export const CRAWL4AI_OFFICIAL_BASE_URL = 'https://api.crawl4ai.com';

export function fingerprintCredential(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function quotaIdentityFor(family: string, baseURL: string, credential?: string): string {
  return `${family}|${baseURL}|${credential ? fingerprintCredential(credential) : ''}`;
}

export function quotaFamily(providerId: string): string {
  return providerId === 'zhihu-site' ? 'zhihu' : providerId;
}
