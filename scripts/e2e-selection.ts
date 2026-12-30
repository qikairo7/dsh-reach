export type ListedPair = {
  kind?: string;
  file?: string;
  titlePath?: string[];
  target?: string;
  disposition?: string;
  serialId?: string;
};

const SELECTION_COMMAND_BUDGET = 6_000;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function exactTitleGrep(pairs: readonly ListedPair[]): string[] {
  const files = [...new Set(pairs.map((pair) => pair.file).filter((file): file is string => file !== undefined))];
  const titles = pairs
    .map((pair) => (pair.titlePath ?? []).join(' '))
    .filter((title) => title.length > 0)
    .map(escapeRegExp);
  return titles.length > 0 ? [...files, '--grep', `^(?:${titles.join('|')})$`] : files;
}

export function selectionCommandBytes(args: readonly string[]): number {
  return args.reduce((total, arg) => total + Buffer.byteLength(arg, 'utf8') + 16, 0);
}

export function logicSelectionArgs(
  pairs: readonly ListedPair[],
  selectionArgs: readonly string[],
  decisionFiltered = false,
  platform = process.platform,
): string[] {
  const selectionFlags = ['--grep', '--grep-invert', '--tag', '--exclude-tag', '--changed-since'];
  const narrowed =
    decisionFiltered ||
    selectionArgs.some((arg) => !arg.startsWith('-') || selectionFlags.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
  const args = narrowed
    ? exactTitleGrep(pairs)
    : [...new Set(pairs.map((pair) => pair.file).filter((file): file is string => file !== undefined))];
  const commandLength = args.reduce((total, arg) => total + Buffer.byteLength(arg, 'utf8') + 16, 0);
  if (platform === 'win32' && commandLength > SELECTION_COMMAND_BUDGET) {
    if (
      !decisionFiltered &&
      selectionArgs.length === 2 &&
      selectionArgs[0] === '--changed-since' &&
      /^[0-9a-f]{40}$/u.test(selectionArgs[1])
    ) {
      return [...selectionArgs];
    }
    throw new Error(`E2E logic selection is too long for a Windows child process (${commandLength} bytes)`);
  }
  return args;
}
