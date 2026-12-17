const QUERY = 'how to parse json in node.js site:stackoverflow.com';
const FIXED_NOW = Date.UTC(2026, 0, 1);
const ROUNDS = 5;
const RUNS = 4;
const WARMUP = 50_000;
const WARNING_LIMIT = 0.1;
const NOISE_LIMIT = 0.1;
const REGRESSION_LIMIT = 0.2;
const BOUNDARY_EPSILON = 1e-12;

const TARGETS = [
  { id: 'classifyIntent', floor: 200_000, iterations: 200_000 },
  {
    id: 'classifyFailure',
    floor: 1_500_000,
    iterations: 2_000_000,
    relativeWarmup: 500_000,
    relativeIterations: 10_000_000,
  },
  { id: 'detectLanguage', floor: 2_500_000, iterations: 2_000_000 },
];

function median(values) {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 1) return ordered[middle];
  return ordered[middle - 1] / 2 + ordered[middle] / 2;
}

function invalidSamples(samples) {
  return !Array.isArray(samples) || samples.length !== ROUNDS;
}

function invalidSample(sample) {
  return typeof sample !== 'number' || !Number.isFinite(sample) || sample <= 0;
}

export function summarize(samples) {
  if (invalidSamples(samples)) throw new Error(`expected exactly ${ROUNDS} samples`);
  for (const [index, sample] of samples.entries()) {
    if (invalidSample(sample)) throw new Error(`sample ${index} must be a positive finite number`);
  }
  return median(samples);
}

function sample(invoke, iterations, warmup) {
  for (let call = 0; call < warmup; call += 1) invoke();
  const samples = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    const start = process.hrtime.bigint();
    for (let call = 0; call < iterations; call += 1) invoke();
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    samples.push(iterations / seconds);
  }
  return samples;
}

export function measure({ classifyIntent, classifyFailure, detectLanguage }, { relative = false } = {}) {
  const invokes = {
    classifyIntent: () => classifyIntent(QUERY, FIXED_NOW),
    classifyFailure: () => classifyFailure({ code: 'WEB_RATE_LIMITED' }),
    detectLanguage: () => detectLanguage(QUERY),
  };
  return TARGETS.map((target) => {
    const iterations = relative ? (target.relativeIterations ?? target.iterations) : target.iterations;
    const warmup = relative ? (target.relativeWarmup ?? WARMUP) : WARMUP;
    return {
      id: target.id,
      floor: target.floor,
      samples: sample(invokes[target.id], iterations, warmup),
    };
  });
}

function validateRun(run, label, runIndex) {
  if (!Array.isArray(run) || run.length !== TARGETS.length) {
    throw new Error(`${label} run ${runIndex} requires ${TARGETS.length} measured probes`);
  }
  return TARGETS.map((target, targetIndex) => {
    const entry = run[targetIndex];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${label} run ${runIndex} probe ${targetIndex} is invalid`);
    }
    if (entry.id !== target.id) throw new Error(`${label} run ${runIndex} probe ${targetIndex} must be ${target.id}`);
    if (entry.floor !== target.floor) throw new Error(`${label} run ${runIndex} probe ${target.id} has a different floor`);
    return summarize(entry.samples);
  });
}

function relativeMAD(values, center) {
  return median(values.map((value) => Math.abs(value - center))) / center;
}

function isNoisy(relativeMad) {
  return relativeMad > NOISE_LIMIT + BOUNDARY_EPSILON;
}

function statusOf(floor, baseMedian, headMedian, baseRelativeMAD, headRelativeMAD, drop) {
  if (headMedian <= floor) return 'floor';
  if (baseMedian <= floor || isNoisy(baseRelativeMAD) || isNoisy(headRelativeMAD)) return 'unstable';
  if (drop >= REGRESSION_LIMIT - BOUNDARY_EPSILON) return 'regression';
  if (drop >= WARNING_LIMIT - BOUNDARY_EPSILON) return 'warning';
  return 'stable';
}

export function compare(base, head) {
  if (!Array.isArray(base) || base.length !== RUNS) throw new Error(`base requires exactly ${RUNS} process runs`);
  if (!Array.isArray(head) || head.length !== RUNS) throw new Error(`head requires exactly ${RUNS} process runs`);
  const baseMedians = TARGETS.map(() => []);
  const headMedians = TARGETS.map(() => []);
  for (const [runIndex, run] of base.entries()) {
    for (const [targetIndex, value] of validateRun(run, 'base', runIndex).entries()) baseMedians[targetIndex].push(value);
  }
  for (const [runIndex, run] of head.entries()) {
    for (const [targetIndex, value] of validateRun(run, 'head', runIndex).entries()) headMedians[targetIndex].push(value);
  }
  return TARGETS.map((target, targetIndex) => {
    const baseMedian = median(baseMedians[targetIndex]);
    const headMedian = median(headMedians[targetIndex]);
    const baseRelativeMAD = relativeMAD(baseMedians[targetIndex], baseMedian);
    const headRelativeMAD = relativeMAD(headMedians[targetIndex], headMedian);
    const drop = 1 - headMedian / baseMedian;
    return {
      id: target.id,
      floor: target.floor,
      baseMedian,
      headMedian,
      baseRelativeMAD,
      headRelativeMAD,
      drop,
      status: statusOf(target.floor, baseMedian, headMedian, baseRelativeMAD, headRelativeMAD, drop),
    };
  });
}
