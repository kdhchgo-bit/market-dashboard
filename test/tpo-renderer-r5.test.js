import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TPO_RENDER_OPTIONS,
  drawTpoProfiles,
} from '../src/tpo-renderer.js';
import { TpoPrimitive } from '../src/tpo.js';

function createMockCanvas2D(width = 1000, height = 600) {
  const stateStack = [];
  const state = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    lineDash: [],
  };

  let currentPath = [];
  const fillRects = [];
  const fillTexts = [];
  const strokes = [];

  const ctx = {
    canvas: { width, height },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = v; },
    get font() { return state.font; },
    set font(v) { state.font = v; },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },

    save() {
      stateStack.push({ ...state, lineDash: [...state.lineDash] });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) Object.assign(state, prev);
    },
    setLineDash(dash) {
      state.lineDash = [...dash];
    },
    beginPath() {
      currentPath = [];
    },
    moveTo(x, y) {
      currentPath.push({ op: 'moveTo', x, y });
    },
    lineTo(x, y) {
      currentPath.push({ op: 'lineTo', x, y });
    },
    rect(x, y, w, h) {
      currentPath.push({ op: 'rect', x, y, w, h });
    },
    closePath() {
      currentPath.push({ op: 'closePath' });
    },
    clip() {},
    scale() {},
    fillRect(x, y, w, h) {
      fillRects.push({
        x,
        y,
        w,
        h,
        fillStyle: state.fillStyle,
        globalAlpha: state.globalAlpha,
      });
    },
    fillText(text, x, y) {
      fillTexts.push({
        text,
        x,
        y,
        fillStyle: state.fillStyle,
        font: state.font,
        textAlign: state.textAlign,
        textBaseline: state.textBaseline,
        globalAlpha: state.globalAlpha,
      });
    },
    stroke() {
      strokes.push({
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
        lineDash: [...state.lineDash],
        globalAlpha: state.globalAlpha,
        path: [...currentPath],
      });
    },
    fill() {},
  };

  return { ctx, fillRects, fillTexts, strokes };
}

function makeR5Session(overrides = {}) {
  // Price levels:
  //   104: outside VA, isSinglePrint: true
  //   103: inside VA,  isSinglePrint: false
  //   102: inside VA (POC), isSinglePrint: false
  //   101: inside VA,  isSinglePrint: true
  //   100: outside VA, isSinglePrint: false
  return {
    startTime: 1000,
    endTime: 2000,
    high: 104,
    low: 100,
    poc: 102,
    vah: 103,
    val: 101,
    poorHigh: true,
    poorLow: true,
    initialBalance: { high: 103, low: 100 },
    levels: [
      { price: 104, periods: [0], count: 1, isSinglePrint: true },
      { price: 103, periods: [0, 1, 2], count: 3, isSinglePrint: false },
      { price: 102, periods: [0, 1, 2, 3], count: 4, isSinglePrint: false },
      { price: 101, periods: [1], count: 1, isSinglePrint: true },
      { price: 100, periods: [0], count: 1, isSinglePrint: false },
    ],
    ...overrides,
  };
}

// 10px per price unit -> rowSize = 1, rowHeightPx = 10 (>= minBlockHeightForBlocks 2)
const priceToY = (p) => 500 - (p - 90) * 10;
const timeToX = (t) => (t - 1000) * 0.2 + 120;

test('drawTpoProfiles uses singlePrintAlpha (0.28) when showSinglePrints is true and falls back to VA/outsideVA alpha when false', () => {
  const session = makeR5Session();
  const yTopForPrice = (p) => Math.min(priceToY(p + 1), priceToY(p));

  // Case A: showSinglePrints: true
  {
    const { ctx, fillRects } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [session],
      priceToY,
      timeToX,
      rowSize: 1,
      options: {
        showSinglePrints: true,
        showInitialBalance: false,
        fillValueArea: false,
      },
    });

    const blocksAt104 = fillRects.filter((r) => r.y === yTopForPrice(104));
    const blocksAt102 = fillRects.filter((r) => r.y === yTopForPrice(102));
    const blocksAt101 = fillRects.filter((r) => r.y === yTopForPrice(101));
    const blocksAt100 = fillRects.filter((r) => r.y === yTopForPrice(100));

    assert.equal(blocksAt104.length, 1);
    assert.equal(blocksAt104[0].globalAlpha, DEFAULT_TPO_RENDER_OPTIONS.singlePrintAlpha);
    assert.equal(blocksAt104[0].globalAlpha, 0.28);

    assert.equal(blocksAt101.length, 1);
    assert.equal(blocksAt101[0].globalAlpha, 0.28);

    assert.equal(blocksAt102.length, 4);
    assert.ok(blocksAt102.every((r) => r.globalAlpha === DEFAULT_TPO_RENDER_OPTIONS.vaAlpha));
    assert.ok(blocksAt102.every((r) => r.globalAlpha === 0.95));

    assert.equal(blocksAt100.length, 1);
    assert.equal(blocksAt100[0].globalAlpha, DEFAULT_TPO_RENDER_OPTIONS.outsideVaAlpha);
    assert.equal(blocksAt100[0].globalAlpha, 0.38);
  }

  // Case B: showSinglePrints: false
  {
    const { ctx, fillRects } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [session],
      priceToY,
      timeToX,
      rowSize: 1,
      options: {
        showSinglePrints: false,
        showInitialBalance: false,
        fillValueArea: false,
      },
    });

    const blocksAt104 = fillRects.filter((r) => r.y === yTopForPrice(104));
    const blocksAt101 = fillRects.filter((r) => r.y === yTopForPrice(101));

    assert.equal(blocksAt104.length, 1);
    assert.equal(blocksAt104[0].globalAlpha, 0.38);

    assert.equal(blocksAt101.length, 1);
    assert.equal(blocksAt101[0].globalAlpha, 0.95);
  }
});

test('drawTpoProfiles draws Poor H / Poor L labels only when showPoorHighLow is true and session flags are set', () => {
  const sessionBoth = makeR5Session({ poorHigh: true, poorLow: true });

  // showPoorHighLow: true -> both 'Poor H' and 'Poor L' drawn
  {
    const { ctx, fillTexts } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [sessionBoth],
      priceToY,
      timeToX,
      rowSize: 1,
      options: { showPoorHighLow: true },
    });

    const texts = fillTexts.map((t) => t.text);
    assert.ok(texts.includes('Poor H'), 'expected Poor H label when showPoorHighLow is true');
    assert.ok(texts.includes('Poor L'), 'expected Poor L label when showPoorHighLow is true');
  }

  // showPoorHighLow: false -> neither 'Poor H' nor 'Poor L' drawn
  {
    const { ctx, fillTexts } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [sessionBoth],
      priceToY,
      timeToX,
      rowSize: 1,
      options: { showPoorHighLow: false },
    });

    const texts = fillTexts.map((t) => t.text);
    assert.ok(!texts.includes('Poor H'), 'expected no Poor H label when showPoorHighLow is false');
    assert.ok(!texts.includes('Poor L'), 'expected no Poor L label when showPoorHighLow is false');
  }

  // Individual flags: poorHigh only vs poorLow only
  {
    const { ctx, fillTexts } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [makeR5Session({ poorHigh: true, poorLow: false })],
      priceToY,
      timeToX,
      rowSize: 1,
      options: { showPoorHighLow: true },
    });
    const texts = fillTexts.map((t) => t.text);
    assert.ok(texts.includes('Poor H'));
    assert.ok(!texts.includes('Poor L'));
  }

  {
    const { ctx, fillTexts } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [makeR5Session({ poorHigh: false, poorLow: true })],
      priceToY,
      timeToX,
      rowSize: 1,
      options: { showPoorHighLow: true },
    });
    const texts = fillTexts.map((t) => t.text);
    assert.ok(!texts.includes('Poor H'));
    assert.ok(texts.includes('Poor L'));
  }
});

test('TpoPrimitive.draw() forwards showSinglePrints and showPoorHighLow options', () => {
  const session = makeR5Session({ poorHigh: true, poorLow: true });
  const result = { sessions: [session], rowSize: 1 };
  const yTopForPrice = (p) => Math.min(priceToY(p + 1), priceToY(p));
  const rc = {
    priceToY,
    timeToX,
    plotWidth: 1000,
    plotHeight: 600,
  };

  // Enabled (default / explicit true)
  {
    const { ctx, fillRects, fillTexts } = createMockCanvas2D(1000, 600);
    const primitive = new TpoPrimitive(result, {
      showSinglePrints: true,
      showPoorHighLow: true,
      showSummaryTable: false,
      showInitialBalance: false,
      fillValueArea: false,
    });
    primitive.draw(ctx, rc);

    const blocksAt104 = fillRects.filter((r) => r.y === yTopForPrice(104));
    const blocksAt101 = fillRects.filter((r) => r.y === yTopForPrice(101));
    assert.equal(blocksAt104[0].globalAlpha, 0.28);
    assert.equal(blocksAt101[0].globalAlpha, 0.28);

    const texts = fillTexts.map((t) => t.text);
    assert.ok(texts.includes('Poor H'));
    assert.ok(texts.includes('Poor L'));
  }

  // Disabled (explicit false)
  {
    const { ctx, fillRects, fillTexts } = createMockCanvas2D(1000, 600);
    const primitive = new TpoPrimitive(result, {
      showSinglePrints: false,
      showPoorHighLow: false,
      showSummaryTable: false,
      showInitialBalance: false,
      fillValueArea: false,
    });
    primitive.draw(ctx, rc);

    const blocksAt104 = fillRects.filter((r) => r.y === yTopForPrice(104));
    const blocksAt101 = fillRects.filter((r) => r.y === yTopForPrice(101));
    assert.equal(blocksAt104[0].globalAlpha, 0.38);
    assert.equal(blocksAt101[0].globalAlpha, 0.95);

    const texts = fillTexts.map((t) => t.text);
    assert.ok(!texts.includes('Poor H'));
    assert.ok(!texts.includes('Poor L'));
  }
});
