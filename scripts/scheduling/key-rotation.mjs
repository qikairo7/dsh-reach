import { hasErrorCode, webError } from '../../src/errors.ts';
import { equal, ok, same } from '../gates-lib.mjs';

function candidatesKeptBeforeTightening(log, runs) {
  const problems = [];
  for (const run of runs) {
    const calls = log.filter((event) => event.kind === 'call' && event.invoke === run.id);
    const settles = calls.map((call) =>
      log.find((event) => (event.kind === 'ok' || event.kind === 'fail') && event.startedAt === call.index),
    );
    for (let index = 0; index < calls.length - 1; index += 1) {
      if (settles[index]?.kind === 'ok') {
        problems.push({ property: 'P2', run, detail: `${calls[index].subject} answered and the invoke still walked to a later key` });
      }
    }
    if (run.outcome?.error === undefined) continue;
    const last = settles[settles.length - 1];
    const lastCall = calls[calls.length - 1];
    if (last?.kind !== 'fail') {
      problems.push({ property: 'P2', run, detail: 'the invoke threw without a failing attempt behind it' });
      continue;
    }
    if (run.outcome.error !== last.error) {
      problems.push({ property: 'P2', run, detail: 'the thrown error is not the error of the last attempt' });
    }
    for (const key of run.keys.slice(run.keys.indexOf(lastCall.subject) + 1)) {
      const rested = log.some((event) => event.kind === 'fail' && event.subject === key && event.index < run.enter.index);
      if (!rested) problems.push({ property: 'P2', run, detail: `the invoke threw on ${lastCall.subject} while ${key} was still open` });
    }
  }
  return problems;
}

export function keyRotationChecks({ Gates, keyringSurface, enumerate, candidatesKept, quotaError }) {
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  const failOn = (table) => (_invoke, key) => table[key];

  const verdictOf = (judge, log, run) => judge(log, [run]).map((problem) => problem.detail);

  const rotatableSamples = () => {
    const enter = (invoke) => ({ index: 0, kind: 'enter', invoke, subject: undefined });
    const early = [
      enter('A'),
      { index: 1, kind: 'call', invoke: 'A', subject: 'ka' },
      { index: 2, kind: 'fail', invoke: 'A', subject: 'ka', startedAt: 1, error: quotaError('ka') },
    ];
    const walk = [
      enter('B'),
      { index: 1, kind: 'call', invoke: 'B', subject: 'ka' },
      { index: 2, kind: 'fail', invoke: 'B', subject: 'ka', startedAt: 1, error: quotaError('ka') },
      { index: 3, kind: 'call', invoke: 'B', subject: 'kb' },
      { index: 4, kind: 'fail', invoke: 'B', subject: 'kb', startedAt: 3, error: quotaError('kb') },
    ];
    const mismatchRun = { id: 'A', keys: ['ka', 'kb'], enter: early[0], outcome: { error: quotaError('ka') } };
    return [
      {
        label: 'the rotatable early stop',
        log: early,
        run: { id: 'A', keys: ['ka', 'kb'], enter: early[0], outcome: { error: early[2].error } },
      },
      {
        label: 'the rotatable full walk',
        log: walk,
        run: { id: 'B', keys: ['ka', 'kb'], enter: walk[0], outcome: { error: walk[4].error } },
      },
      { label: 'the rotatable mismatched throw', log: early, run: mismatchRun },
    ];
  };

  async function s23NonRotatableOnSecondKeyStopsTheRotation() {
    const gates = new Gates();
    const log = [];
    const built = keyringSurface(
      () => true,
      ['A'],
      undefined,
      ['ka', 'kb', 'kc'],
      failOn({ ka: false, kb: webError('fake backend broke on kb', 'WEB_INVALID_RESPONSE') }),
    )(gates, log);
    const run = built.runs[0];
    await flush();
    equal(gates.release(['A:ka']), true, 'the quota failure on the first key never reached its gate');
    await flush();
    equal(gates.release(['A:kb']), true, 'the non-rotatable failure on the second key never reached its gate');
    await flush();
    gates.close();
    gates.releaseAll();
    await run.promise;
    const walked = log.filter((event) => event.kind === 'call' && event.subject === 'kc');
    equal(walked.length, 0, `the rotation walked past the non-rotatable failure and still made ${walked.length} call(s) on kc`);
    ok(
      hasErrorCode(run.outcome?.error, 'WEB_INVALID_RESPONSE'),
      `the invoke did not end on the second key's non-rotatable error: ${String(run.outcome?.error)}`,
    );
    same(verdictOf(candidatesKept, log, run), [], 'the P2 judge accused the correct immediate stop behind the non-rotatable failure');
    return 'a non-rotatable failure on the second key stops the rotation at once and the judge keeps the immediate stop quiet';
  }

  async function s24AllRotatableVerdictsUnchanged() {
    const walks = [];
    for (const failing of [['ka'], ['ka', 'kb']]) {
      for (const state of await enumerate(keyringSurface((invoke, key) => !failing.includes(key), ['A']))) {
        walks.push({ failing, state });
      }
    }
    ok(walks.length >= 2, `the all-rotatable control only produced ${walks.length} schedule(s), so the enumerator went vacuous`);
    for (const walk of walks) {
      const label = `[${walk.failing.join(', ')}]`;
      const calls = walk.state.log.filter((event) => event.kind === 'call' && event.invoke === 'A');
      const fails = walk.state.log.filter((event) => event.kind === 'fail');
      equal(calls.length, 2, `the all-rotatable walk ${label} degenerated to ${calls.length} call(s) on one invoke`);
      ok(fails.length >= 1, `the all-rotatable walk ${label} never failed, so the rotation premise vanished`);
      same(
        verdictOf(candidatesKept, walk.state.log, walk.state.runs[0]),
        verdictOf(candidatesKeptBeforeTightening, walk.state.log, walk.state.runs[0]),
        `the tightened judge drifted from the pre-tightening judge on the all-rotatable walk ${label}`,
      );
    }
    for (const sample of rotatableSamples()) {
      same(
        verdictOf(candidatesKept, sample.log, sample.run),
        verdictOf(candidatesKeptBeforeTightening, sample.log, sample.run),
        `the tightened judge drifted from the pre-tightening judge on ${sample.label}`,
      );
    }
    const [early, full, mismatch] = rotatableSamples();
    same(
      verdictOf(candidatesKeptBeforeTightening, early.log, early.run),
      ['the invoke threw on ka while kb was still open'],
      'the frozen pre-tightening judge stopped flagging the rotatable early stop',
    );
    same(
      verdictOf(candidatesKeptBeforeTightening, full.log, full.run),
      [],
      'the frozen pre-tightening judge started flagging a completed rotatable walk',
    );
    same(
      verdictOf(candidatesKeptBeforeTightening, mismatch.log, mismatch.run),
      ['the thrown error is not the error of the last attempt', 'the invoke threw on ka while kb was still open'],
      'the frozen pre-tightening judge stopped checking the thrown error identity',
    );
    return 'on all-rotatable walks and samples the tightened judge matches the frozen pre-tightening judge verdict for verdict';
  }

  function s25JudgeSeparatesRotatableFromNonRotatable() {
    const [early, , mismatch] = rotatableSamples();
    const stopped = [
      { index: 0, kind: 'enter', invoke: 'A', subject: undefined },
      { index: 1, kind: 'call', invoke: 'A', subject: 'ka' },
      {
        index: 2,
        kind: 'fail',
        invoke: 'A',
        subject: 'ka',
        startedAt: 1,
        error: webError('fake returned garbage on ka', 'WEB_INVALID_RESPONSE'),
      },
    ];
    const stoppedRun = { id: 'A', keys: ['ka', 'kb'], enter: stopped[0], outcome: { error: stopped[2].error } };
    same(verdictOf(candidatesKept, stopped, stoppedRun), [], 'the judge flagged the correct immediate stop on a non-rotatable failure');
    const rotating = [
      { index: 0, kind: 'enter', invoke: 'B', subject: undefined },
      { index: 1, kind: 'call', invoke: 'B', subject: 'ka' },
      {
        index: 2,
        kind: 'fail',
        invoke: 'B',
        subject: 'ka',
        startedAt: 1,
        error: webError('fake returned garbage on ka', 'WEB_INVALID_RESPONSE'),
      },
      { index: 3, kind: 'call', invoke: 'B', subject: 'kb' },
      { index: 4, kind: 'fail', invoke: 'B', subject: 'kb', startedAt: 3, error: quotaError('kb') },
    ];
    const rotatingRun = { id: 'B', keys: ['ka', 'kb'], enter: rotating[0], outcome: { error: rotating[4].error } };
    same(
      verdictOf(candidatesKept, rotating, rotatingRun),
      ['ka failed with a non-rotatable error and the invoke still walked to a later key'],
      'the judge accepted an invoke that kept rotating behind a non-rotatable failure',
    );
    same(
      verdictOf(candidatesKept, early.log, early.run),
      ['the invoke threw on ka while kb was still open'],
      'the judge stopped demanding the full candidate walk for rotatable failures',
    );
    same(
      verdictOf(candidatesKept, mismatch.log, mismatch.run),
      ['the thrown error is not the error of the last attempt', 'the invoke threw on ka while kb was still open'],
      'the judge stopped checking that the thrown error is the error of the last attempt',
    );
    return 'the judge passes a non-rotatable immediate stop, flags a walk behind one and still flags a rotatable early stop';
  }

  async function s26NonRotatableOnFirstKeyNeverTouchesTheSecond() {
    const gates = new Gates();
    const log = [];
    const built = keyringSurface(
      () => true,
      ['A'],
      undefined,
      ['ka', 'kb'],
      failOn({
        ka: webError('fake backend broke on ka', 'WEB_FETCH_TIMEOUT'),
      }),
    )(gates, log);
    const run = built.runs[0];
    await flush();
    equal(gates.release(['A:ka']), true, 'the non-rotatable failure on the first key never reached its gate');
    await flush();
    gates.close();
    gates.releaseAll();
    await run.promise;
    const walked = log.filter((event) => event.kind === 'call' && event.subject === 'kb');
    equal(walked.length, 0, `the rotation walked past the non-rotatable failure and still made ${walked.length} call(s) on kb`);
    ok(
      hasErrorCode(run.outcome?.error, 'WEB_FETCH_TIMEOUT'),
      `the invoke did not end on the first key's non-rotatable error: ${String(run.outcome?.error)}`,
    );
    same(verdictOf(candidatesKept, log, run), [], 'the judge accused the correct immediate stop on the first key');
    return 'a non-rotatable failure on the first key throws at once and never touches the second key';
  }

  const SEMANTICS = {
    S23: s23NonRotatableOnSecondKeyStopsTheRotation,
    S24: s24AllRotatableVerdictsUnchanged,
    S25: s25JudgeSeparatesRotatableFromNonRotatable,
    S26: s26NonRotatableOnFirstKeyNeverTouchesTheSecond,
  };
  return SEMANTICS;
}
