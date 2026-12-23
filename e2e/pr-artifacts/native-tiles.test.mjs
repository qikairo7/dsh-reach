import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { imageTiles } from '../../scripts/pr-artifacts/native-tiles.ts';

function pixel(x, y) {
  const seed = ((x + 1) * 2654435761 + (y + 1) * 40503) % 4294967296;
  return {
    red: Number((seed >>> 24) & 255),
    green: Number((seed >>> 16) & 255),
    blue: Number((seed >>> 8) & 255),
    alpha: (x + y) % 2 === 0 ? 255 : 0,
  };
}

function fill(image) {
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const color = pixel(x, y);
      const offset = (image.width * y + x) * 4;
      image.data[offset] = color.red;
      image.data[offset + 1] = color.green;
      image.data[offset + 2] = color.blue;
      image.data[offset + 3] = color.alpha;
    }
  }
}

function fillNoise(image, seed) {
  let state = seed >>> 0;
  for (let offset = 0; offset < image.data.length; offset += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    image.data[offset] = state & 255;
    image.data[offset + 1] = (state >>> 8) & 255;
    image.data[offset + 2] = (state >>> 16) & 255;
    image.data[offset + 3] = (state >>> 24) & 255;
  }
}

function encodedPair(before, after, x, y, width, height) {
  const pieces = [before, after].map((source) => {
    const input = PNG.sync.read(Buffer.from(source, 'base64'));
    const output = new PNG({ width, height });
    for (let row = 0; row < height; row += 1) {
      input.data.copy(output.data, row * width * 4, ((y + row) * input.width + x) * 4, ((y + row) * input.width + x + width) * 4);
    }
    return PNG.sync.write(output).toString('base64');
  });
  return pieces[0].length + pieces[1].length;
}

function decodeTile(tile) {
  return PNG.sync.read(Buffer.from(tile.before, 'base64'));
}

function assertPixels(tile, source, x, y) {
  const output = PNG.sync.read(Buffer.from(tile.after, 'base64'));
  const expected = PNG.sync.read(Buffer.from(source, 'base64'));
  assert.equal(output.width, tile.width);
  assert.equal(output.height, tile.height);
  for (let row = 0; row < tile.height; row += 1) {
    for (let column = 0; column < tile.width; column += 1) {
      const outputOffset = (row * tile.width + column) * 4;
      const expectedOffset = ((y + row) * expected.width + x + column) * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        assert.equal(output.data[outputOffset + channel], expected.data[expectedOffset + channel]);
      }
    }
  }
}

test('imageTiles returns one unchanged tile when both desktop PNGs fit', () => {
  const before = new PNG({ width: 2, height: 2 });
  const after = new PNG({ width: 2, height: 2 });
  before.data[0] = 12;
  before.data[1] = 34;
  before.data[2] = 56;
  before.data[3] = 255;
  after.data[0] = 65;
  after.data[1] = 43;
  after.data[2] = 21;
  after.data[3] = 255;
  before.gamma = 0.45455;
  after.gamma = 0.45455;
  const images = {
    before: PNG.sync.write(before).toString('base64'),
    after: PNG.sync.write(after).toString('base64'),
    width: 2,
    height: 2,
  };
  assert.ok(Buffer.from(images.before, 'base64').includes('gAMA'));
  assert.ok(Buffer.from(images.after, 'base64').includes('gAMA'));
  const maxBytes = images.before.length + images.after.length;
  const tiles = imageTiles(images, maxBytes);
  assert.deepEqual(tiles, [{ ...images, x: 0, y: 0 }]);
});

test('imageTiles reconstructs width-first slices without losing identical regions', () => {
  const before = new PNG({ width: 4, height: 3 });
  const after = new PNG({ width: 4, height: 3 });
  fill(before);
  fill(after);
  after.data[4] = 200;
  after.data[5] = 100;
  after.data[6] = 50;
  after.data[7] = 128;
  const source = {
    before: PNG.sync.write(before).toString('base64'),
    after: PNG.sync.write(after).toString('base64'),
    width: 4,
    height: 3,
  };
  const slicePairs = [0, 1, 2].flatMap((y) => [0, 2].map((x) => encodedPair(source.before, source.after, x, y, 2, 1)));
  const widePairs = [0, 1, 2].map((y) => encodedPair(source.before, source.after, 0, y, 3, 1));
  const maxBytes = Math.max(...slicePairs);
  assert.ok(widePairs.every((size) => size > maxBytes));
  const tiles = imageTiles(source, maxBytes);
  assert.deepEqual(
    tiles.map(({ width, height, x, y }) => ({ width, height, x, y })),
    [
      { width: 2, height: 1, x: 0, y: 0 },
      { width: 2, height: 1, x: 2, y: 0 },
      { width: 2, height: 1, x: 0, y: 1 },
      { width: 2, height: 1, x: 2, y: 1 },
      { width: 2, height: 1, x: 0, y: 2 },
      { width: 2, height: 1, x: 2, y: 2 },
    ],
  );
  assert.ok(tiles.every((tile) => tile.before.length + tile.after.length <= maxBytes));
  const totalLength = tiles.reduce((total, tile) => total + tile.before.length + tile.after.length, 0);
  assert.ok(totalLength > 0);
  assert.notEqual(tiles[0].before, tiles[0].after);
  assert.equal(tiles[1].before, tiles[1].after);
  assert.equal(tiles[3].before, tiles[3].after);
  for (const tile of tiles) {
    assertPixels(tile, source.after, tile.x, tile.y);
    assert.equal(decodeTile(tile).width, tile.width);
  }
});

test('imageTiles prefers complete rows before splitting columns', () => {
  const before = new PNG({ width: 4, height: 3 });
  const after = new PNG({ width: 4, height: 3 });
  before.data.fill(10);
  after.data.fill(10);
  after.data[0] = 30;
  const source = {
    before: PNG.sync.write(before).toString('base64'),
    after: PNG.sync.write(after).toString('base64'),
    width: 4,
    height: 3,
  };
  const firstRow = encodedPair(source.before, source.after, 0, 0, 4, 1);
  const remainingRows = encodedPair(source.before, source.after, 0, 1, 4, 2);
  const firstTwoRows = encodedPair(source.before, source.after, 0, 0, 4, 2);
  const maxBytes = Math.max(firstRow, remainingRows);
  assert.ok(Math.max(encodedPair(source.before, source.after, 0, 0, 4, 3), firstTwoRows) > maxBytes);
  const tiles = imageTiles(source, maxBytes);
  assert.deepEqual(
    tiles.map(({ width, height, x, y }) => ({ width, height, x, y })),
    [
      { width: 4, height: 1, x: 0, y: 0 },
      { width: 4, height: 2, x: 0, y: 1 },
    ],
  );
  assert.notEqual(tiles[0].before, tiles[0].after);
  assert.equal(tiles[1].before, tiles[1].after);
  for (const tile of tiles) {
    assertPixels(tile, source.after, tile.x, tile.y);
  }
});

test('imageTiles uses the rows between consecutive powers of two', () => {
  const width = 64;
  const height = 12;
  const before = new PNG({ width, height });
  const after = new PNG({ width, height });
  fillNoise(before, 17);
  fillNoise(after, 23);
  const a = PNG.sync.write(before).toString('base64');
  const b = PNG.sync.write(after).toString('base64');
  const size = (y, rows) => encodedPair(a, b, 0, y, width, rows);
  const limit = Math.max(size(0, 6), size(6, 6));
  assert.ok(size(0, 7) > limit && size(0, 8) > limit);
  const tiles = imageTiles({ before: a, after: b, width, height }, limit);
  assert.deepEqual(
    tiles.map(({ y, height }) => [y, height]),
    [
      [0, 6],
      [6, 6],
    ],
  );
  for (const tile of tiles) {
    assert.ok(tile.before.length + tile.after.length <= limit);
    assertPixels(tile, b, tile.x, tile.y);
  }
});

test('small image budgets keep usable width on a noisy desktop row', () => {
  const width = 1024;
  const height = 3;
  const limit = 7768;
  const before = new PNG({ width, height });
  const after = new PNG({ width, height });
  fillNoise(before, 31);
  fillNoise(after, 43);
  const a = PNG.sync.write(before).toString('base64');
  const b = PNG.sync.write(after).toString('base64');
  const tiles = imageTiles({ before: a, after: b, width, height }, limit);
  assert.equal(tiles.length, 6);
  let offset = 0;
  for (const tile of tiles) {
    assert.ok(tile.before.length + tile.after.length <= limit);
    assert.equal(tile.height, 1);
    assert.equal(tile.y * width + tile.x, offset);
    assert.ok(tile.x ? tile.width > 1 : tile.width > 640);
    assertPixels(tile, b, tile.x, tile.y);
    offset += tile.width;
  }
  assert.equal(offset, width * height);
});

test('a tight budget preserves a visible two-dimensional region', () => {
  const width = 320;
  const height = 184;
  const limit = 7768;
  const before = new PNG({ width, height });
  const after = new PNG({ width, height });
  fillNoise(before, 109);
  fillNoise(after, 113);
  const source = {
    width,
    height,
    before: PNG.sync.write(before).toString('base64'),
    after: PNG.sync.write(after).toString('base64'),
  };
  const tiles = imageTiles(source, limit);
  const pixels = new Uint8Array(width * height);
  assert.ok(tiles.length > 1);
  for (const tile of tiles) {
    assert.ok(tile.width <= 4 * tile.height && tile.height <= 2 * tile.width, 'a comparison region must remain visible in both dimensions');
    assert.ok(tile.before.length + tile.after.length <= limit);
    const originals = [before, after];
    for (const [index, png] of [tile.before, tile.after].entries()) {
      const decoded = PNG.sync.read(Buffer.from(png, 'base64'));
      assert.equal(decoded.width, tile.width);
      assert.equal(decoded.height, tile.height);
      for (let y = 0; y < tile.height; y++) {
        const offset = (tile.y + y) * width + tile.x;
        assert.ok(tile.x + tile.width <= width && tile.y + y < height);
        assert.ok(
          originals[index].data
            .subarray(offset * 4, (offset + tile.width) * 4)
            .equals(decoded.data.subarray(y * tile.width * 4, (y + 1) * tile.width * 4)),
        );
        if (!index) for (let x = 0; x < tile.width; x++) pixels[offset + x]++;
      }
    }
  }
  assert.ok(pixels.every((count) => count === 1));
});

test('imageTiles keeps high-entropy desktop tiling within the performance boundary', (context) => {
  const width = 1024;
  const height = 600;
  const before = new PNG({ width, height });
  const after = new PNG({ width, height });
  fillNoise(before, 0x12345678);
  fillNoise(after, 0x9e3779b9);
  const source = {
    before: PNG.sync.write(before).toString('base64'),
    after: PNG.sync.write(after).toString('base64'),
    width,
    height,
  };
  const maxBytes = 1_800_000;
  assert.ok(source.before.length + source.after.length > maxBytes);
  const started = performance.now();
  const tiles = imageTiles(source, maxBytes);
  const elapsed = performance.now() - started;
  context.diagnostic(`1024x600 高熵双图分片耗时 ${elapsed.toFixed(0)} ms，分片 ${tiles.length} 个`);
  assert.ok(elapsed < 10000);
  assert.ok(tiles.length > 1);
  const covered = new Uint8Array(width * height);
  for (const tile of tiles) {
    assert.ok(tile.before.length + tile.after.length <= maxBytes);
    assert.ok(Number.isInteger(tile.x) && Number.isInteger(tile.y));
    assert.ok(Number.isInteger(tile.width) && Number.isInteger(tile.height));
    assert.ok(tile.width > 0 && tile.height > 0);
    assert.ok(tile.x >= 0 && tile.y >= 0 && tile.x + tile.width <= width && tile.y + tile.height <= height);
    const actualBefore = PNG.sync.read(Buffer.from(tile.before, 'base64'));
    const actualAfter = PNG.sync.read(Buffer.from(tile.after, 'base64'));
    assert.equal(actualBefore.width, tile.width);
    assert.equal(actualBefore.height, tile.height);
    assert.equal(actualAfter.width, tile.width);
    assert.equal(actualAfter.height, tile.height);
    for (let row = 0; row < tile.height; row += 1) {
      const actualStart = row * tile.width * 4;
      const expectedStart = ((tile.y + row) * width + tile.x) * 4;
      const byteCount = tile.width * 4;
      assert.ok(
        actualBefore.data
          .subarray(actualStart, actualStart + byteCount)
          .equals(before.data.subarray(expectedStart, expectedStart + byteCount)),
      );
      assert.ok(
        actualAfter.data
          .subarray(actualStart, actualStart + byteCount)
          .equals(after.data.subarray(expectedStart, expectedStart + byteCount)),
      );
      for (let column = 0; column < tile.width; column += 1) {
        const index = (tile.y + row) * width + tile.x + column;
        assert.equal(covered[index], 0);
        covered[index] = 1;
      }
    }
  }
  assert.ok(covered.every((value) => value === 1));
});

test('imageTiles decodes both originals before returning a single page', () => {
  const png = new PNG({ width: 2, height: 2 });
  const valid = PNG.sync.write(png).toString('base64');
  png.data.fill(255);
  const broken = PNG.sync.write(png);
  const offset = broken.indexOf('IDAT', 0, 'ascii');
  assert.ok(offset > 0);
  broken[offset + 4] ^= 1;
  const damaged = broken.toString('base64');
  for (const [before, after, label] of [
    [damaged, valid, '变更前图片'],
    [valid, damaged, '变更后图片'],
  ]) {
    assert.throws(
      () => imageTiles({ before, after, width: 2, height: 2 }, 100_000),
      (error) => {
        assert.equal(error.message, label + '无法解码为完整的 PNG');
        assert.ok(error.cause instanceof Error && error.cause.message);
        assert.throws(() => PNG.sync.read(broken), { name: error.cause.name, message: error.cause.message });
        return true;
      },
    );
  }
});

test('imageTiles rejects mismatched dimensions, oversized desktops, identical images and impossible budgets', () => {
  const before = new PNG({ width: 2, height: 2 });
  const after = new PNG({ width: 2, height: 2 });
  before.data.fill(10);
  after.data.fill(20);
  const base = {
    before: PNG.sync.write(before).toString('base64'),
    after: PNG.sync.write(after).toString('base64'),
    width: 2,
    height: 2,
  };
  assert.throws(() => imageTiles({ ...base, width: 3 }, 100000), /宽度/u);
  assert.throws(() => imageTiles({ ...base, height: 3 }, 100000), /高度/u);
  const oversized = Buffer.from(base.before, 'base64');
  oversized.writeUInt32BE(4097, 16);
  oversized.writeUInt32BE(4097, 20);
  assert.throws(
    () => imageTiles({ before: oversized.toString('base64'), after: oversized.toString('base64'), width: 4097, height: 4097 }, 100000),
    /16777216/u,
  );
  assert.throws(() => imageTiles({ ...base, after: base.before }, 100000), /不同/u);
  for (const value of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => imageTiles(base, value), { message: '图片预算必须大于零' });
  }
  assert.throws(() => imageTiles(base, 1), { message: '图片预算不足以容纳任何分片' });
});
