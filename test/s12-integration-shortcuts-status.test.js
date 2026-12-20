import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createQuickIntervalPrompt } from '../src/shortcuts-quick-interval.js';
import { extractSymbolSearchChar } from '../src/shortcuts-symbol-trigger.js';
import { createStatusBar } from '../src/status-ui.js';

function createFakeDom() {
  const created = [];
  function makeEl(tag) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      parentNode: null,
      hidden: false,
      value: '',
      textContent: '',
      title: '',
      dataset: {},
      className: '',
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      removeAttribute: k => attrs.delete(k),
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter(c => c !== child);
        child.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      querySelector(sel) {
        if (sel === '.qi-preview') return el._preview ?? null;
        if (sel === '.qi-input') return el._input ?? null;
        if (sel === '.qi-hint') return el._hint ?? null;
        return null;
      },
      focus() {},
      setSelectionRange() {},
      remove() {
        this.parentNode?.removeChild?.(this);
      },
    };
    Object.defineProperty(el, 'innerHTML', {
      set(html) {
        if (html.includes('qi-input')) {
          el._preview = makeEl('span');
          el._input = makeEl('input');
          el._hint = makeEl('div');
        }
      },
      get() { return ''; },
    });
    Object.defineProperty(el, 'ownerDocument', { get: () => doc });
    created.push(el);
    return el;
  }
  const doc = {
    head: makeEl('head'),
    body: makeEl('body'),
    createElement: tag => makeEl(tag),
    querySelector: () => null,
  };
  return { doc, makeEl };
}

test('S12: shortcuts-quick-interval does not hijack "h"/"H" so H-prefixed symbols open symbol search', () => {
  const { doc } = createFakeDom();
  const applied = [];
  const prompt = createQuickIntervalPrompt({
    doc,
    hostEl: doc.body,
    onApplyInterval: iv => applied.push(iv),
  });

  // H / h should NOT open quick interval popup
  assert.equal(prompt.handleKeyDown({ key: 'h', code: 'KeyH', preventDefault() {} }), false);
  assert.equal(prompt.handleKeyDown({ key: 'H', code: 'KeyH', preventDefault() {} }), false);
  assert.equal(prompt.isOpen(), false);

  // Instead, extractSymbolSearchChar should pick up H/h for symbol search
  assert.equal(extractSymbolSearchChar({ key: 'h', code: 'KeyH' }), 'H');
  assert.equal(extractSymbolSearchChar({ key: 'H', code: 'KeyH' }), 'H');

  // Digits 1-9 and D/W/M still open quick interval popup
  assert.equal(prompt.handleKeyDown({ key: '1', code: 'Digit1', preventDefault() {} }), true);
  assert.equal(prompt.isOpen(), true);
  prompt.close();
  assert.equal(prompt.handleKeyDown({ key: 'D', code: 'KeyD', preventDefault() {} }), true);
  assert.equal(prompt.isOpen(), true);
  prompt.destroy();
});

test('S12: status-ui createStatusBar attaches detailed Korean tooltips without breaking text contract', () => {
  const { makeEl } = createFakeDom();
  const engineEl = makeEl('span');
  const venuesEl = makeEl('span');
  const clockEl = makeEl('span');

  const bar = createStatusBar({ engineEl, venuesEl, clockEl });
  bar.setEngineState('ready');
  assert.equal(engineEl.textContent, '● 엔진 정상');
  assert.ok(engineEl.title.includes('정상'));

  bar.setVenueSummary({
    market: 'crypto',
    access: { kr: false, usDepth: false },
    depthQuality: { mode: 'unavailable' },
    quoteSource: 'Binance USDⓈ-M',
  });
  assert.equal(venuesEl.children.length, 3);
  assert.equal(venuesEl.children[0].textContent, '● Binance');
  assert.ok(venuesEl.children[0].title.includes('Binance'));
  assert.equal(venuesEl.children[1].textContent, '◐ 국장 지연 · 표본');
  assert.ok(venuesEl.children[1].title.includes('국내 주식'));
  assert.equal(venuesEl.children[2].textContent, '○ 미장 호가 없음');
  assert.ok(venuesEl.children[2].title.includes('미국 주식'));
  bar.destroy();
});

test('S12: main.js integrates R03 footprint reason/wait badge, R10 pine warnings, compact status bar with tooltips, and TV-style shortcuts', async () => {
  const src = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('\r\n'), 'src/main.js must use LF line endings');

  // R03 request 3: footprint backfill reason & rate-limit wait display + tooltip
  assert.ok(src.includes('function updateFootprintStatusBadge(payload)'), 'updateFootprintStatusBadge exists');
  assert.ok(src.includes('bf?.rateLimited'), 'checks rateLimited flag');
  assert.ok(src.includes('footprintStatusBadge.title ='), 'sets detailed tooltip on footprintStatusBadge');

  // R10 request: pine warnings forwarded to pineInputsCtrl & scriptStatus
  assert.ok(src.includes('pineInputsCtrl?.setWarnings?.(pineWarnings)'), 'forwards data.warnings to pineInputsCtrl');
  assert.ok(src.includes('경고 ${pineWarnings.length}건'), 'shows warning count in scriptStatus');

  // Compact status bar with tooltip
  assert.ok(src.includes('function setQuoteStatusText('), 'compact quote status helper');
  assert.ok(src.includes('function setFeedStatusText('), 'compact feed status helper');
  assert.ok(src.includes('function formatCompactFeedStatus('), 'compact feed status formatter');

  // TradingView-style shortcut ordering: quickIntervalPrompt runs before shortcutManager
  const qiIdx = src.indexOf('if (!anyModalOpen && quickIntervalPrompt?.handleKeyDown?.(event))');
  const smIdx = src.indexOf('if (shortcutManager?.handleKeyDown?.(event))');
  assert.ok(qiIdx > 0 && smIdx > 0 && qiIdx < smIdx, 'quickIntervalPrompt must run before shortcutManager');

  // '/' shortcut opens symbol search without leaking '/' into input
  assert.ok(src.includes("event.key === '/'"), 'slash shortcut opens symbol search');
  assert.ok(src.includes('.oac-symbol-picker__row.is-active'), 'symbol picker arrow navigation scrolls active row into view');
});
