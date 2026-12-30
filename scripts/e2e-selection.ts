export type ListedPair = {
  kind?: string;
  file?: string;
  titlePath?: string[];
  target?: string;
  disposition?: string;
};

const SELECTION_COMMAND_BUDGET = 6_000;

function commandBytes(args: readonly string[]) {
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
  return titles.length > 0 ? ['--grep', `^(?:${titles.join('|')})$`] : [];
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
  const commandLength = commandBytes(args);
  if (platform === 'win32' && commandLength > SELECTION_COMMAND_BUDGET) {
    if (!decisionFiltered && selectionArgs.length === 2 && commandBytes(selectionArgs) <= SELECTION_COMMAND_BUDGET) {
      const [flag, value] = selectionArgs;
      if (
        value !== undefined &&
        (flag === '--tag' || flag === '--exclude-tag' || (flag === '--changed-since' && /^[0-9a-f]{40}$/u.test(value)))
      )
        return [...selectionArgs];
    }
    throw new Error(`E2E logic selection is too long for a Windows child process (${commandLength} bytes)`);
  }
  return args;
}
