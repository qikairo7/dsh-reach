import { defineConfig } from 'tsdown';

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
  copy: [
    { from: 'src/tools/x/static/**/*.json', to: 'dist', flatten: false },
    { from: 'src/tools/xhs/static/**/*.js', to: 'dist', flatten: false },
    { from: 'src/tools/xhs/static/**/*.json', to: 'dist', flatten: false },
  ],
  deps: { neverBundle: true },
};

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
  outputOptions: { entryFileNames: '[name].js' },
};

export default defineConfig([node, client]);
