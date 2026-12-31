import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { adaptiveModels } from './check-adaptive.ts';
import { cooldownModels } from './check-cooldown.ts';
import { deliveryModels } from './check-delivery.ts';
import { partitionModels } from './check-partitions.ts';
import { reviewModels } from './check-review-model.ts';
import { policyModels } from './check-tla.ts';
import { turnModels } from './check-turn.ts';
import { verificationModels } from './check-verification-models.ts';
import { isEntry, reportGroup, runModel, type Model, type ModelResult } from './tla-runner.ts';

const policies = [...policyModels, ...cooldownModels, ...partitionModels];
const workflows = [...turnModels, ...reviewModels, ...adaptiveModels, ...deliveryModels, ...verificationModels];
const all = [...policies, ...workflows];

async function collect(models: readonly Model[], results: ModelResult[]) {
  const worker = new Worker(new URL(import.meta.url), { workerData: models.slice(results.length).map((model) => model.fileName) });
  let failure: string | undefined;
  function abort(reason: string) {
    failure ??= reason;
    void worker.terminate();
  }
  const timer = setTimeout(() => {
    abort(results.length === models.length ? 'Worker did not exit after reporting all models' : 'Model timed out after 300 seconds');
  }, 300_000);
  worker.on('message', (result: ModelResult) => {
    if (failure) return;
    const model = models[results.length];
    if (!model || result?.fileName !== model.fileName) return abort('Unexpected model result');
    if (result.status === 'verified' && result.counterexamples === model.faults.length) results.push(result);
    else if (result.status === 'failed' && typeof result.message === 'string') results.push(result);
    else return abort('Incomplete model evidence');
    timer.refresh();
  });
  try {
    const [code] = await once(worker, 'exit');
    assert.ok(!failure, failure);
    assert.equal(code, 0, 'Worker failed with exit ' + code);
    assert.equal(results.length, models.length, 'Worker exited without complete evidence');
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

async function runLane(models: readonly Model[]) {
  const results: ModelResult[] = [];
  while (results.length < models.length) {
    try {
      await collect(models, results);
    } catch (error) {
      if (results.length === models.length) results.pop();
      const fileName = models[results.length].fileName;
      results.push({ fileName, status: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}

function parallelModelLanes() {
  return (
    availableParallelism() >= 4 && process.availableMemory() >= 4 * 1024 ** 3 && Number(process.env.DSH_VERIFICATION_CONCURRENCY ?? '2') > 1
  );
}

function verifyModelInventory() {
  const root = 'scripts/tla';
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tla.ts'))
    .map((file) => root + '/' + file.replaceAll('\\', '/'));
  const registered = new Set<string>();
  for (const { fileName } of all) {
    assert.ok(!registered.has(fileName), 'Duplicate model: remove the extra registration for ' + fileName);
    assert.ok(files.includes(fileName), 'Missing model: restore ' + fileName);
    registered.add(fileName);
  }
  for (const file of files) assert.ok(registered.has(file), 'Register ' + file + ' in check-models.ts');
}

async function runAllModels() {
  verifyModelInventory();
  const lanes = parallelModelLanes() ? [policies, workflows] : [all];
  return (await Promise.all(lanes.map(runLane))).flat();
}

if (isEntry(import.meta.url)) {
  if (parentPort) {
    const names: unknown = workerData;
    assert.ok(Array.isArray(names));
    for (const name of names) {
      const model = all.find((entry) => entry.fileName === name);
      assert.ok(model, 'Unregistered model: ' + name);
      parentPort.postMessage(await runModel(model));
    }
  } else {
    await reportGroup(runAllModels);
  }
}
