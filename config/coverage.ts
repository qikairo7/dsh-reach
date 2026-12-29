export const COVERAGE_THRESHOLDS = {
  global: { lines: 90, branches: 60, functions: 70 },
  entry: { lines: 95, branches: 60, functions: 80 },
  client: { lines: 90, branches: 65, functions: 80 },
  critical: {
    'src/cloudPolicy.ts': { lines: 83, branches: 67 },
    'src/settings.ts': { lines: 92, branches: 46 },
    'src/searchResults.ts': { lines: 68, branches: 44 },
    'src/officialDocs.ts': { lines: 90, branches: 38 },
  },
} as const;
