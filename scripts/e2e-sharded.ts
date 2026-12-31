import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { hasDecisionSource } from '../config/jev.ts';
import { captureChild, e2eCli, packPluginOnce, runChild, runLogicOnlySet } from './e2e-cli.ts';
import { coverageChildEnv } from './e2e-coverage.ts';
import { flushRemainingCoverage, reserveModelPort, startIsolatedHost } from './e2e-host.ts';
import type { IsolatedHost } from './e2e-host.ts';
import { combineLogicAndRender, mergeEvidence, printMergedSummary } from './e2e-report.ts';
import { exactSelectionArgs, logicSelectionBatches, type ListedPair } from './e2e-selection.ts';
import { readDurationHistory, recordShardAssignment, scheduleFitsCommand, scheduleShards } from './e2e-schedule.ts';

async function preflightSelection(
  userArgs: string[],
  split: (argv: readonly string[]) => { listArgs: string[]; runExtraArgs: string[] },
  signal?: AbortSignal,
): Promise<ListedPair[]> {
  const allowEmpty = userArgs.includes('--changed-since');
  const { listArgs: selectionListArgs } = split(userArgs);
  const listArgs = [e2eCli, 'list', ...selectionListArgs, ...(allowEmpty ? ['--pass-with-no-tests'] : []), '--reporter', 'json'];
  const listed = await captureChild(process.execPath, listArgs, process.env, undefined, signal);
  if (listed.code !== 0) throw Object.assign(new Error('selection preflight failed'), { exitCode: listed.code, reported: true });
  try {
    const parsed = JSON.parse(listed.stdout) as { pairs?: ListedPair[] };
    return parsed.pairs ?? [];
  } catch (error) {
    throw new Error(`无法解析 e2e list 输出：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function mergeBatchReports(dirs: string[], target: string, signal?: AbortSignal): Promise<number> {
  rmSync(target, { recursive: true, force: true });
  return runChild(
    process.execPath,
    [e2eCli, 'merge-reports', ...dirs, '--output', relative(process.cwd(), resolve(target)), '--reporter', 'junit'],
    process.env,
    undefined,
    { signal },
  );
}

function shardCommitState(dirs: string[]): string {
  return dirs
    .map((dir) => {
      const name = dir.split(/[\\/]/u).at(-1) ?? dir;
      try {
        const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as { run?: { git?: { commit?: unknown } } };
        return name + '=' + String(report.run?.git?.commit ?? 'unknown');
      } catch {
        return name + '=unreadable';
      }
    })
    .join(' ');
}

export async function runSharded(
  userArgs: string[],
  shardWorkers: number,
  covDir: string,
  includeLogic: boolean,
  includeDesktop: boolean,
  split: (argv: readonly string[]) => { listArgs: string[]; runExtraArgs: string[] },
  outputDir = resolve('.e2e/run'),
  signal?: AbortSignal,
): Promise<number> {
  const pairs = await preflightSelection(userArgs, split, signal);
  signal?.throwIfAborted();
  const runnable = pairs.filter((pair) => pair.kind === 'test' && pair.disposition === 'run');
  const logicPairs = includeLogic ? runnable.filter((pair) => pair.target === 'logic') : [];
  const desktopPairs = includeDesktop ? runnable.filter((pair) => pair.target === 'desktop') : [];
  const logicTests = logicPairs.length;
  const desktopTests = desktopPairs.length;
  const maximumShards = desktopTests > 0 ? Math.min(shardWorkers, desktopTests) : 0;

  const shardBaseDir = resolve('.e2e/shards');
  const logicBatchBaseDir = resolve('.e2e/logic-batches');
  const mergedDir = resolve('.e2e/merged');
  const runDir = outputDir;
  const logicDir = resolve('.e2e/logic-output');
  const historyPaths = [
    join(runDir, 'report.json'),
    ...Array.from({ length: maximumShards }, (_unused, index) => join(shardBaseDir, `s${index + 1}`, 'report.json')),
  ];
  const plan =
    maximumShards > 0 && !userArgs.some((arg) => /^--(?:repeat-each|agent)(?:=|$)/u.test(arg))
      ? scheduleShards(
          pairs.filter((pair) => pair.kind === 'test' && pair.target === 'desktop' && pair.disposition === 'run'),
          maximumShards,
          readDurationHistory(historyPaths),
        )
      : undefined;
  const scheduled = plan && scheduleFitsCommand(plan) ? plan : undefined;
  const shardCount = scheduled?.shards.length ?? maximumShards;
  rmSync(shardBaseDir, { recursive: true, force: true });
  rmSync(logicBatchBaseDir, { recursive: true, force: true });
  rmSync(mergedDir, { recursive: true, force: true });
  rmSync(logicDir, { recursive: true, force: true });
  for (const name of readdirSync(resolve('.e2e')).filter((entry) => /^network-w\d+\.jsonl$/u.test(entry))) {
    rmSync(resolve('.e2e', name), { force: true });
  }

  const reporterValue = (() => {
    for (let i = userArgs.length - 1; i >= 0; i -= 1) {
      const arg = userArgs[i] ?? '';
      if (arg === '--reporter') return userArgs[i + 1] ?? '';
      if (arg.startsWith('--reporter=')) return arg.slice('--reporter='.length);
    }
    return '';
  })();
  const requestedReporters = reporterValue
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const junitEnabled = requestedReporters.includes('junit');
  const jsonRequested = requestedReporters.includes('json');
  const tarball = shardCount > 0 ? await packPluginOnce(signal) : undefined;
  console.log(
    `Running ${logicTests} logic tests (parallel) and ${desktopTests} desktop tests across ${shardCount} isolated hosts (${scheduled ? 'duration-balanced' : 'native'} scheduling)`,
  );
  const hosts: IsolatedHost[] = [];
  const modelPorts = await Promise.all(Array.from({ length: shardCount }, () => reserveModelPort()));
  if (tarball !== undefined) {
    const started = await Promise.allSettled(
      Array.from({ length: shardCount }, (_unused, index) =>
        startIsolatedHost({
          slot: index + 1,
          packagePath: tarball,
          networkLogPath: resolve(shardCount === 1 ? '.e2e/network.jsonl' : `.e2e/network-w${index + 1}.jsonl`),
          publicSessionPath: resolve(`.e2e/dsh-session-w${index + 1}.json`),
          modelPort: modelPorts[index],
          signal,
        }),
      ),
    );
    const startErrors: string[] = [];
    for (const entry of started) {
      if (entry.status === 'fulfilled') hosts.push(entry.value);
      else startErrors.push(entry.reason instanceof Error ? entry.reason.message : String(entry.reason));
    }
    if (startErrors.length > 0) {
      const stopped = await Promise.allSettled(hosts.map((host) => host.stop()));
      for (const result of stopped) {
        if (result.status === 'rejected')
          startErrors.push(`cleanup: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
      }
      try {
        await flushRemainingCoverage(process.env.DSH_E2E_COVERAGE === '0' ? undefined : covDir);
      } catch (error) {
        startErrors.push(`coverage cleanup: ${error instanceof Error ? error.message : String(error)}`);
      }
      throw new Error(`部分隔离宿主启动失败：\n${startErrors.join('\n')}`);
    }
  }

  let exitCode = 0;
  const shardDirs = Array.from({ length: shardCount }, (_unused, index) => join(shardBaseDir, `s${index + 1}`));
  const childEnv = coverageChildEnv(process.env);
  try {
    mkdirSync(shardBaseDir, { recursive: true });
    const tasks: Array<Promise<number>> = [];
    if (logicTests > 0) {
      const splitArgs = split(userArgs);
      const decisionFiltered = process.env.DSH_JEV_REPLAY === '1' && hasDecisionSource();
      const batches = logicSelectionBatches(logicPairs, splitArgs.listArgs, decisionFiltered);
      tasks.push(
        (async () => {
          if (batches.length === 1) {
            return runLogicOnlySet([...splitArgs.runExtraArgs, ...batches[0]], shardWorkers, logicDir, process.env, signal);
          }
          mkdirSync(logicBatchBaseDir, { recursive: true });
          const batchDirs: string[] = [];
          let batchExit = 0;
          for (const [index, batch] of batches.entries()) {
            const batchDir = join(logicBatchBaseDir, `b${index + 1}`);
            batchDirs.push(batchDir);
            const code = await runLogicOnlySet(
              [...splitArgs.runExtraArgs, ...batch, '--workers', '1', '--pass-with-no-tests'],
              1,
              batchDir,
              process.env,
              signal,
            );
            if (code !== 0 && batchExit === 0) batchExit = code;
          }
          const merged = await mergeBatchReports(batchDirs, logicDir, signal);
          return batchExit !== 0 ? batchExit : merged;
        })(),
      );
    }
    shardDirs.forEach((outputDir, index) => {
      const host = hosts[index];
      const networkLogPath = host?.networkLogPath ?? resolve(`.e2e/network-w${index + 1}.jsonl`);
      writeFileSync(networkLogPath, '', 'utf8');
      const splitArgs = split(userArgs);
      const shardArgs = [
        ...splitArgs.runExtraArgs,
        ...(scheduled
          ? exactSelectionArgs(scheduled.shards[index]?.pairs ?? [])
          : [...new Set(desktopPairs.map((pair) => pair.file).filter((file): file is string => file !== undefined))]),
        '--target',
        'desktop',
        ...(scheduled ? [] : ['--shard', `${index + 1}/${shardCount}`]),
        '--workers',
        '1',
        '--pass-with-no-tests',
        '--output',
        `.e2e/shards/s${index + 1}`,
        '--reporter',
        'junit',
      ];
      tasks.push(
        runChild(
          process.execPath,
          [e2eCli, 'run', ...shardArgs],
          {
            ...childEnv,
            ...(host === undefined ? {} : { DSH_E2E_ORIGIN: host.origin, DSH_E2E_SESSION_FILE: host.publicSessionPath }),
            DSH_E2E_NETWORK_LOG: networkLogPath,
            MOCK_MODEL_PORT: String(modelPorts[index]),
          },
          `w${index + 1}`,
          { signal },
        ).then((code) => {
          if (scheduled && existsSync(join(outputDir, 'report.json'))) recordShardAssignment(outputDir, scheduled, index);
          return code;
        }),
      );
    });
    const settled = await Promise.allSettled(tasks);
    const codes = settled.map((result) => {
      if (result.status === 'fulfilled') return result.value;
      console.error(result.reason instanceof Error ? result.reason.message : String(result.reason));
      return 1;
    });
    if (logicTests > 0 && existsSync(join(logicDir, 'report.json'))) {
      const report = JSON.parse(readFileSync(join(logicDir, 'report.json'), 'utf8'));
      const actual: Array<{ file?: string; titlePath?: string[] }> = (
        report.run.results as Array<{ file?: string; titlePath?: string[]; selected?: boolean }>
      ).filter((item) => item.selected);
      const identityOf = (items: Array<{ file?: string; titlePath?: string[] }>) =>
        items.map((item) => JSON.stringify([item.file, item.titlePath])).sort();
      const unique = new Set(identityOf(actual));
      if (unique.size !== actual.length || JSON.stringify(identityOf(logicPairs)) !== JSON.stringify(identityOf(actual))) {
        console.error('Logic run differs from preflight');
        exitCode = exitCode === 0 ? 1 : exitCode;
      }
    }
    const failed = codes.filter((code) => code !== 0);
    if (failed.length > 0) exitCode = failed[0] ?? 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    exitCode = exitCode === 0 ? 1 : exitCode;
  } finally {
    const dumped = await Promise.allSettled(hosts.map((host) => host.dumpCoverage()));
    const stopped = await Promise.allSettled(hosts.map((host) => host.stop()));
    for (const entry of [...dumped, ...stopped]) {
      if (entry.status === 'rejected') {
        console.error(entry.reason instanceof Error ? entry.reason.message : String(entry.reason));
        exitCode = exitCode === 0 ? 1 : exitCode;
      }
    }
    await flushRemainingCoverage(process.env.DSH_E2E_COVERAGE === '0' ? undefined : covDir);
  }
  if (signal?.aborted) return exitCode || 1;

  if (shardCount === 0) {
    if (existsSync(join(logicDir, 'report.json'))) {
      rmSync(runDir, { recursive: true, force: true });
      renameSync(logicDir, runDir);
      printMergedSummary(runDir);
      return exitCode;
    }
    if (runnable.length === 0) {
      console.log('Preflight filters selected 0 runnable tests; nothing to execute.');
      return 0;
    }
    return exitCode === 0 ? 1 : exitCode;
  }

  if (shardDirs.every((dir) => existsSync(join(dir, 'report.json')))) {
    let targetMerged = mergedDir;
    if (shardDirs.length === 1) {
      targetMerged = shardDirs[0] ?? mergedDir;
    } else {
      let mergeCode = 1;
      for (let attempt = 0; attempt < (process.platform === 'win32' ? 3 : 1); attempt += 1) {
        mergeCode = await runChild(
          process.execPath,
          [e2eCli, 'merge-reports', ...shardDirs, '--output', relative(process.cwd(), mergedDir), '--reporter', 'junit'],
          process.env,
          undefined,
          { signal },
        );
        if (mergeCode === 0 || existsSync(join(mergedDir, 'report.json'))) break;
      }
      if (mergeCode === 2 || !existsSync(join(mergedDir, 'report.json'))) {
        console.error(`e2e merge-reports failed with exit code ${mergeCode}`);
        console.error('分片报告提交：' + shardCommitState(shardDirs));
        if (exitCode === 0) return mergeCode === 0 ? 1 : mergeCode;
        return exitCode;
      }
      if (mergeCode !== 0 && exitCode === 0) exitCode = mergeCode;
    }
    mergeEvidence(targetMerged, shardDirs);
    await combineLogicAndRender(targetMerged, logicDir, logicTests > 0, junitEnabled);
    rmSync(runDir, { recursive: true, force: true });
    renameSync(targetMerged, runDir);
    printMergedSummary(runDir);
    if (jsonRequested) process.stdout.write(`${readFileSync(join(runDir, 'report.json'), 'utf8')}\n`);
  } else if (exitCode === 0) {
    exitCode = 1;
  }
  return exitCode;
}
