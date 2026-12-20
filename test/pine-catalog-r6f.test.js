import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { runCatalogIndicator, createPineCatalogController } from '../src/pine-catalog.js';
import { INDICATOR_CATALOG } from '../vendor/lwc-indicators/loader.mjs';

function hasClass(el, cls) {
  return String(el?.className ?? '').split(/\s+/).includes(cls);
}

function makeSampleBars(count = 30) {
  const bars = [];
  const start = 1700000000;
  for (let i = 0; i < count; i += 1) {
    const base = 100 + Math.sin(i * 0.4) * 5 + i * 0.5;
    bars.push({
      time: start + i * 60,
      open: Number((base - 0.5).toFixed(2)),
      high: Number((base + 1.2).toFixed(2)),
      low: Number((base - 1.1).toFixed(2)),
      close: Number(base.toFixed(2)),
      volume: 1000 + i * 25,
    });
  }
  return bars;
}

function createMockDocument() {
  class MockElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.className = '';
      this.textContent = '';
      this.type = '';
      this.placeholder = '';
      this.value = '';
      this.parentNode = null;
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }

    addEventListener(event, handler) {
      if (!this.listeners.has(event)) this.listeners.set(event, []);
      this.listeners.get(event).push(handler);
    }

    dispatchEvent(eventObj) {
      const type = typeof eventObj === 'string' ? eventObj : eventObj?.type;
      const handlers = this.listeners.get(type) ?? [];
      for (const fn of handlers) {
        fn(typeof eventObj === 'string' ? { type, target: this } : eventObj);
      }
    }

    click() {
      this.dispatchEvent('click');
    }

    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.children) {
        child.findAll(predicate, out);
      }
      return out;
    }

    findOne(predicate) {
      return this.findAll(predicate)[0] ?? null;
    }
  }

  const doc = {
    head: null,
    documentElement: null,
    createElement(tag) {
      return new MockElement(tag, doc);
    },
    querySelector(selector) {
      if (selector === 'style[data-pine-catalog-style]') {
        return doc.head.findOne(
          (el) => el.tagName === 'STYLE' && el.getAttribute('data-pine-catalog-style') !== null
        );
      }
      return null;
    },
  };
  doc.head = new MockElement('head', doc);
  doc.documentElement = new MockElement('html', doc);
  return doc;
}

describe('runCatalogIndicator', () => {
  it('executes standard overlay indicator (sma) with custom inputs and returns pine-renderer shape', async () => {
    const bars = makeSampleBars(20);
    const out = await runCatalogIndicator('sma', bars, { length: 3 });

    assert.equal(out.indicatorMeta.overlay, true);
    assert.ok(out.indicatorMeta.title.length > 0);
    assert.ok(Array.isArray(out.richPlots));
    assert.ok(out.richPlots.length >= 1);
    assert.ok(Array.isArray(out.inputsMeta));

    const mainPlot = out.richPlots[0];
    assert.ok(Array.isArray(mainPlot.points));
    assert.ok(mainPlot.points.some((pt) => Number.isFinite(pt.value)));
  });

  it('executes non-overlay indicator (rsi) and preserves overlay=false metadata', async () => {
    const bars = makeSampleBars(30);
    const out = await runCatalogIndicator('rsi', bars, { length: 14 });

    assert.equal(out.indicatorMeta.overlay, false);
    assert.ok(Array.isArray(out.richPlots));
    assert.ok(out.richPlots.length >= 1);
  });

  it('executes community indicator (squeeze-momentum) cleanly', async () => {
    const bars = makeSampleBars(40);
    const out = await runCatalogIndicator('squeeze-momentum', bars, {});

    assert.equal(out.indicatorMeta.overlay, false);
    assert.ok(Array.isArray(out.richPlots));
    assert.ok(out.richPlots.length >= 1);
  });

  it('applies custom inputs overrides for rsi (length: 7 vs default 14) and bb (length: 10 vs default)', async () => {
    const bars = makeSampleBars(40);

    const rsiDefault = await runCatalogIndicator('rsi', bars);
    const rsiCustom = await runCatalogIndicator('rsi', bars, { length: 7 });
    const rsiDefaultVals = rsiDefault.richPlots[0].points.map((pt) => pt.value).filter(Number.isFinite);
    const rsiCustomVals = rsiCustom.richPlots[0].points.map((pt) => pt.value).filter(Number.isFinite);

    assert.ok(rsiDefaultVals.length > 0 && rsiCustomVals.length > 0);
    assert.ok(
      rsiCustomVals.length > rsiDefaultVals.length ||
        rsiCustomVals.some((val, idx) => Math.abs(val - rsiDefaultVals[idx]) > 1e-6),
      'rsi with length: 7 should produce different values from default length: 14'
    );
    assert.notDeepEqual(rsiCustomVals, rsiDefaultVals);

    const bbDefault = await runCatalogIndicator('bb', bars);
    const bbCustom = await runCatalogIndicator('bb', bars, { length: 10 });
    assert.equal(bbCustom.indicatorMeta.overlay, true);
    assert.ok(bbCustom.richPlots.length >= 3);

    const bbDefaultVals = bbDefault.richPlots[0].points.map((pt) => pt.value).filter(Number.isFinite);
    const bbCustomVals = bbCustom.richPlots[0].points.map((pt) => pt.value).filter(Number.isFinite);
    assert.ok(bbDefaultVals.length > 0 && bbCustomVals.length > 0);
    assert.notDeepEqual(bbCustomVals, bbDefaultVals);
  });

  it('throws a clear error for unknown indicator id', async () => {
    await assert.rejects(
      () => runCatalogIndicator('nonexistent-indicator-xyz', makeSampleBars(5)),
      /지표를 찾을 수 없습니다/
    );
  });
});

describe('createPineCatalogController', () => {
  it('mounts catalog with all 45 entries and injects CSS without height bleed', () => {
    const doc = createMockDocument();
    const container = doc.createElement('div');
    const controller = createPineCatalogController({ container });

    const styleEl = doc.querySelector('style[data-pine-catalog-style]');
    assert.ok(styleEl, 'style tag should be injected into head');
    assert.match(styleEl.textContent, /\.pine-catalog-search[\s\S]*height:\s*28px/);
    assert.match(styleEl.textContent, /\.pine-catalog-filter[\s\S]*height:\s*auto/);
    assert.match(styleEl.textContent, /\.pine-catalog-item[\s\S]*height:\s*auto/);
    assert.match(styleEl.textContent, /\.pine-catalog input\[type="checkbox"\][\s\S]*height:\s*auto/);

    const items = container.findAll((el) => hasClass(el, 'pine-catalog-item'));
    assert.equal(items.length, INDICATOR_CATALOG.length);
    assert.equal(controller.getSelectedId(), null);

    controller.destroy();
  });

  it('filters by category via buttons and setFilter()', () => {
    const doc = createMockDocument();
    const container = doc.createElement('div');
    const controller = createPineCatalogController({ container });

    const communityBtn = container.findOne(
      (el) => hasClass(el, 'pine-catalog-filter') && el.getAttribute('data-category') === 'community'
    );
    const standardBtn = container.findOne(
      (el) => hasClass(el, 'pine-catalog-filter') && el.getAttribute('data-category') === 'standard'
    );
    assert.ok(communityBtn);
    assert.ok(standardBtn);

    communityBtn.click();
    let items = container.findAll((el) => hasClass(el, 'pine-catalog-item'));
    assert.equal(items.length, 5);
    assert.equal(communityBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(hasClass(communityBtn, 'is-active'));

    standardBtn.click();
    items = container.findAll((el) => hasClass(el, 'pine-catalog-item'));
    assert.equal(items.length, 40);
    assert.equal(standardBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(communityBtn.getAttribute('aria-pressed'), 'false');

    controller.setFilter({ category: 'all' });
    items = container.findAll((el) => hasClass(el, 'pine-catalog-item'));
    assert.equal(items.length, 45);

    controller.destroy();
  });

  it('filters by search query via input event and setFilter(), and shows empty state', () => {
    const doc = createMockDocument();
    const container = doc.createElement('div');
    const controller = createPineCatalogController({ container });

    const searchInput = container.findOne((el) => hasClass(el, 'pine-catalog-search'));
    assert.ok(searchInput);

    searchInput.value = 'SQZMOM';
    searchInput.dispatchEvent('input');
    let items = container.findAll((el) => hasClass(el, 'pine-catalog-item'));
    assert.equal(items.length, 1);
    assert.equal(items[0].getAttribute('data-indicator-id'), 'squeeze-momentum');

    controller.setFilter({ query: 'zzznomatch999' });
    items = container.findAll((el) => hasClass(el, 'pine-catalog-item'));
    assert.equal(items.length, 0);
    const emptyEl = container.findOne((el) => hasClass(el, 'pine-catalog-empty'));
    assert.ok(emptyEl);
    assert.equal(emptyEl.textContent, '검색 결과가 없습니다.');

    controller.destroy();
  });

  it('invokes onSelect callback with runnable indicator payload and updates selected state', async () => {
    const doc = createMockDocument();
    const container = doc.createElement('div');
    let received = null;

    const controller = createPineCatalogController({
      container,
      onSelect(selection) {
        received = selection;
      },
    });

    const emaBtn = container.findOne(
      (el) => hasClass(el, 'pine-catalog-item') && el.getAttribute('data-indicator-id') === 'ema'
    );
    assert.ok(emaBtn);

    emaBtn.click();
    // handleSelect awaits loadIndicator('ema') before invoking onSelect
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(controller.getSelectedId(), 'ema');
    assert.ok(received, 'onSelect should be called');
    assert.equal(received.id, 'ema');
    assert.equal(received.entry.id, 'ema');
    assert.equal(typeof received.run, 'function');
    assert.ok(Array.isArray(received.inputsMeta));

    const selectedBtn = container.findOne(
      (el) => hasClass(el, 'pine-catalog-item') && el.getAttribute('data-indicator-id') === 'ema'
    );
    assert.ok(hasClass(selectedBtn, 'is-selected'));

    const runResult = await received.run(makeSampleBars(20), { length: 5 });
    assert.equal(runResult.indicatorMeta.overlay, true);
    assert.ok(runResult.richPlots.length >= 1);

    controller.destroy();
    assert.equal(container.children.length, 0);
  });
});
