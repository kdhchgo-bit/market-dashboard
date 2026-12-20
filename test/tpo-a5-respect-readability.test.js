import test from 'node:test';
import assert from 'node:assert/strict';
import { createTpoController } from '../src/tpo.js';
import { drawTpoProfiles } from '../src/tpo-renderer.js';
import { drawTpoSummaryTable } from '../src/tpo-table.js';
import {
  createTpoSettingsController,
  normalizeTpoSettings,
  TPO_ALL_SESSION_LENGTHS,
} from '../src/tpo-settings.js';

function makeBars(stepSec, count, startPrice = 61000, amp = 800, vol = 90) {
  const endSec = Math.floor(Date.UTC(2026, 11, 4, 12, 0, 0) / 1000);
  const startSec = endSec - (count - 1) * stepSec;
  const bars = [];
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    const target = startPrice + Math.sin(i / 24) * amp;
    const open = p;
    const close = open + (target - open) * 0.14 + ((i % 3) - 1) * vol * 0.3;
    const high = Math.max(open, close) + vol * 0.55;
    const low = Math.min(open, close) - vol * 0.55;
    bars.push({ time: startSec + i * stepSec, open, high, low, close, volume: 120 });
    p = close;
  }
  return bars;
}

function createRecordingCtx(width = 1400, height = 760) {
  const fillRects = [];
  const fillTexts = [];
  const stack = [];
  const state = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '11px Inter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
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
    save() { stack.push({ ...state }); },
    restore() { const prev = stack.pop(); if (prev) Object.assign(state, prev); },
    scale() {},
    setLineDash() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    closePath() {},
    clip() {},
    fill() {},
    stroke() {},
    strokeRect() {},
    strokeText() {},
    measureText(t) { return { width: String(t).length * 6.5 }; },
    fillRect(x, y, w, h) {
      fillRects.push({ x, y, w, h, fillStyle: state.fillStyle, globalAlpha: state.globalAlpha });
    },
    fillText(text, x, y) {
      fillTexts.push({
        text: String(text),
        x,
        y,
        fillStyle: state.fillStyle,
        globalAlpha: state.globalAlpha,
        font: state.font,
        textAlign: state.textAlign,
      });
    },
  };
  return { ctx, fillRects, fillTexts };
}

function createFakeDom() {
  const listeners = new Map();
  function makeNode(tag) {
    const attrs = new Map();
    const nodeListeners = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      checked: false,
      hidden: false,
      disabled: false,
      children: [],
      parentNode: null,
      ownerDocument: null,
      style: { setProperty() {} },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = node;
        const idx = node.children.indexOf(ref);
        if (idx >= 0) node.children.splice(idx, 0, child);
        else node.children.push(child);
        return child;
      },
      remove() {
        if (node.parentNode) {
          const i = node.parentNode.children.indexOf(node);
          if (i >= 0) node.parentNode.children.splice(i, 1);
          node.parentNode = null;
        }
      },
      contains(target) {
        if (target === node) return true;
        return node.children.some((c) => c.contains?.(target));
      },
      focus() {},
      querySelector(sel) {
        if (sel.startsWith('option[value="')) {
          const val = sel.slice('option[value="'.length, -2);
          return node.children.find((c) => c.tagName === 'OPTION' && c.value === val) || null;
        }
        return null;
      },
      addEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        if (!nodeListeners.has(key)) nodeListeners.set(key, []);
        nodeListeners.get(key).push(fn);
      },
      removeEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        const arr = nodeListeners.get(key);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatchEvent(evt) {
        for (const cap of [true, false]) {
          const arr = nodeListeners.get(`${evt.type}:${cap}`) || [];
          for (const fn of [...arr]) fn(evt);
        }
      },
    };
    return node;
  }

  const head = makeNode('head');
  const body = makeNode('body');
  const doc = {
    head,
    body,
    createElement(tag) {
      const el = makeNode(tag);
      el.ownerDocument = doc;
      return el;
    },
    getElementById() { return null; },
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      const arr = listeners.get(key);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(evt) {
      for (const cap of [true, false]) {
        const arr = listeners.get(`${evt.type}:${cap}`) || [];
        for (const fn of [...arr]) fn(evt);
      }
    },
  };
  head.ownerDocument = doc;
  body.ownerDocument = doc;
  return { doc, body, listeners };
}

test('A5-1: explicit 4h/30m setting is respected on 1m and 5m charts without silent override', () => {
  for (const [label, stepSec] of [['1m', 60], ['5m', 300]]) {
    const bars = makeBars(stepSec, 1500, 61000, 900, 60);
    const ctrl = createTpoController({
      session: '4h',
      blockMinutes: 30,
      autoSession: false,
      rowSizeMode: 'auto',
      displayMode: 'auto',
      tickSize: 0.1,
    });
    const res = ctrl.compute(bars, { autoSession: false });
    const eff = ctrl.getEffectiveConfig();
    assert.equal(res.effectiveSession, '4h', `${label}: controller session must stay 4h`);
    assert.equal(res.effectiveBlockMinutes, 30, `${label}: controller block must stay 30m`);
    assert.equal(eff.session, '4h');
    assert.equal(eff.blockMinutes, 30);
    assert.equal(eff.autoAdapted, false);

    const prim = ctrl.getPrimitive();
    const t0 = bars[0].time;
    const t1 = bars[bars.length - 1].time;
    const lo = Math.min(...bars.map((b) => b.low)) - 100;
    const hi = Math.max(...bars.map((b) => b.high)) + 100;
    const { ctx } = createRecordingCtx(1400, 760);

    prim.draw(ctx, {
      dpr: 1,
      plotWidth: 1400,
      plotHeight: 760,
      bars: () => bars,
      timeToX: (t) => 20 + ((t - t0) / Math.max(1, t1 - t0)) * 1340,
      priceToY: (p) => 560 - ((p - lo) / Math.max(1, hi - lo)) * 500,
    });

    assert.equal(
      prim._lastDrawStats.drawnSessions,
      res.sessions.length,
      `${label}: drawn session count must match controller 4h session count (${res.sessions.length})`,
    );
  }
});

test('A5-2: auto session/block resolves in controller and matches screen and settings bar', () => {
  assert.ok(TPO_ALL_SESSION_LENGTHS.includes('auto'));
  const norm = normalizeTpoSettings({ session: 'auto', blockMinutes: 'auto' });
  assert.equal(norm.session, 'auto');
  assert.equal(norm.blockMinutes, 'auto');

  const bars1m = makeBars(60, 300, 61000, 400, 40);
  const ctrl = createTpoController({
    session: 'auto',
    blockMinutes: 'auto',
    rowSizeMode: 'auto',
    tickSize: 0.1,
  });
  const res = ctrl.compute(bars1m, { chartBars: bars1m });
  const eff = ctrl.getEffectiveConfig();
  assert.equal(res.effectiveSession, '1h');
  assert.equal(res.effectiveBlockMinutes, 5);
  assert.equal(eff.session, '1h');
  assert.equal(eff.blockMinutes, 5);
  assert.equal(eff.autoAdapted, true);

  const prim = ctrl.getPrimitive();
  const t0 = bars1m[0].time;
  const t1 = bars1m[bars1m.length - 1].time;
  const lo = Math.min(...bars1m.map((b) => b.low)) - 50;
  const hi = Math.max(...bars1m.map((b) => b.high)) + 50;
  const { ctx } = createRecordingCtx(1400, 760);

  prim.draw(ctx, {
    dpr: 1,
    plotWidth: 1400,
    plotHeight: 760,
    bars: () => bars1m,
    timeToX: (t) => 20 + ((t - t0) / Math.max(1, t1 - t0)) * 1340,
    priceToY: (p) => 560 - ((p - lo) / Math.max(1, hi - lo)) * 500,
  });
  assert.equal(prim._lastDrawStats.drawnSessions, res.sessions.length);

  // Settings bar shows 자동(1h/5m)
  const { body } = createFakeDom();
  const settingsCtrl = createTpoSettingsController({
    anchorEl: body,
    initialSettings: { session: 'auto', blockMinutes: 'auto' },
  });
  settingsCtrl.setSettings({
    session: 'auto',
    blockMinutes: 'auto',
    effectiveSession: eff.session,
    effectiveBlockMinutes: eff.blockMinutes,
  });
  const badge = settingsCtrl.element.children.find((el) => el.getAttribute?.('data-role') === 'tpo-effective-badge');
  assert.ok(badge, 'effective badge should exist');
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '자동(1h/5m)');
  settingsCtrl.destroy();
});

test('A5-3: zooming and panning do not alter resolved session interval or session count', () => {
  const bars5m = makeBars(300, 300, 61000, 900, 70);
  const ctrl = createTpoController({
    session: 'auto',
    blockMinutes: 'auto',
    rowSizeMode: 'auto',
    tickSize: 0.1,
  });
  const res = ctrl.compute(bars5m, { chartBars: bars5m });
  const beforeEff = ctrl.getEffectiveConfig();
  assert.equal(beforeEff.session, '4h');
  assert.equal(beforeEff.blockMinutes, 15);

  const prim = ctrl.getPrimitive();
  const t0 = bars5m[0].time;
  const t1 = bars5m[bars5m.length - 1].time;
  const lo = Math.min(...bars5m.map((b) => b.low)) - 100;
  const hi = Math.max(...bars5m.map((b) => b.high)) + 100;

  // Zoomed-in draw
  const { ctx: ctx1 } = createRecordingCtx(1400, 760);
  prim.draw(ctx1, {
    dpr: 1,
    plotWidth: 1400,
    plotHeight: 760,
    bars: () => bars5m,
    timeToX: (t) => -500 + ((t - t0) / Math.max(1, t1 - t0)) * 2600,
    priceToY: (p) => 560 - ((p - lo) / Math.max(1, hi - lo)) * 500,
  });
  // Panned draw
  const { ctx: ctx2 } = createRecordingCtx(1400, 760);
  prim.draw(ctx2, {
    dpr: 1,
    plotWidth: 1400,
    plotHeight: 760,
    bars: () => bars5m,
    timeToX: (t) => 120 + ((t - t0) / Math.max(1, t1 - t0)) * 1100,
    priceToY: (p) => 560 - ((p - lo) / Math.max(1, hi - lo)) * 500,
  });

  const afterEff = ctrl.getEffectiveConfig();
  assert.deepEqual(afterEff, beforeEff);
  assert.equal(ctrl.getSessionCount(), res.sessions.length);
});

test('A5-4: left-edge labels never clip off x < 0 and avoid bottom-right A/L/% controls', () => {
  const session = {
    startTime: 1000,
    endTime: 2000,
    high: 110,
    low: 100,
    vah: 108,
    val: 102,
    poc: 105,
    poorHigh: true,
    poorLow: true,
    initialBalance: { high: 107, low: 103 },
    levels: [
      { price: 100, count: 2, periods: [0, 1] },
      { price: 105, count: 4, periods: [0, 1, 2, 3] },
      { price: 110, count: 2, periods: [1, 2] },
    ],
  };

  // Near left edge (xStart = 20): labels like "Poor H" (width ~39px) must be omitted instead of clipped to "or H"
  const { ctx, fillTexts } = createRecordingCtx(1000, 500);
  drawTpoProfiles(ctx, {
    sessions: [session],
    plotWidth: 1000,
    plotHeight: 500,
    rowSize: 1,
    timeToX: (t) => (t === 1000 ? 20 : 180),
    priceToY: (p) => 440 - (p - 100) * 35,
    options: { showLabels: true, showPoorHighLow: true },
  });
  for (const t of fillTexts) {
    if (t.textAlign === 'right') {
      const estW = t.text.length * 6.5;
      assert.ok(t.x - estW >= 0, `Label "${t.text}" clipped off left edge at x=${t.x}, estW=${estW}`);
    }
  }

  // Bottom-right near A/L/% buttons (x=960, y=480): no label should collide with [912..1000, 460..500]
  const { ctx: ctx2, fillTexts: texts2 } = createRecordingCtx(1000, 500);
  drawTpoProfiles(ctx2, {
    sessions: [session],
    plotWidth: 1000,
    plotHeight: 500,
    rowSize: 1,
    timeToX: (t) => (t === 1000 ? 960 : 1020),
    priceToY: (p) => 490 - (p - 100) * 15,
    options: { showLabels: true, showPoorHighLow: true },
  });
  const inScaleButtons = texts2.filter((t) => t.textAlign === 'right' && t.x > 912 && t.y > 460);
  assert.equal(inScaleButtons.length, 0, 'No label should overlap bottom-right A/L/% controls');
});

test('A5-5: outside-VA letters on dark theme use high-contrast light ink instead of dark-on-dark', () => {
  const session = {
    startTime: 1000,
    endTime: 2000,
    high: 106,
    low: 100,
    vah: 104,
    val: 102,
    poc: 103,
    levels: [
      { price: 100, count: 2, periods: [0, 1], letters: 'AB' }, // outside VA
      { price: 103, count: 3, periods: [0, 1, 2], letters: 'ABC' }, // inside VA
    ],
  };
  const { ctx, fillTexts } = createRecordingCtx(1000, 500);
  drawTpoProfiles(ctx, {
    sessions: [session],
    plotWidth: 1000,
    plotHeight: 500,
    rowSize: 1,
    timeToX: (t) => (t === 1000 ? 150 : 450),
    priceToY: (p) => 400 - (p - 100) * 20,
    options: {
      displayMode: 'auto',
      autoBlockLetters: true,
      theme: 'dark',
      periodColors: ['#38bdf8', '#22d3ee', '#34d399'], // bright colors
      showLabels: false,
    },
  });
  // Outside-VA price=100 -> yTop = 380..400 -> letter y ~ 390
  const outsideLetters = fillTexts.filter((t) => /^[AB]$/.test(t.text) && t.y > 375);
  assert.ok(outsideLetters.length >= 2, 'Should render outside-VA letters');
  for (const l of outsideLetters) {
    assert.equal(l.fillStyle, '#f8fafc', `Outside-VA letter "${l.text}" on dark bg should use bright #f8fafc, got ${l.fillStyle}`);
  }
});

test('A5-6: bottom summary table skips chopped edge columns and supports compact height', () => {
  const t1 = Date.UTC(2026, 11, 4, 0, 0, 0) / 1000;
  const sessions = [
    { startTime: t1, endTime: t1 + 14400, startX: -60, endX: 28, vah: 67800, val: 65200, poc: 67250 }, // clipped left edge (visW=28)
    { startTime: t1 + 14400, endTime: t1 + 28800, startX: 40, endX: 160, vah: 65600, val: 64400, poc: 64950 }, // full middle
    { startTime: t1 + 28800, endTime: t1 + 43200, startX: 880, endX: 980, vah: 65200, val: 64400, poc: 64750 }, // clipped right edge near label col (dataRight=904, visW=24)
  ];
  const { ctx, fillTexts } = createRecordingCtx(1000, 600);
  const layout = drawTpoSummaryTable(ctx, {
    sessions,
    width: 1000,
    height: 600,
    tickSize: 0.1,
    rowHeight: 15,
    sessionRowHeight: 16,
    showTimezoneTag: true,
  });

  assert.equal(layout.totalHeight, 2 + 7 * 15 + 16 + 4, 'Compact table height should be 127px');
  assert.equal(layout.visibleColumns, 1, 'Chopped partial edge columns should be skipped cleanly');
  const dataTexts = fillTexts.filter((t) => t.textAlign === 'center');
  for (const item of dataTexts) {
    const half = (item.text.length * 6.5) / 2;
    assert.ok(item.x - half >= 0 && item.x + half <= 904, `Table text "${item.text}" should stay inside data area`);
  }
});

test('A5-7: TPO settings popover closes on Escape in capture phase', () => {
  const { doc, body } = createFakeDom();
  const ctrl = createTpoSettingsController({ anchorEl: body });
  const detailBtn = ctrl.element.children.find((el) => el.className === 'tpo-settings-detail-btn');
  const popover = ctrl.element.children.find((el) => el.className === 'tpo-settings-popover');
  assert.equal(popover.hidden, true);

  detailBtn.dispatchEvent({ type: 'click' });
  assert.equal(popover.hidden, false);

  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(popover.hidden, true, 'Popover must close on Escape');
  ctrl.destroy();
});
