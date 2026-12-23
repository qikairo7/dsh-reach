import assert from 'node:assert/strict';
import test from 'node:test';
import { artifactPlan, needsVisualDiff, plannedNames } from '../../scripts/pr-artifacts/native-plan.ts';

const plan = (paths, peers = []) => {
  const files = paths.map((filename) => (typeof filename === 'string' ? { filename } : filename));
  return plannedNames(artifactPlan({ files, total: files.length }, peers));
};

test('evidence is selected by the whole diff including renames, even beyond the first API page', () => {
  assert.deepEqual(plan(['docs/GUIDE.md', 'README.md', 'AGENTS.md', '.agents/skills/a/SKILL.md']), ['Review Summary']);
  assert.deepEqual(plan(['e2e/oracles/route.test.ts']), ['Review Summary', 'Code Tour']);
  assert.deepEqual(plan(['src/providers/router.ts']), ['Review Summary', 'Behavior Diff', 'Code Tour']);
  assert.deepEqual(plan(['.github/workflows/publish.yml']), ['Review Summary', 'Behavior Diff', 'Code Tour']);
  assert.deepEqual(plan(['assets/settings-overview.png']), ['Review Summary', 'Visual Diff']);
  assert.deepEqual(plan([...Array.from({ length: 100 }, (_, i) => 'docs/' + i + '.md'), 'src/client/index.ts'], [{ number: 8 }]), [
    'Review Summary',
    'Visual Diff',
    'Behavior Diff',
    'Code Tour',
    'PR Collision Detector',
  ]);
  assert.deepEqual(plan([{ filename: 'docs/archive.md', previous_filename: 'src/client/old.ts' }]), [
    'Review Summary',
    'Visual Diff',
    'Behavior Diff',
    'Code Tour',
  ]);
  assert.deepEqual(plan(['locale/en.json']), ['Review Summary', 'Visual Diff', 'Behavior Diff']);
  assert.equal(needsVisualDiff(['assets/acceptance/22-before.png', 'e2e/ui-host.ts']), false);
  assert.throws(() => artifactPlan({ total: 2, files: [{ filename: 'a.md' }] }, []), /清单/u);
  assert.throws(() => artifactPlan({ total: 2, files: [{ filename: 'x' }, { filename: 'x' }] }, []), /清单/u);
});
