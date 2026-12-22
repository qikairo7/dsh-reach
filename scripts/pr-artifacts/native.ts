import { completeSnapshot, completeSources, treeFiles } from './native-files.ts';
import { imageTiles } from './native-tiles.ts';
import { volumes, type Volume } from './native-volumes.ts';
import { behaviorPages } from './native-behavior.ts';
import { readChecks, readImages } from './native-collect.ts';
import type { Overlap, ReadApi, Snapshot } from './native-model.ts';
import { artifactPlan } from './native-plan.ts';
import { visualPage } from './native-shell.ts';
import { reviewSections } from './native-summary.ts';
import { collisionPages, findOverlaps, tourVolumes } from './native-tour.ts';

function waitForIndependentChecks() {
  const deadline = Date.now() + 160_000;
  const clock = new Int32Array(new SharedArrayBuffer(4));
  return () => {
    if (Date.now() + 8_000 > deadline) return false;
    Atomics.wait(clock, 0, 0, 8_000);
    return true;
  };
}

export function render(
  input: Snapshot,
  read: ReadApi,
  wait: () => boolean = waitForIndependentChecks(),
  offlinePeers: Overlap[] = [],
  smoke?: () => { label: string; link: string },
) {
  const s = completeSnapshot(input, read);
  const checks = s.local ? { rows: [], complete: false } : readChecks(s, read, wait);
  const ui = smoke?.() ?? { label: '未知', link: '' };
  const peers = s.local ? offlinePeers : findOverlaps(s, read, (_number, base, head) => treeFiles(read, base, head));
  const plan = artifactPlan(s, peers);
  const summary = (links: ReadonlyMap<string, string>) => reviewSections(s, plan, checks, ui, links);
  return volumes(s, summary, {
    visual: plan.visual ? visualVolumes(s, read) : undefined,
    behavior: plan.behavior ? behaviorPages(s) : undefined,
    tour: plan.tour ? tourVolumes(completeSources(s, read)) : undefined,
    collision: plan.collision ? collisionPages(s, peers) : undefined,
  });
}

function visualVolumes(s: Snapshot, read: ReadApi): Volume[] {
  const source = readImages(s, read);
  const tiles = imageTiles(source, 1_800_000);
  return tiles.map((tile) => ({
    body: visualPage(s, { ...tile, tile: tiles.length > 1, beforePath: source.beforePath, afterPath: source.afterPath }),
    description:
      '原图 ' +
      source.width +
      ' × ' +
      source.height +
      '，横向 ' +
      (tile.x + 1) +
      '–' +
      (tile.x + tile.width) +
      '，纵向 ' +
      (tile.y + 1) +
      '–' +
      (tile.y + tile.height),
  }));
}
