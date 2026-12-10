import { hasErrorCode } from '../../src/errors.ts';
import { ok, equal } from '../gates-lib.mjs';

export function failureCancelChecks({ enumerate, cacheSurface, markerOf }) {
  async function s12UpstreamRefusalSendsFollowerToItsOwnRetry() {
    const leaves = await enumerate(cacheSurface({ expire: true, failFor: 'A' }));
    equal(leaves.length, 1, 'the upstream-refusal race enumerated more than one schedule');
    const state = leaves[0];
    state.readFinal();
    const [older, newer] = state.runs.filter((run) => run.racing === true);
    const fail = state.log.find((event) => event.kind === 'fail' && event.invoke === 'A');
    const retry = state.log.find((event) => event.kind === 'call' && event.invoke === 'B');
    ok(fail !== undefined, 'the upstream refusal never reached the log, so the face went vacuous');
    ok(retry !== undefined && fail.index < retry.index, 'the follower did not start its own retry after the leader was refused');
    ok(hasErrorCode(older.outcome?.error, 'WEB_PROVIDER_ERROR'), 'the leader outcome lost its upstream refusal');
    equal(markerOf(newer.outcome?.value), 'https://fake.invalid/B', 'the follower did not return its own retried result');
    return 'the follower started its own retry after the upstream refusal and returned its own result';
  }

  async function s13CanceledLeaderReleasesFollower() {
    const leaves = await enumerate(cacheSurface({ expire: true, cancel: { invoke: 'A', on: 'call' } }));
    equal(leaves.length, 1, 'the canceled-leader race enumerated more than one schedule');
    const state = leaves[0];
    state.readFinal();
    const [older, newer] = state.runs.filter((run) => run.racing === true);
    const fail = state.log.find((event) => event.kind === 'fail' && event.invoke === 'A');
    const retry = state.log.find((event) => event.kind === 'call' && event.invoke === 'B');
    ok(hasErrorCode(older.outcome?.error, 'WEB_ABORTED'), 'the leader outcome lost its own caller cancellation');
    ok(state.cancelSeen() === true, 'the cancel driver never saw the leader call, so the cancel point under test was not reached');
    ok(
      retry !== undefined && fail !== undefined && fail.index < retry.index,
      'the follower did not start its own retry after the leader was canceled',
    );
    equal(markerOf(newer.outcome?.value), 'https://fake.invalid/B', 'the follower did not finish with its own successful result');
    return 'a leader canceled by its own caller released the follower to its own successful retry';
  }

  async function s14CanceledFollowerEndsOnItsOwn() {
    const leaves = await enumerate(cacheSurface({ expire: true, cancel: { invoke: 'B', on: 'enter' }, watchRun: true }));
    equal(leaves.length, 1, 'the canceled-follower race enumerated more than one schedule');
    const state = leaves[0];
    state.readFinal();
    const [older, newer] = state.runs.filter((run) => run.racing === true);
    ok(hasErrorCode(newer.outcome?.error, 'WEB_ABORTED'), 'the canceled follower did not end with its own WEB_ABORTED');
    ok(
      state.cancelSeen() === true,
      'the cancel driver never saw the follower enter its wait, so the cancel point under test was not reached',
    );
    const settle = state.log.find((event) => event.kind === 'settle' && event.invoke === 'B');
    const leaderOk = state.log.find((event) => event.kind === 'ok' && event.invoke === 'A');
    ok(
      settle !== undefined && leaderOk !== undefined && settle.index < leaderOk.index,
      'the canceled follower did not end before the leader settled, so the cancellation was not immediate',
    );
    ok(state.listenerPeak() >= 1, 'the follow wait never attached an abort listener on the signal cache.run received');
    equal(state.listenerCount(), 0, 'the canceled follower left an abort listener behind on the signal cache.run received');
    equal(
      markerOf(older.outcome?.value),
      'https://fake.invalid/A',
      'the leader did not finish with its own result after its follower canceled',
    );
    const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
    equal(calls.length, 1, `the leader made ${calls.length} network call(s) after its follower canceled; expected 1`);
    return 'the canceled follower ended before the leader settled, with no listener left on the signal cache.run received';
  }

  async function s15InflightClearedAfterLeaderSuccess() {
    const leaves = await enumerate(cacheSurface({ expire: true, relaunch: true }));
    equal(leaves.length, 1, 'the relaunch-after-success race enumerated more than one schedule');
    const state = leaves[0];
    state.readFinal();
    const rerun = state.runs[3];
    const misses = state.log.filter((event) => event.kind === 'cacheRead' && event.hit === false);
    const relaunchCall = state.log.find((event) => event.kind === 'call' && event.invoke === 'C');
    equal(misses.length, 4, 'the relaunch did not miss the expired cache again, so the face went vacuous');
    ok(relaunchCall !== undefined, 'the relaunch did not lead its own fetch after the settled entry cleared');
    equal(markerOf(rerun.outcome?.value), 'https://fake.invalid/C', 'the relaunch did not return its own fresh result');
    return 'after the leader finished, the next expired request re-led its own fetch instead of following the settled entry';
  }

  async function s16InflightClearedAfterLeaderFailure() {
    const leaves = await enumerate(cacheSurface({ expire: true, failFor: 'A', relaunch: true }));
    equal(leaves.length, 1, 'the relaunch-after-failure race enumerated more than one schedule');
    const state = leaves[0];
    state.readFinal();
    const rerun = state.runs[3];
    const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
    const fail = state.log.find((event) => event.kind === 'fail' && event.invoke === 'A');
    const retry = state.log.find((event) => event.kind === 'call' && event.invoke === 'B');
    const relaunchCall = state.log.find((event) => event.kind === 'call' && event.invoke === 'C');
    ok(
      fail !== undefined && retry !== undefined && fail.index < retry.index,
      'the follower retry never happened, so the face went vacuous',
    );
    ok(
      relaunchCall !== undefined && retry.index < relaunchCall.index,
      'the next expired request did not re-lead after the failure cleared',
    );
    equal(calls.length, 3, `the failure chain made ${calls.length} network call(s); expected leader, follower retry and relaunch`);
    equal(markerOf(rerun.outcome?.value), 'https://fake.invalid/C', 'the relaunch did not return its own fresh result');
    equal(state.inflightSize(), 0, 'the refused-leader in-flight entry was left behind after the failure settled');
    return 'after a refused leader and its follower retry, the next expired request re-led its own fetch';
  }

  async function s22SameKeyRerunLeadsAfterFailure() {
    const leaves = await enumerate(cacheSurface({ expire: true, failFor: 'A', pair: true }));
    equal(leaves.length, 1, 'the rerun-after-failure race enumerated more than one schedule');
    const state = leaves[0];
    state.readFinal();
    const [rerun, duplicate] = state.runs.slice(3);
    const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
    const rerunCall = state.log.find((event) => event.kind === 'call' && event.invoke === 'C');
    const duplicateCall = state.log.find((event) => event.kind === 'call' && event.invoke === 'D');
    ok(rerunCall !== undefined, 'the same-key rerun after a refusal never led its own network call');
    equal(duplicateCall, undefined, `the duplicate made its own network call instead of following the rerun (${calls.length} total calls)`);
    equal(markerOf(duplicate.outcome?.value), markerOf(rerun.outcome?.value), 'the duplicate did not receive the rerun result');
    equal(calls.length, 3, `the failure chain made ${calls.length} network call(s); expected leader, follower retry and rerun`);
    equal(state.inflightSize(), 0, 'the refused-leader in-flight entry was left behind after the failure settled');
    return 'after a refusal settled, the same-key rerun led once and the duplicate followed its result';
  }

  const SEMANTICS = {
    S12: s12UpstreamRefusalSendsFollowerToItsOwnRetry,
    S13: s13CanceledLeaderReleasesFollower,
    S14: s14CanceledFollowerEndsOnItsOwn,
    S15: s15InflightClearedAfterLeaderSuccess,
    S16: s16InflightClearedAfterLeaderFailure,
    S22: s22SameKeyRerunLeadsAfterFailure,
  };
  return SEMANTICS;
}
