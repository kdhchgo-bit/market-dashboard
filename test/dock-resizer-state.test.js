import test from 'node:test';
import assert from 'node:assert/strict';
import { createPanelManager } from '../src/panel-manager.js';

function createFakeStyle() {
  const props = new Map();
  return {
    width: '',
    height: '',
    setProperty(name, value) {
      props.set(name, String(value));
    },
    getPropertyValue(name) {
      return props.get(name) ?? '';
    },
  };
}

function toDatasetKey(attrName) {
  return attrName
    .slice(5)
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function matchesSelector(el, selector) {
  return selector.split(',').some(raw => {
    const part = raw.trim();
    if (!part) return false;
    const attrMatches = [...part.matchAll(/\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/g)];
    if (attrMatches.length === 0) return false;
    return attrMatches.every(([, attr, expected]) => {
      let actual = el.getAttribute(attr);
      let hasAttr = el.hasAttribute(attr);
      if (!hasAttr && attr.startsWith('data-')) {
        const key = toDatasetKey(attr);
        if (Object.hasOwn(el.dataset, key)) {
          hasAttr = true;
          actual = String(el.dataset[key]);
        }
      }
      if (!hasAttr) return false;
      if (expected !== undefined && actual !== expected) return false;
      return true;
    });
  });
}

function createFakeElement(tagName, ownerDocument) {
  const listeners = new Map();
  const capturedPointers = new Set();
  const attributes = new Map();

  const el = {
    tagName: String(tagName).toUpperCase(),
    ownerDocument,
    parentNode: null,
    children: [],
    dataset: {},
    style: createFakeStyle(),
    hidden: false,
    disabled: false,
    tabIndex: 0,
    focusCalls: 0,
    setAttribute(name, value) {
      const str = String(value);
      attributes.set(name, str);
      if (name.startsWith('data-')) {
        this.dataset[toDatasetKey(name)] = str;
      }
    },
    getAttribute(name) {
      if (attributes.has(name)) return attributes.get(name);
      if (name.startsWith('data-')) {
        const key = toDatasetKey(name);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    },
    hasAttribute(name) {
      if (attributes.has(name)) return true;
      if (name.startsWith('data-')) {
        return Object.hasOwn(this.dataset, toDatasetKey(name));
      }
      return false;
    },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(selector) {
      const results = [];
      const walk = node => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      event.target ??= this;
      event.defaultPrevented ??= false;
      event.preventDefault ??= () => {
        event.defaultPrevented = true;
      };
      let cur = this;
      while (cur) {
        const handlers = [...(listenersFor(cur).get(event.type) || [])];
        for (const fn of handlers) fn.call(cur, event);
        cur = cur.parentNode;
      }
      return !event.defaultPrevented;
    },
    setPointerCapture(pointerId) {
      capturedPointers.add(pointerId);
    },
    hasPointerCapture(pointerId) {
      return capturedPointers.has(pointerId);
    },
    releasePointerCapture(pointerId) {
      capturedPointers.delete(pointerId);
    },
    focus() {
      this.focusCalls += 1;
      ownerDocument.activeElement = this;
    },
  };

  function listenersFor(target) {
    return target._listenersMap;
  }
  el._listenersMap = listeners;

  return el;
}

function createDockFixture(t) {
  const prevDocument = globalThis.document;
  const doc = {
    activeElement: null,
    documentElement: { style: createFakeStyle() },
  };
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prevDocument;
  });

  function buildDock(tabs) {
    const dock = createFakeElement('aside', doc);
    const tablist = createFakeElement('div', doc);
    tablist.setAttribute('role', 'tablist');
    dock.appendChild(tablist);

    const tabEls = new Map();
    const panelEls = new Map();
    for (const tabName of tabs) {
      const tab = createFakeElement('button', doc);
      tab.setAttribute('role', 'tab');
      tab.dataset.tab = tabName;
      tablist.appendChild(tab);
      tabEls.set(tabName, tab);

      const panel = createFakeElement('section', doc);
      panel.setAttribute('role', 'tabpanel');
      panel.dataset.panel = tabName;
      dock.appendChild(panel);
      panelEls.set(tabName, panel);
    }

    return { dock, tablist, tabEls, panelEls };
  }

  const right = buildDock(['watchlist', 'screener', 'alerts', 'editor']);
  const bottom = buildDock(['depth', 'order-history', 'strategy-results', 'logs']);
  const rightResizer = createFakeElement('div', doc);
  const bottomResizer = createFakeElement('div', doc);
  const rightToggle = createFakeElement('button', doc);
  const bottomToggle = createFakeElement('button', doc);

  const stateChanges = [];
  const manager = createPanelManager({
    rightDock: right.dock,
    bottomDock: bottom.dock,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    onStateChange(next) {
      stateChanges.push(next);
    },
  });
  t.after(() => manager.destroy());

  return {
    doc,
    manager,
    right,
    bottom,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    stateChanges,
  };
}

test('clamps right width (240..560) and bottom height (140..460) via applyState and pointer drag', t => {
  const {
    doc,
    manager,
    right,
    bottom,
    rightResizer,
    bottomResizer,
    stateChanges,
  } = createDockFixture(t);

  // Initial defaults
  assert.deepEqual(manager.getState(), {
    rightOpen: true,
    rightTab: 'watchlist',
    rightWidth: 340,
    bottomOpen: false,
    bottomTab: 'depth',
    bottomHeight: 220,
  });
  assert.equal(rightResizer.getAttribute('aria-valuemin'), '240');
  assert.equal(rightResizer.getAttribute('aria-valuemax'), '560');
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '340');
  assert.equal(bottomResizer.getAttribute('aria-valuemin'), '140');
  assert.equal(bottomResizer.getAttribute('aria-valuemax'), '460');
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '220');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '340px');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '220px');

  // Clamping below min via applyState
  const minState = manager.applyState({ rightWidth: 100, bottomHeight: 50, bottomOpen: true });
  assert.equal(minState.rightWidth, 240);
  assert.equal(minState.bottomHeight, 140);
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '240');
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '140');
  assert.equal(right.dock.style.width, '240px');
  assert.equal(bottom.dock.style.height, '140px');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '240px');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '140px');

  // Clamping above max via applyState (and rounding fractional values)
  const maxState = manager.applyState({ rightWidth: 900, bottomHeight: 700 });
  assert.equal(maxState.rightWidth, 560);
  assert.equal(maxState.bottomHeight, 460);
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '560');
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '460');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '560px');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '460px');

  const roundedState = manager.applyState({ rightWidth: 310.6, bottomHeight: 204.4 });
  assert.equal(roundedState.rightWidth, 311);
  assert.equal(roundedState.bottomHeight, 204);

  // Pointer drag simulation on right resizer: dragging left widens, dragging right narrows and clamps
  stateChanges.length = 0;
  rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, clientX: 500, clientY: 100 });
  assert.equal(rightResizer.dataset.dragging, 'true');
  assert.equal(rightResizer.hasPointerCapture(1), true);

  // Move left by 100px => 311 + 100 = 411
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 400, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 411);
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '411');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '411px');

  // Move far left => clamps to 560
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 100, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 560);
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '560');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '560px');

  // Move far right => clamps to 240
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 900, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 240);
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '240');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '240px');

  rightResizer.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 900, clientY: 100 });
  assert.equal(rightResizer.dataset.dragging, undefined);
  assert.equal(rightResizer.hasPointerCapture(1), false);
  assert.equal(stateChanges.length, 1);
  assert.equal(stateChanges[0].rightWidth, 240);

  // Pointer drag simulation on bottom resizer: dragging up increases height, dragging down decreases and clamps
  stateChanges.length = 0;
  bottomResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 2, clientX: 200, clientY: 600 });
  assert.equal(bottomResizer.dataset.dragging, 'true');

  // Move up by 120px => 204 + 120 = 324
  bottomResizer.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 200, clientY: 480 });
  assert.equal(manager.getState().bottomHeight, 324);
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '324');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '324px');

  // Move far up => clamps to 460
  bottomResizer.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 200, clientY: 100 });
  assert.equal(manager.getState().bottomHeight, 460);
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '460');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '460px');

  // Move far down => clamps to 140
  bottomResizer.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 200, clientY: 1000 });
  assert.equal(manager.getState().bottomHeight, 140);
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '140');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '140px');

  bottomResizer.dispatchEvent({ type: 'pointerup', pointerId: 2, clientX: 200, clientY: 1000 });
  assert.equal(bottomResizer.dataset.dragging, undefined);
  assert.equal(stateChanges.length, 1);
  assert.equal(stateChanges[0].bottomHeight, 140);
});

test('Home, End, ArrowLeft, and ArrowRight keyboard navigation updates aria-selected, roving tabIndex, and focus()', t => {
  const { doc, manager, right, bottom } = createDockFixture(t);

  const assertTabState = (tabEls, panelEls, activeName) => {
    for (const [name, tabEl] of tabEls.entries()) {
      const isSelected = name === activeName;
      assert.equal(tabEl.getAttribute('aria-selected'), String(isSelected), `${name} aria-selected`);
      assert.equal(tabEl.tabIndex, isSelected ? 0 : -1, `${name} tabIndex`);
      assert.equal(panelEls.get(name).hidden, !isSelected, `${name} panel hidden`);
    }
  };

  assertTabState(right.tabEls, right.panelEls, 'watchlist');

  // ArrowRight from first -> second
  right.tabEls.get('watchlist').dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(manager.getState().rightTab, 'screener');
  assertTabState(right.tabEls, right.panelEls, 'screener');
  assert.equal(right.tabEls.get('screener').focusCalls, 1);
  assert.equal(doc.activeElement, right.tabEls.get('screener'));

  // End jumps to last tab ('editor')
  right.tabEls.get('screener').dispatchEvent({ type: 'keydown', key: 'End' });
  assert.equal(manager.getState().rightTab, 'editor');
  assertTabState(right.tabEls, right.panelEls, 'editor');
  assert.equal(right.tabEls.get('editor').focusCalls, 1);
  assert.equal(doc.activeElement, right.tabEls.get('editor'));

  // ArrowRight from last wraps to first ('watchlist')
  right.tabEls.get('editor').dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(manager.getState().rightTab, 'watchlist');
  assertTabState(right.tabEls, right.panelEls, 'watchlist');
  assert.equal(right.tabEls.get('watchlist').focusCalls, 1);
  assert.equal(doc.activeElement, right.tabEls.get('watchlist'));

  // ArrowLeft from first wraps to last ('editor')
  right.tabEls.get('watchlist').dispatchEvent({ type: 'keydown', key: 'ArrowLeft' });
  assert.equal(manager.getState().rightTab, 'editor');
  assertTabState(right.tabEls, right.panelEls, 'editor');
  assert.equal(right.tabEls.get('editor').focusCalls, 2);

  // Home jumps back to first ('watchlist')
  right.tabEls.get('editor').dispatchEvent({ type: 'keydown', key: 'Home' });
  assert.equal(manager.getState().rightTab, 'watchlist');
  assertTabState(right.tabEls, right.panelEls, 'watchlist');
  assert.equal(right.tabEls.get('watchlist').focusCalls, 2);

  // Disabled tabs are skipped during keyboard navigation
  right.tabEls.get('screener').disabled = true;
  right.tabEls.get('watchlist').dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(manager.getState().rightTab, 'alerts');
  assert.equal(right.tabEls.get('alerts').focusCalls, 1);
  assert.equal(doc.activeElement, right.tabEls.get('alerts'));

  // Bottom dock keyboard navigation also updates roving tabindex, aria-selected, and focus()
  manager.applyState({ bottomOpen: true, bottomTab: 'depth' });
  bottom.tabEls.get('depth').dispatchEvent({ type: 'keydown', key: 'End' });
  assert.equal(manager.getState().bottomTab, 'logs');
  assertTabState(bottom.tabEls, bottom.panelEls, 'logs');
  assert.equal(bottom.tabEls.get('logs').focusCalls, 1);

  bottom.tabEls.get('logs').dispatchEvent({ type: 'keydown', key: 'ArrowLeft' });
  assert.equal(manager.getState().bottomTab, 'strategy-results');
  assertTabState(bottom.tabEls, bottom.panelEls, 'strategy-results');
  assert.equal(bottom.tabEls.get('strategy-results').focusCalls, 1);
});

test('invalid tab names and out-of-range or non-finite dimensions in persisted applyState fall back gracefully', t => {
  const { doc, manager, right, bottom, rightResizer, bottomResizer, stateChanges } = createDockFixture(t);

  // Establish known valid state first
  manager.applyState({
    rightOpen: true,
    rightTab: 'alerts',
    rightWidth: 400,
    bottomOpen: true,
    bottomTab: 'strategy-results',
    bottomHeight: 300,
  });
  stateChanges.length = 0;

  // Invalid tabs, non-boolean open flags, and non-finite dimensions preserve previous valid values
  const afterGarbage = manager.applyState({
    rightOpen: 'yes',
    rightTab: 'does-not-exist',
    rightWidth: Number.NaN,
    bottomOpen: 123,
    bottomTab: null,
    bottomHeight: 'bad-height',
  }, { silent: true });

  assert.deepEqual(afterGarbage, {
    rightOpen: true,
    rightTab: 'alerts',
    rightWidth: 400,
    bottomOpen: true,
    bottomTab: 'strategy-results',
    bottomHeight: 300,
  });
  assert.equal(stateChanges.length, 0);
  assert.equal(right.tabEls.get('alerts').getAttribute('aria-selected'), 'true');
  assert.equal(bottom.tabEls.get('strategy-results').getAttribute('aria-selected'), 'true');
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '400');
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '300');

  // Out-of-range and Infinity dimensions in persisted payload fall back safely without throwing
  const afterOutOfRange = manager.applyState({
    rightTab: 42,
    rightWidth: -999,
    bottomTab: 'invalid-bottom-tab',
    bottomHeight: 99999,
  }, { silent: true });

  assert.deepEqual(afterOutOfRange, {
    rightOpen: true,
    rightTab: 'alerts',
    rightWidth: 240,
    bottomOpen: true,
    bottomTab: 'strategy-results',
    bottomHeight: 460,
  });
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '240px');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '460px');

  // Undefined or Infinity dimensions keep current clamped values
  const afterInfinity = manager.applyState({
    rightWidth: Infinity,
    bottomHeight: -Infinity,
  });
  assert.equal(afterInfinity.rightWidth, 240);
  assert.equal(afterInfinity.bottomHeight, 460);

  // Null/undefined payload does not throw
  assert.doesNotThrow(() => manager.applyState(undefined));
});
