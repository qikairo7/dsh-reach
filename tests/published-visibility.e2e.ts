import { expect, test } from 'e2e';
import { verifyPublished } from '../scripts/verify-published.ts';
import { expectRejects } from './support/assert-throws.ts';
import { DEFAULT_PACKAGE_NAME, DEFAULT_TAG, DEFAULT_VERSION, FULL_SHA_A, createMockPublishedWorld } from './support/release-helpers.ts';

function publication(visibleAfterMs: number) {
  const world = createMockPublishedWorld(Buffer.from('release'), { npmLatest: '0.6.0' });
  let elapsedMs = 0;
  const verify = () =>
    verifyPublished({
      repository: 'qikairo7/dsh-reach',
      packageName: DEFAULT_PACKAGE_NAME,
      version: DEFAULT_VERSION,
      tag: DEFAULT_TAG,
      sha: FULL_SHA_A,
      fetchImpl: async (url, init) => {
        if (elapsedMs >= visibleAfterMs) world.npmLatest = DEFAULT_VERSION;
        return world.fetchImpl(url, init);
      },
      now: () => elapsedMs,
      sleep: async (delayMs) => {
        elapsedMs += delayMs;
      },
    });
  return { verify, tarball: world.tarball, elapsed: () => elapsedMs };
}

test.describe('发布产物一致性', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('npm latest 延迟三分钟可见时仍能核验正式包', async () => {
    const release = publication(180_000);
    expect((await release.verify()).npmLatest).toBe(DEFAULT_VERSION);
    expect(release.elapsed()).toBeGreaterThanOrEqual(180_000);
  });

  test('npm latest 始终不更新时在验证预算内失败', async () => {
    const release = publication(Infinity);
    await expectRejects(release.verify, /npm latest does not match|budget exhausted/u);
    expect(release.elapsed()).toBeLessThanOrEqual(600_000);
  });

  test('发布包发生变化时立即拒绝，不等待注册表刷新', async () => {
    const release = publication(0);
    release.tarball.fill(0);
    await expectRejects(release.verify, /digest does not match SHA256SUMS/u);
    expect(release.elapsed()).toBe(0);
  });
});
