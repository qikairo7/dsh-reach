const caseCounts: Record<string, number> = {
  'tests/settings.e2e.ts': 3,
  'tests/web-tools.e2e.ts': 3,
  'tests/web-preset.e2e.ts': 1,
};

export const testLocations = (files: readonly string[]) =>
  files.flatMap((file) => Array.from({ length: caseCounts[file] ?? 1 }, (_, index) => file + ':' + (index + 1)));

export function reportFor(
  id: string,
  commit: string,
  files: readonly string[],
  summaryOverrides: Record<string, number> = {},
  rowStatus = 'passed',
) {
  const tests = testLocations(files);
  return {
    run: {
      id,
      status: 'passed',
      exitCode: 0,
      vcs: { commit },
      summary: { selected: tests.length, passed: tests.length, failed: 0, interrupted: 0, flaky: 0, skipped: 0, ...summaryOverrides },
      results: tests.map((location) => {
        const [file, line] = location.split(':');
        return { selected: true, status: rowStatus, source: { file, line: Number(line) } };
      }),
    },
  };
}
