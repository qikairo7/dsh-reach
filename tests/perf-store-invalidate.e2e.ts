import { expect, test } from 'e2e';
import { invalidateQuotaCaches, quotaCacheVersion, readQuotaReading, recordQuotaReading, slotQuotaCacheKey } from '../src/quotaStore.ts';

const NETWORK_MODES = ['auto', 'direct', 'host'];
const NOW = 1_000_000;
const FINGERPRINT = '1234567890abcdef'.repeat(4);
const BASE_URL = 'https://api.example.test';

test.describe('配额缓存失效外部行为', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('精确失效匹配凭证的全部槽位与网络模式并保留其他范围', () => {
    const identity = { providerId: 'tavily', identity: `tavily|${BASE_URL}|${FINGERPRINT}` };
    for (const providerId of ['tavily', 'firecrawl']) {
      for (const networkMode of NETWORK_MODES) {
        for (let slot = 1; slot <= 8; slot += 1) {
          const key = slotQuotaCacheKey(providerId, slot, FINGERPRINT, networkMode);
          recordQuotaReading(key, { providerId, slot, networkMode }, NOW, 1);
        }
      }
    }
    for (const networkMode of NETWORK_MODES) {
      const key = `tavily|${BASE_URL}|${FINGERPRINT}|${networkMode}`;
      recordQuotaReading(key, { networkMode }, NOW, 2);
    }
    const otherFingerprint = 'abcdef1234567890'.repeat(4);
    const otherKey = slotQuotaCacheKey('tavily', 1, otherFingerprint, 'auto');
    recordQuotaReading(otherKey, { other: true }, NOW, 3);

    invalidateQuotaCaches(identity, NOW);

    for (const networkMode of NETWORK_MODES) {
      for (let slot = 1; slot <= 8; slot += 1) {
        const key = slotQuotaCacheKey('tavily', slot, FINGERPRINT, networkMode);
        expect(quotaCacheVersion(key, NOW)).toBe(1);
        expect(readQuotaReading(key, NOW, 60_000)).toBeUndefined();
      }
      const directKey = `tavily|${BASE_URL}|${FINGERPRINT}|${networkMode}`;
      expect(quotaCacheVersion(directKey, NOW)).toBe(2);
      expect(readQuotaReading(directKey, NOW, 60_000)).toBeUndefined();
      expect(quotaCacheVersion(slotQuotaCacheKey('firecrawl', 1, FINGERPRINT, networkMode), NOW)).toBe(0);
      expect(readQuotaReading(slotQuotaCacheKey('firecrawl', 1, FINGERPRINT, networkMode), NOW, 60_000)).toEqual({
        providerId: 'firecrawl',
        slot: 1,
        networkMode,
      });
    }
    expect(quotaCacheVersion(otherKey, NOW)).toBe(0);
    expect(readQuotaReading(otherKey, NOW, 60_000)).toEqual({ other: true });
  });

  test('无凭证身份只失效该来源已有读取并遵循知乎家族范围', () => {
    const tavilyKey = slotQuotaCacheKey('tavily', 9, FINGERPRINT, 'direct');
    const siblingSlotKey = slotQuotaCacheKey('tavily', 10, FINGERPRINT, 'auto');
    const firecrawlKey = slotQuotaCacheKey('firecrawl', 9, FINGERPRINT, 'direct');
    const zhihuKey = slotQuotaCacheKey('zhihu', 9, FINGERPRINT, 'direct');
    const zhihuSiteKey = slotQuotaCacheKey('zhihu-site', 9, FINGERPRINT, 'direct');
    for (const key of [tavilyKey, siblingSlotKey, firecrawlKey, zhihuKey, zhihuSiteKey]) recordQuotaReading(key, { key }, NOW, 1);

    invalidateQuotaCaches({ providerId: 'tavily', identity: `tavily|${BASE_URL}|` }, NOW);
    expect(quotaCacheVersion(tavilyKey, NOW)).toBe(1);
    expect(readQuotaReading(tavilyKey, NOW, 60_000)).toBeUndefined();
    expect(quotaCacheVersion(siblingSlotKey, NOW)).toBe(1);
    expect(readQuotaReading(siblingSlotKey, NOW, 60_000)).toBeUndefined();
    expect(quotaCacheVersion(firecrawlKey, NOW)).toBe(0);

    invalidateQuotaCaches({ providerId: 'zhihu', identity: `zhihu|${BASE_URL}|` }, NOW);
    expect(quotaCacheVersion(zhihuKey, NOW)).toBe(1);
    expect(quotaCacheVersion(zhihuSiteKey, NOW)).toBe(1);
    expect(readQuotaReading(zhihuKey, NOW, 60_000)).toBeUndefined();
    expect(readQuotaReading(zhihuSiteKey, NOW, 60_000)).toBeUndefined();
    expect(readQuotaReading(firecrawlKey, NOW, 60_000)).toEqual({ key: firecrawlKey });
  });

  test('版本与读取在六万毫秒边界过期且重新计数从一开始', () => {
    const key = slotQuotaCacheKey('tavily', 1, FINGERPRINT, 'auto');
    recordQuotaReading(key, { remaining: 10 }, NOW, 1);
    invalidateQuotaCaches({ providerId: 'tavily', identity: `tavily|${BASE_URL}|${FINGERPRINT}` }, NOW);
    expect(quotaCacheVersion(key, NOW)).toBe(2);

    const standaloneKey = 'tavily|standalone-reading';
    recordQuotaReading(standaloneKey, { remaining: 5 }, NOW, 2);
    invalidateQuotaCaches({ providerId: 'tavily', identity: 'tavily' }, NOW);
    expect(quotaCacheVersion(standaloneKey, NOW)).toBe(1);
    expect(quotaCacheVersion(standaloneKey, NOW + 59_999)).toBe(1);
    expect(quotaCacheVersion(standaloneKey, NOW + 60_000)).toBe(0);
    expect(quotaCacheVersion(key, NOW + 60_000)).toBe(0);
    expect(readQuotaReading(key, NOW + 60_000, 60_000)).toBeUndefined();

    recordQuotaReading(standaloneKey, { remaining: 8 }, NOW + 60_000, 3);
    invalidateQuotaCaches({ providerId: 'tavily', identity: 'tavily' }, NOW + 60_000);
    expect(quotaCacheVersion(standaloneKey, NOW + 60_000)).toBe(1);
  });
});

test.describe('配额缓存失效性能', { platforms: ['node'], tags: ['perf'] }, () => {
  test('三万版本项下批量失效不超过等次数版本查询的八倍', () => {
    for (let index = 0; index < 600; index += 1) {
      const prefix = index.toString(16).padStart(16, 'x');
      const fingerprint = `${prefix}${'0'.repeat(48)}`;
      invalidateQuotaCaches({ providerId: 'tavily', identity: `tavily|https://api${index}.example.test|${fingerprint}` }, NOW);
    }
    const identity = { providerId: 'tavily', identity: `tavily|${BASE_URL}|${FINGERPRINT}` };
    const probeKey = slotQuotaCacheKey('tavily', 1, FINGERPRINT, 'auto');
    for (let index = 0; index < 3; index += 1) {
      invalidateQuotaCaches(identity, NOW);
      quotaCacheVersion(probeKey, NOW);
    }

    const iterations = 20;
    const invalidateStart = performance.now();
    for (let index = 0; index < iterations; index += 1) invalidateQuotaCaches(identity, NOW);
    const invalidateMs = performance.now() - invalidateStart;
    const versionStart = performance.now();
    for (let index = 0; index < iterations; index += 1) quotaCacheVersion(probeKey, NOW);
    const versionMs = performance.now() - versionStart;

    expect(quotaCacheVersion(probeKey, NOW)).toBe(iterations + 3);
    expect(invalidateMs / versionMs).toBeLessThan(8);
  });
});
