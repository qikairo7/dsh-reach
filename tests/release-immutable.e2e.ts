import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';

import { upsertRelease } from '../scripts/publish-release.ts';
import { DEFAULT_TAG, DEFAULT_VERSION, completeReleaseAssetNames, makeTempDir, removeTempDir } from './support/release-helpers.ts';

function captureError(run: () => unknown): Error | null {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

test.describe('immutable GitHub release upsert', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('upsertRelease keeps drafts editable until assets land and never overwrites published assets', () => {
    const root = makeTempDir('release-immutable-upsert-');
    try {
      const names = completeReleaseAssetNames(DEFAULT_VERSION);
      const assets = names.map((name, idx) => {
        const p = join(root, name);
        writeFileSync(p, `asset-body-${idx}`);
        return p;
      });
      const notesFile = join(root, 'notes.md');
      writeFileSync(notesFile, 'release notes');

      const createModelRunner = (initialRelease: { draft: boolean; assets: Record<string, string> } | null) => {
        const state: { release: { tag: string; draft: boolean; notes: string; assets: Record<string, string> } | null; events: string[] } =
          {
            release: initialRelease === null ? null : { tag: DEFAULT_TAG, notes: '', ...initialRelease },
            events: [],
          };
        const runner = (command: string, args: readonly string[]) => {
          if (command !== 'gh' || args[0] !== 'release') return { status: 2, stdout: '', stderr: 'unexpected command' };
          const sub = args[1];
          const tag = args[2];
          if (sub === 'view') {
            if (!state.release || state.release.tag !== tag) return { status: 1, stdout: '', stderr: 'release not found' };
            return {
              status: 0,
              stdout: JSON.stringify({
                tagName: state.release.tag,
                isDraft: state.release.draft,
                assets: Object.keys(state.release.assets).map((name) => ({ name })),
              }),
              stderr: '',
            };
          }
          if (sub === 'create') {
            if (state.release) return { status: 1, stdout: '', stderr: 'release already exists' };
            const draft = args.includes('--draft');
            const rest = args.slice(3);
            const assetFiles = rest.filter(
              (a, i) => !a.startsWith('-') && a !== tag && rest[i - 1] !== '--title' && rest[i - 1] !== '--notes-file',
            );
            if (!draft && assetFiles.length > 0) {
              return { status: 1, stdout: '', stderr: 'immutable release rejects asset upload' };
            }
            state.release = {
              tag,
              draft,
              notes: '',
              assets: Object.fromEntries(assetFiles.map((f) => [f.split(/[\\/]/).pop() ?? f, readFileSync(f, 'utf8')])),
            };
            state.events.push(draft ? 'create-draft' : 'create-public');
            return { status: 0, stdout: '', stderr: '' };
          }
          if (sub === 'upload') {
            const current = state.release;
            if (!current || current.tag !== tag) return { status: 1, stdout: '', stderr: 'release not found' };
            const files = args.slice(3).filter((a) => a !== '--clobber' && !a.startsWith('-'));
            if (!current.draft && (args.includes('--clobber') || files.some((f) => (f.split(/[\\/]/).pop() ?? f) in current.assets))) {
              return { status: 1, stdout: '', stderr: 'immutable release rejects overwriting existing assets' };
            }
            for (const f of files) {
              current.assets[f.split(/[\\/]/).pop() ?? f] = readFileSync(f, 'utf8');
            }
            state.events.push('upload');
            return { status: 0, stdout: '', stderr: '' };
          }
          if (sub === 'edit') {
            if (!state.release || state.release.tag !== tag) return { status: 1, stdout: '', stderr: 'release not found' };
            const ni = args.indexOf('--notes-file');
            if (ni >= 0) state.release.notes = readFileSync(args[ni + 1], 'utf8');
            if (args.includes('--draft=false')) state.release.draft = false;
            state.events.push(state.release.draft ? 'edit-draft' : args.includes('--draft=false') ? 'publish' : 'edit-notes');
            return { status: 0, stdout: '', stderr: '' };
          }
          return { status: 2, stdout: '', stderr: `unhandled: ${sub}` };
        };
        return { state, runner };
      };

      const fresh = createModelRunner(null);
      expect(upsertRelease(DEFAULT_TAG, notesFile, assets, { cwd: root, runner: fresh.runner })).toBe(true);
      expect(fresh.state.release?.draft).toBe(false);
      expect(Object.keys(fresh.state.release?.assets ?? {}).sort()).toEqual([...names].sort());
      expect(fresh.state.events).toEqual(['create-draft', 'upload', 'publish']);

      const draft = createModelRunner({ draft: true, assets: { [names[0] ?? '']: 'asset-body-0' } });
      expect(upsertRelease(DEFAULT_TAG, notesFile, assets, { cwd: root, runner: draft.runner })).toBe(false);
      expect(draft.state.release?.draft).toBe(false);
      expect(Object.keys(draft.state.release?.assets ?? {}).sort()).toEqual([...names].sort());
      expect(draft.state.events).toEqual(['upload', 'publish']);

      const published = createModelRunner({
        draft: false,
        assets: Object.fromEntries(names.slice(1).map((name) => [name, 'already-immutable'])),
      });
      expect(upsertRelease(DEFAULT_TAG, notesFile, assets, { cwd: root, runner: published.runner })).toBe(false);
      expect(published.state.release?.draft).toBe(false);
      expect(published.state.release?.notes).toBe('release notes');
      expect(published.state.release?.assets[names[1] ?? '']).toBe('already-immutable');
      expect(Object.keys(published.state.release?.assets ?? {}).sort()).toEqual([...names].sort());
      expect(published.state.events).toEqual(['upload', 'edit-notes']);

      const completePublished = createModelRunner({
        draft: false,
        assets: Object.fromEntries(names.map((name) => [name, 'immutable'])),
      });
      expect(upsertRelease(DEFAULT_TAG, notesFile, assets, { cwd: root, runner: completePublished.runner })).toBe(false);
      expect(completePublished.state.events).toEqual(['edit-notes']);

      const unknownState = (_command: string, args: readonly string[]) => {
        if (args[1] === 'view') return { status: 1, stdout: '', stderr: 'HTTP 500 server error' };
        return { status: 0, stdout: '', stderr: '' };
      };
      const unknownErr = captureError(() => upsertRelease(DEFAULT_TAG, notesFile, assets, { cwd: root, runner: unknownState }));
      expect(unknownErr !== null).toBe(true);
    } finally {
      removeTempDir(root);
    }
  });
});
