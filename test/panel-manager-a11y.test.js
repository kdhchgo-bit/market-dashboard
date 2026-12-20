import test from 'node:test';
import assert from 'node:assert/strict';
import { createPanelManager } from '../src/panel-manager.js';

function createFakeStyle() {
  const props = new Map();
  return {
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

function matchesSimpleSelector(el, part) {
  let rest = part.trim();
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
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
      if (!m) return false;
      const [, attr, expected] = m;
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
      rest = rest.slice(m[0].length);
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
    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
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
    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName || '').toUpperCase();
      this.nodeType = 1;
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

    append(...nodes) {
      for (const node of nodes) this.appendChild(node);
    }

    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    focus() {
      this.ownerDocument.activeElement = this;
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

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target ?? this,
        currentTarget: this,
        key: event.key,
        altKey: Boolean(event.altKey),
        ctrlKey: Boolean(event.ctrlKey),
        metaKey: Boolean(event.metaKey),
        shiftKey: Boolean(event.shiftKey),
        button: event.button,
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        defaultPrevented: false,
        stopPropagationCalled: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.stopPropagationCalled = true;
        },
        ...event,
      };
      if (!evt.target) evt.target = this;

      let node = evt.target;
      while (node) {
        evt.currentTarget = node;
        const handlers = node._listeners.get(evt.type);
        if (handlers) {
          for (const handler of [...handlers]) {
            handler(evt);
          }
        }
        if (evt.stopPropagationCalled) break;
        node = node.parentNode;
      }
      return !evt.defaultPrevented;
    }

    matches(selector) {
      return matchesSelector(this, selector);
    }

    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const result = [];
      const visit = node => {
        for (const child of node.children) {
          if (child.nodeType === 1 && child.matches(selector)) {
            result.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return result;
    }
  }

  const doc = {
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  return doc;
}

function buildFixtures(doc) {
  const rightDock = doc.createElement('aside');
  const rightTablist = doc.createElement('div');
  rightTablist.setAttribute('role', 'tablist');
  const rightTabs = ['watchlist', 'screener', 'alerts', 'editor'].map(name => {
    const btn = doc.createElement('button');
    btn.setAttribute('role', 'tab');
    btn.dataset.tab = name;
    rightTablist.appendChild(btn);
    return btn;
  });
  const rightPanels = ['watchlist', 'screener', 'alerts', 'editor'].map(name => {
    const panel = doc.createElement('div');
    panel.setAttribute('role', 'tabpanel');
    panel.dataset.panel = name;
    return panel;
  });
  rightDock.append(rightTablist, ...rightPanels);

  const bottomDock = doc.createElement('section');
  const bottomTablist = doc.createElement('div');
  bottomTablist.setAttribute('role', 'tablist');
  const bottomTabs = ['depth', 'order-history', 'strategy-results', 'logs'].map(name => {
    const btn = doc.createElement('button');
    btn.setAttribute('role', 'tab');
    btn.dataset.tab = name;
    bottomTablist.appendChild(btn);
    return btn;
  });
  const bottomPanels = ['depth', 'order-history', 'strategy-results', 'logs'].map(name => {
    const panel = doc.createElement('div');
    panel.setAttribute('role', 'tabpanel');
    panel.dataset.panel = name;
    return panel;
  });
  bottomDock.append(bottomTablist, ...bottomPanels);

  const rightResizer = doc.createElement('div');
  const bottomResizer = doc.createElement('div');
  const rightToggle = doc.createElement('button');
  const bottomToggle = doc.createElement('button');
  const outsideButton = doc.createElement('button');

  doc.body.append(rightDock, bottomDock, rightResizer, bottomResizer, rightToggle, bottomToggle, outsideButton);

  return {
    rightDock,
    rightTablist,
    rightTabs,
    rightPanels,
    bottomDock,
    bottomTablist,
    bottomTabs,
    bottomPanels,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    outsideButton,
  };
}

function withFakeDoc(fn) {
  const prevDocument = globalThis.document;
  const doc = createFakeDom();
  globalThis.document = doc;
  try {
    return fn(doc);
  } finally {
    globalThis.document = prevDocument;
  }
}

function keydown(target, key, extras = {}) {
  return target.dispatchEvent({ type: 'keydown', target, key, ...extras });
}

test('roving tablist keyboard navigation wraps around and updates selection, tabIndex, activation, and focus on right and bottom docks', () => {
  withFakeDoc(doc => {
    const fx = buildFixtures(doc);
    const transitions = [];
    const manager = createPanelManager({
      rightDock: fx.rightDock,
      bottomDock: fx.bottomDock,
      rightResizer: fx.rightResizer,
      bottomResizer: fx.bottomResizer,
      rightToggle: fx.rightToggle,
      bottomToggle: fx.bottomToggle,
      onTabActive: evt => transitions.push(evt),
    });

    try {
      // Initial right tab: watchlist (index 0)
      assert.equal(fx.rightTabs[0].getAttribute('aria-selected'), 'true');
      assert.equal(fx.rightTabs[0].tabIndex, 0);
      assert.equal(fx.rightTabs[1].getAttribute('aria-selected'), 'false');
      assert.equal(fx.rightTabs[1].tabIndex, -1);

      // ArrowRight from first -> second
      fx.rightTabs[0].focus();
      const notPrevented1 = keydown(fx.rightTabs[0], 'ArrowRight');
      assert.equal(notPrevented1, false);
      assert.equal(manager.getState().rightTab, 'screener');
      assert.equal(doc.activeElement, fx.rightTabs[1]);
      assert.equal(fx.rightTabs[0].getAttribute('aria-selected'), 'false');
      assert.equal(fx.rightTabs[0].tabIndex, -1);
      assert.equal(fx.rightTabs[1].getAttribute('aria-selected'), 'true');
      assert.equal(fx.rightTabs[1].tabIndex, 0);
      assert.equal(fx.rightPanels[0].hidden, true);
      assert.equal(fx.rightPanels[1].hidden, false);

      // End -> last (editor, index 3)
      keydown(fx.rightTabs[1], 'End');
      assert.equal(manager.getState().rightTab, 'editor');
      assert.equal(doc.activeElement, fx.rightTabs[3]);
      assert.equal(fx.rightTabs[3].getAttribute('aria-selected'), 'true');
      assert.equal(fx.rightTabs[3].tabIndex, 0);

      // ArrowRight from last -> wraps to first (watchlist, index 0)
      keydown(fx.rightTabs[3], 'ArrowRight');
      assert.equal(manager.getState().rightTab, 'watchlist');
      assert.equal(doc.activeElement, fx.rightTabs[0]);
      assert.equal(fx.rightTabs[0].getAttribute('aria-selected'), 'true');
      assert.equal(fx.rightTabs[0].tabIndex, 0);
      assert.equal(fx.rightTabs[3].getAttribute('aria-selected'), 'false');
      assert.equal(fx.rightTabs[3].tabIndex, -1);

      // ArrowLeft from first -> wraps to last (editor, index 3)
      keydown(fx.rightTabs[0], 'ArrowLeft');
      assert.equal(manager.getState().rightTab, 'editor');
      assert.equal(doc.activeElement, fx.rightTabs[3]);
      assert.equal(fx.rightTabs[3].getAttribute('aria-selected'), 'true');
      assert.equal(fx.rightTabs[3].tabIndex, 0);

      // Home -> first (watchlist, index 0)
      keydown(fx.rightTabs[3], 'Home');
      assert.equal(manager.getState().rightTab, 'watchlist');
      assert.equal(doc.activeElement, fx.rightTabs[0]);

      // Modifier keys must not trigger roving tab navigation
      keydown(fx.rightTabs[0], 'ArrowRight', { ctrlKey: true });
      assert.equal(manager.getState().rightTab, 'watchlist');
      assert.equal(doc.activeElement, fx.rightTabs[0]);
      keydown(fx.rightTabs[0], 'ArrowRight', { altKey: true });
      assert.equal(manager.getState().rightTab, 'watchlist');
      keydown(fx.rightTabs[0], 'ArrowRight', { metaKey: true });
      assert.equal(manager.getState().rightTab, 'watchlist');

      // Disabled or hidden tabs are skipped during roving navigation
      fx.rightTabs[1].disabled = true;
      keydown(fx.rightTabs[0], 'ArrowRight');
      assert.equal(manager.getState().rightTab, 'alerts');
      assert.equal(doc.activeElement, fx.rightTabs[2]);
      fx.rightTabs[1].disabled = false;

      // Bottom dock roving tablist navigation
      manager.toggleBottom(true);
      assert.equal(manager.getState().bottomTab, 'depth');
      fx.bottomTabs[0].focus();

      // ArrowLeft from first -> wraps to last (logs, index 3)
      const notPreventedBottom = keydown(fx.bottomTabs[0], 'ArrowLeft');
      assert.equal(notPreventedBottom, false);
      assert.equal(manager.getState().bottomTab, 'logs');
      assert.equal(doc.activeElement, fx.bottomTabs[3]);
      assert.equal(fx.bottomTabs[3].getAttribute('aria-selected'), 'true');
      assert.equal(fx.bottomTabs[3].tabIndex, 0);
      assert.equal(fx.bottomTabs[0].getAttribute('aria-selected'), 'false');
      assert.equal(fx.bottomTabs[0].tabIndex, -1);

      // ArrowRight from last -> wraps to first (depth, index 0)
      keydown(fx.bottomTabs[3], 'ArrowRight');
      assert.equal(manager.getState().bottomTab, 'depth');
      assert.equal(doc.activeElement, fx.bottomTabs[0]);

      // End -> logs, Home -> depth, ArrowRight -> order-history
      keydown(fx.bottomTabs[0], 'End');
      assert.equal(manager.getState().bottomTab, 'logs');
      assert.equal(doc.activeElement, fx.bottomTabs[3]);

      keydown(fx.bottomTabs[3], 'Home');
      assert.equal(manager.getState().bottomTab, 'depth');
      assert.equal(doc.activeElement, fx.bottomTabs[0]);

      keydown(fx.bottomTabs[0], 'ArrowRight');
      assert.equal(manager.getState().bottomTab, 'order-history');
      assert.equal(doc.activeElement, fx.bottomTabs[1]);
      assert.equal(fx.bottomTabs[1].getAttribute('aria-selected'), 'true');
      assert.equal(fx.bottomTabs[1].tabIndex, 0);
      assert.equal(fx.bottomPanels[1].hidden, false);

      assert.ok(transitions.some(t => t.dock === 'right' && t.tab === 'screener' && t.active === true));
      assert.ok(transitions.some(t => t.dock === 'bottom' && t.tab === 'order-history' && t.active === true));
    } finally {
      manager.destroy();
    }
  });
});

test('Escape closes dock on non-text controls and stays open inside text inputs, select, textarea, and contenteditable children', () => {
  withFakeDoc(doc => {
    const fx = buildFixtures(doc);

    const checkbox = doc.createElement('input');
    checkbox.setAttribute('type', 'checkbox');
    const radio = doc.createElement('input');
    radio.setAttribute('type', 'radio');
    const button = doc.createElement('button');

    const textInput = doc.createElement('input');
    textInput.setAttribute('type', 'text');
    const defaultInput = doc.createElement('input');
    const numberInput = doc.createElement('input');
    numberInput.setAttribute('type', 'number');
    const select = doc.createElement('select');
    const textarea = doc.createElement('textarea');

    const editableRoot = doc.createElement('div');
    editableRoot.setAttribute('contenteditable', 'true');
    const editableChild = doc.createElement('span');
    editableRoot.appendChild(editableChild);

    const nonEditableRoot = doc.createElement('div');
    nonEditableRoot.setAttribute('contenteditable', 'false');
    const nonEditableChild = doc.createElement('span');
    nonEditableRoot.appendChild(nonEditableChild);

    fx.rightPanels[0].append(
      checkbox,
      radio,
      button,
      textInput,
      defaultInput,
      numberInput,
      select,
      textarea,
      editableRoot,
      nonEditableRoot,
    );

    const bottomButton = doc.createElement('button');
    const bottomTextInput = doc.createElement('input');
    bottomTextInput.setAttribute('type', 'text');
    fx.bottomPanels[0].append(bottomButton, bottomTextInput);

    const manager = createPanelManager({
      rightDock: fx.rightDock,
      bottomDock: fx.bottomDock,
      rightResizer: fx.rightResizer,
      bottomResizer: fx.bottomResizer,
      rightToggle: fx.rightToggle,
      bottomToggle: fx.bottomToggle,
    });

    try {
      // Text inputs / select / textarea / contenteditable child keep dock open
      for (const el of [textInput, defaultInput, numberInput, select, textarea, editableChild]) {
        manager.toggleRight(true);
        el.focus();
        const notPrevented = keydown(el, 'Escape');
        assert.equal(notPrevented, true, `Escape should not preventDefault on ${el.tagName} type=${el.type}`);
        assert.equal(manager.getState().rightOpen, true, `Dock must stay open for ${el.tagName} type=${el.type}`);
        assert.equal(doc.activeElement, el);
      }

      // Non-text controls close the dock and restore focus to toggle
      for (const el of [checkbox, radio, button, nonEditableChild]) {
        manager.toggleRight(true);
        el.focus();
        const notPrevented = keydown(el, 'Escape');
        assert.equal(notPrevented, false, `Escape should preventDefault on ${el.tagName} type=${el.type}`);
        assert.equal(manager.getState().rightOpen, false, `Dock must close for ${el.tagName} type=${el.type}`);
        assert.equal(doc.activeElement, fx.rightToggle);
      }

      // Bottom dock follows the same rule
      manager.toggleBottom(true);
      bottomTextInput.focus();
      assert.equal(keydown(bottomTextInput, 'Escape'), true);
      assert.equal(manager.getState().bottomOpen, true);

      bottomButton.focus();
      assert.equal(keydown(bottomButton, 'Escape'), false);
      assert.equal(manager.getState().bottomOpen, false);
      assert.equal(doc.activeElement, fx.bottomToggle);
    } finally {
      manager.destroy();
    }
  });
});

test('resizers expose aria-valuemin/aria-valuemax and update aria-valuenow on state changes, keyboard arrows, and pointer drags', () => {
  withFakeDoc(doc => {
    const fx = buildFixtures(doc);
    const manager = createPanelManager({
      rightDock: fx.rightDock,
      bottomDock: fx.bottomDock,
      rightResizer: fx.rightResizer,
      bottomResizer: fx.bottomResizer,
      rightToggle: fx.rightToggle,
      bottomToggle: fx.bottomToggle,
    });

    try {
      // Initial bounds and default values
      assert.equal(fx.rightResizer.getAttribute('aria-valuemin'), '240');
      assert.equal(fx.rightResizer.getAttribute('aria-valuemax'), '560');
      assert.equal(fx.rightResizer.getAttribute('aria-valuenow'), '340');

      assert.equal(fx.bottomResizer.getAttribute('aria-valuemin'), '140');
      assert.equal(fx.bottomResizer.getAttribute('aria-valuemax'), '460');
      assert.equal(fx.bottomResizer.getAttribute('aria-valuenow'), '220');

      // applyState updates aria-valuenow and clamps to bounds
      manager.applyState({ rightWidth: 420, bottomHeight: 300 });
      assert.equal(fx.rightResizer.getAttribute('aria-valuenow'), '420');
      assert.equal(fx.bottomResizer.getAttribute('aria-valuenow'), '300');

      manager.applyState({ rightWidth: 100, bottomHeight: 900 });
      assert.equal(fx.rightResizer.getAttribute('aria-valuenow'), '240');
      assert.equal(fx.bottomResizer.getAttribute('aria-valuenow'), '460');

      manager.applyState({ rightWidth: 999, bottomHeight: 50 });
      assert.equal(fx.rightResizer.getAttribute('aria-valuenow'), '560');
      assert.equal(fx.bottomResizer.getAttribute('aria-valuenow'), '140');

      // Keyboard resizing updates aria-valuenow (12px normal, 32px with Shift)
      manager.applyState({ rightWidth: 340, bottomHeight: 220 });
      keydown(fx.rightResizer, 'ArrowLeft');
      assert.equal(fx.rightResizer.getAttribute('aria-valuenow'), '352');
      keydown(fx.rightResizer, 'ArrowRight', { shiftKey: true });
      assert.equal(fx.rightResizer.getAttribute('aria-valuenow'), '320');

      keydown(fx.bottomResizer, 'ArrowUp');
      assert.equal(fx.bottomResizer.getAttribute('aria-valuenow'), '232');
      keydown(fx.bottomResizer, 'ArrowDown', { shiftKey: true });
      assert.equal(fx.bottomResizer.getAttribute('aria-valuenow'), '200');

      // Pointer drag resizing updates aria-valuenow
      fx.rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, clientX: 500, clientY: 0 });
      fx.rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 440, clientY: 0 });
      assert.equal(fx.rightResizer.getAttribute('aria-valuenow'), '380');
      fx.rightResizer.dispatchEvent({ type: 'pointerup', pointerId: 1 });

      fx.bottomResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 2, clientX: 0, clientY: 400 });
      fx.bottomResizer.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 0, clientY: 350 });
      assert.equal(fx.bottomResizer.getAttribute('aria-valuenow'), '250');
      fx.bottomResizer.dispatchEvent({ type: 'pointerup', pointerId: 2 });
    } finally {
      manager.destroy();
    }
  });
});

test('toggleRight and toggleBottom restore focus to toggle button only when closing while focus is inside the dock', () => {
  withFakeDoc(doc => {
    const fx = buildFixtures(doc);
    const insideRight = doc.createElement('button');
    const insideBottom = doc.createElement('button');
    fx.rightPanels[0].appendChild(insideRight);
    fx.bottomPanels[0].appendChild(insideBottom);

    const manager = createPanelManager({
      rightDock: fx.rightDock,
      bottomDock: fx.bottomDock,
      rightResizer: fx.rightResizer,
      bottomResizer: fx.bottomResizer,
      rightToggle: fx.rightToggle,
      bottomToggle: fx.bottomToggle,
    });

    try {
      // Closing right dock while focus is inside restores focus to rightToggle
      insideRight.focus();
      assert.equal(doc.activeElement, insideRight);
      manager.toggleRight();
      assert.equal(manager.getState().rightOpen, false);
      assert.equal(doc.activeElement, fx.rightToggle);

      // Opening right dock while focus is on outsideButton leaves focus untouched
      fx.outsideButton.focus();
      manager.toggleRight();
      assert.equal(manager.getState().rightOpen, true);
      assert.equal(doc.activeElement, fx.outsideButton);

      // Closing right dock while focus is outside leaves focus untouched
      manager.toggleRight();
      assert.equal(manager.getState().rightOpen, false);
      assert.equal(doc.activeElement, fx.outsideButton);

      // Closing right dock when activeElement is inside bottomDock does not steal focus to rightToggle
      manager.toggleRight(true);
      manager.toggleBottom(true);
      insideBottom.focus();
      manager.toggleRight(false);
      assert.equal(manager.getState().rightOpen, false);
      assert.equal(doc.activeElement, insideBottom);

      // Closing bottom dock while focus is inside restores focus to bottomToggle
      manager.toggleBottom();
      assert.equal(manager.getState().bottomOpen, false);
      assert.equal(doc.activeElement, fx.bottomToggle);

      // Opening and closing bottom dock while focus is outside leaves focus untouched
      fx.outsideButton.focus();
      manager.toggleBottom();
      assert.equal(manager.getState().bottomOpen, true);
      assert.equal(doc.activeElement, fx.outsideButton);
      manager.toggleBottom();
      assert.equal(manager.getState().bottomOpen, false);
      assert.equal(doc.activeElement, fx.outsideButton);
    } finally {
      manager.destroy();
    }
  });
});
