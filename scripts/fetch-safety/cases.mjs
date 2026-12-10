import assert from 'node:assert/strict';

import { trustCheck } from '../../src/trust.ts';
import { trustContextFor } from './harness.mjs';

export async function c280ManagementTrustsSameOrigin() {
  const request = (headers) => ({ headers });
  const open = trustCheck(trustContextFor(undefined));
  assert.equal(open(request({ host: 'dsh.example', origin: 'https://dsh.example' })), undefined, 'host 与 origin 一致时放行');
  assert.equal(
    open(request({ host: 'dsh.example', 'sec-fetch-site': 'same-origin' })),
    undefined,
    '没有 origin 时 sec-fetch-site=same-origin 放行',
  );
  assert.equal(open(request({ host: 'dsh.example', 'sec-fetch-site': 'none' })), undefined, '没有 origin 时 sec-fetch-site=none 放行');
  const refusals = [
    ['没有 host', { origin: 'https://dsh.example' }],
    ['host 是空串', { host: '', origin: 'https://dsh.example' }],
    ['origin 是别的站点', { host: 'dsh.example', origin: 'https://evil.example' }],
    ['origin 不是合法 URL', { host: 'dsh.example', origin: '::not a url::' }],
    ['既没有 origin 也没有 sec-fetch-site', { host: 'dsh.example' }],
    ['sec-fetch-site 是跨站', { host: 'dsh.example', 'sec-fetch-site': 'cross-site' }],
    ['sec-fetch-site 是 same-site', { host: 'dsh.example', 'sec-fetch-site': 'same-site' }],
  ];
  for (const [label, headers] of refusals) {
    const refusal = open(request(headers));
    assert.equal(refusal?.status, 403, `${label} 必须按 403 拒`);
    assert.equal(refusal?.code, 'forbidden', `${label} 必须报 forbidden`);
  }
}

export async function c281TrustAdmitsAndResetsOnUnload() {
  const given = { decision: { peer: {} } };
  const connection = { admit: () => given.decision };
  let dispose;
  const webContext = {
    get(name) {
      return name === 'connection' ? connection : undefined;
    },
    plugin(spec) {
      dispose = spec.apply(webContext);
    },
  };
  const trust = trustCheck(webContext);
  assert.equal(typeof dispose, 'function', '认证插件必须交回卸载回调');
  const request = { headers: { host: 'dsh.example', origin: 'https://evil.example' } };
  assert.equal(trust(request), undefined, '有认证插件时同源判定交给 admit，origin 不再参与');
  const decisionTable = [
    [{ rejection: 401 }, 401, 'unauthorized'],
    [{ rejection: 403 }, 403, 'forbidden'],
    [{ rejection: 503 }, 503, 'unavailable'],
    [{}, 503, 'unavailable'],
  ];
  for (const [decision, status, code] of decisionTable) {
    given.decision = decision;
    const refusal = trust(request);
    assert.equal(refusal?.status, status, JSON.stringify(decision));
    assert.equal(refusal?.code, code, JSON.stringify(decision));
  }
  given.decision = new Error('verification failed');
  assert.equal(trust(request)?.status, 503, 'admit 抛错按不可用拒，不许当成放行');
  given.decision = { peer: {} };
  dispose();
  const afterUnload = trust({ headers: { host: 'dsh.example', origin: 'https://dsh.example' } });
  assert.equal(afterUnload?.status, 503, '插件卸载后必须复位成 503，不许退回同源判定');
  assert.equal(afterUnload?.code, 'unavailable');
}
