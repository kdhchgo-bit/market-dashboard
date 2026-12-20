import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import {
  buildFieldPalette,
  computeFieldScale,
  createXToTime,
  fieldScaleChanged,
  renderHeatmapField,
} from '../src/heatmap-field.js';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';
import {
  DEFAULT_CHART_BUBBLE_OPACITY,
  drawTradeBubbles,
} from '../src/heatmap-bubbles.js';
import {
  DEFAULT_BUBBLE_OPACITY,
  DEFAULT_HEATMAP_SETTINGS,
  normalizeHeatmapSettings,
  openHeatmapSettingsDialog,
} from '../src/heatmap-settings.js';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { buildWideDepthColumn } from '../feeds/heatmap-aggregator.mjs';
import { createMarketEngine } from '../market-service.mjs';

function makeTempRanks(dir) {
  const file = join(dir, 'market-cap.json');
  writeFileSync(file, JSON.stringify({
    updatedAt: '2026-12-05T00:00:00Z',
    crypto: [{ symbol: 'BTCUSDT', name: 'Bitcoin', rank: 1 }],
    us: [],
    kr: [],
  }));
  return file;
}

function makeFakeElement(tag, doc) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    ownerDocument: doc,
    children: [],
    parentNode: null,
    style: {},
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    type: '',
    name: '',
    className: '',
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'class') String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(evt) {
      const e = { target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...evt };
      for (const fn of listeners.get(evt.type) ?? []) fn(e);
    },
    focus() { doc.activeElement = el; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (sel === '[role="tab"]' && c.getAttribute('role') === 'tab') out.push(c);
          else if (sel === '[role="tabpanel"]' && c.getAttribute('role') === 'tabpanel') out.push(c);
          else if (sel.startsWith('style[') && c.tagName === 'STYLE' && c.getAttribute('data-heatmap-settings-style') !== null) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] ?? null; },
  };
  return el;
}

function makeFakeDoc() {
  const doc = {
    activeElement: null,
    createElement(tag) { return makeFakeElement(tag, doc); },
    addEventListener() {},
    removeEventListener() {},
    querySelector(sel) { return doc.head.querySelector(sel) || doc.body.querySelector(sel); },
  };
  doc.head = makeFakeElement('head', doc);
  doc.body = makeFakeElement('body', doc);
  return doc;
}

test('T03-1: renderHeatmapField incremental dirtyRanges matches full repaint and stays well below 16.67ms 60fps budget', () => {
  const mid = 95000;
  const bids = [];
  const asks = [];
  for (let i = 1; i <= 300; i++) {
    bids.push([Number((mid - i * 1).toFixed(2)), 1 + (i % 9) * 0.7]);
    asks.push([Number((mid + i * 1).toFixed(2)), 1 + (i % 7) * 0.8]);
  }
  const wide = buildWideDepthColumn({
    bids, asks, t: 1700000000000, bucket: 0.1, nearLevels: 140,
    minHalfRangePct: 0.02, farStepMult: 5, farDistanceRatio: 0.02, maxDistanceRatio: 0.15, coverNearGap: true,
  });

  const t0 = 1700000000000;
  const cols = [];
  for (let i = 0; i < 600; i++) {
    cols.push({ observed: t0 + i * 1000, bucket: wide.bucket, kb: wide.kb, v: wide.v, far: wide.far, mid });
  }
  const bars = [];
  for (let i = 0; i < 60; i++) {
    bars.push({ time: Math.floor(t0 / 1000) - 600 + i * 60 });
  }

  const imgW = 500;
  const imgH = 600;
  const imgFull = { width: imgW, height: imgH, data: new Uint8ClampedArray(imgW * imgH * 4) };
  const imgInc = { width: imgW, height: imgH, data: new Uint8ClampedArray(imgW * imgH * 4) };
  const stepsBuffer = new Uint8Array(imgH);
  const timeScale = { indexToX: (idx) => idx * 14 };
  const priceToY = (p) => (1 - (p - 92000) / 6000) * 600;
  const xToTime = createXToTime(bars, timeScale, 14, 60, 0);
  const scale = computeFieldScale(cols, { startIdx: 0, endIdx: cols.length - 1, bucket: wide.bucket, priceMin: 92000, priceMax: 98000 });
  const palette = buildFieldPalette();
  const currentPalette = buildFieldPalette(undefined, 0.4);
  const baseOpts = {
    bucket: wide.bucket, xToTime, priceToY, priceMin: 92000, priceMax: 98000,
    dpr: 1, scale, palette, currentPalette,
    mapping: { gain: 1, gamma: 0.85, lowT: 0, highT: 1 },
    showCurrentBook: true,
    lastBarStartMs: bars[bars.length - 1].time * 1000,
    stepsBuffer,
  };

  // Initial full render on both buffers
  const initStats = renderHeatmapField(imgInc, { ...baseOpts, columns: cols });

  // Append 1 live column at the tail
  const newCol = {
    observed: t0 + 600 * 1000,
    bucket: wide.bucket,
    kb: wide.kb,
    v: wide.v.map((x, idx) => (idx % 5 === 0 ? x * 1.5 : x)),
    far: wide.far,
    mid,
  };
  const nextCols = [...cols, newCol];

  renderHeatmapField(imgFull, { ...baseOpts, columns: nextCols });

  // Incremental repaint only touches currentBins + tail bins
  const prevLast = cols[cols.length - 1].observed;
  let lo = 0;
  let hi = imgW;
  while (lo < hi) {
    const midBin = (lo + hi) >>> 1;
    if (xToTime((midBin + 1) * 2) <= prevLast) lo = midBin + 1;
    else hi = midBin;
  }
  const tailStart = Math.max(0, lo - 1);
  const dirtyRanges = initStats.currentBins > 0
    ? [[0, initStats.currentBins], [tailStart, imgW]]
    : [[tailStart, imgW]];

  const tStart = performance.now();
  const incStats = renderHeatmapField(imgInc, { ...baseOpts, columns: nextCols, dirtyRanges });
  const incMs = performance.now() - tStart;

  assert.ok(incStats.dirtyBinsPainted < imgW, `incremental repaint should paint fewer bins (${incStats.dirtyBinsPainted} < ${imgW})`);
  assert.ok(incMs < 16.67, `incremental repaint must stay under 60fps budget (got ${incMs.toFixed(2)}ms)`);
  assert.deepEqual(imgInc.data, imgFull.data, 'incremental pixel output must match full repaint exactly');
  assert.equal(fieldScaleChanged(scale, scale, 0.03), false);
});

test('T03-2: LiquidityHeatmapPrimitive strips heavy transient snapshot/bubbles/cvd/grid from stored _columns', () => {
  const hm = new LiquidityHeatmapPrimitive({ field: true });
  const dummySnap = { bids: [[95000, 10]], asks: [[95001, 10]], t: 1700000000000 };
  hm.pushColumn({
    observed: 1700000000000,
    kb: 94990,
    v: new Float32Array([1, 2, 3]),
    bucket: 1,
    mid: 95000,
    snapshot: dummySnap,
    bubbles: [{ t: 1700000000000, price: 95000, buyVol: 2, sellVol: 0 }],
    cvd: [{ t: 1700000000000, cvd: 2 }],
    grid: { bucket: 5, kb: 18990, v: new Float32Array([4, 5, 6]) },
  }, 1);

  assert.equal(hm._columns.length, 1);
  assert.equal(hm._columns[0].snapshot, undefined, 'stored column must not retain transient snapshot');
  assert.equal(hm._columns[0].bubbles, undefined, 'stored column must not retain transient bubbles');
  assert.equal(hm._columns[0].cvd, undefined, 'stored column must not retain transient cvd');
  assert.equal(hm._columns[0].grid, undefined, 'stored column must not retain transient grid');
  assert.equal(hm._columns[0].bucket, 5, 'field mode adopts grid.bucket');
  assert.ok(hm._snapshot != null, 'latest snapshot is still kept on primitive');
});

test('T03-3: streamRecords(depthSlotMs) & heatmap.history keep the LAST quote in every time slot within budget', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-t03-hist-'));
  const ranksFile = makeTempRanks(dir);
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const recorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => recorder.close());

  // Write 300 depth snapshots across 5 minutes (1 per second), with distinct bid size encoding exact timestamp index
  const t0 = 1700000000000;
  for (let i = 0; i < 300; i++) {
    recorder.recordDepth('crypto', 'BTCUSDT', {
      kind: 'snapshot',
      t: t0 + i * 1000,
      bids: [[100, i + 1], [99.5, 2]],
      asks: [[100.5, 1.5], [101, 3]],
    });
  }

  const slotMs = 10_000;
  const streamed = [];
  const res = await recorder.streamRecords({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: t0,
    to: t0 + 299 * 1000,
    newestFirst: true,
    depthSlotMs: slotMs,
    onRecord: (rec) => {
      if (rec.type === 'depth') streamed.push(rec);
    },
  });

  assert.equal(res.partial, false);
  // Compute expected last timestamp per slot
  const expectedBySlot = new Map();
  for (let i = 0; i < 300; i++) {
    const ts = t0 + i * 1000;
    expectedBySlot.set(Math.floor(ts / slotMs), ts);
  }
  assert.equal(streamed.length, expectedBySlot.size);
  for (const rec of streamed) {
    const slot = Math.floor(rec.t / slotMs);
    assert.equal(rec.t, expectedBySlot.get(slot), `slot ${slot} must keep LAST quote timestamp`);
  }

  // Also verify through engine heatmap.history
  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => { await engine.close(); });

  const hist = await engine.call('heatmap.history', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: t0,
    to: t0 + 299 * 1000,
    maxColumns: 30,
  });
  assert.ok(hist.columns.length > 0 && hist.columns.length <= 30);
  assert.equal(hist.columns[hist.columns.length - 1].observed, t0 + 299 * 1000, 'last slot must retain final quote');
});

test('T03-4: trade bubbles use translucent chart default opacity, filter dust noise, and draw connected badge label', () => {
  const ops = [];
  const alphas = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: '',
    textBaseline: '',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    arc(x, y, r) { ops.push(['arc', x, y, r]); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    fill() { alphas.push(this.globalAlpha); ops.push(['fill', this.fillStyle, this.globalAlpha]); },
    stroke() { ops.push(['stroke', this.strokeStyle]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
    strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
    measureText(text) { return { width: text.length * 6 }; },
    fillText(text, x, y) { ops.push(['fillText', String(text), x, y]); },
  };

  // 40 bubbles: 30 tiny dust trades (vol 0.01) + 10 meaningful trades (vol 2..10)
  const bubbles = [];
  for (let i = 0; i < 30; i++) {
    bubbles.push({ t: 1700000000000 + i * 1000, price: 100 + (i % 5) * 0.5, buyVol: 0.01, sellVol: 0 });
  }
  for (let i = 0; i < 10; i++) {
    bubbles.push({ t: 1700000030000 + i * 2000, price: 100 + i * 2, buyVol: i % 2 === 0 ? 5 + i : 0, sellVol: i % 2 === 1 ? 5 + i : 0 });
  }

  const drawn = drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => 50 + (t - 1700000000000) / 100,
    priceToY: (p) => 300 - (p - 100) * 10,
    plotWidth: 800,
    plotHeight: 400,
    barSpacing: 10,
    bubbleScale: 1.0,
    minVolume: 0,
  });

  // Dust trades should be auto-filtered out in chart mode
  assert.ok(drawn <= 12, `expected tiny dust trades filtered in chart mode, drew ${drawn}`);
  assert.ok(DEFAULT_CHART_BUBBLE_OPACITY <= 0.4, 'default chart bubble opacity should be translucent');
  assert.ok(Math.min(...alphas) <= 0.45, `fill globalAlpha should stay translucent (min=${Math.min(...alphas)})`);

  // Latest bubble label must draw connector line + pill background + directional glyph text
  assert.ok(ops.some((op) => op[0] === 'moveTo'), 'label must draw connector line (moveTo)');
  assert.ok(ops.some((op) => op[0] === 'lineTo'), 'label must draw connector line (lineTo)');
  assert.ok(ops.some((op) => op[0] === 'fillRect'), 'label must draw dark pill background');
  const labelOp = ops.find((op) => op[0] === 'fillText');
  assert.ok(labelOp && /^[0-9]/.test(labelOp[1]), `label should show the volume, got ${labelOp?.[1]}`);
});

test('T03-5: heatmap settings modal keeps chart preview clear (no blur, side-anchored) and fixes height/tab position', () => {
  const doc = makeFakeDoc();
  const handle = openHeatmapSettingsDialog({
    doc,
    host: doc.body,
    settings: { ...DEFAULT_HEATMAP_SETTINGS },
  });

  const styleEl = doc.head.children.find((c) => c.tagName === 'STYLE') ?? doc.body.children.find((c) => c.tagName === 'STYLE');
  assert.ok(styleEl, 'settings stylesheet must be injected');
  const css = styleEl.textContent;

  // Problem 12a: no blur and low-opacity backdrop + side anchoring so chart preview stays readable
  assert.match(css, /backdrop-filter:\s*none;/);
  assert.doesNotMatch(css, /backdrop-filter:\s*blur\(/);
  assert.match(css, /align-items:\s*flex-start;/);
  assert.match(css, /justify-content:\s*flex-end;/);

  // Problem 12b: fixed dialog height so tab bar never shifts vertically on tab switches
  assert.match(css, /\.hm-settings-dialog\s*\{[^}]*height:\s*min\(/s);
  assert.match(css, /\.hm-settings-tabs\s*\{[^}]*flex-shrink:\s*0;/s);

  // Optional bubbleOpacity setting normalizes & clamps cleanly without polluting default 21-key object
  assert.deepEqual(normalizeHeatmapSettings(), DEFAULT_HEATMAP_SETTINGS);
  assert.equal(normalizeHeatmapSettings({ bubbleOpacity: 0.5 }).bubbleOpacity, 0.5);
  assert.equal(normalizeHeatmapSettings({ bubbleOpacity: 0.01 }).bubbleOpacity, 0.15);
  assert.equal(normalizeHeatmapSettings({ bubbleOpacity: 2.0 }).bubbleOpacity, 0.95);
  assert.equal(DEFAULT_BUBBLE_OPACITY, 0.36);

  handle.close();
});
