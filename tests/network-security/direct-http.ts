import assert from 'node:assert/strict';
import { startServer, withDnsPromisesLookup, withHostToolRuntime, withOfflineNetworkGuard } from '../support/network-security-runtime.ts';
import { PUBLIC_PAGE_TEXT, expectAbsent, expectPublicToolFailure, httpConfig } from '../support/network-security-fixtures.ts';

export async function runDirectHttpRedirectIsolation() {
  await withOfflineNetworkGuard(async (attempts) => {
    const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
    try {
      const locations = [
        'http://127.0.0.1:' + victim.port + '/loop-target',
        'http://localhost:' + victim.port + '/loop-target',
        'http://10.9.8.7/private',
        'http://172.20.1.1/private',
        'http://192.168.50.10/private',
        'http://169.254.169.254/latest/meta-data/',
        'http://[::1]/private',
        'https://rebind-target.example/private',
      ];
      const cases = [302, 307].flatMap((status) => locations.map((location) => ({ status, location })));
      const fixtures = cases.map((entry, index) => ({
        url: 'https://start-' + index + '.example/page',
        method: 'GET',
        status: entry.status,
        headers: { location: entry.location },
        body: '',
        maxUses: 1,
      }));
      await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures }, async ({ tools, outbound }) => {
        await withDnsPromisesLookup(
          (hostname) => (hostname === 'rebind-target.example' ? [{ address: '127.0.0.1', family: 4 }] : undefined),
          async () => {
            for (const [index] of cases.entries()) {
              const startURL = 'https://start-' + index + '.example/page';
              const before = outbound.length;
              const message = await expectPublicToolFailure(tools.web_fetch, { url: startURL }, 'WEB_PRIVATE_URL');
              expectAbsent(message, PUBLIC_PAGE_TEXT);
              assert.deepEqual(
                outbound.slice(before).map((record) => record.target),
                [startURL],
              );
            }
          },
        );
      });
      assert.equal(victim.hits.length, 0);
    } finally {
      await victim.close();
    }
    assert.deepEqual(attempts, []);
  });
}

export async function runDirectRedirectChainLimits() {
  await withOfflineNetworkGuard(async (attempts) => {
    const hopFixtures = Array.from({ length: 6 }, (_, index) => ({
      url: 'https://example.org/hop-' + index,
      method: 'GET',
      status: index === 0 ? 301 : 302,
      headers: { location: '/hop-' + (index + 1) },
      body: '',
      maxUses: 1,
    }));
    await withHostToolRuntime(
      {
        pluginConfig: httpConfig(),
        fixtures: [
          {
            url: 'https://example.org/non-http',
            method: 'GET',
            status: 302,
            headers: { location: 'file:///etc/passwd' },
            body: '',
            maxUses: 1,
          },
          ...hopFixtures,
        ],
      },
      async ({ tools, outbound }) => {
        const nonHttpBefore = outbound.length;
        await expectPublicToolFailure(tools.web_fetch, { url: 'https://example.org/non-http' }, 'WEB_REDIRECT_BLOCKED');
        assert.deepEqual(
          outbound.slice(nonHttpBefore).map((record) => record.target),
          ['https://example.org/non-http'],
        );

        const hopBefore = outbound.length;
        await expectPublicToolFailure(tools.web_fetch, { url: 'https://example.org/hop-0' }, 'WEB_REDIRECT_BLOCKED');
        assert.deepEqual(
          outbound.slice(hopBefore).map((record) => record.target),
          Array.from({ length: 6 }, (_, index) => 'https://example.org/hop-' + index),
        );
      },
    );
    assert.deepEqual(attempts, []);
  });
}

export async function runDnsRebindingIsolation() {
  await withOfflineNetworkGuard(async (attempts) => {
    const addresses = ['127.0.0.1', '10.10.0.8', '192.168.1.99', '169.254.169.254'];
    const sequences = new Map<string, { addresses: string[]; calls: number }>();
    const fixtures: Array<{
      url: string;
      method: string;
      status?: number;
      headers?: Record<string, string>;
      body?: string;
      maxUses?: number;
    }> = [];
    for (const [index, address] of addresses.entries()) {
      const rebind = 'rebind-' + index + '.example';
      const privateFirst = 'private-first-' + index + '.example';
      sequences.set(rebind, { addresses: ['203.0.113.10', address], calls: 0 });
      sequences.set(privateFirst, { addresses: [address], calls: 0 });
      fixtures.push(
        {
          url: 'https://' + rebind + '/start',
          method: 'GET',
          status: 302,
          headers: { location: '/next' },
          body: '',
          maxUses: 1,
        },
        {
          url: 'https://' + rebind + '/next',
          method: 'GET',
          headers: { 'content-type': 'text/html' },
          body: '<html><body><main>' + PUBLIC_PAGE_TEXT + '</main></body></html>',
        },
        {
          url: 'https://' + privateFirst + '/start',
          method: 'GET',
          headers: { 'content-type': 'text/html' },
          body: '<html><body><main>' + PUBLIC_PAGE_TEXT + '</main></body></html>',
        },
      );
    }
    await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures }, async ({ tools, outbound }) => {
      await withDnsPromisesLookup(
        (hostname) => {
          const sequence = sequences.get(hostname);
          if (sequence === undefined) return undefined;
          const address = sequence.addresses[Math.min(sequence.calls, sequence.addresses.length - 1)];
          sequence.calls += 1;
          return [{ address, family: 4 }];
        },
        async () => {
          for (const [index] of addresses.entries()) {
            const rebind = 'rebind-' + index + '.example';
            const before = outbound.length;
            await expectPublicToolFailure(tools.web_fetch, { url: 'https://' + rebind + '/start' }, 'WEB_PRIVATE_URL');
            assert.deepEqual(
              outbound.slice(before).map((record) => record.target),
              ['https://' + rebind + '/start'],
            );
            assert.equal(sequences.get(rebind)?.calls, 2);

            const privateFirst = 'private-first-' + index + '.example';
            const privateBefore = outbound.length;
            await expectPublicToolFailure(tools.web_fetch, { url: 'https://' + privateFirst + '/start' }, 'WEB_PRIVATE_URL');
            assert.equal(outbound.length, privateBefore);
            assert.equal(sequences.get(privateFirst)?.calls, 1);
          }
        },
      );
    });
    assert.deepEqual(attempts, []);
  });
}
