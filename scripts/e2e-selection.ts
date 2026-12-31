export type ListedPair = {
  kind?: string;
  file?: string;
  titlePath?: string[];
  target?: string;
  disposition?: string;
  serialId?: string;
  source?: { file?: string; line?: number };
};

const SELECTION_COMMAND_BUDGET = 6_000;
const FILE_LIST_COMMAND_BUDGET = 16_000;

function lineOf(pair: ListedPair): number {
  const line = pair.source?.line;
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1)
    throw new Error('Preflight selection is missing a test declaration line');
  return line;
}

export function exactPairArgs(pairs: readonly ListedPair[]): string[] {
  const lines = new Map<string, Set<number>>();
  for (const pair of pairs) {
    const file = pair.file ?? pair.source?.file;
    if (file === undefined || file === '' || file.includes('..')) throw new Error('Preflight selection is missing a test file');
    const line = lineOf(pair);
    const bucket = lines.get(file) ?? new Set<number>();
    bucket.add(line);
    lines.set(file, bucket);
  }
  const args: string[] = [];
  for (const [file, values] of [...lines.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    for (const line of [...values].sort((left, right) => left - right)) args.push(`${file}:${line}`);
  }
  return args;
}

export function selectionCommandBytes(args: readonly string[]): number {
  return args.reduce((total, arg) => total + Buffer.byteLength(arg, 'utf8') + 16, 0);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function exactTitleGrep(pairs: readonly ListedPair[]): string[] {
  const titles = pairs
    .map((pair) => (pair.titlePath ?? []).join(' '))
    .filter((title) => title.length > 0)
    .map(escapeRegExp);
  return titles.length > 0 ? ['--grep', `^(?:${[...new Set(titles)].sort().join('|')})$`] : [];
}

export function exactSelectionArgs(pairs: readonly ListedPair[]): string[] {
  const lines = exactPairArgs(pairs);
  const combined = [...lines, ...exactTitleGrep(pairs)];
  return selectionCommandBytes(combined) <= SELECTION_COMMAND_BUDGET ? combined : lines;
}

export function splitPairBatches(
  pairs: readonly ListedPair[],
  maxBytes = SELECTION_COMMAND_BUDGET,
  platform = process.platform,
): ListedPair[][] {
  if (platform !== 'win32') return [[...pairs]];
  const batches: ListedPair[][] = [];
  let current: ListedPair[] = [];
  for (const pair of pairs) {
    const candidate = [...current, pair];
    if (current.length > 0 && selectionCommandBytes(exactPairArgs(candidate)) > maxBytes) {
      batches.push(current);
      current = [pair];
    } else {
      current = candidate;
    }
    if (selectionCommandBytes(exactPairArgs(current)) > maxBytes)
      throw new Error(`E2E selection pair path is too long for a Windows child process`);
  }
  if (current.length > 0 || batches.length === 0) batches.push(current);
  return batches;
}

export function logicSelectionBatches(
  pairs: readonly ListedPair[],
  selectionArgs: readonly string[],
  decisionFiltered = false,
  platform = process.platform,
): string[][] {
  const selectionFlags = ['--grep', '--grep-invert', '--tag', '--exclude-tag', '--changed-since'];
  const narrowed =
    decisionFiltered ||
    selectionArgs.some((arg) => !arg.startsWith('-') || selectionFlags.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
  if (!narrowed) {
    const files = [...new Set(pairs.map((pair) => pair.file).filter((file): file is string => file !== undefined))];
    if (platform === 'win32' && selectionCommandBytes(files) > FILE_LIST_COMMAND_BUDGET)
      throw new Error(`E2E logic selection is too long for a Windows child process (${selectionCommandBytes(files)} bytes)`);
    return [files];
  }
  const args = exactPairArgs(pairs);
  const narrowedArgs = [...args, ...exactTitleGrep(pairs)];
  const useArgs = platform === 'win32' && selectionCommandBytes(narrowedArgs) > SELECTION_COMMAND_BUDGET ? args : narrowedArgs;
  if (platform === 'win32' && selectionCommandBytes(useArgs) > SELECTION_COMMAND_BUDGET) {
    if (
      !decisionFiltered &&
      selectionArgs.length === 2 &&
      selectionArgs[0] === '--changed-since' &&
      /^[0-9a-f]{40}$/u.test(selectionArgs[1] ?? '')
    )
      return [[...selectionArgs]];
    throw new Error(`E2E logic selection is too long for a Windows child process (${selectionCommandBytes(useArgs)} bytes)`);
  }
  return [useArgs];
}

export function logicSelectionArgs(
  pairs: readonly ListedPair[],
  selectionArgs: readonly string[],
  decisionFiltered = false,
  platform = process.platform,
): string[] {
  return logicSelectionBatches(pairs, selectionArgs, decisionFiltered, platform)[0] ?? [];
}
