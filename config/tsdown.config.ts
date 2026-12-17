import { defineConfig, type UserConfig } from 'tsdown';

const node = {
  cwd: '..',
  entry: ['src/**/*.ts', '!src/client/**'],
  unbundle: true,
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  sourcemap: true,
  dts: false,
  clean: true,
  outExtensions: () => ({ js: '.js' }),
  deps: { neverBundle: true },
} satisfies UserConfig;

const client = {
  cwd: '..',
  entry: { client: 'src/client/index.ts' },
  outDir: 'dist',
  format: 'iife',
  platform: 'browser',
  sourcemap: true,
  dts: false,
  clean: false,
  outExtensions: () => ({ js: '.js' }),
  outputOptions: { entryFileNames: '[name].js', sourcemapExcludeSources: true },
} satisfies UserConfig;

export default defineConfig([node, client]);
