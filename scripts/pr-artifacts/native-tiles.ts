import { PNG } from 'pngjs';
import { MAX_DESKTOP_PIXELS, type Images } from './native-model.ts';

export interface Tile extends Images {
  x: number;
  y: number;
}

interface EncodedImages {
  before: string;
  after: string;
}

interface Dimensions {
  width: number;
  height: number;
}

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readDimensions(encoded: string, label: string): Dimensions {
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature) || bytes.readUInt32BE(12) !== 0x49484452) {
    throw new Error(`${label}必须是 PNG`);
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === 0 || height === 0) {
    throw new Error(`${label}尺寸必须大于零`);
  }
  return { width, height };
}

function decodeImage(encoded: string, label: string, expected: Dimensions): PNG {
  let image: PNG;
  try {
    image = PNG.sync.read(Buffer.from(encoded, 'base64'));
  } catch (cause) {
    throw new Error(`${label}无法解码为完整的 PNG`, { cause });
  }
  if (image.width !== expected.width) {
    throw new Error(`${label}宽度必须是 ${expected.width}`);
  }
  if (image.height !== expected.height) {
    throw new Error(`${label}高度必须是 ${expected.height}`);
  }
  return image;
}

function encodeRegion(before: PNG, after: PNG, x: number, y: number, width: number, height: number): EncodedImages {
  const encodeSource = (image: PNG): string => {
    const region = new PNG({ width, height });
    const sourceStride = image.width * 4;
    const targetStride = width * 4;
    for (let row = 0; row < height; row += 1) {
      const sourceStart = (y + row) * sourceStride + x * 4;
      image.data.copy(region.data, row * targetStride, sourceStart, sourceStart + targetStride);
    }
    return PNG.sync.write(region).toString('base64');
  };
  return {
    before: encodeSource(before),
    after: encodeSource(after),
  };
}

function fits(images: EncodedImages, budget: number): boolean {
  return images.before.length + images.after.length <= budget;
}

function largestSpan(
  before: PNG,
  after: PNG,
  x: number,
  y: number,
  width: number,
  height: number,
  limit: number,
  budget: number,
  axis: 'height' | 'width',
): { count: number; images: EncodedImages | null } {
  const fit = (span: number): EncodedImages | null => {
    const size = axis === 'height' ? span : 1;
    const reach = axis === 'height' ? 1 : span;
    const candidate = encodeRegion(before, after, x, y, width * reach, height * size);
    return fits(candidate, budget) ? candidate : null;
  };
  let count = 1;
  let best = fit(1);
  if (!best) return { count: 0, images: null };
  while (count < limit) {
    const next = Math.min(limit, count * 2);
    const candidate = fit(next);
    if (candidate) {
      count = next;
      best = candidate;
      continue;
    }
    let upper = next;
    while (count + 1 < upper) {
      const mid = Math.floor((count + upper) / 2);
      const trial = fit(mid);
      if (trial) {
        count = mid;
        best = trial;
      } else {
        upper = mid;
      }
    }
    break;
  }
  return { count, images: best };
}

export function imageTiles(images: Images, maxBytes: number): Tile[] {
  if (!Number.isSafeInteger(images.width) || images.width <= 0) {
    throw new Error('图片宽度必须大于零');
  }
  if (!Number.isSafeInteger(images.height) || images.height <= 0) {
    throw new Error('图片高度必须大于零');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('图片预算必须大于零');
  }
  const beforeDimensions = readDimensions(images.before, '变更前图片');
  const afterDimensions = readDimensions(images.after, '变更后图片');
  if (beforeDimensions.width !== images.width) {
    throw new Error(`变更前图片宽度必须是 ${images.width}`);
  }
  if (beforeDimensions.height !== images.height) {
    throw new Error(`变更前图片高度必须是 ${images.height}`);
  }
  if (afterDimensions.width !== beforeDimensions.width) {
    throw new Error(`变更后图片宽度必须是 ${beforeDimensions.width}`);
  }
  if (afterDimensions.height !== beforeDimensions.height) {
    throw new Error(`变更后图片高度必须是 ${beforeDimensions.height}`);
  }
  if (beforeDimensions.width * beforeDimensions.height > MAX_DESKTOP_PIXELS) {
    throw new Error(`桌面图片不能超过 ${MAX_DESKTOP_PIXELS} 像素`);
  }
  const before = decodeImage(images.before, '变更前图片', beforeDimensions);
  const after = decodeImage(images.after, '变更后图片', afterDimensions);
  if (before.data.equals(after.data)) {
    throw new Error('完整桌面图片必须不同');
  }
  const originals: EncodedImages = { before: images.before, after: images.after };
  if (fits(originals, maxBytes)) {
    return [{ ...originals, width: beforeDimensions.width, height: beforeDimensions.height, x: 0, y: 0 }];
  }
  const full = encodeRegion(before, after, 0, 0, beforeDimensions.width, beforeDimensions.height);
  if (fits(full, maxBytes)) {
    return [{ ...full, width: beforeDimensions.width, height: beforeDimensions.height, x: 0, y: 0 }];
  }
  const tiles: Tile[] = [];
  const maxWidthToHeight = 1.5;
  const minimumBandHeight = 32;
  const bandPageLimit = 2;
  function divide(x: number, y: number, width: number, height: number, pair = encodeRegion(before, after, x, y, width, height)) {
    if (fits(pair, maxBytes)) {
      tiles.push({ ...pair, x, y, width, height });
      return;
    }
    if (width === 1 && height === 1) throw new Error('图片预算不足以容纳任何分片');
    if (width > height * maxWidthToHeight || height === 1) {
      const left = Math.floor(width / 2);
      divide(x, y, left, height);
      divide(x + left, y, width - left, height);
    } else {
      const top = Math.floor(height / 2);
      divide(x, y, width, top);
      divide(x, y + top, width, height - top);
    }
  }
  if (images.height >= minimumBandHeight && !fits(full, maxBytes * bandPageLimit)) {
    divide(0, 0, images.width, images.height, full);
    return tiles.sort((a, b) => a.y - b.y || a.x - b.x);
  }
  let y = 0;
  while (y < beforeDimensions.height) {
    const remainingHeight = beforeDimensions.height - y;
    const row = largestSpan(before, after, 0, y, beforeDimensions.width, 1, remainingHeight, maxBytes, 'height');
    if (!row.images) {
      let x = 0;
      while (x < beforeDimensions.width) {
        const column = largestSpan(before, after, x, y, 1, 1, beforeDimensions.width - x, maxBytes, 'width');
        if (!column.images) {
          throw new Error('图片预算不足以容纳任何分片');
        }
        tiles.push({ ...column.images, x, y, width: column.count, height: 1 });
        x += column.count;
      }
      y += 1;
      continue;
    }
    tiles.push({ ...row.images, x: 0, y, width: beforeDimensions.width, height: row.count });
    y += row.count;
  }
  return tiles;
}
