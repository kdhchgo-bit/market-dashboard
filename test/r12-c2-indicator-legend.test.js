import test from 'node:test';
import assert from 'node:assert/strict';
import { mountIndicatorLegend } from '../src/indicator-legend.js';

function createMockDoc({ withCreateElementNS = false } = {}) {
  const docListeners = new Map();
  let activeEl = null;

  const makeNode = (tag, ns = null) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      namespaceURI: ns,
      className: '',
      children: [],
      parentNode: null,
      style: {},
      attributes: new Map(),
      listeners: new Map(),
      hidden: false,
      disabled: false,
      _text: '',
      get textContent() {
        return this._text || this.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      classList: {
        add(...cls) {
          const s = new Set(node.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => s.add(c));
          node.className = [...s].join(' ');
        },
        remove(...cls) {
          const s = new Set(node.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => s.delete(c));
          node.className = [...s].join(' ');
        },
        contains(c) {
          return node.className.split(/\s+/).includes(c);
        },
      },
      setAttribute(k, v) {
        node.attributes.set(k, String(v));
      },
      getAttribute(k) {
        return node.attributes.has(k) ? node.attributes.get(k) : null;
      },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = node.children.indexOf(child);
        if (i >= 0) node.children.splice(i, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        node.parentNode?.removeChild(node);
      },
      addEventListener(ev, fn) {
        if (!node.listeners.has(ev)) node.listeners.set(ev, new Set());
        node.listeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) {
        node.listeners.get(ev)?.delete(fn);
      },
      focus() {
        activeEl = node;
      },
      click() {
        if (node.disabled) return;
        for (const fn of [...(node.listeners.get('click') || [])]) {
          fn({ target: node, stopPropagation() {}, preventDefault() {} });
        }
      },
      dispatchEvent(ev) {
        for (const fn of [...(node.listeners.get(ev.type) || [])]) {
          fn({
            target: node,
            stopPropagation() {},
            preventDefault() {},
            ...ev,
          });
        }
      },
      contains(el) {
        if (el === node) return true;
        return node.children.some((c) => c.contains(el));
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (n) => {
          if (sel.startsWith('.')) {
            return n.className.split(/\s+/).includes(sel.slice(1));
          }
          if (sel.startsWith('[') && sel.endsWith(']')) {
            const inner = sel.slice(1, -1);
            const eq = inner.indexOf('=');
            if (eq === -1) return n.attributes.has(inner);
            const k = inner.slice(0, eq);
            const v = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
            return n.getAttribute(k) === v;
          }
          return n.tagName.toLowerCase() === sel.toLowerCase();
        };
        const walk = (n) => {
          for (const c of n.children) {
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] || null;
      },
    };
    return node;
  };

  const doc = {
    head: makeNode('head'),
    body: makeNode('body'),
    get activeElement() {
      return activeEl;
    },
    set activeElement(v) {
      activeEl = v;
    },
    createElement: (tag) => makeNode(tag),
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev).add(fn);
    },
    removeEventListener(ev, fn) {
      docListeners.get(ev)?.delete(fn);
    },
  };
  if (withCreateElementNS) {
    doc.createElementNS = (ns, tag) => makeNode(tag, ns);
  }
  return doc;
}

function createStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

test('R12-c2-1: CSS enforces row alignment, ellipsis on title/inputs, 24px action buttons, and light theme contrast', () => {
  const doc = createMockDoc();
  const container = doc.createElement('div');
  const chart = { indicators: () => [], on: () => () => {} };
  const legend = mountIndicatorLegend({ chart }, { doc, container });

  const styleText = doc.head.querySelector('[data-indicator-legend-style="1"]').textContent;
  assert.match(styleText, /\.il-row\s*\{[^}]*min-height:\s*28px;/s);
  assert.match(styleText, /\.il-label\s*\{[^}]*flex:\s*1\s+1\s+auto;[^}]*min-width:\s*0;/s);
  assert.match(styleText, /\.il-title\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);
  assert.match(styleText, /\.il-inputs\s*\{[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);
  assert.match(styleText, /\.il-value:empty\s*\{\s*display:\s*none;\s*\}/);
  assert.match(styleText, /\.il-actions\s*\{[^}]*flex:\s*0\s+0\s+auto;/s);
  assert.match(styleText, /\.il-btn\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/s);
  assert.match(styleText, /\.il-status-note\s*\{[^}]*var\(--ui-warn-bg/s);
  assert.match(styleText, /:root\[data-tv-theme="light"\]\s+\.il-btn\[aria-pressed="true"\]/);
  assert.match(styleText, /:root\[data-tv-theme="light"\]\s+\.il-menu\s*\{/);

  legend.destroy();
});

test('R12-c2-2: renders monochrome SVG icons when createElementNS exists and exposes full tooltip on long names', () => {
  const doc = createMockDoc({ withCreateElementNS: true });
  const container = doc.createElement('div');
  const inst = {
    id: 'custom-1',
    indicatorId: 'custom-long',
    title: '매우 긴 사용자 정의 추세 추종 오실레이터 지표 이름 테스트',
    settings: () => ({ fast: 12, slow: 26, signal: 9 }),
    values: () => ({ v: [1.5, 2.75] }),
    visible: () => true,
    setVisible() {},
  };
  const legend = mountIndicatorLegend(
    { chart: { indicators: () => [inst], on: () => () => {} } },
    { doc, container }
  );

  const row = legend.element.querySelector('.il-row');
  const label = row.querySelector('.il-label');
  assert.equal(
    label.getAttribute('title'),
    '매우 긴 사용자 정의 추세 추종 오실레이터 지표 이름 테스트 (12, 26, 9)'
  );

  for (const cls of ['.il-btn-eye', '.il-btn-settings', '.il-btn-alert', '.il-btn-remove', '.il-btn-more']) {
    const btn = row.querySelector(cls);
    const svg = btn.querySelector('svg');
    assert.ok(svg, `${cls} should render an SVG icon when createElementNS is available`);
    assert.equal(svg.getAttribute('stroke'), 'currentColor');
  }

  legend.destroy();
});

test('R12-c2-3: disabled buttons and menu items show clear Korean reasons while keeping exact labels', () => {
  const doc = createMockDoc();
  const container = doc.createElement('div');
  const storage = createStorage();
  const lockedInst = {
    id: 'locked-1',
    indicatorId: 'rsi',
    title: 'RSI',
    paneIndex: 0,
    policy: () => ({ configurable: false, movable: false, removable: false }),
    settings: () => ({ length: 14 }),
    visible: () => true,
    setVisible() {},
  };
  const chart = {
    indicators: () => [lockedInst],
    moveIndicator() {},
    removeIndicator() {},
    on: () => () => {},
  };

  const legend = mountIndicatorLegend({ chart }, { doc, container, storage });
  const row = legend.element.querySelector('.il-row');

  const settingsBtn = row.querySelector('.il-btn-settings');
  assert.equal(settingsBtn.disabled, true);
  assert.match(settingsBtn.getAttribute('title'), /설정을 변경할 수 없는 지표/);
  assert.ok(settingsBtn.getAttribute('data-disabled-reason'));

  const removeBtn = row.querySelector('.il-btn-remove');
  assert.equal(removeBtn.disabled, true);
  assert.match(removeBtn.getAttribute('title'), /삭제할 수 없습니다/);
  assert.ok(removeBtn.getAttribute('data-disabled-reason'));

  row.querySelector('.il-btn-more').click();
  const items = row.querySelectorAll('.il-menu-item');
  const byText = (label) => items.find((b) => b.textContent === label);

  const moveUp = byText('위 창으로 이동');
  const moveDown = byText('아래 창으로 이동');
  const applyTpl = byText('템플릿 적용');
  const delItem = byText('삭제');
  const dupItem = byText('복제');

  assert.equal(moveUp.disabled, true);
  assert.equal(moveUp.getAttribute('data-disabled-reason'), '잠금');
  assert.match(moveUp.getAttribute('title'), /창 이동이 잠겨 있습니다/);

  assert.equal(moveDown.disabled, true);
  assert.equal(moveDown.getAttribute('data-disabled-reason'), '잠금');

  assert.equal(applyTpl.disabled, true);
  assert.equal(applyTpl.getAttribute('data-disabled-reason'), '저장본 없음');
  assert.match(applyTpl.getAttribute('title'), /저장된 템플릿이 없습니다/);

  assert.equal(dupItem.disabled, true);
  assert.equal(dupItem.getAttribute('data-disabled-reason'), '미지원');

  assert.equal(delItem.disabled, true);
  assert.equal(delItem.getAttribute('data-disabled-reason'), '잠금');
  assert.match(delItem.getAttribute('title'), /삭제할 수 없습니다/);

  legend.destroy();
});

test('R12-c2-4: preserves keyboard focus on eye toggle refresh and closes More menu on Tab', () => {
  const doc = createMockDoc();
  const container = doc.createElement('div');
  let vis = true;
  const inst = {
    id: 'ema-1',
    indicatorId: 'ema',
    title: 'EMA',
    paneIndex: 0,
    settings: () => ({ period: 20 }),
    visible: () => vis,
    setVisible: (v) => { vis = Boolean(v); },
  };
  const widget = {
    interval: () => '5m',
    chart: { indicators: () => [inst], on: () => () => {} },
    on: () => () => {},
  };

  const legend = mountIndicatorLegend(widget, { doc, container });
  const initialEye = legend.element.querySelector('.il-btn-eye');
  initialEye.focus();
  assert.equal(doc.activeElement, initialEye);

  initialEye.click();
  const rebuiltEye = legend.element.querySelector('.il-btn-eye');
  assert.notEqual(rebuiltEye, initialEye);
  assert.equal(doc.activeElement, rebuiltEye, 'focus must stay on rebuilt eye button after keyboard toggle');

  const moreBtn = legend.element.querySelector('.il-btn-more');
  moreBtn.click();
  const menu = legend.element.querySelector('[role="menu"]');
  assert.ok(menu);
  menu.dispatchEvent({ type: 'keydown', key: 'Tab' });
  assert.equal(legend.element.querySelector('[role="menu"]'), null, 'Tab closes open menu');

  legend.destroy();
});

test('R12-c2-5: timeframe-hidden row indicates interval restriction in eye tooltip', () => {
  const doc = createMockDoc();
  const container = doc.createElement('div');
  let vis = true;
  const inst = {
    id: 'rsi-1',
    indicatorId: 'rsi',
    title: 'RSI',
    visible: () => vis,
    setVisible: (v) => { vis = Boolean(v); },
  };
  const widget = {
    interval: () => '15m',
    chart: { indicators: () => [inst], on: () => () => {} },
    on: () => () => {},
  };

  const legend = mountIndicatorLegend(widget, {
    doc,
    container,
    rules: { 'rsi-1': { mode: 'intervals', intervals: ['1h'] } },
  });

  const eyeBtn = legend.element.querySelector('.il-btn-eye');
  assert.match(eyeBtn.getAttribute('title'), /현재 주기에서 숨김 설정됨/);
  legend.destroy();
});
