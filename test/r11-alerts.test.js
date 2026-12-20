import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';

import { AlertController } from 'openalgo-charts';
import { createMonitor } from '../feeds/alerts.mjs';
import { mountAlerts } from '../src/desk-alerts.js';
import { deskClient } from '../src/desk-client.js';
import {
  DRAWING_ALERT_TRANSLATIONS,
  localizeAlertEditorDom,
} from '../src/drawing-alerts.js';
import { translateChartLabel } from '../src/chart-workspace.js';

function read(rel) {
  return readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
}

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
      _text: '',
      value: '',
      type: '',
      checked: false,
      disabled: false,
      hidden: false,
      dataset: {},
      style: {},
      parentNode: null,
      _children: [],
      get childNodes() {
        return this._children;
      },
      get children() {
        return this._children.filter(c => c.nodeType === 1);
      },
      get textContent() {
        return this._text + this._children.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this._children = [];
      },
      classList: {
        add: (...cls) => { cls.forEach(c => classes.add(c)); node.className = [...classes].join(' '); },
        remove: (...cls) => { cls.forEach(c => classes.delete(c)); node.className = [...classes].join(' '); },
        contains: c => classes.has(c) || String(node.className).split(/\s+/).includes(c),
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
      append(...items) {
        for (const it of items) {
          if (it == null) continue;
          if (typeof it === 'string') {
            this._children.push({ nodeType: 3, nodeValue: it, parentNode: this });
            continue;
          }
          if (it.parentNode) it.remove?.();
          it.parentNode = this;
          this._children.push(it);
        }
      },
      appendChild(c) { this.append(c); return c; },
      replaceChildren(...items) {
        this._text = '';
        for (const c of this._children) c.parentNode = null;
        this._children = [];
        this.append(...items);
      },
      after(...items) {
        if (!this.parentNode) return;
        const sibs = this.parentNode._children;
        const idx = sibs.indexOf(this);
        if (idx < 0) return;
        const toInsert = items.filter(it => it && typeof it === 'object');
        for (const it of toInsert) {
          if (it.parentNode) it.remove?.();
          it.parentNode = this.parentNode;
        }
        sibs.splice(idx + 1, 0, ...toInsert);
      },
      before(...items) {
        if (!this.parentNode) return;
        const sibs = this.parentNode._children;
        const idx = sibs.indexOf(this);
        if (idx < 0) return;
        const toInsert = items.filter(it => it && typeof it === 'object');
        for (const it of toInsert) {
          if (it.parentNode) it.remove?.();
          it.parentNode = this.parentNode;
        }
        sibs.splice(idx, 0, ...toInsert);
      },
      remove() {
        if (!this.parentNode) return;
        const sibs = this.parentNode._children;
        const idx = sibs.indexOf(this);
        if (idx >= 0) sibs.splice(idx, 1);
        this.parentNode = null;
      },
      add(opt) { this.append(opt); },
      querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
      querySelectorAll(sel) {
        const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
        const out = [];
        const match = (el, s) => {
          if (el.nodeType !== 1) return false;
          if (s.startsWith('#')) return el.id === s.slice(1);
          if (s.startsWith('.')) return el.classList.contains(s.slice(1));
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
        const walk = el => {
          for (const c of el._children) {
            if (c.nodeType !== 1) continue;
            if (parts.some(p => match(c, p))) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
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
    getElementById: id => byIdMap.get(id) ?? null,
    querySelector: sel => body.querySelector(sel) ?? head.querySelector(sel),
    querySelectorAll: sel => [...body.querySelectorAll(sel), ...head.querySelectorAll(sel)],
  };
  return { doc, makeNode };
}

test('R11-ALERTS-1: tv-theme.css targets .oac-widget .oac-panel.oac-alerts and .oac-alert-editor with 360-560px width, flex head/body/foot, and dark/light parity', () => {
  const css = read('src/tv-theme.css');
  assert.equal(css.includes('\r\n'), false, 'src/tv-theme.css must keep LF line endings');
  assert.match(css, /\.oac-widget \.oac-panel\.oac-alerts[\s\S]*width:\s*min\(560px/);
  assert.match(css, /\.oac-widget \.oac-panel\.oac-alert-editor[\s\S]*width:\s*min\(480px/);
  assert.match(css, /\.oac-panel(?::not\([^)]+\))*:not\(\.oac-alert-editor\)/, '.oac-alert-editor must be excluded from 420px .oac-panel fallback');
  assert.match(css, /\.oac-widget \.oac-panel\.oac-alerts > \.oac-dialog__body[\s\S]*overflow-y:\s*auto/);
  assert.match(css, /\.oac-widget \.oac-panel\.oac-alert-editor > \.oac-dialog__foot[\s\S]*flex:\s*0 0 auto/);
  assert.match(css, /:root\[data-tv-theme="light"\] \.oac-widget \.oac-panel\.oac-alerts[\s\S]*background:\s*var\(--panel\)/);
  assert.match(css, /:root\[data-tv-theme="light"\] \.oac-widget \.oac-panel\.oac-alert-editor/);
});

test('R11-ALERTS-2: alert translations cover bar conditions, Lower bound, range summaries, and preserve child tooltip badges', () => {
  const cases = [
    ['schema.alert.expiresAt.label', 'Expires', '만료 시각'],
    ['schema.barCondition.bullish.title', 'Bullish bar', '양봉'],
    ['schema.barCondition.bearish.title', 'Bearish bar', '음봉'],
    ['schema.barCondition.inside.title', 'Inside bar', '인사이드 바'],
    ['schema.barCondition.outside.title', 'Outside bar', '아웃사이드 바'],
    ['schema.barCondition.gap-up.title', 'Gap up', '상승 갭'],
    ['schema.barCondition.gap-down.title', 'Gap down', '하락 갭'],
    ['Lower bound', 'Lower bound', '하한값'],
    ['{name} / {plot}: {value} to {upper}', '{name} / {plot}: {value} to {upper}', '{name} / {plot}: {value} ~ {upper}'],
    ['BB Upper', 'BB Upper', '볼린저 상단'],
    ['BB Basis', 'BB Basis', '볼린저 중심'],
    ['BB Lower', 'BB Lower', '볼린저 하단'],
    ['Volume average', 'Volume average', '거래량 이동평균'],
  ];
  for (const [key, fallback, expected] of cases) {
    assert.equal(translateChartLabel(key, fallback), expected, `translateChartLabel(${key}) mismatch`);
  }
  assert.equal(DRAWING_ALERT_TRANSLATIONS['Lower bound'], '하한값');

  const { makeNode } = createFakeDom();
  const editor = makeNode('div');
  editor.className = 'oac-panel oac-alert-editor oac-dialog';

  const label = makeNode('label');
  label.className = 'oac-row__label';
  label.append('Expires (Asia/Seoul)');
  const tipBadge = makeNode('span');
  tipBadge.className = 'oac-help';
  tipBadge.textContent = '?';
  label.append(tipBadge);

  const summary = makeNode('div');
  summary.className = 'oac-alerts__summary';
  summary.textContent = '볼린저 범위\nBTCUSDT / crypto / 5m\n볼린저 밴드 / BB Upper: 100.123456 to 105.654321';

  editor.append(label, summary);
  localizeAlertEditorDom(editor);

  assert.equal(label.children.length, 1, 'child tooltip badge inside label must be preserved');
  assert.equal(label.children[0].textContent, '?');
  assert.match(label.textContent, /^만료 시각 \(Asia\/Seoul\)\?$/);
  assert.ok(summary.textContent.includes('코인 선물'));
  assert.ok(summary.textContent.includes('볼린저 상단: 100.1235 ~ 105.6543'));
  assert.ok(!summary.textContent.includes(' to '));
});

test('R11-ALERTS-3: end-to-end create -> evaluate -> trigger -> history -> widget sync works with real AlertController + createMonitor + mountAlerts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'r11-alerts-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'alerts.json');

  const scope = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' };
  const base = Math.floor(Date.now() / 300000) * 300 - 300 * 30;
  let bars = Array.from({ length: 30 }, (_, i) => ({
    time: base + i * 300,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 100,
  }));

  const monitor = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => monitor.close());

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
  deskClient.getAlerts = async () => monitor.snapshot();
  deskClient.mutateAlerts = async body => {
    const bulkResult = monitor.change(body);
    return { snapshot: monitor.snapshot(), ...(bulkResult ? { bulkResult } : {}) };
  };

  const bus = new EventEmitter();
  const chartHost = {
    primaryBars: () => bars,
    getDataContext: () => scope,
    primaryPaneIndex: () => 0,
    seriesTransform: () => null,
    indicators: () => [],
    timeToCoordinate: time => time,
    on: (ev, fn) => { bus.on(ev, fn); return () => bus.off(ev, fn); },
    off: (ev, fn) => bus.off(ev, fn),
    emit: (ev, data) => bus.emit(ev, data),
  };
  const ctl = new AlertController(chartHost, { visuals: false });
  t.after(() => ctl.destroy());

  const widget = {
    symbol: () => scope.symbol,
    exchange: () => scope.exchange,
    interval: () => scope.interval,
    chart: chartHost,
    series: {
      getData: () => bars,
      priceScale: () => ({ options: { mode: 'normal' } }),
    },
    draw: {
      get: () => null,
      list: () => [],
    },
    alerts: ctl,
  };

  const panel = makeNode('section');
  panel.setAttribute('id', 'desk-alerts');
  doc.body.append(panel);

  const notices = [];
  const ctrl = mountAlerts(() => widget, {
    container: panel,
    onNotify: (msg, kind) => notices.push({ msg, kind }),
  });

  try {
    await ctrl.refresh();

    // 1. User creates a price alert in chart widget (same call .oac-alert-editor Save makes)
    const created = ctl.add({
      title: 'BTC 105 돌파',
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
      message: '목표가 도달',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    assert.equal(created.state, 'armed');

    await new Promise(r => setTimeout(r, 30));
    await monitor.poll();

    // Verify registered in monitor & UI list
    assert.equal(monitor.snapshot().rules.length, 1);
    const listItemsBefore = panel.querySelector('[data-alerts-list]').children;
    assert.equal(listItemsBefore.length, 1);
    assert.ok(listItemsBefore[0].textContent.includes('BTC 105 돌파'));

    // 2. Price crosses 105 on live bar -> poll triggers alert and writes history
    const lastTime = bars.at(-1).time;
    bars = [
      ...bars.slice(0, -1),
      { time: lastTime, open: 100, high: 107, low: 100, close: 106, volume: 200 },
    ];
    await monitor.poll();

    const snap = monitor.snapshot();
    assert.equal(snap.history.length, 1);
    assert.equal(snap.history[0].title, 'BTC 105 돌파');
    assert.equal(snap.rules[0].alert.state, 'triggered');

    // 3. UI refresh updates history list, sends notification, and syncs widget.alerts state
    await ctrl.refresh();
    const historyItems = panel.querySelector('[data-alerts-history]').children;
    assert.equal(historyItems.length, 1);
    assert.ok(historyItems[0].textContent.includes('BTCUSDT · BTC 105 돌파'));
    assert.ok(historyItems[0].textContent.includes('발생값 105'));
    assert.ok(historyItems[0].textContent.includes('목표가 도달'));
    assert.ok(notices.some(n => n.msg.includes('BTCUSDT · BTC 105 돌파')));
    const syncedAlert = ctl.list().find(a => a.id === created.id);
    assert.equal(syncedAlert?.state, 'triggered');
    assert.ok(Number.isFinite(syncedAlert?.lastTriggeredAt));

    // 4. Synchronous capture() failure removes phantom local alert from widget.alerts
    const badDrawingWidget = {
      ...widget,
      draw: {
        get: id => (id === 'd1' ? { id: 'd1', tool: 'trend-line', paneIndex: 0, points: [{ time: lastTime, price: 100 }] } : null),
        list: () => [],
      },
    };
    // Simulate drawing alert with input indicator (unsupported by background engine -> capture throws synchronously)
    ctrl.attachWidget(badDrawingWidget);
    const phantom = ctl.add({
      id: 'phantom-draw',
      title: '잘못된 작도 알림',
      source: { kind: 'drawing', drawingId: 'd1', level: 'line', input: { instanceId: 'sma1', plotKey: 'ma' } },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'once',
    });
    assert.equal(ctl.list().some(a => a.id === phantom.id), false, 'failed capture() must roll back phantom local alert');
  } finally {
    ctrl.destroy();
    deskClient.getAlerts = origGet;
    deskClient.mutateAlerts = origMutate;
    globalThis.document = prevDoc;
    globalThis.Option = prevOption;
  }
});
