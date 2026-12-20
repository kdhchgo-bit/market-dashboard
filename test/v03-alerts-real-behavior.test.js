import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountAlerts } from '../src/desk-alerts.js';
import { attachDrawingAlerts } from '../src/drawing-alerts.js';
import { deskClient } from '../src/desk-client.js';

function createFakeDom() {
  const byIdMap = new Map();

  function makeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const node = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      id: '',
      className: '',
      textContent: '',
      value: '',
      type: '',
      checked: false,
      disabled: false,
      hidden: false,
      dataset: {},
      style: {},
      parentNode: null,
      _children: [],
      get children() {
        // Real browser HTMLCollection-like object (iterable, has length, NO .indexOf)
        const arr = this._children;
        const col = {
          length: arr.length,
          item: (i) => arr[i] ?? null,
          [Symbol.iterator]: () => arr[Symbol.iterator](),
        };
        for (let i = 0; i < arr.length; i++) col[i] = arr[i];
        return col;
      },
      classList: {
        add: (...cls) => { cls.forEach(c => classes.add(c)); node.className = [...classes].join(' '); },
        remove: (...cls) => { cls.forEach(c => classes.delete(c)); node.className = [...classes].join(' '); },
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          node.className = [...classes].join(' ');
          return on;
        },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') { this.id = String(v); byIdMap.set(this.id, this); }
        if (k === 'class') {
          classes.clear();
          String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
          this.className = String(v);
        }
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) { listeners.get(ev)?.delete(fn); },
      dispatchEvent(ev) {
        for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      },
      append(...items) {
        for (const it of items) {
          if (it == null) continue;
          if (typeof it === 'string') {
            this.textContent += it;
            continue;
          }
          if (it.parentNode) it.remove();
          it.parentNode = this;
          this._children.push(it);
        }
      },
      appendChild(child) {
        this.append(child);
        return child;
      },
      removeChild(child) {
        child?.remove?.();
        return child;
      },
      replaceChildren(...items) {
        for (const c of this._children) c.parentNode = null;
        this._children = [];
        this.append(...items);
      },
      after(...items) {
        if (!this.parentNode) return;
        const siblings = this.parentNode._children;
        const idx = siblings.indexOf(this);
        if (idx < 0) return;
        const toInsert = items.filter(it => it && typeof it === 'object');
        for (const it of toInsert) {
          if (it.parentNode) it.remove();
          it.parentNode = this.parentNode;
        }
        siblings.splice(idx + 1, 0, ...toInsert);
      },
      before(...items) {
        if (!this.parentNode) return;
        const siblings = this.parentNode._children;
        const idx = siblings.indexOf(this);
        if (idx < 0) return;
        const toInsert = items.filter(it => it && typeof it === 'object');
        for (const it of toInsert) {
          if (it.parentNode) it.remove();
          it.parentNode = this.parentNode;
        }
        siblings.splice(idx, 0, ...toInsert);
      },
      remove() {
        if (!this.parentNode) return;
        const siblings = this.parentNode._children;
        const idx = siblings.indexOf(this);
        if (idx >= 0) siblings.splice(idx, 1);
        this.parentNode = null;
      },
      add(opt) { this.append(opt); },
      querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
      querySelectorAll(sel) {
        const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
        const out = [];
        const match = (el, s) => {
          if (s.startsWith('#')) return el.id === s.slice(1);
          if (s.startsWith('.')) return el.classList.contains(s.slice(1)) || el.className.split(/\s+/).includes(s.slice(1));
          const attrM = s.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
          if (attrM) {
            const [, tg, an, av] = attrM;
            if (tg && el.tagName !== tg.toUpperCase()) return false;
            if (an.startsWith('data-')) {
              const camel = an.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
              if (!(camel in el.dataset) && !el.hasAttribute(an)) return false;
              return av === undefined ? true : String(el.dataset[camel] ?? el.getAttribute(an)) === av;
            }
            if (!el.hasAttribute(an)) return false;
            return av === undefined ? true : el.getAttribute(an) === av;
          }
          return el.tagName === s.toUpperCase();
        };
        const walk = (el) => {
          for (const c of el._children) {
            if (parts.some(p => match(c, p))) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500, right: 800, bottom: 500 }),
    };
    return node;
  }

  const head = makeNode('head');
  const body = makeNode('body');
  const doc = {
    head,
    body,
    documentElement: body,
    hidden: false,
    createElement: makeNode,
    getElementById: (id) => byIdMap.get(id) ?? null,
    querySelector: (sel) => body.querySelector(sel) ?? head.querySelector(sel),
    querySelectorAll: (sel) => [...body.querySelectorAll(sel), ...head.querySelectorAll(sel)],
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, makeNode };
}

function makeChartBus() {
  const listeners = new Map();
  return {
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
      return () => listeners.get(ev)?.delete(fn);
    },
    off(ev, fn) { listeners.get(ev)?.delete(fn); },
    emit(ev, data) {
      for (const fn of [...(listeners.get(ev) ?? [])]) fn(data);
    },
  };
}

test('V03-1: filter bar mounts when parentNode.children is an HTMLCollection (no .indexOf)', async () => {
  const { doc, makeNode } = createFakeDom();
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const origGet = deskClient.getAlerts;
  const origMutate = deskClient.mutateAlerts;

  globalThis.document = doc;
  globalThis.Option = function Option(text, value) {
    const o = makeNode('option');
    o.textContent = text;
    o.value = value ?? text;
    return o;
  };
  deskClient.getAlerts = async () => ({
    enabled: true,
    desktop: false,
    rules: [
      {
        key: 'crypto/BTCUSDT/5m/a1',
        alert: {
          id: 'a1',
          title: 'BTC 가격 알림',
          state: 'armed',
          condition: 'crossing',
          policy: 'onBarClose',
          repeat: 'once',
          scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
          source: { kind: 'price', price: 100500 },
        },
      },
      {
        key: 'crypto/BTCUSDT/5m/a2',
        alert: {
          id: 'a2',
          title: '꺼진 알림',
          state: 'disabled',
          condition: 'crossing',
          policy: 'onBarClose',
          repeat: 'once',
          scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
          source: { kind: 'price', price: 101000 },
        },
      },
    ],
    history: [],
  });
  deskClient.mutateAlerts = async () => ({ snapshot: await deskClient.getAlerts() });

  const panel = makeNode('section');
  panel.setAttribute('id', 'desk-alerts');
  doc.body.append(panel);

  const ctrl = mountAlerts(() => null, { container: panel });
  try {
    await ctrl.refresh();
    // HTMLCollection has no .indexOf, yet filter bar must be mounted!
    assert.equal(typeof panel.children.indexOf, 'undefined');
    const filterBar = panel.querySelector('.alert-filter-bar');
    assert.ok(filterBar, 'filter bar should mount on HTMLCollection parentNode.children');

    const disabledBtn = filterBar.querySelectorAll('button').find(b => b.dataset.alertsFilter === 'disabled');
    assert.ok(disabledBtn, 'disabled filter button should exist');
    assert.equal(disabledBtn.textContent, '꺼짐 (1)');

    disabledBtn.onclick();
    const list = panel.querySelector('[data-alerts-list]');
    assert.equal(list._children.length, 1);
    assert.ok(list._children[0].querySelector('strong').textContent.includes('꺼진 알림'));
  } finally {
    ctrl.destroy();
    deskClient.getAlerts = origGet;
    deskClient.mutateAlerts = origMutate;
    globalThis.document = prevDoc;
    globalThis.Option = prevOption;
  }
});

test('V03-2: policy=onBarClose + repeat=once displays "봉 마감 · 한 번" and preserves repeat=once on edit', async () => {
  const { doc, makeNode } = createFakeDom();
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const origGet = deskClient.getAlerts;
  const origMutate = deskClient.mutateAlerts;

  globalThis.document = doc;
  globalThis.Option = function Option(text, value) {
    const o = makeNode('option');
    o.textContent = text;
    o.value = value ?? text;
    return o;
  };

  let snapshot = {
    enabled: true,
    desktop: false,
    rules: [
      {
        key: 'crypto/BTCUSDT/5m/p1',
        alert: {
          id: 'p1',
          title: 'BTCUSDT 가격 돌파',
          state: 'armed',
          condition: 'crossing',
          policy: 'onBarClose',
          repeat: 'once',
          scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
          source: { kind: 'price', price: 100300 },
        },
      },
    ],
    history: [],
  };
  const mutations = [];
  deskClient.getAlerts = async () => snapshot;
  deskClient.mutateAlerts = async (body) => {
    mutations.push(body);
    if (body.action === 'edit' && body.alert) {
      snapshot = { ...snapshot, rules: [{ key: body.key, alert: body.alert }] };
    }
    return { snapshot };
  };

  const panel = makeNode('section');
  panel.setAttribute('id', 'desk-alerts');
  doc.body.append(panel);

  const ctrl = mountAlerts(() => null, { container: panel });
  try {
    await ctrl.refresh();
    const list = panel.querySelector('[data-alerts-list]');
    const meta = list.querySelector('.alert-row-meta');
    assert.ok(meta, 'alert row meta should exist');
    assert.ok(meta.textContent.includes('봉 마감 · 한 번'), `Expected "봉 마감 · 한 번", got "${meta.textContent}"`);
    assert.ok(!meta.textContent.includes('봉 마감마다'), `Should not mislabel once alert as "봉 마감마다": "${meta.textContent}"`);

    // Click 편집 and save without changing trigger -> repeat must stay 'once'
    const editBtn = list.querySelectorAll('button').find(b => b.textContent === '편집');
    assert.ok(editBtn);
    editBtn.onclick();

    const submitBtn = doc.body.querySelectorAll('button').find(b => b.textContent === '저장');
    assert.ok(submitBtn, 'edit dialog submit button should open');
    submitBtn.dispatchEvent({ type: 'click', preventDefault() {} });
    submitBtn.onclick?.();

    await new Promise(r => setTimeout(r, 30));
    const editCmd = mutations.find(m => m.action === 'edit');
    assert.ok(editCmd, 'edit mutation should be sent');
    assert.equal(editCmd.alert.repeat, 'once', 'editing a once alert must preserve repeat="once"');
  } finally {
    ctrl.destroy();
    deskClient.getAlerts = origGet;
    deskClient.mutateAlerts = origMutate;
    globalThis.document = prevDoc;
    globalThis.Option = prevOption;
  }
});

test('V03-3: mountAlerts exposes getRules(), refreshes drawing badges, and calls onWorkspaceChange on draw/alert mutations', async () => {
  const { doc, makeNode } = createFakeDom();
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const origGet = deskClient.getAlerts;
  const origMutate = deskClient.mutateAlerts;

  globalThis.document = doc;
  globalThis.Option = function Option(text, value) {
    const o = makeNode('option');
    o.textContent = text;
    o.value = value ?? text;
    return o;
  };

  const bus = makeChartBus();
  const root = makeNode('div');
  doc.body.append(root);
  const vline = { id: 'vl-1', tool: 'vertical-line', paneIndex: 0, points: [{ time: 1700000600, price: 100000 }] };
  const widget = {
    root,
    symbol: () => 'BTCUSDT',
    exchange: () => 'crypto',
    interval: () => '5m',
    chart: {
      ...bus,
      primaryPaneIndex: () => 0,
      seriesTransform: () => null,
      indicators: () => [],
      timeToCoordinate: () => 200,
    },
    series: {
      getData: () => [{ time: 1700000000, close: 100000 }, { time: 1700000300, close: 100100 }],
      priceToCoordinate: () => 150,
      priceScale: () => ({ options: { mode: 'normal' } }),
    },
    draw: {
      get: (id) => (id === vline.id ? vline : undefined),
      list: () => [vline],
      alertInfo: () => ({ available: false }),
      on: bus.on,
      off: bus.off,
    },
    alerts: {
      list: () => [],
      add() {},
      update() {},
      remove() {},
      setPaused() {},
    },
  };

  let snapshot = {
    enabled: true,
    desktop: false,
    rules: [
      {
        key: 'crypto/BTCUSDT/5m/va-1',
        alert: {
          id: 'va-1',
          title: '수직선 도달',
          state: 'armed',
          condition: 'crossing',
          policy: 'onBarClose',
          repeat: 'once',
          scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
          source: { kind: 'drawing', drawingId: 'vl-1', tool: 'vertical-line' },
        },
        geometry: { drawing: vline, targetTime: 1700000600 },
      },
    ],
    history: [],
  };
  const mutations = [];
  deskClient.getAlerts = async () => snapshot;
  deskClient.mutateAlerts = async (body) => {
    mutations.push(body);
    if (body.action === 'remove') {
      snapshot = { ...snapshot, rules: snapshot.rules.filter(r => r.key !== body.key) };
    }
    return { snapshot };
  };

  let workspaceChanges = 0;
  const panel = makeNode('section');
  panel.setAttribute('id', 'desk-alerts');
  doc.body.append(panel);

  const ctrl = mountAlerts(() => widget, {
    container: panel,
    syncDrawings: true,
    onWorkspaceChange: () => { workspaceChanges += 1; },
  });
  const attached = attachDrawingAlerts(widget, {
    getRules: () => ctrl.getRules(),
    doc,
    container: root,
  });

  try {
    await ctrl.refresh();
    assert.equal(typeof ctrl.getRules, 'function');
    assert.equal(ctrl.getRules().length, 1);

    // vertical-line alert is NOT in widget.alerts, so badge must come from ctrl.getRules() + refreshDrawingAlertBadgesForWidget!
    const badges = root.querySelectorAll('.md-drawing-alert-badge');
    assert.equal(badges.length, 1, 'vertical-line drawing badge must render via getRules() + refreshDrawingAlertBadgesForWidget');

    // draw:add, draw:update, draw:remove must invoke onWorkspaceChange (for reload persistence!)
    const beforeCount = workspaceChanges;
    bus.emit('draw:add', { drawing: vline });
    assert.equal(workspaceChanges, beforeCount + 1);

    bus.emit('draw:update', { drawing: vline });
    assert.equal(workspaceChanges, beforeCount + 2);

    bus.emit('draw:remove', { drawing: vline });
    assert.equal(workspaceChanges, beforeCount + 3);
    await new Promise(r => setTimeout(r, 30));
    assert.ok(mutations.some(m => m.action === 'remove' && m.key === 'crypto/BTCUSDT/5m/va-1'));
  } finally {
    attached.detach();
    ctrl.destroy();
    deskClient.getAlerts = origGet;
    deskClient.mutateAlerts = origMutate;
    globalThis.document = prevDoc;
    globalThis.Option = prevOption;
  }
});

test('V03-4: main.js wires onWorkspaceChange to mountAlerts for reload persistence', () => {
  const mainSrc = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /mountAlerts\([\s\S]*?onWorkspaceChange\s*:/);
  assert.match(mainSrc, /getAlertRules:\s*\(\)\s*=>\s*alertsCtrl\?\.getRules\?\.\(\)\s*\?\?\s*\[\]/);
});
