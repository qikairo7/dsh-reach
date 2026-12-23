import { completeSnapshot, completeSources, treeFiles } from './native-files.ts';
import { imageTiles } from './native-tiles.ts';
import {
  budget,
  localName,
  minimumPageBytes,
  names,
  PageCapacityError,
  pageSizes,
  uploadBytes,
  volumes,
  type PageKey,
  type Volume,
} from './native-volumes.ts';
import { behaviorPages } from './native-behavior.ts';
import { readChecks, readImages } from './native-collect.ts';
import type { Images, Overlap, ReadApi, Snapshot } from './native-model.ts';
import { artifactPlan } from './native-plan.ts';
import { visualFrameBytes, visualPage } from './native-shell.ts';
import { reviewSections } from './native-summary.ts';
import { collisionPages, findOverlaps, tourVolumes } from './native-tour.ts';

type Report = ReturnType<typeof volumes> & {
  waitForWrite: (cause?: unknown) => boolean | null;
  smaller: (rejected: string, cause: unknown) => Report | null | undefined;
  archive: () => { name: string; body: string }[];
};

function rejectedSize(cause: unknown) {
  if (!cause || typeof cause !== 'object' || !('stderr' in cause) || typeof cause.stderr !== 'string') return false;
  if (/^gh: (?:HTTP 413|.+ \(HTTP 413\))\r?$/mu.test(cause.stderr)) return true;
  if (!/^gh: (?:HTTP 422|.+ \(HTTP 422\))\r?$/mu.test(cause.stderr) || !('stdout' in cause) || typeof cause.stdout !== 'string')
    return false;
  try {
    const response: unknown = JSON.parse(cause.stdout.replace(/^HTTP\/.*?\r?\n\r?\n/su, ''));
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

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeDelay(cause: unknown) {
  if (!cause || typeof cause !== 'object' || !('stdout' in cause) || typeof cause.stdout !== 'string') return;
  const headers = /^HTTP\/\S+ 429\b(.*?)\r?\n\r?\n/su.exec(cause.stdout)?.[1];
  if (!headers) return;
  const seconds = Number(/^retry-after:[ \t]*(\d+)[ \t]*\r?$/imu.exec(headers)?.[1]);
  if (!Number.isSafeInteger(seconds)) return;
  let ms = Math.max(1, seconds) * 1000;
  if (/^x-ratelimit-remaining:[ \t]*0[ \t]*\r?$/imu.test(headers)) {
    const reset = Number(/^x-ratelimit-reset:[ \t]*(\d+)[ \t]*\r?$/imu.exec(headers)?.[1]);
    if (!Number.isSafeInteger(reset)) return;
    ms = Math.max(ms, reset * 1000 - Date.now());
  }
  return ms;
}

function waitForIndependentChecks() {
  const deadline = Date.now() + 160_000;
  return () => {
    if (Date.now() + 8_000 > deadline) return false;
    sleep(8_000);
    return true;
  };
}

export function render(
  input: Snapshot,
  read: ReadApi,
  wait: () => boolean = waitForIndependentChecks(),
  offlinePeers: Overlap[] = [],
  smoke?: () => { label: string; link: string },
  delay: (ms: number) => void = sleep,
) {
  const retryDeadline = (input.startedAt ?? Date.now()) + 12 * 60_000;
  const s = completeSnapshot(input, read);
  const checks = s.local ? { rows: [], complete: false } : readChecks(s, read, wait);
  const ui = smoke?.() ?? { label: '未知', link: '' };
  const peers = s.local ? offlinePeers : findOverlaps(s, read, (_number, base, head) => treeFiles(read, base, head));
  const plan = artifactPlan(s, peers);
  const images = plan.visual ? readImages(s, read) : undefined;
  const sources = plan.tour ? completeSources(s, read) : undefined;
  function waitForWrite(cause?: unknown) {
    const ms = cause === undefined ? 1000 : writeDelay(cause);
    if (ms === undefined) return false;
    if (Date.now() + ms > retryDeadline) return null;
    delay(ms);
    return true;
  }
  const keys: PageKey[] = ['visual', 'behavior', 'tour', 'collision'];
  const cache = new Map<PageKey, { limit: number | undefined; pages: Volume[] }>();
  function layout(pageBytes?: number, htmlLimits: Snapshot['htmlLimits'] = {}): Report {
    const current = { ...s, pageBytes, htmlLimits };
    function sections(offline: boolean) {
      function section(key: PageKey, input: Snapshot, draw: (snapshot: Snapshot) => Volume[]) {
        const limit = htmlLimits[key];
        const cached = cache.get(key);
        if (!offline && cached && cached.limit === limit) return cached.pages;
        const navigationBytes = 1_024;
        const snapshot = offline ? { ...input, local: true } : input;
        const pages = draw({ ...snapshot, pageBytes: limit === undefined ? undefined : limit - navigationBytes });
        if (!offline) cache.set(key, { limit, pages });
        return pages;
      }
      return {
        visual: images ? section('visual', s, (html) => visualVolumes(html, images)) : undefined,
        behavior: plan.behavior ? section('behavior', s, behaviorPages) : undefined,
        tour: sources ? section('tour', sources, tourVolumes) : undefined,
        collision: plan.collision ? section('collision', s, (html) => collisionPages(html, peers)) : undefined,
      };
    }
    const summary = (links: ReadonlyMap<string, string>) => reviewSections(current, plan, checks, ui, links);
    const result = volumes(current, summary, sections(false));
    function archive() {
      const copy = volumes({ ...current, local: true }, summary, sections(true));
      const documents = [{ name: 'review-summary.md', body: copy.summary }];
      for (const part of copy.supplements) documents.push({ name: 'review-summary-' + part.index + '.md', body: part.body });
      for (const key of keys) {
        const body = copy[key];
        if (body !== undefined) documents.push({ name: localName(key, 1), body });
      }
      for (const part of copy.parts) documents.push({ name: localName(part.key, part.index), body: part.body });
      return documents;
    }
    function smaller(rejected: string, cause: unknown) {
      if (!rejectedSize(cause)) return;
      const key = keys.find((kind) => rejected.includes('<meta name="dsh-kind" content="' + names[kind] + '">'));
      if (!key && !rejected.startsWith('# Review Summary\n')) return;
      const previous = key ? htmlLimits[key] : pageBytes;
      const ceiling = Math.min(previous ?? budget, uploadBytes(key ? 'embedded_html' : 'generic', rejected, s.sha));
      const next = pageSizes.find((size) => size < ceiling && (!key || size >= minimumPageBytes(key)));
      if (!next) return null;
      try {
        return key ? layout(pageBytes, { ...htmlLimits, [key]: next }) : layout(next, htmlLimits);
      } catch (error) {
        if (error instanceof PageCapacityError) return null;
        throw error;
      }
    }
    return Object.assign(result, { smaller, waitForWrite, archive });
  }
  return layout(s.pageBytes, s.htmlLimits);
}

function visualVolumes(s: Snapshot, source: Images): Volume[] {
  const capacity = Math.max(256, (s.pageBytes ?? budget) - visualFrameBytes(s, source) - 64);
  const tiles = imageTiles(source, capacity);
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
