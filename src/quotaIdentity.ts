import { createHash } from 'node:crypto';

export function fingerprintCredential(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function quotaIdentityFor(family: string, baseURL: string, credential?: string): string {
  return `${family}|${baseURL}|${credential ? fingerprintCredential(credential) : ''}`;
}

export function quotaFamily(providerId: string): string {
  return providerId === 'zhihu-site' ? 'zhihu' : providerId;
}
