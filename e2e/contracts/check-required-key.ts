import assert from 'node:assert/strict';

import { createInvariantRegistry, runChecks, withRecordingFetch } from '../../scripts/gates-lib.ts';
import {
  findAll,
  findNode,
  openSettingsPage,
  revealBackend,
  rowOf,
  saveOf,
  settingsSection,
  textOf,
} from '../../scripts/helpers/client-fixture.ts';
import type { FixtureNode } from '../../scripts/helpers/client-fixture.ts';
import { mountPlugin } from './helpers/apply-host.ts';

const { invariant, asEntries } = createInvariantRegistry();
const services = ['zhihu', 'tinyfish', 'crawl4ai'];

function click(button: FixtureNode | undefined) {
  assert.ok(button?.props.onClick);
  assert.notEqual(button.props.disabled, true);
  button.props.onClick();
}

for (const id of services) {
  invariant(`required-key:save:${id}`, async () => {
    const field = `${id}Enabled`;
    const section = settingsSection({ [field]: false, cloudFetchEnabled: true });
    let requests = 0;
    const page = await openSettingsPage({
      section,
      fetch: async () => {
        requests += 1;
        throw new Error('No provider requests expected');
      },
    });
    const toggle = () => findNode(rowOf(page.getTree(), id), (node) => node.props.role === 'switch');
    click(toggle());
    click(saveOf(await page.settle()));
    await page.settle();
    assert.equal(section.value[field], true);
    assert.equal(page.harness.credentialSetCalls.length, 0);
    assert.equal(page.harness.credentialUnsetCalls.length, 0);
    await page.remount();
    const tree = await revealBackend(page, id);
    assert.equal(toggle()?.props['aria-checked'], true);
    assert.match(textOf(rowOf(tree, id)), /Key to fill/u);
    const detail = findNode(tree, (node) => node.props['data-service-detail'] === id);
    assert.ok(detail);
    const slot = findNode(detail, (node) => node.props['data-secret'] === `${id}:1`);
    assert.equal(findNode(slot, (node) => node.type === 'input')?.props.disabled, false);
    const actions = findAll(detail, (node) => node.props['data-probe'] !== undefined || node.props['data-quota-slot'] !== undefined);
    assert.equal(actions.length, id === 'crawl4ai' ? 2 : 3);
    for (const action of actions) assert.equal(findNode(action, (node) => node.type === 'button')?.props.disabled, true);
    assert.equal(requests, 0);
    assert.match(textOf(detail), /No key, so this does not run/u, `${id} must explain why it will not run`);
    click(toggle());
    const off = await page.settle();
    assert.equal(toggle()?.props['aria-checked'], false);
    assert.doesNotMatch(textOf(rowOf(off, id)), /Key to fill/u);
  });
}

invariant('required-key:controls', async () => {
  const page = await openSettingsPage({
    section: settingsSection({ tinyfishEnabled: true, anysearchEnabled: true }),
    credentialsDescribe: () => ({ ok: true, value: { TINYFISH_API_KEY: { configured: true } } }),
  });
  for (const id of ['tinyfish', 'anysearch']) {
    const tree = await revealBackend(page, id);
    const detail = findNode(tree, (node) => node.props['data-service-detail'] === id);
    assert.ok(detail);
    assert.doesNotMatch(textOf(detail), /No key, so this does not run/u);
    const probe = findNode(detail, (node) => node.props['data-probe'] === `${id}:search`);
    assert.equal(findNode(probe, (node) => node.type === 'button')?.props.disabled, false);
  }
});

invariant('required-key:auto', async () => {
  const { calls } = await withRecordingFetch(async () => {
    for (const id of [...services, 'zhihu-site']) {
      const service = id === 'zhihu-site' ? 'zhihu' : id;
      const reference = `DSH_REACH_UNSET_${service.toUpperCase()}`;
      assert.ok(process.env[reference] === undefined);
      const { search, fetch } = mountPlugin({
        config: {
          [`${service}Enabled`]: true,
          [`${service}ApiKeyEnv`]: reference,
          zhihuSearchMode: id === 'zhihu-site' ? 'site' : 'global',
          cloudFetchEnabled: true,
          httpEnabled: false,
          anysearchEnabled: false,
          keenableEnabled: false,
          exaEnabled: false,
          tavilyEnabled: false,
          firecrawlEnabled: false,
          searchMode: 'fast',
          fastPrimaryProvider: id,
          intentRouting: false,
          defaultSearchOrder: [id],
          chineseSearchOrder: [id],
          fetchOrder: [id],
          cleanFetchOrder: [id],
        },
        credentials: { resolve: async () => undefined },
      });
      const autoSearch = search.get('auto');
      assert.ok(autoSearch?.search);
      assert.equal(await search.get(id)?.ready?.(undefined), false);
      await assert.rejects(autoSearch.search({ query: 'sample' }), { code: 'WEB_PROVIDER_UNAVAILABLE' });
      if (service === 'zhihu') continue;
      const autoFetch = fetch.get('auto');
      assert.ok(autoFetch?.fetch);
      assert.equal(await fetch.get(id)?.ready?.(undefined), false);
      await assert.rejects(autoFetch.fetch({ url: 'https://example.com/' }), { code: 'WEB_PROVIDER_UNAVAILABLE' });
    }
  });
  assert.equal(calls.length, 0);
});

await runChecks(asEntries(), { failure: 'full' });
