import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryWorkspaceStorage } from 'openalgo-charts/workspace';
import { createChartWorkspace } from '../src/chart-workspace.js';
import { mountSettingsPanel } from '../src/settings-panel.js';
import { createShortcutsModal } from '../src/status-ui.js';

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
    if (rest[0] === '.') {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '#') {
      const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || el.id !== m[1]) return false;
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
  const docListeners = new Map();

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

  class FakeNode {
    constructor(tagName, ownerDocument, nodeType = 1) {
      this.tagName = String(tagName || '').toUpperCase();
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = createFakeStyle();
      this.classList = new FakeClassList();
      this._hidden = false;
      this._disabled = false;
      this.tabIndex = 0;
      this.isContentEditable = false;
      this.type = '';
      this.value = '';
      this.checked = false;
      this.title = '';
      this.id = '';
      this._text = '';
      this._listeners = new Map();
    }

    get hidden() {
      return this._hidden;
    }
    set hidden(val) {
      this._hidden = Boolean(val);
      if (this._hidden) this.attributes.set('hidden', '');
      else this.attributes.delete('hidden');
    }

    get disabled() {
      return this._disabled;
    }
    set disabled(val) {
      this._disabled = Boolean(val);
      if (this._disabled) this.attributes.set('disabled', '');
      else this.attributes.delete('disabled');
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (
          cur === this.ownerDocument.body ||
          cur === this.ownerDocument.head ||
          cur === this.ownerDocument.documentElement
        ) {
          return true;
        }
        cur = cur.parentNode;
      }
      return false;
    }

    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._syncFromString(val);
    }

    get firstChild() {
      return this.children[0] ?? null;
    }

    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      for (const child of this.children) {
        child.parentNode = null;
      }
      this.children.length = 0;
      this._text = String(val ?? '');
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'title') this.title = str;
      else if (name === 'id') this.id = str;
      else if (name === 'type') this.type = str;
      else if (name === 'value') this.value = str;
      else if (name === 'hidden') this._hidden = true;
      else if (name === 'disabled') this._disabled = true;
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
      if (name === 'title') this.title = '';
      else if (name === 'hidden') this._hidden = false;
      else if (name === 'disabled') this._disabled = false;
    }

    appendChild(node) {
      if (!node) return node;
      if (node.nodeType === 11) {
        const moved = [...node.children];
        node.children.length = 0;
        for (const child of moved) {
          this.appendChild(child);
        }
        return node;
      }
      if (node.parentNode) {
        node.parentNode.removeChild(node);
      }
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

    remove() {
      this.parentNode?.removeChild(this);
    }

    append(...nodes) {
      for (const node of nodes) {
        this.appendChild(node);
      }
    }

    replaceChildren(...nodes) {
      for (const child of [...this.children]) {
        this.removeChild(child);
      }
      this._text = '';
      for (const node of nodes) {
        this.appendChild(node);
      }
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
        shiftKey: Boolean(event.shiftKey),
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
      if (!evt.stopPropagationCalled && this.isConnected) {
        this.ownerDocument.dispatchEvent(evt);
      }
      return !evt.defaultPrevented;
    }

    matches(selector) {
      return matchesSelector(this, selector);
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

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  const doc = {
    activeElement: null,
    createElement(tag) {
      return new FakeNode(tag, doc, 1);
    },
    createDocumentFragment() {
      return new FakeNode('#fragment', doc, 11);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target ?? doc.body,
        currentTarget: doc,
        key: event.key,
        shiftKey: Boolean(event.shiftKey),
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
      const handlers = docListeners.get(evt.type);
      if (handlers) {
        for (const handler of [...handlers]) {
          handler(evt);
          if (evt.stopPropagationCalled) break;
        }
      }
      return !evt.defaultPrevented;
    },
    listenerCount(type) {
      return docListeners.get(type)?.size ?? 0;
    },
  };

  doc.documentElement = doc.createElement('html');
  doc.head = doc.createElement('head');
  doc.body = doc.createElement('body');
  doc.documentElement.append(doc.head, doc.body);

  return doc;
}

function createMemorySyncStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createFakeChartGridFactory(doc, { feedSelections = [] } = {}) {
  let latestGrid = null;

  function createGrid(container, opts) {
    let seq = 0;
    let preset = opts.preset || '1x1';
    let links = { viewport: false, crosshair: false, symbol: false, interval: false };
    let gridDestroyed = false;
    const gridListeners = new Map();
    const cells = [];
    let activeId = null;

    function emitGrid(type, payload) {
      const listeners = gridListeners.get(type);
      if (!listeners) return;
      for (const fn of [...listeners]) {
        fn(payload);
      }
    }

    function createCell(id, initial = {}) {
      const element = doc.createElement('div');
      element.className = 'chart-cell';
      element.dataset.cellId = id;
      container.appendChild(element);

      const feed = opts.feed({ id });
      const origSelect = feed.select.bind(feed);
      feed.select = req => {
        feedSelections.push({ id, req: { ...req } });
        return origSelect(req);
      };

      let symbol = initial.symbol ?? opts.symbol ?? 'BTCUSDT';
      let exchange = initial.exchange ?? opts.exchange ?? 'crypto';
      let interval = initial.interval ?? opts.interval ?? '5m';
      let chartType = initial.chartType ?? 'candles';
      let tz = opts.timezone ?? 'Asia/Seoul';
      let minMove = 0;
      let marginBottom = 0;
      const widgetListeners = new Map();
      const chartListeners = new Map();
      const bars = [];

      function emitWidget(type, payload) {
        const set = widgetListeners.get(type);
        if (!set) return;
        for (const fn of [...set]) fn(payload);
      }

      function emitChart(type, payload) {
        const set = chartListeners.get(type);
        if (!set) return;
        for (const fn of [...set]) fn(payload);
      }

      const widget = {
        isDestroyed: false,
        symbol: () => symbol,
        exchange: () => exchange,
        interval: () => interval,
        chartType: () => chartType,
        setSymbol(nextSymbol, nextExchange) {
          symbol = nextSymbol;
          if (nextExchange) exchange = nextExchange;
          emitWidget('symbol', { symbol, exchange });
        },
        setInterval(nextInterval) {
          interval = nextInterval;
          emitWidget('interval', { interval });
        },
        on(type, fn) {
          if (!widgetListeners.has(type)) widgetListeners.set(type, new Set());
          widgetListeners.get(type).add(fn);
          return () => widgetListeners.get(type)?.delete(fn);
        },
        chart: {
          isDestroyed: false,
          timezone: () => tz,
          setTimezone(nextTz) {
            tz = nextTz;
          },
          on(type, fn) {
            if (!chartListeners.has(type)) chartListeners.set(type, new Set());
            chartListeners.get(type).add(fn);
            return () => chartListeners.get(type)?.delete(fn);
          },
          addPrimitive() {},
          removePrimitive() {},
          setVisibleLogicalRange() {},
          _emitDestroy() {
            this.isDestroyed = true;
            emitChart('destroy');
          },
        },
        series: {
          getData: () => bars,
          priceScale: () => ({
            options: { minMove, marginBottom },
            setOptions(next) {
              if (next.minMove !== undefined) minMove = next.minMove;
              if (next.marginBottom !== undefined) marginBottom = next.marginBottom;
            },
          }),
        },
        _feed: feed,
      };

      return { id, element, widget };
    }

    function destroyCell(cell) {
      cell.widget.isDestroyed = true;
      cell.widget.chart._emitDestroy();
      cell.element.remove();
    }

    function parsePresetDims(presetId) {
      const [r, c] = String(presetId || '1x1').split('x').map(Number);
      return {
        rows: Number.isFinite(r) && r > 0 ? r : 1,
        columns: Number.isFinite(c) && c > 0 ? c : 1,
      };
    }

    function ensureCellCount(targetCount, paneSpecs = []) {
      while (cells.length > targetCount) {
        const removed = cells.pop();
        destroyCell(removed);
      }
      while (cells.length < targetCount) {
        const spec = paneSpecs[cells.length];
        const nextId = spec?.id || `cell-${++seq}`;
        cells.push(createCell(nextId, spec));
      }
      if (!cells.some(c => c.id === activeId)) {
        activeId = cells[0]?.id ?? null;
      }
    }

    const initialDims = parsePresetDims(preset);
    ensureCellCount(initialDims.rows * initialDims.columns);

    const grid = {
      ready: Promise.resolve(),
      get isDestroyed() {
        return gridDestroyed;
      },
      cells: () => [...cells],
      active: () => cells.find(c => c.id === activeId) ?? cells[0] ?? null,
      setActive(id) {
        if (cells.some(c => c.id === id)) {
          activeId = id;
          emitGrid('active', { id });
        }
      },
      on(type, fn) {
        if (!gridListeners.has(type)) gridListeners.set(type, new Set());
        gridListeners.get(type).add(fn);
        return () => gridListeners.get(type)?.delete(fn);
      },
      layout() {
        const { rows, columns } = parsePresetDims(preset);
        return {
          rows,
          columns,
          preset,
          rowWeights: Array(rows).fill(1),
          columnWeights: Array(columns).fill(1),
        };
      },
      linkOptions: () => ({ ...links }),
      setLinks(next) {
        links = { ...links, ...next };
      },
      setPreset(nextPreset) {
        preset = nextPreset;
        const { rows, columns } = parsePresetDims(nextPreset);
        ensureCellCount(rows * columns);
        emitGrid('layout', { preset });
      },
      getWorkspace() {
        const { rows, columns } = parsePresetDims(preset);
        return {
          layout: {
            rows,
            columns,
            preset,
            slots: cells.map((cell, idx) => ({
              paneId: cell.id,
              row: Math.floor(idx / columns),
              column: idx % columns,
              rowSpan: 1,
              columnSpan: 1,
            })),
          },
          panes: cells.map(cell => ({
            id: cell.id,
            symbol: cell.widget.symbol(),
            exchange: cell.widget.exchange(),
            interval: cell.widget.interval(),
            chartType: cell.widget.chartType(),
            chart: { version: 2, indicators: [], drawings: [] },
            settings: {},
            volume: true,
            magnet: 'off',
            stay: false,
            comparisons: [],
            comparisonMode: 'price',
          })),
          activePaneId: activeId || cells[0]?.id || 'cell-1',
          sync: { ...links },
        };
      },
      applyWorkspace(wsDoc) {
        if (!wsDoc || !Array.isArray(wsDoc.panes) || wsDoc.panes.length === 0) {
          return { applied: false, reason: '유효하지 않은 작업공간입니다.' };
        }
        preset = wsDoc.layout?.preset || `${wsDoc.layout?.rows ?? 1}x${wsDoc.layout?.columns ?? 1}`;
        while (cells.length > 0) {
          destroyCell(cells.pop());
        }
        for (const pane of wsDoc.panes) {
          cells.push(createCell(pane.id, pane));
        }
        activeId = wsDoc.activePaneId && cells.some(c => c.id === wsDoc.activePaneId)
          ? wsDoc.activePaneId
          : (cells[0]?.id ?? null);
        if (wsDoc.sync) {
          links = {
            viewport: Boolean(wsDoc.sync.viewport),
            crosshair: Boolean(wsDoc.sync.crosshair),
            symbol: Boolean(wsDoc.sync.symbol),
            interval: Boolean(wsDoc.sync.interval),
          };
        }
        emitGrid('layout', { preset });
        return { applied: true };
      },
      destroy() {
        if (gridDestroyed) return;
        gridDestroyed = true;
        while (cells.length > 0) {
          destroyCell(cells.pop());
        }
        gridListeners.clear();
      },
    };

    latestGrid = grid;
    return grid;
  }

  return {
    createGrid,
    getGrid: () => latestGrid,
  };
}

function flushPromises() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

test('createChartWorkspace: save, list, load, rename, export/import JSON, updateAccess badge sync, and destroy cleanup', async t => {
  const prevDocument = globalThis.document;
  const doc = createFakeDom();
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prevDocument;
  });

  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const feedSelections = [];
  const qualityEvents = [];
  const activeEvents = [];
  const toasts = [];
  const fakeGridHarness = createFakeChartGridFactory(doc, { feedSelections });
  const fakeClient = {
    search: async () => [],
    getBars: async () => ({ bars: [] }),
    getPrints: async () => ({ prints: [] }),
    subscribeTrades: () => ({ close() {} }),
    subscribeDepth: () => ({ close() {} }),
  };

  const ws = createChartWorkspace({
    container,
    access: { kr: false, us: false, usDepth: false },
    client: fakeClient,
    storage: createMemorySyncStorage(),
    workspaceStorage: createMemoryWorkspaceStorage(),
    createGrid: fakeGridHarness.createGrid,
    onQualityChange: evt => qualityEvents.push(evt),
    onActiveChange: evt => activeEvents.push(evt),
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });
  t.after(() => ws.destroy());

  await ws.ready;

  // Switch active pane to KR stock while kr access is false -> delayed + direction inferred badge
  const initialWidget = ws.activeWidget();
  assert.ok(initialWidget);
  initialWidget.setSymbol('005930', 'kr');

  const cell1 = ws.activeCell();
  const badge1 = cell1.element.querySelector('.cell-quality-badge');
  assert.ok(badge1);
  assert.deepEqual(
    badge1.children.map(c => c.textContent),
    ['지연', '방향 추정'],
  );

  // updateAccess immediately refreshes the cell quality badge and notifies onQualityChange
  qualityEvents.length = 0;
  ws.updateAccess({ kr: true, us: false, usDepth: false });
  assert.deepEqual(
    badge1.children.map(c => c.textContent),
    ['실시간'],
  );
  assert.equal(badge1.children[0].classList.contains('q-realtime'), true);
  assert.equal(qualityEvents.at(-1)?.quality?.mode, 'realtime');

  // Save workspace 1
  const saved1 = await ws.saveWorkspace('국장 5분봉', { rightOpen: true, rightTab: 'watchlist' });
  assert.ok(saved1.id);
  assert.equal(saved1.name, '국장 5분봉');
  assert.deepEqual(saved1.panelState, { rightOpen: true, rightTab: 'watchlist' });

  // Switch preset to 1x2 and change first pane to US stock, then save workspace 2
  ws.setPreset('1x2');
  assert.equal(ws.cells().length, 2);
  ws.activeWidget().setSymbol('AAPL', 'us');
  const badgeUs = ws.activeCell().element.querySelector('.cell-quality-badge');
  assert.deepEqual(
    badgeUs.children.map(c => c.textContent),
    ['지연', '방향 추정'],
  );

  const saved2 = await ws.saveWorkspace('미장 2분할', { rightOpen: false, bottomOpen: true });
  assert.equal(saved2.name, '미장 2분할');

  // listWorkspaces returns both workspaces with accurate active flag and metadata
  const listBeforeSwitch = await ws.listWorkspaces();
  assert.equal(listBeforeSwitch.length, 2);
  const item1 = listBeforeSwitch.find(w => w.id === saved1.id);
  const item2 = listBeforeSwitch.find(w => w.id === saved2.id);
  assert.equal(item1.active, false);
  assert.equal(item1.paneCount, 1);
  assert.equal(item1.preset, '1x1');
  assert.equal(item2.active, true);
  assert.equal(item2.paneCount, 2);
  assert.equal(item2.preset, '1x2');

  // loadWorkspace switches back to workspace 1 and restores layout/symbol/badge
  activeEvents.length = 0;
  const loaded1 = await ws.loadWorkspace(saved1.id);
  assert.equal(loaded1.applied, true);
  assert.equal(loaded1.id, saved1.id);
  assert.deepEqual(loaded1.panelState, { rightOpen: true, rightTab: 'watchlist' });
  assert.equal(ws.cells().length, 1);
  assert.equal(ws.activeWidget().symbol(), '005930');
  assert.equal(ws.activeWidget().exchange(), 'kr');
  assert.ok(activeEvents.length >= 1);

  const reloadedBadge = ws.activeCell().element.querySelector('.cell-quality-badge');
  assert.deepEqual(
    reloadedBadge.children.map(c => c.textContent),
    ['실시간'],
  );

  const listAfterSwitch = await ws.listWorkspaces();
  assert.equal(listAfterSwitch.find(w => w.id === saved1.id).active, true);
  assert.equal(listAfterSwitch.find(w => w.id === saved2.id).active, false);

  // renameWorkspace updates name in catalog
  const renamed = await ws.renameWorkspace(saved1.id, '국장 데일리');
  assert.equal(renamed.id, saved1.id);
  assert.equal(renamed.name, '국장 데일리');
  const listAfterRename = await ws.listWorkspaces();
  assert.equal(listAfterRename.find(w => w.id === saved1.id).name, '국장 데일리');

  // exportWorkspaceJson / importWorkspaceJson roundtrip preserves workspace and panelState
  const exportedJson = await ws.exportWorkspaceJson(saved1.id);
  const parsedExport = JSON.parse(exportedJson);
  assert.equal(parsedExport.kind, 'workspace');
  assert.equal(parsedExport.name, '국장 데일리');
  assert.deepEqual(parsedExport.panelState, { rightOpen: true, rightTab: 'watchlist' });

  const imported = await ws.importWorkspaceJson(exportedJson);
  assert.notEqual(imported.id, saved1.id);
  assert.equal(imported.name, '국장 데일리');
  assert.deepEqual(imported.panelState, { rightOpen: true, rightTab: 'watchlist' });

  const listAfterImport = await ws.listWorkspaces();
  assert.equal(listAfterImport.length, 3);

  // Reject invalid JSON / wrong kind on import
  await assert.rejects(() => ws.importWorkspaceJson('{bad json'));
  await assert.rejects(() =>
    ws.importWorkspaceJson(JSON.stringify({ kind: 'indicator-template', version: 1 })),
  );

  // destroy cleans up grid, cell badges, feeds, and blocks further workspace mutations
  const badgeBeforeDestroy = ws.activeCell().element.querySelector('.cell-quality-badge');
  ws.destroy();

  assert.equal(fakeGridHarness.getGrid().isDestroyed, true);
  assert.equal(badgeBeforeDestroy.parentNode, null);
  assert.equal(ws.activeWidget(), null);
  assert.deepEqual(ws.cells(), []);
  assert.ok(feedSelections.some(s => s.req.exchange === '__destroyed__'));
  assert.deepEqual(ws.updateAccess({ kr: false, us: false, usDepth: false }), {
    kr: false,
    us: false,
    usDepth: false,
  });
  await assert.rejects(() => ws.saveWorkspace('후속 저장'));
  await assert.rejects(() => ws.loadWorkspace(saved1.id));
  assert.equal(toasts.filter(t => t.kind === 'error').length, 0);
});

test('mountSettingsPanel: secret inputs clear without plaintext refill, empty-string delete confirm flow, encryptionAvailable=false warning, and Escape close', async t => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const triggerBtn = doc.createElement('button');
  triggerBtn.textContent = '설정 열기';
  doc.body.append(triggerBtn, container);

  const secretStore = {
    kiwoomAppKey: false,
    kiwoomSecretKey: false,
    alpacaKeyId: false,
    alpacaSecretKey: false,
    databentoApiKey: false,
  };
  let encryptionAvailable = true;
  let alpacaFeed = 'iex';
  const calls = [];
  const accessEvents = [];
  const closeEvents = [];

  const callApp = async (action, params) => {
    calls.push({ action, params });
    if (action === 'settings.get') {
      return {
        userDataDir: 'C:\\Users\\Test\\AppData\\Roaming\\MarketDesk',
        closeToTray: true,
        desktopNotifications: true,
        autoStart: false,
      };
    }
    if (action === 'secrets.status') {
      return {
        encryptionAvailable,
        configured: { ...secretStore },
        alpacaFeed,
      };
    }
    if (action === 'secrets.save') {
      for (const [k, v] of Object.entries(params || {})) {
        if (k === 'alpacaFeed') {
          alpacaFeed = v === 'sip' ? 'sip' : 'iex';
        } else if (Object.hasOwn(secretStore, k)) {
          secretStore[k] = Boolean(v);
        }
      }
      return {
        encryptionAvailable,
        configured: { ...secretStore },
        alpacaFeed,
      };
    }
    throw new Error(`Unexpected action: ${action}`);
  };

  const panel = mountSettingsPanel(container, {
    callApp,
    onAccessChanged: next => accessEvents.push(next),
    onClose: () => closeEvents.push('closed'),
  });
  t.after(() => panel.destroy());

  triggerBtn.focus();
  await panel.open();
  assert.equal(panel.isOpen(), true);

  const overlay = container.querySelector('.settings-overlay');
  const warningBanner = container.querySelector('[data-encryption-warning]');
  const saveSecretsBtn = container.querySelector('[data-secrets-save]');
  const secretsForm = saveSecretsBtn.parentNode.parentNode;
  const kwAppInput = container.querySelector('[data-secret-input="kiwoomAppKey"]');
  const kwSecInput = container.querySelector('[data-secret-input="kiwoomSecretKey"]');
  const kwAppBadge = container.querySelector('[data-secret-badge="kiwoomAppKey"]');
  const kwSecBadge = container.querySelector('[data-secret-badge="kiwoomSecretKey"]');
  const kwAppDeleteBtn = container.querySelector('[data-secret-delete="kiwoomAppKey"]');
  const kwAppConfirmBar = container.querySelector('[data-secret-confirm="kiwoomAppKey"]');
  const kwAppConfirmYes = container.querySelector('[data-secret-delete-confirm="kiwoomAppKey"]');
  const kwAppConfirmNo = container.querySelector('[data-secret-delete-cancel="kiwoomAppKey"]');

  assert.equal(overlay.hidden, false);
  assert.equal(warningBanner.hidden, true);
  assert.equal(saveSecretsBtn.disabled, false);

  // 1. Save secret keys: inputs clear and plaintext is NEVER re-populated
  kwAppInput.value = 'PLAIN_KW_APP_KEY_SECRET';
  kwSecInput.value = 'PLAIN_KW_SECRET_VALUE';
  secretsForm.dispatchEvent({ type: 'submit' });
  await flushPromises();
  await flushPromises();

  const saveCall = calls.find(c => c.action === 'secrets.save');
  assert.deepEqual(saveCall.params, {
    kiwoomAppKey: 'PLAIN_KW_APP_KEY_SECRET',
    kiwoomSecretKey: 'PLAIN_KW_SECRET_VALUE',
  });
  assert.equal(kwAppInput.value, '');
  assert.equal(kwSecInput.value, '');
  assert.equal(kwAppBadge.textContent, '저장됨');
  assert.equal(kwAppBadge.getAttribute('data-configured'), 'true');
  assert.equal(kwSecBadge.textContent, '저장됨');
  assert.equal(kwAppDeleteBtn.disabled, false);
  assert.equal(accessEvents.length, 1);

  // 2. Empty-string deletion confirmation flow
  kwAppDeleteBtn.dispatchEvent({ type: 'click' });
  assert.equal(kwAppConfirmBar.hidden, false);
  assert.equal(kwAppDeleteBtn.hidden, true);
  assert.equal(doc.activeElement, kwAppConfirmNo);

  // Cancel first -> stays configured and no delete save call
  const saveCountBeforeCancel = calls.filter(c => c.action === 'secrets.save').length;
  kwAppConfirmNo.dispatchEvent({ type: 'click' });
  assert.equal(kwAppConfirmBar.hidden, true);
  assert.equal(kwAppDeleteBtn.hidden, false);
  assert.equal(calls.filter(c => c.action === 'secrets.save').length, saveCountBeforeCancel);

  // Open delete confirmation again and confirm -> sends { kiwoomAppKey: '' }
  kwAppDeleteBtn.dispatchEvent({ type: 'click' });
  assert.equal(kwAppConfirmBar.hidden, false);

  // First Escape while confirmation bar is open cancels confirmation without closing panel
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(kwAppConfirmBar.hidden, true);
  assert.equal(panel.isOpen(), true);
  assert.equal(doc.activeElement, kwAppDeleteBtn);

  // Re-open confirmation and confirm deletion
  kwAppDeleteBtn.dispatchEvent({ type: 'click' });
  kwAppConfirmYes.dispatchEvent({ type: 'click' });
  await flushPromises();
  await flushPromises();

  const deleteCall = calls.filter(c => c.action === 'secrets.save').at(-1);
  assert.deepEqual(deleteCall.params, { kiwoomAppKey: '' });
  assert.equal(kwAppBadge.textContent, '미설정');
  assert.equal(kwAppBadge.getAttribute('data-configured'), 'false');
  assert.equal(kwAppDeleteBtn.disabled, true);
  assert.equal(kwAppConfirmBar.hidden, true);
  assert.equal(kwAppInput.value, '');
  assert.equal(accessEvents.length, 2);

  // 3. encryptionAvailable: false shows warning banner and blocks secret saving
  encryptionAvailable = false;
  await panel.refresh();
  assert.equal(warningBanner.hidden, false);
  assert.match(warningBanner.textContent, /safeStorage/);
  assert.equal(saveSecretsBtn.disabled, true);

  const saveCountWhenUnavailable = calls.filter(c => c.action === 'secrets.save').length;
  kwAppInput.value = 'SHOULD_NOT_SAVE';
  secretsForm.dispatchEvent({ type: 'submit' });
  await flushPromises();
  assert.equal(calls.filter(c => c.action === 'secrets.save').length, saveCountWhenUnavailable);
  const secretsStatus = container.querySelector('[data-secrets-status]');
  assert.equal(secretsStatus.getAttribute('data-kind'), 'error');

  // 4. Escape closes panel, clears secret inputs, and restores focus to triggerBtn
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(panel.isOpen(), false);
  assert.equal(overlay.hidden, true);
  assert.equal(kwAppInput.value, '');
  assert.equal(doc.activeElement, triggerBtn);
  assert.deepEqual(closeEvents, ['closed']);

  // destroy cleans up DOM and document keydown listener
  panel.destroy();
  assert.equal(container.querySelector('.settings-overlay'), null);
  assert.equal(doc.head.querySelector('style[data-settings-panel-style]'), null);
  assert.equal(doc.listenerCount('keydown'), 0);
});

test('createShortcutsModal: open/close, Escape close, previous focus restoration, and missing widget guidance message', () => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  const triggerBtn = doc.createElement('button');
  triggerBtn.textContent = '단축키';
  doc.body.append(triggerBtn, host);

  let activeWidget = null;
  const modal = createShortcutsModal(host, {
    getActiveWidget: () => activeWidget,
  });

  // Open modal -> captures previous focus and moves focus inside modal
  triggerBtn.focus();
  assert.equal(modal.isOpen(), false);
  modal.open();
  assert.equal(modal.isOpen(), true);

  const backdrop = host.querySelector('.shortcuts-backdrop');
  const closeBtn = host.querySelector('.shortcuts-close');
  const chartBtn = host.querySelector('.shortcuts-chart-btn');
  const noteEl = host.querySelector('.shortcuts-note');

  assert.ok(backdrop);
  assert.equal(backdrop.hidden, false);
  assert.equal(doc.activeElement, closeBtn);
  assert.equal(noteEl.hidden, true);

  // Clicking chart shortcuts button without active widget (or without context) shows guidance message
  chartBtn.dispatchEvent({ type: 'click' });
  assert.equal(modal.isOpen(), true);
  assert.equal(noteEl.hidden, false);
  assert.equal(noteEl.textContent, '활성 차트 위젯이 없습니다.');

  // Also verify widget missing .context shows the same guidance message
  activeWidget = {};
  chartBtn.dispatchEvent({ type: 'click' });
  assert.equal(modal.isOpen(), true);
  assert.equal(noteEl.hidden, false);
  assert.equal(noteEl.textContent, '활성 차트 위젯이 없습니다.');

  // Escape closes modal and restores previous focus
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(modal.isOpen(), false);
  assert.equal(backdrop.hidden, true);
  assert.equal(doc.activeElement, triggerBtn);
  assert.equal(doc.listenerCount('keydown'), 0);

  // Re-opening clears previous noteEl message; explicit close() also restores focus
  const otherBtn = doc.createElement('button');
  doc.body.appendChild(otherBtn);
  otherBtn.focus();

  modal.toggle();
  assert.equal(modal.isOpen(), true);
  assert.equal(noteEl.hidden, true);
  assert.equal(noteEl.textContent, '');
  assert.equal(doc.activeElement, closeBtn);

  modal.close();
  assert.equal(modal.isOpen(), false);
  assert.equal(backdrop.hidden, true);
  assert.equal(doc.activeElement, otherBtn);

  // destroy removes DOM node
  modal.destroy();
  assert.equal(host.querySelector('.shortcuts-backdrop'), null);
});
