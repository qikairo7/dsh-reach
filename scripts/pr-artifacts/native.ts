import { completeSnapshot, completeSources, treeFiles } from './native-files.ts';
import { imageTiles } from './native-tiles.ts';
import { budget, pageSizes, volumes, type Volume } from './native-volumes.ts';
import { behaviorPages } from './native-behavior.ts';
import { readChecks, readImages } from './native-collect.ts';
import type { Images, Overlap, ReadApi, Snapshot } from './native-model.ts';
import { artifactPlan } from './native-plan.ts';
import { visualPage } from './native-shell.ts';
import { reviewSections } from './native-summary.ts';
import { collisionPages, findOverlaps, tourVolumes } from './native-tour.ts';

type Report = ReturnType<typeof volumes> & {
  smaller: (rejected: string, cause: unknown) => Report | undefined;
};

function rejectedSize(cause: unknown) {
  if (!cause || typeof cause !== 'object' || !('stderr' in cause) || typeof cause.stderr !== 'string') return false;
  if (/^gh: (?:HTTP 413|.+ \(HTTP 413\))\r?$/mu.test(cause.stderr)) return true;
  if (!/^gh: (?:HTTP 422|.+ \(HTTP 422\))\r?$/mu.test(cause.stderr) || !('stdout' in cause) || typeof cause.stdout !== 'string')
    return false;
  try {
    const response: unknown = JSON.parse(cause.stdout);
    if (!response || typeof response !== 'object' || !('errors' in response) || !Array.isArray(response.errors) || !response.errors.length)
      return false;
    return response.errors.every((item: unknown) => {
      if (!item || typeof item !== 'object' || !('field' in item) || item.field !== 'body' || !('code' in item)) return false;
      return (
        item.code === 'too_long' ||
        (item.code === 'custom' &&
          'message' in item &&
          typeof item.message === 'string' &&
          /^body is too (?:long|large)\b/iu.test(item.message))
      );
    });
  } catch {
    return false;
  }
}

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
  const images = plan.visual ? readImages(s, read) : undefined;
  const sources = plan.tour ? completeSources(s, read) : undefined;
  function layout(pageBytes?: number): Report {
    const current = { ...s, pageBytes };
    const summary = (links: ReadonlyMap<string, string>) => reviewSections(current, plan, checks, ui, links);
    const result = volumes(current, summary, {
      visual: images ? visualVolumes(current, images) : undefined,
      behavior: plan.behavior ? behaviorPages(current) : undefined,
      tour: sources ? tourVolumes({ ...sources, pageBytes }) : undefined,
      collision: plan.collision ? collisionPages(current, peers) : undefined,
    });
    function smaller(rejected: string, cause: unknown) {
      if (!rejectedSize(cause)) return;
      const ceiling = Math.min(pageBytes ?? budget, Buffer.byteLength(rejected));
      const next = pageSizes.find((size) => size < ceiling);
      return next ? layout(next) : undefined;
    }
    return Object.assign(result, { smaller });
  }
  return layout(s.pageBytes);
}

function visualVolumes(s: Snapshot, source: Images): Volume[] {
  const tiles = imageTiles(source, s.pageBytes ? s.pageBytes - 25_000 : 1_800_000);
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
