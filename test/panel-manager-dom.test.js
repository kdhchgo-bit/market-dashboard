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

function matchesSimpleSelector(el, selectorPart) {
  let rest = selectorPart.trim();
  if (!rest) return false;

  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[1].length);
  }

  while (rest.length > 0) {
    if (rest.startsWith(':not(')) {
      const closeIdx = rest.indexOf(')');
      if (closeIdx === -1) return false;
      const inner = rest.slice(5, closeIdx);
      if (matchesSimpleSelector(el, inner)) return false;
      rest = rest.slice(closeIdx + 1);
    } else if (rest[0] === '.') {
      const classMatch = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!classMatch || !el.classList.contains(classMatch[1])) return false;
      rest = rest.slice(classMatch[0].length);
    } else if (rest[0] === '[') {
      const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
      if (!attrMatch) return false;
      const [, attr, expected] = attrMatch;
      let hasAttr = el.hasAttribute(attr);
      let actual = el.getAttribute(attr);
      if (!hasAttr && attr.startsWith('data-')) {
        const dsKey = toDatasetKey(attr);
        if (Object.hasOwn(el.dataset, dsKey)) {
          hasAttr = true;
          actual = String(el.dataset[dsKey]);
        }
      }
      if (!hasAttr) return false;
      if (expected !== undefined && actual !== expected) return false;
      rest = rest.slice(attrMatch[0].length);
    } else {
      return false;
    }
  }

  return true;
}

function matchesSingleSelector(el, selector) {
  const parts = selector.trim().split(/\s+/);
  let current = el;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (!current) return false;
    if (i === parts.length - 1) {
      if (!matchesSimpleSelector(current, parts[i])) return false;
      current = current.parentNode;
    } else {
      while (current && !matchesSimpleSelector(current, parts[i])) {
        current = current.parentNode;
      }
      if (!current) return false;
      current = current.parentNode;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  return selector
    .split(',')
    .some(sel => matchesSingleSelector(el, sel));
}

function createFakeDom() {
  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    add(...tokens) {
      for (const token of tokens) {
        if (token) this._set.add(token);
      }
    }
    remove(...tokens) {
      for (const token of tokens) {
        this._set.delete(token);
      }
    }
    contains(token) {
      return this._set.has(token);
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName || '').toUpperCase();
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = createFakeStyle();
      this.classList = new FakeClassList();
      this.hidden = false;
      this.disabled = false;
      this.tabIndex = 0;
      this.isContentEditable = false;
      this.type = '';
      this.focusCalls = 0;
      this._listeners = new Map();
      this._capturedPointers = new Set();
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'type') this.type = str;
      if (name.startsWith('data-')) {
        this.dataset[toDatasetKey(name)] = str;
      }
    }

    getAttribute(name) {
      if (this.attributes.has(name)) return this.attributes.get(name);
      if (name.startsWith('data-')) {
        const key = toDatasetKey(name);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    }

    hasAttribute(name) {
      if (this.attributes.has(name)) return true;
      if (name.startsWith('data-')) {
        return Object.hasOwn(this.dataset, toDatasetKey(name));
      }
      return false;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'type') this.type = '';
    }

    appendChild(node) {
      if (!node) return node;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
      return node;
    }

    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx === -1) return node;
      this.children.splice(idx, 1);
      node.parentNode = null;
      return node;
    }

    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const matches = [];
      const walk = node => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) matches.push(child);
          walk(child);
        }
      };
      walk(this);
      return matches;
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    }

    listenerCount(type) {
      if (type) return (this._listeners.get(type) || []).length;
      let total = 0;
      for (const list of this._listeners.values()) total += list.length;
      return total;
    }

    dispatchEvent(event) {
      event.target ??= this;
      event.defaultPrevented ??= false;
      event.preventDefault ??= () => {
        event.defaultPrevented = true;
      };
      let cur = this;
      while (cur) {
        const handlers = [...(cur._listeners.get(event.type) || [])];
        for (const fn of handlers) fn.call(cur, event);
        cur = cur.parentNode;
      }
      return !event.defaultPrevented;
    }

    setPointerCapture(pointerId) {
      this._capturedPointers.add(pointerId);
    }

    hasPointerCapture(pointerId) {
      return this._capturedPointers.has(pointerId);
    }

    releasePointerCapture(pointerId) {
      this._capturedPointers.delete(pointerId);
    }

    focus() {
      this.focusCalls += 1;
      this.ownerDocument.activeElement = this;
    }
  }

  const doc = {
    activeElement: null,
    documentElement: { style: createFakeStyle() },
    createElement(tagName) {
      return new FakeElement(tagName, doc);
    },
  };
  return doc;
}

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    setCalls: 0,
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      this.setCalls += 1;
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
  };
}

function createPanelFixture(t, options = {}) {
  const prevDocument = globalThis.document;
  const doc = createFakeDom();
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prevDocument;
  });

  function buildDock(tabs, { embedResizer = false } = {}) {
    const dock = doc.createElement('aside');
    const head = doc.createElement('div');
    head.classList.add('dock-head');
    const tablist = doc.createElement('div');
    tablist.setAttribute('role', 'tablist');
    const headCloseBtn = doc.createElement('button');
    headCloseBtn.setAttribute('data-close', '');
    const explicitCloseBtn = doc.createElement('button');
    explicitCloseBtn.setAttribute('data-dock-close', '');
    head.appendChild(tablist);
    head.appendChild(headCloseBtn);
    dock.appendChild(head);
    dock.appendChild(explicitCloseBtn);

    const tabEls = new Map();
    const tabLabels = new Map();
    const panelEls = new Map();
    for (const tabName of tabs) {
      const tab = doc.createElement('button');
      tab.setAttribute('role', 'tab');
      tab.dataset.tab = tabName;
      const label = doc.createElement('span');
      tab.appendChild(label);
      tablist.appendChild(tab);
      tabEls.set(tabName, tab);
      tabLabels.set(tabName, label);

      const panel = doc.createElement('section');
      panel.setAttribute('role', 'tabpanel');
      panel.dataset.panel = tabName;
      dock.appendChild(panel);
      panelEls.set(tabName, panel);
    }

    let embeddedResizer = null;
    if (embedResizer) {
      embeddedResizer = doc.createElement('div');
      dock.appendChild(embeddedResizer);
    }

    return {
      dock,
      head,
      tablist,
      headCloseBtn,
      explicitCloseBtn,
      tabEls,
      tabLabels,
      panelEls,
      embeddedResizer,
    };
  }

  const right = buildDock(['watchlist', 'screener', 'alerts', 'editor'], {
    embedResizer: Boolean(options.embedRightResizer),
  });
  const bottom = buildDock(['depth', 'order-history', 'strategy-results', 'logs'], {
    embedResizer: Boolean(options.embedBottomResizer),
  });
  const rightResizer = right.embeddedResizer ?? doc.createElement('div');
  const bottomResizer = bottom.embeddedResizer ?? doc.createElement('div');
  const rightToggle = doc.createElement('button');
  const bottomToggle = doc.createElement('button');

  const tabEvents = [];
  const stateChanges = [];
  const manager = createPanelManager({
    rightDock: right.dock,
    bottomDock: bottom.dock,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    onTabActive(evt) {
      tabEvents.push(evt);
      options.onTabActive?.(evt);
    },
    onStateChange(next) {
      stateChanges.push(next);
      options.onStateChange?.(next);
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
    tabEvents,
    stateChanges,
  };
}

test('createPanelManager initializes default state, DOM attributes, CSS vars, and active tab callbacks', t => {
  const {
    doc,
    manager,
    right,
    bottom,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    tabEvents,
    stateChanges,
  } = createPanelFixture(t);

  const initial = manager.getState();
  assert.deepEqual(initial, {
    rightOpen: true,
    rightTab: 'watchlist',
    rightWidth: 340,
    bottomOpen: false,
    bottomTab: 'depth',
    bottomHeight: 220,
  });

  // getState returns a defensive copy
  initial.rightWidth = 999;
  assert.equal(manager.getState().rightWidth, 340);

  // Initial render does not fire onStateChange, only activates open dock tab
  assert.equal(stateChanges.length, 0);
  assert.deepEqual(tabEvents, [{ dock: 'right', tab: 'watchlist', active: true }]);

  // Right dock initial DOM
  assert.equal(right.dock.hidden, false);
  assert.equal(right.dock.style.width, '340px');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '340px');
  assert.equal(rightToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(rightResizer.hidden, false);
  assert.equal(rightResizer.getAttribute('aria-valuemin'), '240');
  assert.equal(rightResizer.getAttribute('aria-valuemax'), '560');
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '340');
  assert.equal(right.tabEls.get('watchlist').getAttribute('aria-selected'), 'true');
  assert.equal(right.tabEls.get('watchlist').tabIndex, 0);
  assert.equal(right.panelEls.get('watchlist').hidden, false);
  assert.equal(right.tabEls.get('screener').getAttribute('aria-selected'), 'false');
  assert.equal(right.tabEls.get('screener').tabIndex, -1);
  assert.equal(right.panelEls.get('screener').hidden, true);

  // Bottom dock initial DOM
  assert.equal(bottom.dock.hidden, true);
  assert.equal(bottom.dock.style.height, '220px');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '220px');
  assert.equal(bottomToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(bottomResizer.hidden, true);
  assert.equal(bottomResizer.getAttribute('aria-valuemin'), '140');
  assert.equal(bottomResizer.getAttribute('aria-valuemax'), '460');
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '220');
  assert.equal(bottom.tabEls.get('depth').getAttribute('aria-selected'), 'true');
  assert.equal(bottom.panelEls.get('depth').hidden, false);

  // Embedded resizer keeps its hidden flag unmanaged and empty config does not throw
  const embedded = createPanelFixture(t, { embedBottomResizer: true });
  assert.equal(embedded.bottomResizer.hidden, false);
  assert.doesNotThrow(() => {
    const bare = createPanelManager();
    assert.equal(bare.getState().rightOpen, true);
    bare.destroy();
  });
});

test('right and bottom dock open/close/toggle, close buttons, Escape handling, and focus restoration', t => {
  const {
    doc,
    manager,
    right,
    bottom,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    tabEvents,
    stateChanges,
  } = createPanelFixture(t);

  tabEvents.length = 0;

  // Toggle right closed via API, then open via toggle button click
  const closedRight = manager.toggleRight();
  assert.equal(closedRight.rightOpen, false);
  assert.equal(right.dock.hidden, true);
  assert.equal(rightResizer.hidden, true);
  assert.equal(rightToggle.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(tabEvents, [{ dock: 'right', tab: 'watchlist', active: false }]);

  rightToggle.dispatchEvent({ type: 'click' });
  assert.equal(manager.getState().rightOpen, true);
  assert.equal(right.dock.hidden, false);
  assert.equal(rightResizer.hidden, false);
  assert.equal(rightToggle.getAttribute('aria-expanded'), 'true');

  // Toggle bottom open via explicit boolean and toggle button click
  manager.toggleBottom(true);
  assert.equal(manager.getState().bottomOpen, true);
  assert.equal(bottom.dock.hidden, false);
  assert.equal(bottomResizer.hidden, false);
  assert.equal(bottomToggle.getAttribute('aria-expanded'), 'true');

  bottomToggle.dispatchEvent({ type: 'click' });
  assert.equal(manager.getState().bottomOpen, false);
  assert.equal(bottom.dock.hidden, true);
  assert.equal(bottomResizer.hidden, true);
  assert.equal(bottomToggle.getAttribute('aria-expanded'), 'false');

  // Close buttons inside dock ([data-dock-close] and .dock-head [data-close]) close and focus toggle
  right.explicitCloseBtn.dispatchEvent({ type: 'click' });
  assert.equal(manager.getState().rightOpen, false);
  assert.equal(doc.activeElement, rightToggle);

  manager.toggleBottom(true);
  bottom.headCloseBtn.dispatchEvent({ type: 'click' });
  assert.equal(manager.getState().bottomOpen, false);
  assert.equal(doc.activeElement, bottomToggle);

  // Escape inside text inputs / textarea / select / contenteditable does not close dock
  manager.toggleRight(true);
  const textInput = doc.createElement('input');
  textInput.setAttribute('type', 'text');
  const textarea = doc.createElement('textarea');
  const select = doc.createElement('select');
  const editableHost = doc.createElement('div');
  editableHost.setAttribute('contenteditable', 'true');
  const editableChild = doc.createElement('span');
  editableHost.appendChild(editableChild);
  const checkbox = doc.createElement('input');
  checkbox.setAttribute('type', 'checkbox');
  right.panelEls.get('watchlist').appendChild(textInput);
  right.panelEls.get('watchlist').appendChild(textarea);
  right.panelEls.get('watchlist').appendChild(select);
  right.panelEls.get('watchlist').appendChild(editableHost);
  right.panelEls.get('watchlist').appendChild(checkbox);

  for (const field of [textInput, textarea, select, editableChild]) {
    field.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(manager.getState().rightOpen, true);
  }

  // Non-text input (checkbox) allows Escape to close dock and focus toggle
  checkbox.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(manager.getState().rightOpen, false);
  assert.equal(doc.activeElement, rightToggle);

  // Programmatic close restores focus to toggle when activeElement is inside the dock
  manager.toggleBottom(true);
  const innerButton = doc.createElement('button');
  bottom.panelEls.get('depth').appendChild(innerButton);
  innerButton.focus();
  assert.equal(doc.activeElement, innerButton);
  const beforeCount = stateChanges.length;
  manager.toggleBottom(false);
  assert.equal(stateChanges.length, beforeCount + 1);
  assert.equal(doc.activeElement, bottomToggle);
});

test('tab switching via API, tab click (including nested label), keyboard arrows, and invalid tab guard', t => {
  const {
    doc,
    manager,
    right,
    bottom,
    tabEvents,
    stateChanges,
  } = createPanelFixture(t);

  // Clicking a nested child inside a closed bottom dock tab opens the dock and selects the tab
  tabEvents.length = 0;
  bottom.tabLabels.get('order-history').dispatchEvent({ type: 'click' });
  assert.equal(manager.getState().bottomOpen, true);
  assert.equal(manager.getState().bottomTab, 'order-history');
  assert.equal(bottom.dock.hidden, false);
  assert.equal(bottom.tabEls.get('order-history').getAttribute('aria-selected'), 'true');
  assert.equal(bottom.panelEls.get('order-history').hidden, false);
  assert.equal(bottom.panelEls.get('depth').hidden, true);
  assert.deepEqual(tabEvents, [{ dock: 'bottom', tab: 'order-history', active: true }]);

  // Switching between open tabs emits deactivate then activate
  tabEvents.length = 0;
  manager.openBottomTab('logs');
  assert.deepEqual(tabEvents, [
    { dock: 'bottom', tab: 'order-history', active: false },
    { dock: 'bottom', tab: 'logs', active: true },
  ]);

  // API openRightTab opens right dock if closed and activates requested tab
  manager.toggleRight(false);
  tabEvents.length = 0;
  manager.openRightTab('editor');
  assert.equal(manager.getState().rightOpen, true);
  assert.equal(manager.getState().rightTab, 'editor');
  assert.deepEqual(tabEvents, [{ dock: 'right', tab: 'editor', active: true }]);

  // Invalid tabs are ignored without emitting state changes
  const prevStateCount = stateChanges.length;
  assert.equal(manager.openRightTab('unknown').rightTab, 'editor');
  assert.equal(manager.openBottomTab('unknown').bottomTab, 'logs');
  assert.equal(stateChanges.length, prevStateCount);

  // Keyboard navigation skips disabled/hidden tabs and wraps around
  right.tabEls.get('screener').disabled = true;
  right.tabEls.get('watchlist').dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(manager.getState().rightTab, 'alerts');
  assert.equal(doc.activeElement, right.tabEls.get('alerts'));

  right.tabEls.get('alerts').dispatchEvent({ type: 'keydown', key: 'End' });
  assert.equal(manager.getState().rightTab, 'editor');
  right.tabEls.get('editor').dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(manager.getState().rightTab, 'watchlist');
  right.tabEls.get('watchlist').dispatchEvent({ type: 'keydown', key: 'ArrowLeft' });
  assert.equal(manager.getState().rightTab, 'editor');
  right.tabEls.get('editor').dispatchEvent({ type: 'keydown', key: 'Home' });
  assert.equal(manager.getState().rightTab, 'watchlist');
});

test('width and height clamping via applyState and keyboard resizer controls', t => {
  const {
    doc,
    manager,
    right,
    bottom,
    rightResizer,
    bottomResizer,
  } = createPanelFixture(t);

  // Clamp below minimum and above maximum, plus rounding
  const low = manager.applyState({ rightWidth: 100, bottomHeight: 20 });
  assert.equal(low.rightWidth, 240);
  assert.equal(low.bottomHeight, 140);
  assert.equal(right.dock.style.width, '240px');
  assert.equal(bottom.dock.style.height, '140px');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '240px');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '140px');

  const high = manager.applyState({ rightWidth: 999, bottomHeight: 888 });
  assert.equal(high.rightWidth, 560);
  assert.equal(high.bottomHeight, 460);

  const rounded = manager.applyState({ rightWidth: 349.6, bottomHeight: 250.4 });
  assert.equal(rounded.rightWidth, 350);
  assert.equal(rounded.bottomHeight, 250);

  // Non-finite values preserve current valid dimensions
  const kept = manager.applyState({ rightWidth: Number.NaN, bottomHeight: Infinity });
  assert.equal(kept.rightWidth, 350);
  assert.equal(kept.bottomHeight, 250);

  // Keyboard resizer steps: 12px normal, 32px with shiftKey, clamped to bounds
  rightResizer.dispatchEvent({ type: 'keydown', key: 'ArrowLeft' });
  assert.equal(manager.getState().rightWidth, 362);
  rightResizer.dispatchEvent({ type: 'keydown', key: 'ArrowRight', shiftKey: true });
  assert.equal(manager.getState().rightWidth, 330);

  bottomResizer.dispatchEvent({ type: 'keydown', key: 'ArrowUp', shiftKey: true });
  assert.equal(manager.getState().bottomHeight, 282);
  bottomResizer.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
  assert.equal(manager.getState().bottomHeight, 270);
});

test('pointer resizer drag behavior updates DOM live, clamps, handles pointercancel/wrong button, and emits on release', t => {
  const {
    doc,
    manager,
    right,
    bottom,
    rightResizer,
    bottomResizer,
    stateChanges,
  } = createPanelFixture(t);

  // Non-primary mouse button is ignored
  rightResizer.dispatchEvent({ type: 'pointerdown', button: 2, pointerId: 9, clientX: 500, clientY: 100 });
  assert.equal(rightResizer.dataset.dragging, undefined);
  assert.equal(rightResizer.hasPointerCapture(9), false);

  // Right resizer drag: pointermove updates width/CSS/ARIA without firing onStateChange until pointerup
  stateChanges.length = 0;
  rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, clientX: 500, clientY: 100 });
  assert.equal(rightResizer.dataset.dragging, 'true');
  assert.equal(rightResizer.hasPointerCapture(1), true);

  // Mismatched pointerId is ignored
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 99, clientX: 300, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 340);

  // Drag left by 80px => 340 + 80 = 420
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 420, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 420);
  assert.equal(right.dock.style.width, '420px');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '420px');
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '420');
  assert.equal(stateChanges.length, 0);

  // Drag past max => clamps to 560; drag past min => clamps to 240
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 100, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 560);
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 900, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 240);

  rightResizer.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 900, clientY: 100 });
  assert.equal(rightResizer.dataset.dragging, undefined);
  assert.equal(rightResizer.hasPointerCapture(1), false);
  assert.equal(stateChanges.length, 1);
  assert.equal(stateChanges[0].rightWidth, 240);

  // Bottom resizer drag with pointercancel
  stateChanges.length = 0;
  bottomResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 2, clientX: 200, clientY: 600 });
  assert.equal(bottomResizer.dataset.dragging, 'true');
  assert.equal(bottomResizer.hasPointerCapture(2), true);

  // Drag up by 110px => 220 + 110 = 330
  bottomResizer.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 200, clientY: 490 });
  assert.equal(manager.getState().bottomHeight, 330);
  assert.equal(bottom.dock.style.height, '330px');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '330px');
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '330');
  assert.equal(stateChanges.length, 0);

  bottomResizer.dispatchEvent({ type: 'pointercancel', pointerId: 2, clientX: 200, clientY: 490 });
  assert.equal(bottomResizer.dataset.dragging, undefined);
  assert.equal(bottomResizer.hasPointerCapture(2), false);
  assert.equal(stateChanges.length, 1);
  assert.equal(stateChanges[0].bottomHeight, 330);
});

test('persists state changes to storage and restores clamped/validated state silently', t => {
  const storageKey = 'market-desk.panel-state';
  const storage = createMemoryStorage();

  const first = createPanelFixture(t, {
    onStateChange(next) {
      storage.setItem(storageKey, JSON.stringify(next));
    },
  });

  // Mutations via API and pointer drag persist to storage
  first.manager.openRightTab('alerts');
  first.manager.openBottomTab('strategy-results');
  first.rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 4, clientX: 400, clientY: 50 });
  first.rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 4, clientX: 300, clientY: 50 });
  first.rightResizer.dispatchEvent({ type: 'pointerup', pointerId: 4, clientX: 300, clientY: 50 });

  assert.equal(storage.setCalls, 3);
  const saved = JSON.parse(storage.getItem(storageKey));
  assert.deepEqual(saved, {
    rightOpen: true,
    rightTab: 'alerts',
    rightWidth: 440,
    bottomOpen: true,
    bottomTab: 'strategy-results',
    bottomHeight: 220,
  });

  // Restore into a fresh panel manager instance silently (does not rewrite storage)
  const callsBeforeRestore = storage.setCalls;
  const second = createPanelFixture(t, {
    onStateChange(next) {
      storage.setItem(storageKey, JSON.stringify(next));
    },
  });
  const restored = second.manager.applyState(JSON.parse(storage.getItem(storageKey)), { silent: true });
  assert.deepEqual(restored, saved);
  assert.equal(storage.setCalls, callsBeforeRestore);
  assert.equal(second.right.dock.style.width, '440px');
  assert.equal(second.right.tabEls.get('alerts').getAttribute('aria-selected'), 'true');
  assert.equal(second.bottom.dock.hidden, false);
  assert.equal(second.bottom.tabEls.get('strategy-results').getAttribute('aria-selected'), 'true');

  // Corrupted persisted payload values are clamped/sanitized on restore
  const corrupted = second.manager.applyState({
    rightOpen: 'bad',
    rightTab: 'invalid-tab',
    rightWidth: 9999,
    bottomOpen: false,
    bottomTab: null,
    bottomHeight: 10,
  }, { silent: true });
  assert.deepEqual(corrupted, {
    rightOpen: true,
    rightTab: 'alerts',
    rightWidth: 560,
    bottomOpen: false,
    bottomTab: 'strategy-results',
    bottomHeight: 140,
  });
});

test('destroy() removes all DOM listeners, stops future mutations/callbacks, and is idempotent', t => {
  const {
    manager,
    right,
    bottom,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    tabEvents,
    stateChanges,
  } = createPanelFixture(t);

  assert.equal(right.dock.listenerCount(), 2);
  assert.equal(bottom.dock.listenerCount(), 2);
  assert.equal(rightResizer.listenerCount(), 5);
  assert.equal(bottomResizer.listenerCount(), 5);
  assert.equal(rightToggle.listenerCount(), 1);
  assert.equal(bottomToggle.listenerCount(), 1);

  const snapshotBeforeDestroy = manager.getState();
  tabEvents.length = 0;
  stateChanges.length = 0;

  manager.destroy();
  // Calling destroy a second time is safe
  assert.doesNotThrow(() => manager.destroy());

  assert.equal(right.dock.listenerCount(), 0);
  assert.equal(bottom.dock.listenerCount(), 0);
  assert.equal(rightResizer.listenerCount(), 0);
  assert.equal(bottomResizer.listenerCount(), 0);
  assert.equal(rightToggle.listenerCount(), 0);
  assert.equal(bottomToggle.listenerCount(), 0);

  // Dispatching DOM events after destroy does not mutate state or trigger callbacks
  rightToggle.dispatchEvent({ type: 'click' });
  bottomToggle.dispatchEvent({ type: 'click' });
  right.tabEls.get('screener').dispatchEvent({ type: 'click' });
  bottom.tabEls.get('logs').dispatchEvent({ type: 'click' });
  right.dock.dispatchEvent({ type: 'keydown', key: 'Escape' });
  rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, clientX: 500, clientY: 100 });
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 400, clientY: 100 });
  rightResizer.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 400, clientY: 100 });
  bottomResizer.dispatchEvent({ type: 'keydown', key: 'ArrowUp' });

  assert.deepEqual(manager.getState(), snapshotBeforeDestroy);
  assert.equal(stateChanges.length, 0);
  assert.equal(tabEvents.length, 0);
});
