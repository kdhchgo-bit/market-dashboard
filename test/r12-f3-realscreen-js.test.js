import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { chartSettingsSchema, darkTheme, lightTheme } from '../node_modules/openalgo-charts/dist/openalgo-charts.mjs';
import '../node_modules/openalgo-charts/dist/openalgo-charts.indicators.mjs';
// openDateNavigation 이 입력칸을 채우고(w) 입력값을 해석하는(v) 함수 그대로다.
import { v as parseInput, w as formatInput } from '../node_modules/openalgo-charts/dist/openalgo-charts.widget.mjs';
import { CandleFootprint, translateChartLabel } from '../src/chart-workspace.js';
import { attachDataWindowPrecision } from '../src/indicator-legend.js';
import { DEFAULT_TPO_RENDER_OPTIONS, drawTpoProfiles } from '../src/tpo-renderer.js';
import { createTpoSettingsController } from '../src/tpo-settings.js';

const utc = (iso) => Date.parse(iso) / 1000;

test('이동 창: 기본값과 입력 해석이 모두 표시 시간대(Asia/Seoul) 기준이다', () => {
  const instant = utc('2026-12-06T21:20:00Z');
  const filled = formatInput(instant, 'Asia/Seoul', false);
  assert.deepEqual([filled.date, filled.time], ['2026-12-07', '06:20']);
  assert.equal(parseInput(filled.date, filled.time, 'Asia/Seoul', { blank: 'start' }), instant);
  assert.equal(parseInput('2026-12-07', '', 'Asia/Seoul', { blank: 'start' }), utc('2026-12-06T15:00:00Z'));
});

test('차트 설정 축 도움말·시간대와 개체 종류가 한글이다', () => {
  const chart = {
    theme: () => darkTheme,
    primarySeriesInfo: () => ({ type: 'candlestick', style: {}, options: {} }),
    primarySeries: () => ({ type: 'candlestick', style: {}, options: () => ({}) }),
    seriesTransform: () => null,
    timezone: () => 'Asia/Seoul',
    tradingSettings: () => ({}),
    options: () => ({}),
    seriesType: () => 'candlestick',
    priceScale: () => ({ options: () => ({}) }),
    timeScale: () => ({ options: () => ({}) }),
  };
  const inputs = chartSettingsSchema(chart, { trading: true }).flatMap((tab) => tab.inputs);
  for (const key of ['scales.mode', 'time.timezone']) {
    const input = inputs.find((i) => i.key === key);
    assert.match(translateChartLabel(`schema.settings.${key}.tooltip`, input.tooltip), /[가-힣]/);
  }
  assert.equal(translateChartLabel('schema.settings.time.timezone.label', 'Timezone'), '시간대');
  assert.equal(translateChartLabel('schema.object.kind.indicator', 'Indicator'), '지표');
});

test('풋프린트 상단 표시 라벨만 바꾸고 value 는 profile 그대로다', () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /option\[value="profile"\][\s\S]{0,120}'매도 × 매수'/);
});

function pocColors(options) {
  const used = new Set();
  const ctx = new Proxy({ canvas: { width: 1000, height: 600 }, measureText: () => ({ width: 20 }) }, {
    get: (target, key) => (key in target ? target[key] : () => {}),
    set: (target, key, value) => {
      if (key === 'strokeStyle' || key === 'fillStyle') used.add(value);
      target[key] = value;
      return true;
    },
  });
  drawTpoProfiles(ctx, {
    sessions: [{
      startTime: 1000, endTime: 2000, high: 104, low: 100, poc: 102, vah: 103, val: 101,
      levels: [{ price: 102, periods: [0, 1], letters: 'AB', count: 2 }],
    }],
    priceToY: (p) => 500 - (p - 90) * 12,
    timeToX: (t) => (t - 1000) * 0.2 + 100,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
    options,
  });
  return used;
}

test('TPO POC 색: 밝은 테마만 어둡게, 어두운 테마와 사용자 색은 유지', () => {
  const base = DEFAULT_TPO_RENDER_OPTIONS.pocColor;
  assert.ok(pocColors({ theme: 'dark' }).has(base));
  assert.ok(pocColors({ theme: 'light' }).has('#0f172a'));
  assert.ok(pocColors({ theme: 'light', pocColor: '#ff0000' }).has('#ff0000'));
});

function underVolumeColor(theme) {
  const fills = [];
  const ctx = new Proxy({ measureText: () => ({ width: 10 }) }, {
    get: (target, key) => {
      if (key === 'fillText') return (text) => fills.push([text, target.fillStyle]);
      return key in target ? target[key] : () => {};
    },
  });
  const view = new CandleFootprint({ showDeltaLabels: true, font: 10, textColor: '#eef2f8' });
  view._columnBottom = () => 100;
  view._format = (n) => `n${n}`;
  const col = { x: 50, width: 60, bar: { delta: 5, rows: [] }, stats: { volume: 836 } };
  view._drawUnder(ctx, { dpr: 1, theme }, col, new Proxy({ bg: theme.background }, { get: (t, k) => t[k] ?? '#26a69a' }), 500);
  return fills.find(([text]) => text === 'n836')?.[1];
}

test('풋프린트 봉 아래 거래량: 어두운 테마는 그대로, 밝은 테마는 축 글자색', () => {
  assert.equal(underVolumeColor(darkTheme), '#eef2f8');
  assert.equal(underVolumeColor(lightTheme), lightTheme.axisText);
});

test('데이터 창: 가격 차트 지표(SMA)만 가격 정밀도로 표시한다', () => {
  const row = (key, text) => {
    const cell = { textContent: text };
    return { dataset: { key }, cell, querySelector: () => cell };
  };
  const rows = [row('a:ma', '46,662.62222222'), row('b:rsi', '55.23469076')];
  attachDataWindowPrecision({
    root: { querySelectorAll: () => rows },
    chart: {
      primarySeries: () => ({ priceScale: () => ({ format: (n) => n.toFixed(1) }) }),
      indicators: () => [{ id: 'a', indicatorId: 'sma' }, { id: 'b', indicatorId: 'rsi' }],
    },
  }).apply();
  assert.equal(rows[0].cell.textContent, '46662.6');
  assert.equal(rows[1].cell.textContent, '55.23469076');
});

function fakeDocument() {
  const make = () => {
    const listeners = new Map();
    const classes = new Set();
    const el = {
      children: [], style: {}, hidden: false, dataset: {},
      classList: {
        add: (...n) => n.forEach((x) => classes.add(x)),
        remove: (...n) => n.forEach((x) => classes.delete(x)),
        contains: (n) => classes.has(n),
        toggle: () => {},
      },
      set className(value) { String(value).split(/\s+/).forEach((x) => classes.add(x)); },
      get className() { return [...classes].join(' '); },
      appendChild(child) { el.children.push(child); child.parentNode = el; return child; },
      insertBefore(child) { return el.appendChild(child); },
      setAttribute(k, v) { el[`attr:${k}`] = String(v); },
      getAttribute: (k) => el[`attr:${k}`] ?? null,
      removeAttribute() {},
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
      removeEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      contains: () => false,
      focus() {},
      remove() {},
      click() { for (const fn of listeners.get('click') ?? []) fn({ preventDefault() {}, stopPropagation() {} }); },
    };
    return el;
  };
  const doc = make();
  doc.createElement = () => Object.assign(make(), { ownerDocument: doc });
  doc.head = make();
  doc.body = make();
  doc.documentElement = make();
  return doc;
}

test('TPO 세부 설정을 열면 간단 설정창은 감추고, 닫으면 되돌린다', () => {
  const doc = fakeDocument();
  const controller = createTpoSettingsController({ anchorEl: doc.body.appendChild(doc.createElement()), doc, document: doc });
  const root = controller.element;
  root.classList.add('tpo-settings--anchored');
  const find = (name) => root.children.find((c) => c.classList.contains(name));
  const popover = find('tpo-settings-popover');
  find('tpo-settings-detail-btn').click();
  assert.equal(popover.hidden, false);
  assert.equal(root.style.visibility, 'hidden');
  assert.equal(popover.style.visibility, 'visible');
  controller.closePopover();
  assert.equal(popover.hidden, true);
  assert.equal(root.style.visibility, '');
});
