import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DSH_COMPATIBILITY } from '../config/compatibility.ts';

const targets: readonly string[] = DSH_COMPATIBILITY.targets;
const presets = {
  standard: ['tests/settings-main-flow.e2e.ts'],
  ptc: ['tests/settings-main-flow.e2e.ts'],
};

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error('Missing ' + key);
  return value;
}

function natural(key: string) {
  const value = Number(required(key));
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid ' + key);
  return value;
}

function identity() {
  const head = required('EXPECTED_SHA');
  if (!/^[0-9a-f]{40}$/u.test(head)) throw new Error('Invalid revision');
  return { head, run: natural('GITHUB_RUN_ID'), attempt: natural('GITHUB_RUN_ATTEMPT') };
}

function counts(summary: Record<string, unknown>) {
  if (!summary || typeof summary !== 'object') throw new Error('Missing compatibility results');
  const { discovered, selected, executed, passed, failed, interrupted, flaky, skipped } = summary;
  if (
    typeof passed !== 'number' ||
    !Number.isSafeInteger(passed) ||
    passed < 1 ||
    typeof discovered !== 'number' ||
    !Number.isSafeInteger(discovered) ||
    discovered < passed ||
    selected !== passed ||
    executed !== passed ||
    ![failed, interrupted, flaky, skipped].every((n) => n === 0)
  )
    throw new Error('Incomplete compatibility results');
  return { discovered, selected, executed, passed, failed, interrupted, flaky, skipped };
}

function readReport(dir: string, preset: keyof typeof presets) {
  const { run } = JSON.parse(readFileSync(join(dir, '.e2e/run/report.json'), 'utf8'));
  if (run.status !== 'passed' || run.exitCode !== 0 || run.git?.commit !== identity().head || run.errors.length !== 0)
    throw new Error('Unexpected compatibility report');
  const summary = counts(run.summary);
  const files = new Set<string>();
  let selected = 0;
  for (const row of run.results) {
    if (!row.selected) continue;
    if (row.targetId !== 'desktop' || row.status !== 'passed') throw new Error('Unexpected host test');
    files.add(row.file);
    selected++;
  }
  if (selected !== summary.passed || !isDeepStrictEqual([...files].sort(), presets[preset])) throw new Error('Unexpected preset selection');
  return summary;
}

function record(version: string, actual: string, ptc: string) {
  if (!targets.includes(version) || actual !== version) throw new Error('Unexpected DSH version');
  const result = { ...identity(), version, actual, standard: readReport('.', 'standard'), ptc: readReport(ptc, 'ptc') };
  const directory = required('HOST_RESULTS');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, version + '.json'), JSON.stringify(result), { flag: 'wx' });
}

function merge() {
  const dir = required('HOST_RESULTS');
  const entries = readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return readdirSync(path, { withFileTypes: true })
        .filter((child) => child.isFile() && child.name.endsWith('.json'))
        .map((child) => JSON.parse(readFileSync(join(path, child.name), 'utf8')));
    if (!entry.isFile() || !entry.name.endsWith('.json')) return [];
    return [JSON.parse(readFileSync(path, 'utf8'))];
  });
  if (!isDeepStrictEqual(entries.map((item) => item.version).sort(), [...targets].sort())) throw new Error('Incomplete host matrix');
  for (const version of targets) {
    const { head, run, attempt, actual, standard, ptc } = entries.find((item) => item.version === version);
    if (actual !== version || !isDeepStrictEqual({ head, run, attempt }, identity())) throw new Error('Stale host evidence');
    const direct = counts(standard);
    const code = counts(ptc);
    console.log('Expected DSH %s, got %s', version, actual);
    console.log(JSON.stringify(direct, null, 2));
    console.log(JSON.stringify(code, null, 2));
    appendFileSync(
      required('GITHUB_STEP_SUMMARY'),
      '### Windows · DSH ' + version + '\n\n- standard: ' + direct.passed + '\n- ptc: ' + code.passed + '\n\n',
    );
  }
}

if (!targets.length || new Set(targets).size !== targets.length || targets.some((v) => !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(v)))
  throw new Error('Invalid host matrix');
const [, , command, version, actual, ptc] = process.argv;
if (command === 'plan') {
  const slot = natural('HOST_SLOT');
  const slots = natural('HOST_SLOTS');
  if (slot > slots) throw new Error('Unexpected host slot');
  targets.forEach((target, index) => {
    if (index % slots === slot - 1) console.log(target);
  });
} else if (command === 'peers') {
  const [prefix, npm] = process.argv.slice(4);
  if (!targets.includes(version) || !prefix || !npm) throw new Error('Expected target version, host prefix and npm CLI');
  const { checkPeerInstall } = await import('./peer-install-regression.ts');
  await checkPeerInstall(version, prefix, npm);
} else if (command === 'record') record(version, actual, ptc);
else if (command === 'merge') merge();
else throw new Error('Expected plan, peers, record or merge');
