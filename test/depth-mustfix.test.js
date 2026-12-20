import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { readNasdaqBook } from '../feeds/nasdaq-book.mjs';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const depthSource = readFileSync(join(ROOT_DIR, 'src', 'depth.js'), 'utf8');

function loadDepthHelper(name) {
  const match = depthSource.match(new RegExp(`export (function ${name}\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\})`));
  assert.ok(match, `Expected helper ${name} to be defined in src/depth.js`);
  const fnSource = match[1];
  return vm.runInNewContext(`(${fnSource})`);
}

function feedNasdaqLines(lines) {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = new PassThrough();
    const books = [];
    const failures = [];
    readNasdaqBook(
      socket,
      'AAPL',
      'test-key',
      book => books.push(book),
      err => failures.push(err),
    );
    socket.on('close', () => resolvePromise({ books, failures }));
    socket.on('error', rejectPromise);
    for (const line of lines) {
      socket.write(`${line}\n`);
    }
    socket.end();
  });
}

test('R3-M02: src/depth.js avoids Array/TypedArray.prototype.findLastIndex', () => {
  assert.equal(/\.findLastIndex\s*\(/.test(depthSource), false);

  const findLastPositiveIndex = loadDepthHelper('findLastPositiveIndex');
  const origArrayFindLastIndex = Array.prototype.findLastIndex;
  const origFloat32FindLastIndex = Float32Array.prototype.findLastIndex;

  try {
    Array.prototype.findLastIndex = undefined;
    Float32Array.prototype.findLastIndex = undefined;

    assert.equal(findLastPositiveIndex(new Float32Array([0, 0, 0])), -1);
    assert.equal(findLastPositiveIndex(new Float32Array([0, 5, 0, 2, 0])), 3);
    assert.equal(findLastPositiveIndex(new Float32Array([7, 0, 0])), 0);
    assert.equal(findLastPositiveIndex([0, 1, 4]), 2);
  } finally {
    Array.prototype.findLastIndex = origArrayFindLastIndex;
    Float32Array.prototype.findLastIndex = origFloat32FindLastIndex;
  }
});

test('M9: src/depth.js unifies price bucket rounding via roundPrice(v)', () => {
  assert.equal(/\.toPrecision\(8\)/.test(depthSource), false);
  assert.match(depthSource, /function roundPrice\(v\)\s*\{\s*return Number\(Number\(v\)\.toPrecision\(12\)\);\s*\}/);
  assert.match(depthSource, /bucket\s*=\s*steps\.length\s*\?\s*roundPrice\(Math\.min\(\.\.\.steps\)\)/);

  const roundPrice = loadDepthHelper('roundPrice');
  assert.equal(roundPrice(0.1 + 0.2), 0.3);
  assert.equal(roundPrice(100.1 - 100.0), 0.1);
  assert.equal(roundPrice(1000.1 - 1000.0), 0.1);
  assert.equal(roundPrice('0.00010000000000000009'), 0.0001);
});

test('Must 27: readNasdaqBook guards against null levels and non-finite sizes', async () => {
  const { books, failures } = await feedNasdaqLines([
    '{"levels":[null]}',
    '{"levels":[null,{"bid_px":"100.25","bid_sz":"12","ask_px":"100.5","ask_sz":"8"}]}',
    '{"levels":[{"bid_px":"100.25","bid_sz":"Infinity","ask_px":"100.5","ask_sz":1e309}]}',
    '{"levels":[{"bid_px":"100.25","bid_sz":-5,"ask_px":"100.5","ask_sz":"NaN"}]}',
    '{"levels":[{"bid_px":"100.25","bid_sz":0,"ask_px":"100.5","ask_sz":3}]}',
  ]);

  assert.deepEqual(failures, []);
  assert.deepEqual(books, [
    { bids: [], asks: [] },
    { bids: [[100.25, 12]], asks: [[100.5, 8]] },
    { bids: [], asks: [] },
    { bids: [], asks: [] },
    { bids: [], asks: [[100.5, 3]] },
  ]);
});
