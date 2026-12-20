import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createFootprintRowBar } from '../src/footprint-view.js';
import { createChartWorkspace } from '../src/chart-workspace.js';

function createFakeDom() {
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      type: '',
      title: '',
      hidden: false,
      disabled: false,
      children: [],
      parentNode: null,
      style: { setProperty() {}, removeProperty() {} },
      classList: {
        add(...cls) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          for (const c of cls) cur.add(c);
          node.className = [...cur].join(' ');
        },
        remove(...cls) {
          const cur = new Set(String(node.className || '').split(/\s+/).filter(Boolean));
          for (const c of cls) cur.delete(c);
          node.className = [...cur].join(' ');
        },
        contains(c) {
          return String(node.className || '').split(/\s+/).includes(c);
        },
      },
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
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) node.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        node.parentNode?.removeChild?.(node);
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') node.id = String(v);
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) ?? []) fn(ev);
      },
      click() {
        node.dispatchEvent({ type: 'click', target: node, preventDefault() {}, stopPropagation() {} });
      },
      focus() {
        doc.activeElement = node;
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] ?? null;
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (el) => {
          if (sel.startsWith('.') && !sel.includes('[')) return String(el.className || '').split(/\s+/).includes(sel.slice(1));
          const attrMatch = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (attrMatch) {
            const [, k, v] = attrMatch;
            return v === undefined ? el.hasAttribute(k) : el.getAttribute(k) === v;
          }
          const combo = sel.match(/^([a-z0-9_-]+)?(?:\.([a-z0-9_-]+))?\[([^=\]]+)="([^"]*)"\]$/i);
          if (combo) {
            const [, tg, cls, k, v] = combo;
            if (tg && el.tagName !== tg.toUpperCase()) return false;
            if (cls && !String(el.className || '').split(/\s+/).includes(cls)) return false;
            return el.getAttribute(k) === v;
          }
          return false;
        };
        const walk = (cur) => {
          for (const ch of cur.children) {
            if (match(ch)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
    };
    return node;
  };
  const head = makeNode('head');
  const body = makeNode('body');
  const doc = {
    head,
    body,
    documentElement: body,
    activeElement: null,
    createElement: (tag) => {
      const el = makeNode(tag);
      el.ownerDocument = doc;
      return el;
    },
    getElementById: () => null,
    querySelector: (sel) => body.querySelector(sel) || head.querySelector(sel),
    querySelectorAll: (sel) => [...head.querySelectorAll(sel), ...body.querySelectorAll(sel)],
    addEventListener() {},
    removeEventListener() {},
  };
  head.ownerDocument = doc;
  body.ownerDocument = doc;
  return { doc, body };
}

test('R11: top-bar #footprint-options and row-bar .fp-row-bar-settings clarify shared window and distinct roles', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const view = readFileSync(new URL('../src/footprint-view.js', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const ws = readFileSync(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');

  assert.match(html, /id="footprint-options"[^>]*title="[^"]*같은 창/);
  assert.match(view, /settingsBtn\.className = 'fp-row-bar-settings'/);
  assert.match(view, /settingsBtn\.title = '[^']*같은 창의 입력 탭/);
  assert.match(main, /footprintOptionsButton\?\.addEventListener\('click'[\s\S]*openFootprintSettings\?\.\(null,\s*\{\s*tab:\s*'style'\s*\}\)/);
  assert.match(ws, /onOpenSettings\(\)\s*\{\s*openFootprintSettings\(null,\s*\{\s*tab:\s*'inputs'\s*\}\)/);
});

test('R11: createFootprintRowBar settings button has accessible label and triggers onOpenSettings', () => {
  const { body } = createFakeDom();
  let opened = 0;
  const bar = createFootprintRowBar({
    container: body,
    onOpenSettings: () => { opened += 1; },
  });
  const btn = bar.element.querySelector('.fp-row-bar-settings');
  assert.ok(btn, '.fp-row-bar-settings must exist');
  assert.equal(btn.textContent, '행 상세');
  assert.equal(btn.getAttribute('aria-label'), '풋프린트 행·입력 설정 열기');
  assert.match(btn.title, /같은 창의 입력 탭/);
  btn.click();
  assert.equal(opened, 1);
  bar.destroy();
});

test('R11: workspace.openFootprintSettings routes to requested tab (style vs inputs) and layout change syncs row bar', () => {
  const { body } = createFakeDom();
  const listeners = new Map();
  const makeWidget = (id) => ({
    id,
    symbol: () => 'BTCUSDT',
    exchange: () => 'crypto',
    interval: () => '5m',
    series: { applyOptions() {}, options: () => ({}), priceScale: () => ({ options: () => ({ minMove: 0.1 }) }) },
    chart: {
      addPrimitive() {},
      removePrimitive() {},
      timeScale: () => ({ subscribeVisibleLogicalRangeChange() {}, unsubscribeVisibleLogicalRangeChange() {}, options: () => ({}) }),
      priceScale: () => ({ applyOptions() {} }),
    },
    on: () => () => {},
    bars: () => [],
  });

  const cellA = { id: 'cell-a', widget: makeWidget('a') };
  const cellB = { id: 'cell-b', widget: makeWidget('b') };
  let activeCell = cellA;
  let currentCells = [cellA, cellB];

  const fakeGrid = {
    isDestroyed: false,
    cells: () => currentCells,
    active: () => activeCell,
    layout: () => (currentCells.length > 1 ? '1x2' : '1x1'),
    on: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
      return () => listeners.get(ev)?.delete(fn);
    },
    emit(ev) {
      for (const fn of listeners.get(ev) ?? []) fn();
    },
    destroy() { this.isDestroyed = true; },
  };

  const ws = createChartWorkspace({
    container: body,
    grid: fakeGrid,
    storage: new Map(),
    createGrid: () => fakeGrid,
    feed: { getBars: async () => [], subscribeBars: () => () => {} },
    client: { getTrades: async () => [], getBars: async () => ({ bars: [] }) },
  });

  const ctrlStyle = ws.openFootprintSettings(null, { tab: 'style' });
  assert.ok(ctrlStyle, 'settings controller should open');
  assert.equal(
    ctrlStyle.element.querySelector('.fp-settings-tab[aria-selected="true"]')?.getAttribute('data-tab'),
    'style',
    'top-bar entry should open style tab',
  );

  const ctrlInputs = ws.openFootprintSettings(null, { tab: 'inputs' });
  assert.equal(
    ctrlInputs.element.querySelector('.fp-settings-tab[aria-selected="true"]')?.getAttribute('data-tab'),
    'inputs',
    'row-bar entry should open inputs tab',
  );

  // Enable footprint on cellB (active), then shrink layout to cellA (footprint OFF) emitting only 'layout'
  activeCell = cellB;
  fakeGrid.emit('active');
  ws.toggleFootprint(true);
  const rowBar = body.querySelector('.fp-row-bar');
  assert.ok(rowBar && rowBar.hidden === false, 'row bar visible when active cell has footprint ON');

  currentCells = [cellA];
  activeCell = cellA;
  fakeGrid.emit('layout');
  assert.equal(rowBar.hidden, true, 'row bar must hide after layout shrinks to a cell with footprint OFF');

  ws.destroy();
});
