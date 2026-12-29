import assert from 'node:assert/strict';
import { expect } from 'e2e';
import {
  ENRICHMENT_MARKER,
  OTHER_PAGE_TEXT,
  PAGE_TEXT,
  PAGE_URL,
  installNetworkFixture,
  withHost,
} from '../support/host-enrichment-cache.ts';

export async function runSensitiveCacheIsolation() {
  let text = PAGE_TEXT;
  const network = installNetworkFixture(PAGE_URL, () => text);
  try {
    await withHost(async ({ search, fetch }) => {
      const first = await fetch.fetch({ url: PAGE_URL });
      assert.ok(first.body.content.includes(ENRICHMENT_MARKER));
      text = PAGE_TEXT.replace(ENRICHMENT_MARKER, 'private-marker');
      const result = await search.search({ query: 'TypeScript compiler options api_key=private-value', maxResults: 1 });
      assert.ok(result.sources[0]?.summary?.includes('private-marker'));
      assert.deepEqual(network.requestedUrls, ['/enrichment-cache', '/enrichment-cache']);
      const page = await fetch.fetch({ url: PAGE_URL });
      assert.equal(page.body.content, first.body.content);
      assert.ok(!page.body.content.includes('private-marker'));
      assert.deepEqual(network.requestedUrls, ['/enrichment-cache', '/enrichment-cache']);
    });
  } finally {
    network.restore();
  }
}

export async function runSensitiveQueryDoesNotWarmPublicCache() {
  const network = installNetworkFixture();
  try {
    await withHost(async ({ search, fetch }) => {
      const result = await search.search({ query: 'TypeScript compiler options api_key=private-value', maxResults: 1 });
      expect(result.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
      await fetch.fetch({ url: PAGE_URL });
      expect(network.requestedUrls).toEqual(['/enrichment-cache', '/enrichment-cache']);
    });
  } finally {
    network.restore();
  }
}

export async function runMissingSectionKeepsCandidateSummary() {
  const missing = PAGE_URL + '#missing';
  const network = installNetworkFixture(missing);
  try {
    await withHost(async ({ search, fetch }) => {
      const result = await fetch.fetch({ url: missing });
      expect(result.url).toBe(PAGE_URL);
      expect(result.body.content).toContain(ENRICHMENT_MARKER);
      const found = await search.search({ query: 'TypeScript compiler options module resolution reference', maxResults: 1 });
      expect(found.sources[0]?.summary).toBe('Short search excerpt.');
      expect(found.sources[0]?.url).toBe(missing);
    });
  } finally {
    network.restore();
  }
}

export async function runEnrichment400KeepsCandidateSummary() {
  const network = installNetworkFixture(PAGE_URL, OTHER_PAGE_TEXT, 400);
  try {
    await withHost(async ({ search }) => {
      const result = await search.search({ query: 'TypeScript compiler options module resolution reference', maxResults: 1 });
      expect(result.sources.map((source) => source.url)).toEqual([PAGE_URL]);
      expect(result.sources[0]?.summary).toBe('Short search excerpt.');
      expect(result.sources[0]?.summary).not.toContain(ENRICHMENT_MARKER);
      expect(network.requestedUrls).toEqual(['/enrichment-cache']);
    });
  } finally {
    network.restore();
  }
}

export async function runRedirectKeepsCandidateSummary() {
  const redirected = installNetworkFixture(PAGE_URL, OTHER_PAGE_TEXT);
  redirected.redirects.set('/enrichment-cache', '/other-version');
  try {
    await withHost(async ({ search }) => {
      const result = await search.search({ query: 'TypeScript compiler options module resolution reference', maxResults: 1 });
      expect(result.sources.map((source) => source.url)).toEqual([PAGE_URL]);
      expect(result.sources[0]?.summary).toBe('Short search excerpt.');
      expect(result.sources[0]?.summary).not.toContain(ENRICHMENT_MARKER);
      expect(redirected.requestedUrls).toEqual(['/enrichment-cache', '/other-version']);
    });
  } finally {
    redirected.restore();
  }
  const normalNetwork = installNetworkFixture();
  try {
    await withHost(async ({ search }) => {
      const normalResult = await search.search({ query: 'TypeScript compiler options module resolution reference', maxResults: 1 });
      expect(normalResult.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
      expect(normalResult.sources[0]?.summary?.length).toBeGreaterThanOrEqual(800);
      expect(normalNetwork.requestedUrls).toEqual(['/enrichment-cache']);
    });
  } finally {
    normalNetwork.restore();
  }
}

export async function runTokenizedPublicQueryIsNotCached() {
  const network = installNetworkFixture(`${PAGE_URL}?token=private-value`);
  try {
    await withHost(async ({ search }) => {
      for (const query of ['TypeScript compiler options', 'TypeScript module resolution']) {
        const result = await search.search({ query, maxResults: 1 });
        expect(result.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
      }
      expect(network.requestedUrls).toEqual(['/enrichment-cache?token=private-value', '/enrichment-cache?token=private-value']);
    });
  } finally {
    network.restore();
  }
}
