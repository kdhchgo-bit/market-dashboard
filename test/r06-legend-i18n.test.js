import test from 'node:test';
import assert from 'node:assert/strict';
import { registerBuiltinIndicators } from 'openalgo-charts/indicators';
import { formatInputsSummary, mountIndicatorLegend } from '../src/indicator-legend.js';
import {
  CandleFootprint,
  FOOTPRINT_TABLE_LABELS_KO,
  translateChartLabel,
} from '../src/chart-workspace.js';

registerBuiltinIndicators();

function createMiniDom() {
  class MiniElement {
    constructor(tag, doc) {
      this.tagName = String(tag).toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.dataset = {};
      this.disabled = false;
      this._text = '';
      this.className = '';
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.add(c);
          this.className = [...set].join(' ');
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.delete(c);
          this.className = [...set].join(' ');
        },
        contains: (c) => this.className.split(/\s+/).includes(c),
      };
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v ?? ''); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      child.parentNode = null;
      return child;
    }
    remove() { this.parentNode?.removeChild(this); }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
      this.listeners.get(ev).add(fn);
    }
    removeEventListener(ev, fn) { this.listeners.get(ev)?.delete(fn); }
    click() {
      if (this.disabled) return;
      for (const fn of [...(this.listeners.get('click') || [])]) {
        fn({ target: this, stopPropagation() {}, preventDefault() {} });
      }
    }
    contains(el) {
      if (el === this) return true;
      return this.children.some((c) => c.contains(el));
    }
    querySelectorAll(sel) {
      const out = [];
      const match = (node) => {
        if (sel.startsWith('.')) {
          return node.className.split(/\s+/).includes(sel.slice(1));
        }
        return node.tagName.toLowerCase() === sel.toLowerCase();
      };
      const walk = (node) => {
        for (const c of node.children) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const doc = {
    head: null,
    body: null,
    createElement(tag) { return new MiniElement(tag, doc); },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.head = new MiniElement('head', doc);
  doc.body = new MiniElement('body', doc);
  return doc;
}

test('R06: formatInputsSummary strips openalgo-charts style keys, hex colors, and empty strings for CCI', () => {
  const cciInst = {
    id: 'cci-1',
    indicatorId: 'cci',
    name: 'CCI',
    settings() {
      return {
        period: 20,
        constant: 0.015,
        color: '#26c6da',
        bandColor: '#2196f3',
        timeframe: '',
        maType: 'SMA',
        maLength: 20,
        bbMult: 2,
        maColor: '#ffeb3b',
        'cci:opacity': 100,
        'cci:width': 1.5,
        'cci:lineStyle': 'solid',
        'cci:type': 'line',
        'ma:opacity': 100,
        'ma:width': 1.5,
        'ma:lineStyle': 'solid',
        'ma:type': 'line',
        'band:opacity': 100,
      };
    },
  };
  assert.equal(formatInputsSummary(cciInst), '20, 0.015');

  const cciWithTf = {
    ...cciInst,
    settings: () => ({ ...cciInst.settings(), timeframe: '1h' }),
  };
  assert.equal(formatInputsSummary(cciWithTf), '20, 0.015, 1h');
});

test('R06: formatInputsSummary handles RSI, MACD, Bollinger, and unknown custom indicators cleanly', () => {
  assert.equal(
    formatInputsSummary({
      indicatorId: 'rsi',
      settings: () => ({
        length: 14,
        source: 'close',
        color: '#e0b020',
        overbought: 70,
        oversold: 30,
        timeframe: '',
        'rsi:opacity': 100,
        'rsi:lineStyle': 'solid',
      }),
    }),
    '14, close',
  );

  assert.equal(
    formatInputsSummary({
      indicatorId: 'macd',
      settings: () => ({
        fastPeriod: 12,
        slowPeriod: 26,
        signalPeriod: 9,
        source: 'close',
        macdColor: '#2962ff',
        'macd:width': 1.5,
      }),
    }),
    '12, 26, 9, close',
  );

  assert.equal(
    formatInputsSummary({
      indicatorId: 'custom-unknown',
      settings: () => ({
        length: 21,
        source: 'hlc3',
        empty: '   ',
        color: '#ff0000',
        'line:opacity': 100,
        'line:lineStyle': 'solid',
        lineWidth: 2,
      }),
    }),
    '21, hlc3',
  );
});

test('R06: legend inline eye, settings, alert, and remove buttons all work and respect policy', () => {
  const doc = createMiniDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  let visible = true;
  let settingsOpenedId = null;
  let alertPayload = null;
  let removedId = null;
  let list = [
    {
      id: 'cci-1',
      indicatorId: 'cci',
      name: 'CCI',
      settings: () => ({ period: 20, constant: 0.015, timeframe: '', 'cci:lineStyle': 'solid' }),
      visible: () => visible,
      setVisible: (v) => { visible = Boolean(v); },
      plots: () => [{ key: 'cci', lastValue: -22.2 }],
      policy: () => ({ configurable: true, removable: true }),
    },
  ];

  const chart = {
    indicators: () => list,
    removeIndicator: (id) => {
      removedId = id;
      list = list.filter((x) => x.id !== id);
    },
    on: () => () => {},
  };
  const widget = {
    chart,
    interval: () => '5m',
    openIndicatorSettings: (id) => { settingsOpenedId = id; },
    on: () => () => {},
  };

  const legend = mountIndicatorLegend(widget, {
    container,
    doc,
    onAddAlert: (payload) => { alertPayload = payload; },
  });

  const row = legend.element.querySelector('.il-row');
  assert.equal(row.querySelector('.il-inputs').textContent, '20, 0.015');

  // 1. Eye button toggles visibility
  row.querySelector('.il-btn-eye').click();
  assert.equal(visible, false);

  // 2. Settings button opens settings
  legend.element.querySelector('.il-btn-settings').click();
  assert.equal(settingsOpenedId, 'cci-1');

  // 3. Inline Alert button opens alert with prefilled indicator payload
  legend.element.querySelector('.il-btn-alert').click();
  assert.deepEqual(alertPayload, {
    kind: 'indicator',
    instanceId: 'cci-1',
    plotKey: 'cci',
    value: -22.2,
  });

  // 4. Inline Remove button deletes indicator
  legend.element.querySelector('.il-btn-remove').click();
  assert.equal(removedId, 'cci-1');
  assert.equal(legend.element.querySelectorAll('.il-row').length, 0);

  legend.destroy();
});

test('R06: translateChartLabel localizes indicator dialog, context menu, rail tooltips, and leaves R04 drawing alert untouched', () => {
  // Indicator dialog
  assert.equal(translateChartLabel('Search indicators', 'Search indicators'), '지표 검색');
  assert.equal(translateChartLabel('schema.ui.indicatorPicker.running', 'Running studies'), '적용된 지표');
  assert.equal(translateChartLabel('schema.ui.indicatorPicker.empty', 'No running studies'), '적용된 지표가 없습니다');
  assert.equal(translateChartLabel('schema.indicator.category.Momentum', 'Momentum'), '모멘텀');
  assert.equal(translateChartLabel('Templates', 'Templates'), '템플릿');
  assert.equal(translateChartLabel('Done', 'Done'), '완료');

  // Context menu
  assert.equal(translateChartLabel('Properties...', 'Properties...'), '속성...');
  assert.equal(translateChartLabel('Copy drawing', 'Copy drawing'), '작도 복사');
  assert.equal(translateChartLabel('Bring to front', 'Bring to front'), '맨 앞으로 가져오기');
  assert.equal(translateChartLabel('Remove all drawings ({count})', 'Remove all drawings ({count})'), '모든 작도 삭제 ({count})');
  assert.equal(translateChartLabel('Fit all bars', 'Fit all bars'), '전체 봉 맞춤');
  assert.equal(translateChartLabel('Reset view', 'Reset view'), '화면 초기화');
  assert.equal(translateChartLabel('Indicators...', 'Indicators...'), '지표...');
  assert.equal(translateChartLabel('Settings...', 'Settings...'), '설정...');

  // Drawing tools & statusline
  assert.equal(translateChartLabel('schema.drawing.trend-line.name', 'Trend line'), '추세선');
  assert.equal(translateChartLabel('schema.rail.lines.title', 'Lines'), '추세선');
  assert.equal(translateChartLabel('{count} bars', '{count} bars'), '{count}봉');

  // R04 boundary: Create drawing alert... is NOT overridden by R06
  assert.equal(translateChartLabel('Create drawing alert...', 'Create drawing alert...'), undefined);
});

test('R06: CandleFootprint localizes bottom summary table labels to Korean and restores ctx methods', () => {
  const fp = new CandleFootprint({
    tableRows: ['volume', 'askVolume', 'bidVolume', 'delta', 'deltaPct', 'cvd'],
    tableLabelWidth: 150,
    statsRowHeight: 16,
  });
  fp.setBars([
    {
      time: 1700000000,
      open: 100,
      high: 105,
      low: 95,
      close: 102,
      cells: [
        { price: 100, bid: 10, ask: 20 },
        { price: 101, bid: 15, ask: 25 },
      ],
    },
  ]);

  const drawnTexts = [];
  const origFillText = function (text) { drawnTexts.push(String(text)); };
  const origMeasureText = function (text) { return { width: String(text).length * 6 }; };
  const ctx = {
    fillText: origFillText,
    measureText: origMeasureText,
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    rect() {},
    roundRect() {},
    fill() {},
    setLineDash() {},
    clip() {},
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'middle',
  };
  const rc = {
    dpr: 1,
    plotWidth: 800,
    plotHeight: 500,
    theme: {
      upColor: '#26a69a',
      downColor: '#ef5350',
      background: '#0f172a',
      axisText: '#94a3b8',
      text: '#e2e8f0',
      grid: '#1e293b',
    },
    timeScale: {
      barSpacing: 60,
      indexToX: () => 200,
      timeToX: () => 200,
      visibleRange: () => ({ from: 0, to: 10 }),
      visibleLogicalRange: () => ({ from: 0, to: 10 }),
    },
    priceScale: {
      priceToY: (p) => 300 - (p - 100) * 20,
    },
    dataLayer: {
      timeToIndex: () => 0,
    },
    bars: [{ time: 1700000000, open: 100, high: 105, low: 95, close: 102 }],
  };

  fp.draw(ctx, rc);

  // Verify ctx methods are restored after draw()
  assert.equal(ctx.fillText, origFillText);
  assert.equal(ctx.measureText, origMeasureText);

  // Verify Korean labels were drawn instead of English
  assert.ok(drawnTexts.includes(FOOTPRINT_TABLE_LABELS_KO['Total Volume']), `Expected 총 거래량 in ${JSON.stringify(drawnTexts)}`);
  assert.ok(drawnTexts.includes(FOOTPRINT_TABLE_LABELS_KO['Total Ask Volume']));
  assert.ok(drawnTexts.includes(FOOTPRINT_TABLE_LABELS_KO['Total Bid Volume']));
  assert.ok(drawnTexts.includes(FOOTPRINT_TABLE_LABELS_KO['Delta']));
  assert.ok(drawnTexts.includes(FOOTPRINT_TABLE_LABELS_KO['Delta %']));
  assert.ok(drawnTexts.includes(FOOTPRINT_TABLE_LABELS_KO['Cumulative Delta']));
  assert.ok(!drawnTexts.includes('Total Volume'));
  assert.ok(!drawnTexts.includes('Cumulative Delta'));
});
