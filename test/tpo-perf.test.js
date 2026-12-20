import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { computeTpoSessions } from '../src/tpo-calc.js';
import { drawTpoProfiles } from '../src/tpo-renderer.js';

function createMockCanvas2D(width = 700, height = 600) {
  let fillRectCount = 0;
  let fillTextCount = 0;
  let strokeCount = 0;

  return {
    canvas: { width, height },
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    setLineDash() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    closePath() {},
    clip() {},
    fill() {},
    fillRect() {
      fillRectCount++;
    },
    fillText() {
      fillTextCount++;
    },
    stroke() {
      strokeCount++;
    },
    getCounts() {
      return { fillRectCount, fillTextCount, strokeCount };
    },
  };
}

function generate5mBars(count = 1500) {
  const startSec = Date.UTC(2026, 0, 1, 0, 0, 0) / 1000;
  const bars = new Array(count);
  let price = 50000;

  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.07) * 40 + Math.cos(i * 0.03) * 20;
    const open = price;
    const close = 50000 + wave;
    const high = Math.max(open, close) + 15 + (i % 5) * 3;
    const low = Math.min(open, close) - 15 - ((i + 2) % 5) * 3;
    bars[i] = {
      time: startSec + i * 300,
      open,
      high,
      low,
      close,
      volume: 100 + (i % 50),
    };
    price = close;
  }

  return bars;
}

test('성능: 1,500개 5분봉(250세션) computeTpoSessions() < 100ms 및 drawTpoProfiles() 뷰포트 컬링 검증', () => {
  const bars = generate5mBars(1500);

  // 1. computeTpoSessions() 실행 시간 측정 (< 100ms, 200+ 세션)
  const t0 = performance.now();
  const calcResult = computeTpoSessions(bars, {
    sessionInterval: '30m',
    blockInterval: '5m',
    priceStep: 5,
  });
  const calcElapsedMs = performance.now() - t0;

  assert.ok(
    calcResult.sessions.length >= 200,
    `Expected >= 200 sessions, got ${calcResult.sessions.length}`,
  );
  assert.equal(calcResult.sessions.length, 250);
  assert.ok(
    calcElapsedMs < 100,
    `computeTpoSessions() took ${calcElapsedMs.toFixed(2)}ms (expected < 100ms)`,
  );

  // 2. drawTpoProfiles() 뷰포트 컬링: 250세션 중 화면에 보이는 5개만 그리고 195+ 스킵
  const renderSessions = calcResult.sessions.map((s) => ({
    startTime: s.startTime,
    endTime: s.endTime,
    high: s.high,
    low: s.low,
    poc: s.poc,
    vah: s.vah,
    val: s.val,
    initialBalance: { high: s.ibHigh, low: s.ibLow },
    levels: s.rows.map((r) => ({
      price: r.price,
      count: r.count,
      periods: r.blocks.map((b) => b.periodIndex),
    })),
  }));

  const plotWidth = 700;
  const plotHeight = 600;
  const sessionSpacingPx = 180;
  const sessionSec = 1800;
  // 인덱스 246 세션의 xStart가 100이 되도록 설정 -> 245..249(5개)만 뷰포트(+margin 60) 내, 0..244(245개) 스킵
  const anchorTime = renderSessions[246].startTime;
  const timeToX = (t) => 100 + ((t - anchorTime) / sessionSec) * sessionSpacingPx;

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (let i = 245; i < renderSessions.length; i++) {
    if (renderSessions[i].low < minPrice) minPrice = renderSessions[i].low;
    if (renderSessions[i].high > maxPrice) maxPrice = renderSessions[i].high;
  }
  const priceSpan = Math.max(1, maxPrice - minPrice);
  const priceToY = (p) => plotHeight - 40 - ((p - minPrice) / priceSpan) * (plotHeight - 80);

  const ctx = createMockCanvas2D(plotWidth, plotHeight);
  const drawT0 = performance.now();
  const stats = drawTpoProfiles(ctx, {
    sessions: renderSessions,
    plotWidth,
    plotHeight,
    rowSize: calcResult.priceStep,
    timeToX,
    priceToY,
  });
  const drawElapsedMs = performance.now() - drawT0;

  assert.equal(stats.drawnSessions, 5);
  assert.ok(
    stats.skippedSessions >= 195,
    `Expected skippedSessions >= 195, got ${stats.skippedSessions}`,
  );
  assert.equal(stats.skippedSessions, 245);
  assert.ok(stats.drawnBlocks > 0, 'Expected drawnBlocks > 0 for visible sessions');
  assert.ok(
    drawElapsedMs < 100,
    `drawTpoProfiles() took ${drawElapsedMs.toFixed(2)}ms (expected < 100ms)`,
  );
});
