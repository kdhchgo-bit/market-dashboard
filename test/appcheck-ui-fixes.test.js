import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createChartInteractions } from '../src/chart-interactions.js';
import { drawTpoSummaryTable } from '../src/tpo-table.js';

function el(doc, tag = 'div') {
  const listeners = {};
  return {
    tagName: tag, ownerDocument: doc, style: {}, dataset: {}, children: [], className: '', textContent: '', listeners,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null, removeAttribute() {},
    appendChild(child) { this.children.push(child); return child; },
    removeChild() {}, remove() {}, contains: () => false, querySelector: () => null, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 500, width: 800, height: 500 }),
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); }, removeEventListener() {},
  };
}

test('scale buttons overlay keeps pointerdown away from the chart so clicks arrive', () => {
  const doc = {};
  Object.assign(doc, { createElement: tag => el(doc, tag), head: el(doc), body: el(doc), getElementById: () => null, querySelector: () => null, addEventListener() {}, removeEventListener() {} });
  const container = el(doc);
  const interactions = createChartInteractions({ widget: { chart: {} }, container, document: doc });
  const overlay = container.children.find(child => child.className === 'md-ci-overlay');
  assert.ok(overlay, 'overlay mounted');
  let stopped = 0;
  for (const fn of overlay.listeners.pointerdown ?? []) fn({ stopPropagation: () => { stopped += 1; } });
  assert.equal(stopped, 1);
  interactions.destroy?.();
});

test('in-progress TPO session keeps full prices when its column has room', () => {
  const texts = [];
  const ctx = new Proxy({ measureText: s => ({ width: String(s).length * 6 }), fillText: s => texts.push(String(s)) }, {
    get: (target, key) => (key in target ? target[key] : () => {}),
    set: (target, key, value) => { target[key] = value; return true; },
  });
  const day = 86400;
  const base = Date.UTC(2026, 4, 10) / 1000;
  const session = (start, last, poc) => ({ startTime: start, endTime: start + day, lastBarTime: last, poc, vah: poc + 25, val: poc - 25 });
  drawTpoSummaryTable(ctx, {
    sessions: [session(base, base + day, 1305), session(base + day, base + day + 3600, 1319)],
    width: 1000,
    height: 600,
    sessionBoxes: [{ startX: 100, endX: 500 }, { startX: 600, endX: 990 }],
    labelSide: 'right',
  });
  assert.ok(texts.includes('1,319.0') || texts.includes('1,319') || texts.includes('1,319.00'), texts.join(' '));
  assert.ok(!texts.includes('1.3K'), texts.join(' '));
});

test('TPO settings panel and estimate method select stay readable', () => {
  const tpo = readFileSync(new URL('../src/tpo-settings.css', import.meta.url), 'utf8');
  assert.match(tpo, /\.desk-status-bar:has\(\.tpo-settings--anchored:not\(\[hidden\]\)\)/);
  const footprint = readFileSync(new URL('../src/footprint-settings.js', import.meta.url), 'utf8');
  assert.match(footprint, /fp-settings-select fp-settings-estimate-method/);
});
