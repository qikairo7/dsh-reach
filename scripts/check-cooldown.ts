import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { check, compile } from 'tla';

const fileName = 'scripts/tla/cooldown.tla.ts';
const source = await readFile(fileName, 'utf8');
async function explore(model: string) {
  const spec = await compile({ fileName, source: model });
  const result = await check(spec);
  if (result.failure) throw new Error(result.failure.message);
  return result;
}
const result = await explore(source);
assert.equal(result.status, 'success');
assert.equal(result.queuedStates, 0);
assert.ok(result.distinctStates > 20);
console.log('TLA-ts cooldown states', result.distinctStates);
assert.equal(
  (await explore(source.replace('if (second > latest) latest = second;', 'latest = second;'))).violation?.name,
  'longestDeadline',
);
assert.equal((await explore(source.replace('now >= latest', 'now > latest'))).violation?.name, 'expiresOnTime');
assert.equal((await explore(source.replace('otherDeadline = now + 1;', 'otherDeadline = latest;'))).violation?.name, 'independentKey');
