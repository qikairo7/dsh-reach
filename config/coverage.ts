export const COVERAGE_THRESHOLDS = {
  global: { lines: 46, branches: 23, functions: 54 },
  critical: {
    'src/cloudPolicy.ts': { lines: 43, branches: 36 },
    'src/settings.ts': { lines: 92, branches: 46 },
    'src/searchResults.ts': { lines: 68, branches: 44 },
    'src/officialDocs.ts': { lines: 90, branches: 38 },
  },
} as const;
