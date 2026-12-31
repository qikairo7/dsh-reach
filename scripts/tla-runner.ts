import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { redactForCli } from './release/process.ts';

type Replacement = readonly [rule: string, from: string, to: string, label?: string, target?: 'model'];
type Override = { rule: string; name: string; replacement: string };
type Fault = Replacement | Override;

export interface Model {
  fileName: string;
  policy: string;
  functions: number;
  states: { generated: number; distinct: number } | { moreThan: number };
  invariants?: readonly string[];
  faults: readonly Fault[];
}

export function policyModel<Policy>(
  model: Omit<Model, 'faults'> & { faults: readonly (readonly [rule: string, name: keyof Policy & string, replacement: string])[] },
): Model {
  return { ...model, faults: model.faults.map(([rule, name, replacement]) => ({ rule, name, replacement })) };
}

function mutate(fault: Fault, source: string, policy: string, implementation: string) {
  const files = new Map([[policy, implementation]]);
  if ('replacement' in fault) {
    const { rule, name, replacement } = fault;
    files.set(posix.join(posix.dirname(policy), 'original.ts'), implementation);
    files.set(
      policy,
      "import * as real from './original.ts'; export * from './original.ts'; export const " +
        name +
        ': typeof real.' +
        name +
        ' = ' +
        replacement +
        ';',
    );
    return { source, files, rule, label: name };
  }
  const [rule, from, to, label = from, target] = fault;
  const original = target === 'model' ? source : implementation;
  const changed = original.replace(from, to);
  assert.ok(changed !== original, 'Fault injection did not change ' + label);
  if (target === 'model') source = changed;
  else files.set(policy, changed);
  return { source, files, rule, label };
}

async function verifyModel(model: Model) {
  const { fileName, policy, functions, states, faults } = model;
  const source = readFileSync(fileName, 'utf8');
  const implementation = readFileSync(policy, 'utf8');
  const mutants = faults.map((fault) => mutate(fault, source, policy, implementation));
  const { check, compile } = await import('tla');
  const invariants = model.invariants ?? [...new Set(faults.map((fault) => ('rule' in fault ? fault.rule : fault[0])))];

  async function explore(input: string, files: Map<string, string>, label: string, expected?: string) {
    const spec = await compile({ fileName, source: input, files });
    assert.ok('notes' in spec && 'exportCounts' in spec, 'Missing TLA-ts compiler diagnostics');
    assert.deepEqual(spec.notes, [], 'TLA-ts reported incomplete translation');
    assert.deepEqual(spec.exportCounts, { called: functions, functions, partlyCalled: 0, calledOnLiterals: 0, partlyChecked: 0 }, policy);
    const actual = [...spec.config.matchAll(/^INVARIANT (\w+)$/gmu)].map((match) => match[1]);
    assert.deepEqual(actual.sort(), [...invariants].sort(), 'Unexpected invariants for ' + label);
    const result = await check(spec);
    if (result.failure) throw new Error(result.failure.message);
    const violation = result.violation;
    if (violation?.name !== expected) {
      const trace = violation?.trace.map((step) => step.label?.split(' line ')[0] ?? step.action ?? 'init').join(' -> ');
      throw new Error(
        label + ': expected ' + (expected ?? 'success') + ', got ' + (violation?.name ?? result.status) + (trace ? ': ' + trace : ''),
      );
    }
    if (expected !== undefined) {
      assert.equal(result.status, 'invariant-violation', label);
      assert.ok(violation && violation.trace.length > 1, label + ': missing counterexample trace');
    } else {
      assert.equal(result.status, 'success', label);
      assert.equal(result.queuedStates, 0, label);
      if ('moreThan' in states) assert.ok(result.distinctStates > states.moreThan, label);
      else {
        assert.equal(result.generatedStates, states.generated, label);
        assert.equal(result.distinctStates, states.distinct, label);
      }
    }
  }

  await explore(source, new Map([[policy, implementation]]), policy);
  for (const mutant of mutants) {
    await explore(mutant.source, mutant.files, mutant.label, mutant.rule);
  }
  return faults.length;
}

export type ModelResult =
  { fileName: string; status: 'verified'; counterexamples: number } | { fileName: string; status: 'failed'; message: string };

export async function runModel(model: Model): Promise<ModelResult> {
  const { fileName } = model;
  try {
    const counterexamples = await verifyModel(model);
    return { fileName, status: 'verified', counterexamples };
  } catch (error) {
    return { fileName, status: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
}

export async function verifyGroup(models: readonly Model[]) {
  const results: ModelResult[] = [];
  for (const model of models) results.push(await runModel(model));
  return results;
}

export function isEntry(url: string) {
  return process.argv[1] !== undefined && realpathSync(new URL(url)) === realpathSync(process.argv[1]);
}

export async function runStandalone(url: string, models: readonly Model[]) {
  if (isEntry(url)) await reportGroup(() => verifyGroup(models));
}

function failureSummary(error: unknown) {
  const message = redactForCli(error instanceof Error ? error.message : String(error)).replaceAll(process.cwd(), '.');
  const summary = message.replace(/\s+/gu, ' ');
  if (summary.length <= 300) return summary;
  const file = 'dsh-tla-' + randomUUID() + '.log';
  try {
    writeFileSync(join(tmpdir(), file), message.slice(0, 8192), { flag: 'wx', mode: 0o600 });
    return summary.slice(0, 300) + '... See ' + file + ' in the system temporary directory';
  } catch {
    return summary.slice(0, 300) + '... Could not write the diagnostic file';
  }
}

export async function reportGroup(run: () => Promise<ModelResult[]>) {
  const start = performance.now();
  try {
    const results = await run();
    const failures = results.filter((result) => result.status === 'failed');
    if (failures.length > 0) {
      const details = failures.map(({ fileName, message }) => fileName + ': ' + message).join(' | ');
      throw new Error('failed=' + failures.length + '/' + results.length + ' ' + details);
    }
    const counterexamples = results.reduce((total, result) => total + (result.status === 'verified' ? result.counterexamples : 0), 0);
    console.log(
      'TLA-ts PASS models=%d counterexamples=%d elapsedMs=%d',
      results.length,
      counterexamples,
      Math.round(performance.now() - start),
    );
  } catch (error) {
    console.log('TLA-ts FAIL ' + failureSummary(error));
    process.exitCode = 1;
  }
}
