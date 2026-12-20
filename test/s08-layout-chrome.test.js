import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPanelManager } from '../src/panel-manager.js';
import { enhanceStatusToolbars } from '../src/tv-ui-chrome.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

function makeMiniEl(tag, attrs = {}) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  const listeners = new Map();
  const classes = new Set();
  const children = [];
  const dataset = {};
  for (const [k, v] of attrMap) {
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      dataset[camel] = v;
    }
  }
  const el = {
    tagName: tag.toUpperCase(),
    dataset,
    style: { setProperty() {} },
    hidden: false,
    tabIndex: 0,
    textContent: '',
    parentElement: null,
    parentNode: null,
    children,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) { classes.delete(c); return false; }
          classes.add(c); return true;
        }
        if (force) classes.add(c);
        else classes.delete(c);
        return Boolean(force);
      },
    },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      ev.target ??= el;
      ev.preventDefault ??= () => {};
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
    },
    appendChild(child) {
      child.parentNode = el;
      child.parentElement = el;
      children.push(child);
      return child;
    },
    prepend(child) {
      child.parentNode = el;
      child.parentElement = el;
      children.unshift(child);
    },
    contains(target) {
      if (target === el) return true;
      return children.some((c) => c.contains?.(target));
    },
    matches(sel) {
      if (sel === '[data-depth-expand]') return attrMap.has('data-depth-expand');
      if (sel === '#depth') return attrMap.get('id') === 'depth';
      if (sel === '.tv-tool-collapse-btn') return classes.has('tv-tool-collapse-btn') || el.className === 'tv-tool-collapse-btn';
      return false;
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (c.matches?.(sel)) out.push(c);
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

test('S08: panel-manager supports bottom max 720, depth recommended 360, safe viewport cap, and depth-expand sync', () => {
  const stack = makeMiniEl('div');
  stack.clientHeight = 900; // safe cap = min(720, 900 - 160) = 720

  const rightDock = makeMiniEl('aside');
  const bottomDock = makeMiniEl('section', { 'data-max-height': '720', 'data-depth-min-height': '360' });
  stack.appendChild(bottomDock);
  const bottomResizer = makeMiniEl('div');
  const depthPanel = makeMiniEl('section', { id: 'depth' });
  const expandBtn = makeMiniEl('button', { 'data-depth-expand': 'true', 'aria-pressed': 'false' });
  depthPanel.appendChild(expandBtn);
  bottomDock.appendChild(depthPanel);

  const pm = createPanelManager({ rightDock, bottomDock, bottomResizer });

  // Max height 720 when stack is tall enough
  assert.equal(bottomResizer.getAttribute('aria-valuemax'), '720');
  const maxState = pm.applyState({ bottomHeight: 800 });
  assert.equal(maxState.bottomHeight, 720);

  // Opening depth tab lifts height to recommended 360
  pm.applyState({ bottomOpen: false, bottomHeight: 220 });
  const depthState = pm.openBottomTab('depth');
  assert.equal(depthState.bottomOpen, true);
  assert.equal(depthState.bottomHeight, 360);

  // Clicking "높이 확대" expands cleanly within viewport bounds (no off-screen overflow)
  expandBtn.setAttribute('aria-pressed', 'true');
  depthPanel.style.minHeight = '360px';
  bottomDock.dispatchEvent({ type: 'click', target: expandBtn });
  assert.equal(depthPanel.style.minHeight, '');
  assert.ok(pm.getState().bottomHeight >= 480 && pm.getState().bottomHeight <= 720);

  // Clicking again ("기본 높이") restores previous height
  expandBtn.setAttribute('aria-pressed', 'false');
  bottomDock.dispatchEvent({ type: 'click', target: expandBtn });
  assert.equal(pm.getState().bottomHeight, 360);

  // Short viewport caps bottom panel so chart keeps >= 160px
  stack.clientHeight = 560; // safe cap = 400
  const capped = pm.applyState({ bottomHeight: 700 });
  assert.equal(capped.bottomHeight, 400);

  // Compact right-dock head class toggles below 316px so all 4 tabs stay accessible
  pm.applyState({ rightWidth: 280 });
  assert.equal(rightDock.classList.contains('is-compact-head'), true);
  pm.applyState({ rightWidth: 340 });
  assert.equal(rightDock.classList.contains('is-compact-head'), false);

  pm.destroy();
});

test('S08: enhanceStatusToolbars attaches collapse toggles for TPO and footprint toolbars', () => {
  const tpoBar = makeMiniEl('div');
  const fpBar = makeMiniEl('div');
  const detachBtn = makeMiniEl('button');
  const closeBtn = makeMiniEl('button');

  const doc = {
    createElement: (tag) => makeMiniEl(tag),
    querySelector: (sel) => (sel.includes('.tpo-settings') ? tpoBar : null),
    getElementById: (id) => (id === 'rows-control' ? fpBar : null),
    querySelectorAll: (sel) => (sel === '.dock-detach' ? [detachBtn] : sel === '.dock-close' ? [closeBtn] : []),
  };

  // Wide viewport: expanded by default
  const count = enhanceStatusToolbars(doc, { innerWidth: 1440 });
  assert.ok(count >= 4);
  assert.equal(tpoBar.classList.contains('is-tool-collapsed'), false);
  assert.equal(fpBar.classList.contains('is-tool-collapsed'), false);
  assert.equal(detachBtn.getAttribute('title'), '별도 창으로 열기');
  assert.equal(closeBtn.getAttribute('title'), '패널 닫기');

  // Narrow viewport: auto-collapses until user manually toggles
  enhanceStatusToolbars(doc, { innerWidth: 900 });
  assert.equal(tpoBar.classList.contains('is-tool-collapsed'), true);
  assert.equal(fpBar.classList.contains('is-tool-collapsed'), true);

  // Manual click expands
  const tpoToggle = tpoBar.querySelector('.tv-tool-collapse-btn');
  tpoToggle.dispatchEvent({ type: 'click' });
  assert.equal(tpoBar.classList.contains('is-tool-collapsed'), false);
  assert.equal(tpoToggle.getAttribute('aria-expanded'), 'true');
});

test('S08: index.html, style.css, and tv-theme.css satisfy layout, overflow, and LF contracts', () => {
  for (const rel of ['index.html', 'src/style.css', 'src/tv-theme.css', 'src/panel-manager.js', 'src/tv-ui-chrome.js', 'src/tv-ui-icons.js']) {
    const raw = read(rel);
    assert.equal(raw.includes('\r\n'), false, `${rel} must use LF line endings`);
  }

  const html = read('index.html');
  assert.ok(html.includes('data-max-height="720"'), 'index.html #bottom-dock must declare data-max-height="720"');
  assert.ok(html.includes('data-depth-min-height="360"'), 'index.html #bottom-dock must declare data-depth-min-height="360"');

  const theme = read('src/tv-theme.css');
  assert.ok(theme.includes('bottom: calc(100% + 6px)'), 'TPO popover must open upward inside footer');
  assert.ok(theme.includes('max-height: min(720px, calc(100dvh - 180px))'), '#bottom-dock must cap height to viewport');
  assert.ok(theme.includes('min-width: 118px'), '#workspace-select must not truncate "기본 작업공간"');
  assert.ok(theme.includes('min-width: 148px'), '#venue must not truncate "Binance USDⓈ-M"');
  assert.ok(theme.includes('min-width: 96px'), '#leaders must not truncate "시총 순위"');
  assert.ok(theme.includes('min-width: 78px'), '#chart-layout must not truncate "1분할"');
});
