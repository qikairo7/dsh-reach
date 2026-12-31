import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

import { DEFAULT_TAG, DEFAULT_VERSION, completeReleaseAssetNames, makeTempDir, removeTempDir } from './support/release-helpers.ts';

const CLI = resolve(import.meta.dirname, '../scripts/publish-release.ts');

interface ReleaseState {
  release: { tag: string; draft: boolean; notes: string; assets: Record<string, string> } | null;
}

interface CommandRecord {
  args: string[];
  status: number;
}

const fakeGh = `
import cp from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';

const root = process.cwd();
const statePath = join(root, 'release-state.json');
const logPath = join(root, 'commands.log');
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const reply = (status, stdout = '', stderr = '') => ({ status, stdout, stderr });

function handle(args) {
  const sub = args[1];
  const tag = args[2];
  const current = state.release;
  if (sub === 'view') {
    if (process.env.GH_VIEW_FAILURE === '1') return reply(1, '', 'HTTP 500 server error');
    if (!current || current.tag !== tag) return reply(1, '', 'release not found');
    return reply(0, JSON.stringify({
      tagName: current.tag,
      isDraft: current.draft,
      assets: Object.keys(current.assets).map((name) => ({ name })),
    }));
  }
  if (sub === 'create') {
    if (current) return reply(1, '', 'release already exists');
    const draft = args.includes('--draft');
    const rest = args.slice(3);
    const files = rest.filter((arg, index) => !arg.startsWith('-') && arg !== tag && rest[index - 1] !== '--title' && rest[index - 1] !== '--notes-file');
    if (!draft && files.length > 0) return reply(1, '', 'immutable release rejects asset upload');
    state.release = {
      tag,
      draft,
      notes: '',
      assets: Object.fromEntries(files.map((file) => [basename(file), readFileSync(file, 'utf8')])),
    };
    return reply(0);
  }
  if (sub === 'upload') {
    if (!current || current.tag !== tag) return reply(1, '', 'release not found');
    const files = args.slice(3).filter((arg) => arg !== '--clobber' && !arg.startsWith('-'));
    if (!current.draft && (args.includes('--clobber') || files.some((file) => basename(file) in current.assets))) {
      return reply(1, '', 'immutable release rejects overwriting existing assets');
    }
    for (const file of files) current.assets[basename(file)] = readFileSync(file, 'utf8');
    return reply(0);
  }
  if (sub === 'edit') {
    if (!current || current.tag !== tag) return reply(1, '', 'release not found');
    const notesIndex = args.indexOf('--notes-file');
    if (notesIndex >= 0) current.notes = readFileSync(args[notesIndex + 1], 'utf8');
    if (args.includes('--draft=false')) current.draft = false;
    return reply(0);
  }
  return reply(2, '', 'unhandled release command: ' + String(sub));
}

cp.spawnSync = (command, args) => {
  const result = command === 'gh' && args[0] === 'release' ? handle(args) : reply(2, '', 'unexpected command: ' + String(command));
  appendFileSync(logPath, JSON.stringify({ args, status: result.status }) + '\\n');
  writeFileSync(statePath, JSON.stringify(state));
  return result;
};
syncBuiltinESMExports();
`;

test.describe('immutable GitHub release upsert', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('release CLI keeps drafts editable until assets land and never overwrites published assets', { tags: ['good'] }, () => {
    const root = makeTempDir('release-immutable-upsert-');
    try {
      const names = completeReleaseAssetNames(DEFAULT_VERSION);
      const assets = names.map((name, idx) => {
        const file = join(root, name);
        writeFileSync(file, `asset-body-${idx}`);
        return file;
      });
      const notesFile = join(root, 'notes.md');
      writeFileSync(notesFile, 'release notes');
      const statePath = join(root, 'release-state.json');
      const logPath = join(root, 'commands.log');
      writeFileSync(join(root, 'fake-gh.mjs'), fakeGh);

      function run(initial: ReleaseState['release'], viewFailure = false) {
        writeFileSync(statePath, JSON.stringify({ release: initial }));
        writeFileSync(logPath, '');
        const result = spawnSync(process.execPath, ['--import', './fake-gh.mjs', CLI, 'release', DEFAULT_TAG, notesFile, ...assets], {
          cwd: root,
          encoding: 'utf8',
          timeout: 30_000,
          windowsHide: true,
          env: { ...process.env, GH_VIEW_FAILURE: viewFailure ? '1' : '' },
        });
        if (result.error) throw result.error;
        const state = JSON.parse(readFileSync(statePath, 'utf8')) as ReleaseState;
        const commands = readFileSync(logPath, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as CommandRecord);
        return { result, state, commands };
      }

      const fresh = run(null);
      expect(fresh.result.status, fresh.result.stderr).toBe(0);
      expect(fresh.result.stdout).toContain('草稿资产就绪并已公开');
      expect(fresh.state.release?.draft).toBe(false);
      expect(Object.keys(fresh.state.release?.assets ?? {}).sort()).toEqual([...names].sort());
      expect(fresh.commands.map((entry) => entry.args[1])).toEqual(['view', 'create', 'upload', 'edit']);
      expect(fresh.commands.map((entry) => entry.status)).toEqual([1, 0, 0, 0]);

      const draft = run({ tag: DEFAULT_TAG, draft: true, notes: '', assets: { [names[0] ?? '']: 'old-draft-body' } });
      expect(draft.result.status, draft.result.stderr).toBe(0);
      expect(draft.result.stdout).toContain('草稿已补齐资产并公开');
      expect(draft.state.release?.draft).toBe(false);
      expect(Object.keys(draft.state.release?.assets ?? {}).sort()).toEqual([...names].sort());
      expect(draft.state.release?.assets[names[0] ?? '']).toBe('asset-body-0');
      expect(draft.commands.map((entry) => entry.args[1])).toEqual(['view', 'upload', 'edit']);

      const published = run({
        tag: DEFAULT_TAG,
        draft: false,
        notes: '',
        assets: Object.fromEntries(names.slice(1).map((name) => [name, 'already-immutable'])),
      });
      expect(published.result.status, published.result.stderr).toBe(0);
      expect(published.result.stdout).toContain('已公开版本仅补齐缺失资产');
      expect(published.state.release?.draft).toBe(false);
      expect(published.state.release?.notes).toBe('release notes');
      expect(published.state.release?.assets[names[0] ?? '']).toBe('asset-body-0');
      expect(published.state.release?.assets[names[1] ?? '']).toBe('already-immutable');
      expect(Object.keys(published.state.release?.assets ?? {}).sort()).toEqual([...names].sort());
      expect(published.commands.map((entry) => entry.args[1])).toEqual(['view', 'upload', 'edit']);
      const publishedUpload = published.commands.find((entry) => entry.args[1] === 'upload');
      expect(publishedUpload?.args).toContain(assets[0]);
      expect(publishedUpload?.args).not.toContain(assets[1]);
      expect(publishedUpload?.args).not.toContain('--clobber');

      const completePublished = run({
        tag: DEFAULT_TAG,
        draft: false,
        notes: '',
        assets: Object.fromEntries(names.map((name) => [name, 'immutable'])),
      });
      expect(completePublished.result.status, completePublished.result.stderr).toBe(0);
      expect(completePublished.state.release?.notes).toBe('release notes');
      expect(completePublished.state.release?.assets[names[1] ?? '']).toBe('immutable');
      expect(completePublished.commands.map((entry) => entry.args[1])).toEqual(['view', 'edit']);

      const unknown = run({ tag: DEFAULT_TAG, draft: false, notes: 'keep', assets: { [names[0] ?? '']: 'already-immutable' } }, true);
      expect(unknown.result.status).toBe(1);
      expect(unknown.result.stderr).toContain('拒绝在状态未知时继续发布');
      expect(unknown.state.release).toEqual({
        tag: DEFAULT_TAG,
        draft: false,
        notes: 'keep',
        assets: { [names[0] ?? '']: 'already-immutable' },
      });
      expect(unknown.commands).toMatchObject([{ status: 1, args: ['release', 'view', DEFAULT_TAG, '--json', 'tagName,isDraft,assets'] }]);
    } finally {
      removeTempDir(root);
    }
  });
});
