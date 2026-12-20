import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { INDICATOR_CATALOG, loadIndicator, getCatalogEntry, getLoadedIndicatorIds } from '../vendor/lwc-indicators/loader.mjs';
import { runCatalogIndicator, createPineCatalogController } from '../src/pine-catalog.js';

function makeBars(count = 200, stepSec = 86400) {
  const bars = [];
  let price = 100;
  const startTime = 1700000000;
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i * 0.25) * 4.5 + Math.cos(i * 0.09) * 3.0;
    const trend = i < 70 ? 0.2 : i < 140 ? -0.25 : 0.3;
    const open = Number(price.toFixed(4));
    const close = Number(Math.max(10, price + trend + wave * 0.4).toFixed(4));
    const high = Number((Math.max(open, close) + 1.4 + (i % 4) * 0.35).toFixed(4));
    const low = Number((Math.min(open, close) - 1.4 - ((i + 1) % 4) * 0.3).toFixed(4));
    const volume = 1000 + ((i * 173) % 2500);
    bars.push({ time: startTime + i * stepSec, open, high, low, close, volume });
    price = close;
  }
  return bars;
}

function countFiniteValues(richPlots) {
  let total = 0;
  for (const plot of richPlots) {
    if (plot.options?.style === 'hline') continue;
    for (const pt of plot.points ?? []) {
      if (Array.isArray(pt.value)) {
        if (Number.isFinite(pt.value[0]) || Number.isFinite(pt.value[1])) total += 1;
      } else if (Number.isFinite(pt.value) || pt.value === true) {
        total += 1;
      }
    }
  }
  return total;
}

describe('T12: 45종 지표 전수 계산 및 plot/fill/hline/marker/barcolor/alertcondition 매핑', () => {
  it('모든 45종 지표가 200봉 샘플에서 최소 1개 이상의 유효한 렌더링 포인트를 생성한다', async () => {
    const bars = makeBars(200, 86400);
    const emptyIds = [];

    for (const entry of INDICATOR_CATALOG) {
      const out = await runCatalogIndicator(entry.id, bars);
      const count = countFiniteValues(out.richPlots);
      if (count === 0) emptyIds.push(entry.id);
    }

    assert.deepEqual(emptyIds, [], `0-point indicators found: ${emptyIds.join(', ')}`);
  });

  it('drawing 기반 3종(pivot-points-standard, zigzag, nadaraya-watson-envelope)이 line/marker 플롯으로 정상 변환된다', async () => {
    const bars = makeBars(200, 86400);

    const pivots = await runCatalogIndicator('pivot-points-standard', bars);
    const pivotLines = pivots.richPlots.filter((p) => !p.options?.style || p.options.style === 'line');
    const pivotLabels = pivots.richPlots.filter((p) => p.options?.style === 'shape');
    assert.ok(pivotLines.length >= 3, `expected >= 3 pivot level plots, got ${pivotLines.length}`);
    assert.ok(pivotLabels.length >= 1, 'expected pivot label markers');

    const zz = await runCatalogIndicator('zigzag', bars);
    const zzLine = zz.richPlots.find((p) => p.name === 'zigzag_line');
    assert.ok(zzLine && zzLine.points.length >= 2, 'expected zigzag polyline points');
    const zzLabels = zz.richPlots.find((p) => p.options?.style === 'shape');
    assert.ok(zzLabels && zzLabels.points.length >= 2, 'expected zigzag pivot markers');

    const nw = await runCatalogIndicator('nadaraya-watson-envelope', bars);
    const nwLines = nw.richPlots.filter((p) => !p.options?.style || p.options.style === 'line');
    assert.ok(nwLines.some((p) => p.points.some((pt) => Number.isFinite(pt.value))), 'expected finite NWE envelope lines');
  });

  it('wavetrend 및 qqe-mod의 { value, options } 형식 hline이 정상 매핑된다', async () => {
    const bars = makeBars(200, 86400);

    const wt = await runCatalogIndicator('wavetrend', bars);
    const wtHlines = wt.richPlots.filter((p) => p.options?.style === 'hline');
    assert.ok(wtHlines.length >= 3, `expected >= 3 wavetrend hlines, got ${wtHlines.length}`);
    assert.ok(wtHlines.some((h) => h.options.price === 60), 'expected OB1=60 hline');
    assert.ok(wtHlines.some((h) => h.options.price === -60), 'expected OS1=-60 hline');

    const qqe = await runCatalogIndicator('qqe-mod', bars);
    const qqeHlines = qqe.richPlots.filter((p) => p.options?.style === 'hline');
    assert.ok(qqeHlines.some((h) => h.options.price === 0), 'expected QQE zero hline');
  });

  it('fillConfig(stoch/rsi), per-bar fill.colors(ichimoku), transp(supertrend)가 정상 매핑된다', async () => {
    const bars = makeBars(200, 86400);

    const stoch = await runCatalogIndicator('stoch', bars);
    const stochFill = stoch.richPlots.find((p) => p.options?.style === 'fill');
    assert.ok(stochFill && stochFill.points.length > 0, 'expected stoch fillConfig band fill');
    assert.equal(stochFill.options.color, '#2962FF1A');

    const ichi = await runCatalogIndicator('ichimoku', bars);
    const ichiFill = ichi.richPlots.find((p) => p.options?.style === 'fill');
    assert.ok(ichiFill, 'expected ichimoku cloud fill');
    assert.ok(ichiFill.points.some((pt) => typeof pt.color === 'string' && pt.color.length > 0), 'expected per-bar cloud colors');
    assert.ok(!ichi.richPlots.some((p) => p.name === 'plot7' || p.name === 'plot8'), 'display:none anchor plots should be omitted');

    const st = await runCatalogIndicator('supertrend', bars);
    const stFills = st.richPlots.filter((p) => p.options?.style === 'fill');
    assert.equal(stFills.length, 2);
    assert.match(stFills[0].options.color, /^rgba\(/, 'transp=90 should convert hex to rgba');
    assert.ok(!st.richPlots.some((p) => p.name === 'plot2'), 'display:none midpoint anchor should be omitted');
  });

  it('vwap result.visibility 및 parabolic-sar style=cross -> circles 매핑이 적용된다', async () => {
    const bars = makeBars(200, 86400);

    const vwap = await runCatalogIndicator('vwap', bars);
    const vwapPlotIds = vwap.richPlots.filter((p) => p.options?.style !== 'fill').map((p) => p.name);
    assert.ok(vwapPlotIds.includes('plot0') && vwapPlotIds.includes('plot1') && vwapPlotIds.includes('plot2'));
    assert.ok(!vwapPlotIds.includes('plot3') && !vwapPlotIds.includes('plot5'), 'disabled bands 2/3 should be hidden');

    const sar = await runCatalogIndicator('parabolic-sar', bars);
    assert.equal(sar.richPlots[0].options.style, 'circles');
  });

  it('barColors(wavetrend, ut-bot)와 alertConditions(6종)가 누락 없이 매핑된다', async () => {
    const bars = makeBars(200, 86400);

    const wt = await runCatalogIndicator('wavetrend', bars);
    const wtBarColor = wt.richPlots.find((p) => p.options?.style === 'barcolor');
    assert.ok(wtBarColor && wtBarColor.points.length > 0, 'expected wavetrend barcolor plot');

    const ut = await runCatalogIndicator('ut-bot', bars);
    const utBarColor = ut.richPlots.find((p) => p.options?.style === 'barcolor');
    assert.ok(utBarColor && utBarColor.points.length > 0, 'expected ut-bot barcolor plot');
    assert.ok(ut.richPlots.some((p) => p.options?.style === 'shape'), 'expected ut-bot buy/sell markers');

    const alertIds = ['rsi', 'macd', 'supertrend', 'awesome-oscillator', 'ut-bot', 'qqe-mod'];
    for (const id of alertIds) {
      const out = await runCatalogIndicator(id, bars);
      assert.ok(Array.isArray(out.alertConditions) && out.alertConditions.length >= 2, `expected alertConditions for ${id}`);
      for (const ac of out.alertConditions) {
        assert.equal(typeof ac.id, 'string');
        assert.equal(typeof ac.title, 'string');
        assert.equal(typeof ac.triggered, 'boolean');
        assert.ok(Array.isArray(ac.times));
      }
    }
  });

  it('데이터가 매우 적은 경우(0봉, 1봉, 5봉)에도 예외 없이 안전하게 처리된다', async () => {
    for (const len of [0, 1, 5]) {
      const bars = makeBars(len, 86400);
      for (const entry of INDICATOR_CATALOG) {
        const out = await runCatalogIndicator(entry.id, bars);
        assert.ok(Array.isArray(out.richPlots), `expected richPlots array for ${entry.id} on ${len} bars`);
      }
    }
  });

  it('loader.mjs가 getCatalogEntry 및 지연 로딩 캐시 상태를 제공한다', async () => {
    const meta = getCatalogEntry('rsi');
    assert.equal(meta?.shortTitle, 'RSI');
    assert.equal(getCatalogEntry('does-not-exist'), null);
    assert.ok(Array.isArray(getLoadedIndicatorIds()));
    const loaded = await loadIndicator('sma');
    assert.ok(loaded && typeof loaded.calculate === 'function');
    assert.ok(getLoadedIndicatorIds().includes('sma'));
  });
});

describe('T12: createPineCatalogController UI 접근성·한국어 라벨·키보드 탐색', () => {
  function createSimpleDom() {
    class El {
      constructor(tag, doc) {
        this.tagName = tag.toUpperCase();
        this.ownerDocument = doc;
        this.children = [];
        this.attrs = new Map();
        this.listeners = new Map();
        this.className = '';
        this.textContent = '';
        this.value = '';
        this.parentNode = null;
      }
      setAttribute(k, v) { this.attrs.set(k, String(v)); }
      getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
      appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
      replaceChildren(...ns) { this.children = []; for (const n of ns) this.appendChild(n); }
      addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
      dispatchEvent(ev) {
        const type = typeof ev === 'string' ? ev : ev.type;
        const payload = typeof ev === 'string' ? { type, target: this } : ev;
        for (const fn of this.listeners.get(type) ?? []) fn(payload);
      }
      findAll(pred, out = []) { if (pred(this)) out.push(this); for (const c of this.children) c.findAll(pred, out); return out; }
    }
    const doc = {
      head: null,
      createElement(t) { return new El(t, doc); },
      querySelector() { return null; },
    };
    doc.head = new El('head', doc);
    return doc;
  }

  it('한국어 배지(오버레이/표준/커뮤니티), ARIA 속성, 키보드(ArrowDown/Enter/Escape) 탐색을 지원한다', async () => {
    const doc = createSimpleDom();
    const container = doc.createElement('div');
    let selected = null;
    const ctrl = createPineCatalogController({
      container,
      onSelect(payload) { selected = payload; },
    });

    const list = container.findAll((el) => el.className === 'pine-catalog-list')[0];
    assert.equal(list.getAttribute('role'), 'listbox');

    const overlayBadges = container.findAll((el) => el.className.includes('is-overlay'));
    assert.ok(overlayBadges.length > 0);
    assert.equal(overlayBadges[0].textContent, '오버레이');

    const search = container.findAll((el) => el.className === 'pine-catalog-search')[0];
    search.value = 'MACD';
    search.dispatchEvent('input');
    search.dispatchEvent({ type: 'keydown', key: 'ArrowDown', preventDefault() {} });
    assert.equal(ctrl.getSelectedId(), 'macd');

    search.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(selected && selected.id === 'macd');
    assert.ok(Array.isArray(selected.alertConditions) && selected.alertConditions.length === 2);

    search.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
    assert.equal(search.value, '');
    ctrl.destroy();
  });
});
