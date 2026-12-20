import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { getZonedParts, computeTpoSessions } from '../src/tpo-calc.js';
import { drawTpoProfiles } from '../src/tpo-renderer.js';
import { formatSessionLabel, drawTpoSummaryTable } from '../src/tpo-table.js';
import { createTpoSettingsController, DEFAULT_TPO_SETTINGS } from '../src/tpo-settings.js';
import { createTpoController } from '../src/tpo.js';

function ts(iso) {
  return Math.floor(Date.parse(iso) / 1000);
}

test('1. tpo-calc DST offset cache matches exact America/New_York spring-forward & fall-back transitions', () => {
  // Spring-forward: 2026-03-08 06:59Z = 01:59 EST, 07:00Z = 03:00 EDT
  const spBefore = getZonedParts(ts('2026-03-08T06:59:00Z'), 'America/New_York');
  const spAfter = getZonedParts(ts('2026-03-08T07:00:00Z'), 'America/New_York');
  assert.equal(spBefore.hour, 1);
  assert.equal(spBefore.minute, 59);
  assert.equal(spAfter.hour, 3);
  assert.equal(spAfter.minute, 0);

  // Fall-back: 2026-11-01 05:59Z = 01:59 EDT, 06:00Z = 01:00 EST
  const fbBefore = getZonedParts(ts('2026-11-01T05:59:00Z'), 'America/New_York');
  const fbAfter = getZonedParts(ts('2026-11-01T06:00:00Z'), 'America/New_York');
  assert.equal(fbBefore.hour, 1);
  assert.equal(fbBefore.minute, 59);
  assert.equal(fbAfter.hour, 1);
  assert.equal(fbAfter.minute, 0);

  // Warm 500-bar calc across DST should be well under 50ms
  const startSec = Date.UTC(2026, 2, 5, 14, 0, 0) / 1000;
  const bars = Array.from({ length: 500 }, (_, i) => ({
    time: startSec + i * 900,
    open: 5200,
    high: 5210,
    low: 5190,
    close: 5205,
    volume: 100,
  }));
  // Warm up
  computeTpoSessions(bars, {
    sessionInterval: '1m',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    rowSizeMode: 'ticks',
    tickSize: 0.25,
    rowTicks: 8,
  });
  const t0 = performance.now();
  const res = computeTpoSessions(bars, {
    sessionInterval: 'custom',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    customStartTime: '09:30',
    customEndTime: '16:00',
    rowSizeMode: 'rows',
    rowCount: 35,
  });
  const elapsed = performance.now() - t0;
  assert.ok(res.sessions.length > 0);
  assert.ok(elapsed < 50, `warm custom NY calc took ${elapsed.toFixed(2)}ms (expected < 50ms)`);
});

test('2. tpo-table formats session label using exchangeTimezone when sessionMode is exchange', () => {
  // 2026-03-10T13:30:00Z is 09:30 EDT in America/New_York
  const session = {
    startTime: ts('2026-03-10T13:30:00Z'),
    endTime: ts('2026-03-10T20:00:00Z'),
    vah: 5210,
    val: 5190,
    poc: 5200,
    tpoAbovePoc: 10,
    tpoBelowPoc: 12,
    rotationFactor: 2,
  };
  const label = formatSessionLabel(session, {
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    timeframe: 'custom',
  });
  assert.equal(label, '3/10 09:30');

  const texts = [];
  const ctx = {
    canvas: { width: 800, height: 400 },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    fillRect() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillText(text) {
      texts.push(String(text));
    },
  };
  drawTpoSummaryTable(ctx, {
    sessions: [session],
    sessionBoxes: [{ startX: 40, endX: 160 }],
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    timeframe: 'custom',
  });
  assert.ok(texts.includes('3/10 09:30'), `expected NY exchange label '3/10 09:30', got ${JSON.stringify(texts)}`);
});

test('3. tpo-renderer avoids vertical overlap on left labels and supports extendSinglePrints', () => {
  const fillTexts = [];
  const rects = [];
  const ctx = {
    canvas: { width: 1000, height: 600 },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    setLineDash() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    rect(x, y, w, h) {
      rects.push({ x, y, w, h });
    },
    closePath() {},
    clip() {},
    fill() {},
    stroke() {},
    fillRect() {},
    fillText(text, x, y) {
      fillTexts.push({ text: String(text), x, y });
    },
  };

  // Tight price range where POC, VAH, VAL, Mid, Poor H/L would otherwise collide at almost identical Y
  const session = {
    startTime: 1000,
    endTime: 2000,
    high: 102,
    low: 100,
    poc: 101,
    vah: 101.2,
    val: 100.8,
    poorHigh: true,
    poorLow: true,
    levels: [
      { price: 102, periods: [0, 1], count: 2, isSinglePrint: false },
      { price: 101, periods: [0, 1, 2], count: 3, isSinglePrint: false },
      { price: 100, periods: [0], count: 1, isSinglePrint: true },
    ],
  };

  // 2px per price unit -> total vertical height is only 4px, guaranteed collision without avoidance
  drawTpoProfiles(ctx, {
    sessions: [session],
    priceToY: (p) => 300 - (p - 100) * 2,
    timeToX: (t) => 120 + (t - 1000) * 0.1,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
    options: {
      extendSinglePrints: true,
    },
  });

  const labelYs = fillTexts.map((t) => t.y).sort((a, b) => a - b);
  assert.ok(labelYs.length >= 4, 'expected multiple left labels');
  for (let i = 1; i < labelYs.length; i++) {
    assert.ok(
      labelYs[i] - labelYs[i - 1] >= 10.9,
      `labels overlapped: ${JSON.stringify(fillTexts)}`,
    );
  }

  // extendSinglePrints should extend the single-print band to plotW (1000 - 120 = 880)
  const spBand = rects.find((r) => r.x === 120 && r.w >= 800);
  assert.ok(spBand, `expected extended single-print band reaching plotW, got rects=${JSON.stringify(rects)}`);

  // Controller forwards extendSinglePrints to primitive options
  const ctrl = createTpoController({ extendSinglePrints: true });
  assert.equal(ctrl.getPrimitive().options().extendSinglePrints, true);
});

test('4. tpo-settings unifies Korean table labels, enables time inputs for rthOnly, closes on Escape, and resets to defaults', () => {
  class FakeEl {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this._text = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.focused = false;
    }
    get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; }
    set textContent(v) { this._text = String(v ?? ''); this.children = []; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'value') this.value = String(v); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    hasAttribute(k) { return this.attributes.has(k); }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
    insertBefore(n, ref) { n.parentNode = this; const i = this.children.indexOf(ref); if (i < 0) this.children.push(n); else this.children.splice(i, 0, n); return n; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; }
    remove() { this.parentNode?.removeChild(this); }
    focus() { this.focused = true; }
    contains(node) {
      if (node === this) return true;
      return this.children.some((c) => c.contains(node));
    }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, new Set()); this.listeners.get(t).add(fn); }
    removeEventListener(t, fn) { this.listeners.get(t)?.delete(fn); }
    dispatchEvent(ev) {
      const e = typeof ev === 'string' ? { type: ev, target: this } : ev;
      for (const fn of [...(this.listeners.get(e.type) || [])]) fn(e);
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (sel.startsWith('.') && String(c.className || '').split(/\s+/).includes(sel.slice(1))) out.push(c);
          else if (sel.startsWith('[')) {
            const m = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
            if (m && c.hasAttribute(m[1]) && (m[2] === undefined || c.getAttribute(m[1]) === m[2])) out.push(c);
          }
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  }

  const docListeners = new Map();
  const doc = {
    head: null,
    body: null,
    createElement(tag) { return new FakeEl(tag, doc); },
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn); },
    removeEventListener(t, fn) { docListeners.get(t)?.delete(fn); },
    dispatchEvent(e) { for (const fn of [...(docListeners.get(e.type) || [])]) fn(e); },
  };
  doc.head = new FakeEl('head', doc);
  doc.body = new FakeEl('body', doc);

  const anchor = doc.createElement('div');
  doc.body.appendChild(anchor);
  const changes = [];
  const ctrl = createTpoSettingsController({
    anchorEl: anchor,
    onChange: (next) => changes.push(next),
  });

  // Check unified Korean labels
  const vaRowCb = ctrl.element.querySelector('[data-table-row="vaRange"]');
  assert.equal(vaRowCb.getAttribute('aria-label'), '집계표 VA 레인지');
  const rfRowCb = ctrl.element.querySelector('[data-table-row="rotationFactor"]');
  assert.equal(rfRowCb.getAttribute('aria-label'), '집계표 로테이션 팩터');

  // rthOnly enables customStartTime / customEndTime even when session is '1d'
  ctrl.setSettings({ session: '1d', rthOnly: false });
  const startInput = ctrl.element.querySelector('[data-setting="customStartTime"]');
  assert.equal(startInput.disabled, true);
  ctrl.setSettings({ session: '1d', rthOnly: true });
  assert.equal(startInput.disabled, false);

  // Open popover, press Escape -> closes and returns focus to detail button
  const detailBtn = ctrl.element.querySelector('.tpo-settings-detail-btn');
  const popover = ctrl.element.querySelector('.tpo-settings-popover');
  detailBtn.dispatchEvent('click');
  assert.equal(popover.hidden, false);
  popover.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(popover.hidden, true);
  assert.equal(detailBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(detailBtn.focused, true);

  // Reset button restores defaults
  const resetBtn = ctrl.element.querySelector('[data-action="reset"]');
  resetBtn.dispatchEvent('click');
  const afterReset = ctrl.getSettings();
  assert.equal(afterReset.session, DEFAULT_TPO_SETTINGS.session);
  assert.equal(afterReset.rthOnly, false);

  ctrl.destroy();
});
