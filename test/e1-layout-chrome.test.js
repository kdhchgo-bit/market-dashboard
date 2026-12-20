import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPanelManager, mountToolbarOverflow } from '../src/panel-manager.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

test('E1-1: detached.html includes ui-theme.css and tv-theme.css (R3 S14 integration request 2) with LF', () => {
  const html = read('detached.html');
  assert.equal(html.includes('\r\n'), false, 'detached.html must use LF line endings');
  const styleIdx = html.indexOf('/src/style.css');
  const uiThemeIdx = html.indexOf('/src/ui-theme.css');
  const tvThemeIdx = html.indexOf('/src/tv-theme.css');
  assert.ok(styleIdx >= 0 && uiThemeIdx > styleIdx, 'detached.html must load /src/ui-theme.css after style.css');
  assert.ok(tvThemeIdx > uiThemeIdx, 'detached.html must load /src/tv-theme.css after ui-theme.css');
});

test('E1-2: all E1 managed files use LF and preserve R3 S14 right-dock tab padding & responsive rules', () => {
  const managed = [
    'index.html',
    'detached.html',
    'src/style.css',
    'src/tv-theme.css',
    'src/ui-theme.css',
    'src/panel-manager.js',
    'src/tv-ui-chrome.js',
    'src/tv-ui-icons.js',
    'build.mjs',
  ];
  for (const rel of managed) {
    const raw = read(rel);
    assert.equal(raw.includes('\r\n'), false, `${rel} must use LF line endings`);
  }

  const style = read('src/style.css');
  assert.ok(style.includes('--right-width: 340px'), 'style.css must set --right-width: 340px');
  assert.ok(style.includes('padding: 0 6px;'), 'style.css .dock-tab must use 6px horizontal padding');
  assert.ok(style.includes('#right-dock.is-compact-head'), 'style.css must style compact right-dock header');
  assert.ok(style.includes('min-width: 96px;'), 'style.css #leaders must not use fixed narrow width');

  const tv = read('src/tv-theme.css');
  assert.ok(tv.includes('padding: 0 24px 0 8px;'), 'tv-theme.css .desk-bar select must reserve chevron space');
  assert.ok(tv.includes('@media (max-width: 1360px)'), 'tv-theme.css must include 1280-1360px responsive tightening');
  assert.ok(tv.includes('@media (min-width: 1760px)'), 'tv-theme.css must include 1760-1920px widescreen spacing');
  assert.ok(tv.includes('#right-dock .dock-tab') && tv.includes('padding: 0 6px;'), 'tv-theme.css right-dock tab padding must be 6px');
  assert.ok(tv.includes('#bottom-dock .depth-head'), 'tv-theme.css must keep depth-head compact single-row');
});

test('E1-3: bottom dock safe cap accounts for visible bar-replay-host and depth expand never overflows', () => {
  const listeners = new Map();
  const makeNode = (tag, attrs = {}) => {
    const map = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
    const dataset = {};
    for (const [k, v] of map) {
      if (k.startsWith('data-')) {
        dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
      }
    }
    const el = {
      tagName: tag.toUpperCase(),
      dataset,
      style: { setProperty() {} },
      hidden: false,
      clientHeight: 0,
      offsetHeight: 0,
      parentElement: null,
      parentNode: null,
      children: [],
      classList: { toggle() {} },
      setAttribute(k, v) { map.set(k, String(v)); },
      getAttribute(k) { return map.has(k) ? map.get(k) : null; },
      addEventListener(type, fn) {
        if (!listeners.has(el)) listeners.set(el, new Map());
        const m = listeners.get(el);
        if (!m.has(type)) m.set(type, new Set());
        m.get(type).add(fn);
      },
      removeEventListener() {},
      dispatchEvent(ev) {
        ev.target ??= el;
        ev.preventDefault ??= () => {};
        for (const fn of [...(listeners.get(el)?.get(ev.type) ?? [])]) fn(ev);
      },
      appendChild(c) { c.parentNode = el; c.parentElement = el; el.children.push(c); return c; },
      contains(t) { return t === el || el.children.some((c) => c.contains(t)); },
      matches(sel) {
        if (sel === '#bar-replay-host') return map.get('id') === 'bar-replay-host';
        if (sel === '#engine-error-banner') return map.get('id') === 'engine-error-banner';
        if (sel === '[data-depth-expand]') return map.has('data-depth-expand');
        if (sel === '#depth') return map.get('id') === 'depth';
        return false;
      },
      closest(sel) {
        let cur = el;
        while (cur) { if (cur.matches(sel)) return cur; cur = cur.parentNode; }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] ?? null; },
    };
    return el;
  };

  const stack = makeNode('div');
  stack.clientHeight = 700;
  const replay = makeNode('div', { id: 'bar-replay-host' });
  replay.hidden = false;
  replay.offsetHeight = 140;
  const bottomDock = makeNode('section', { 'data-max-height': '720', 'data-depth-min-height': '360' });
  const depthPanel = makeNode('section', { id: 'depth' });
  const expandBtn = makeNode('button', { 'data-depth-expand': 'true', 'aria-pressed': 'true' });
  depthPanel.appendChild(expandBtn);
  bottomDock.appendChild(depthPanel);
  stack.appendChild(replay);
  stack.appendChild(bottomDock);

  const pm = createPanelManager({ bottomDock });
  // Safe cap = 700 - 160 - 140 = 400
  bottomDock.dispatchEvent({ type: 'click', target: expandBtn });
  assert.equal(pm.getState().bottomHeight, 400);
  pm.destroy();
});

test('E1-4: mountToolbarOverflow hides menu during measurement so open menu never inflates scrollWidth', () => {
  assert.equal(typeof mountToolbarOverflow, 'function');
  const src = read('src/panel-manager.js');
  const idxRestore = src.indexOf('restoreAll();');
  const idxHideMenu = src.indexOf('menu.hidden = true;', idxRestore);
  const idxMeasure = src.indexOf('const clientWidth = bar.clientWidth;', idxRestore);
  assert.ok(idxRestore > 0 && idxHideMenu > idxRestore && idxMeasure > idxHideMenu,
    'relayout() must hide menu before measuring bar.scrollWidth');
});
