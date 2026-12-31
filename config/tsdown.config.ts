import { defineConfig, type UserConfig } from 'tsdown';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { filterSourceMapToProject } from './sourcemap.ts';

const node = {
  tsconfig: 'tsconfig.server.json',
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
  tsconfig: 'tsconfig.client.json',
  cwd: '..',
  entry: { client: 'src/client/index.ts' },
  outDir: 'dist',
  format: 'cjs',
  platform: 'neutral',
  inputOptions: { platform: 'browser' },
  sourcemap: true,
  dts: false,
  clean: false,
  outExtensions: () => ({ js: '.js' }),
  deps: { neverBundle: ['react', 'react/jsx-runtime'] },
  banner:
    'window.__ModuleLoader__.load({ id: "@qikairo7/dsh-reach", factory: (require) => {\nvar module = { exports: {} }; var exports = module.exports;',
  footer: 'return module.exports;\n} });',
  outputOptions: {
    entryFileNames: 'client.js',
    inlineDynamicImports: true,
    sourcemapExcludeSources: true,
    minify: {
      compress: true,
      mangle: true,
      codegen: { removeWhitespace: false },
    },
  },
  plugins: [
    {
      name: 'reach-client-module-loader',
      async writeBundle(_options, bundle) {
        const root = resolve(import.meta.dirname, '..');
        for (const key of Object.keys(bundle)) {
          if (key !== 'client.js' && key !== 'client.js.map') {
            await unlink(resolve(root, 'dist', key)).catch(() => undefined);
          }
        }
        const file = resolve(root, 'dist/client.js');
        const mapFile = `${file}.map`;
        const map = JSON.parse(await readFile(mapFile, 'utf8')) as { sources: string[]; sourceRoot?: string; mappings: string };
        const outDir = resolve(root, 'dist');
        const normalized = map.sources.map((source) => {
          const absolute = source.startsWith('file:')
            ? decodeURIComponent(new URL(source).pathname).replace(/^\/([A-Za-z]:)/u, '$1')
            : resolve(outDir, map.sourceRoot ?? '', source);
          const rel = relative(root, absolute).replaceAll('\\', '/');
          return rel;
        });
        const filtered = filterSourceMapToProject(
          { ...map, sources: normalized },
          (source) => source.startsWith('src/') && source.endsWith('.ts'),
          await readFile(file, 'utf8'),
        );
        filtered.sourceRoot = undefined;
        delete filtered.sourceRoot;
        filtered.sources = filtered.sources.map((source) => relative(resolve(root, 'dist'), resolve(root, source)).replaceAll('\\', '/'));
        await writeFile(mapFile, `${JSON.stringify(filtered)}\n`);
      },
    },
  ],
} satisfies UserConfig;

export default defineConfig([node, client]);
