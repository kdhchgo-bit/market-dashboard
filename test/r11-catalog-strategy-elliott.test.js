import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { PineTS } from 'pinets';
import { getIndicator } from 'openalgo-charts';

import { INDICATOR_CATALOG, loadIndicator } from '../vendor/lwc-indicators/loader.mjs';
import { runCatalogIndicator } from '../src/pine-catalog.js';
import { runBacktest } from '../src/strategy-engine.js';
import '../src/elliott.js';

function makeSyntheticBars(n = 500, mode = 'normal') {
  const bars = [];
  const startSec = 1700000000;
  let price = 100.0;
  let s = 42;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < n; i++) {
    const time = startSec + i * 3600;
    if (mode === 'flat') {
      bars.push({ time, open: 100, high: 100, low: 100, close: 100, volume: 1000 });
      continue;
    }
    const drift = Math.sin(i / 25) * 0.008 + Math.cos(i / 73) * 0.004;
    const shock = (rand() - 0.5) * 0.025;
    const open = price;
    const close = Math.max(price * (1 + drift + shock), 1);
    const spread = Math.abs(close - open) + price * (0.004 + rand() * 0.01);
    const high = Math.max(open, close) + spread * 0.6;
    const low = Math.max(1e-7, Math.min(open, close) - spread * 0.6);
    const volume = mode === 'zerovol' ? 0 : Math.round(500 + rand() * 5000);
    bars.push({ time, open, high, low, close, volume });
    price = close;
  }
  return bars;
}

function makeWaveBars(targets, periods = 3) {
  const bars = [];
  const step = 3600;
  let t = 1700000000;
  const pushBar = (p) => {
    bars.push({ time: t, open: p, high: p, low: p, close: p, volume: 1000 });
    t += step;
  };
  const segLen = Math.max(periods + 2, 6);
  // Leading prefix so targets[0] forms a confirmed Williams Fractal
  const leadDir = targets[1] > targets[0] ? 1 : -1;
  for (let k = periods + 2; k >= 1; k--) {
    pushBar(targets[0] + leadDir * k * 2);
  }
  for (let s = 0; s < targets.length - 1; s++) {
    const a = targets[s];
    const b = targets[s + 1];
    for (let k = (s === 0 ? 0 : 1); k <= segLen; k++) {
      const ratio = k / segLen;
      pushBar(a + (b - a) * ratio);
    }
  }
  // Trailing opposite swing + confirmation bars so targets[-1] is committed (not popped by fixedPivots)
  const last = targets.at(-1);
  const prev = targets.at(-2);
  const tailDir = last > prev ? -1 : 1;
  const tailPeak = last + tailDir * 15;
  for (let k = 1; k <= segLen; k++) {
    pushBar(last + (tailPeak - last) * (k / segLen));
  }
  for (let k = 1; k <= periods + 2; k++) {
    pushBar(tailPeak - tailDir * k * 2);
  }
  return bars;
}

describe('R11: 45종 지표 카탈로그 전수 실행 검증 (500봉 합성 OHLCV + 엣지케이스)', () => {
  const bars500 = makeSyntheticBars(500, 'normal');
  const barsFlat = makeSyntheticBars(500, 'flat');
  const barsZeroVol = makeSyntheticBars(500, 'zerovol');

  it('45종 전 지표가 500봉에서 예외·전부NaN·길이불일치·200ms 초과 없이 계산된다', async () => {
    assert.equal(INDICATOR_CATALOG.length, 45);
    for (const entry of INDICATOR_CATALOG) {
      const mod = await loadIndicator(entry.id);
      assert.ok(mod && typeof mod.calculate === 'function', `${entry.id} module load failed`);

      const t0 = performance.now();
      const raw = mod.calculate(bars500);
      const elapsed = performance.now() - t0;

      assert.ok(elapsed <= 200, `${entry.id} exceeded 200ms on 500 bars: ${elapsed.toFixed(2)}ms`);

      let finiteCount = 0;
      for (const [plotId, arr] of Object.entries(raw?.plots || {})) {
        assert.ok(Array.isArray(arr), `${entry.id}.${plotId} must be an array`);
        assert.equal(arr.length, bars500.length, `${entry.id}.${plotId} length mismatch: ${arr.length} != ${bars500.length}`);
        for (const pt of arr) {
          const v = typeof pt === 'object' && pt !== null ? pt.value : pt;
          if (typeof v === 'number') {
            assert.ok(!(!Number.isFinite(v) && !Number.isNaN(v)), `${entry.id}.${plotId} contains Infinity`);
            if (Number.isFinite(v)) finiteCount++;
          }
        }
      }
      const drawingCount = (raw?.lines?.length || 0) + (raw?.labels?.length || 0)
        + (raw?.boxes?.length || 0) + (raw?.polylines?.length || 0) + (raw?.markers?.length || 0);
      assert.ok(finiteCount > 0 || drawingCount > 0, `${entry.id} produced all-NaN plots and zero drawings`);

      const cat = await runCatalogIndicator(entry.id, bars500);
      assert.ok(Array.isArray(cat.richPlots) && cat.richPlots.length > 0, `${entry.id} richPlots empty`);
    }
  });

  it('45종 전 지표가 단기봉(0/1/2/5봉)·평탄봉·무거래량봉에서 예외 및 Infinity 없이 동작한다', async () => {
    const cases = [
      ['empty0', []],
      ['bar1', bars500.slice(0, 1)],
      ['bar2', bars500.slice(0, 2)],
      ['bar5', bars500.slice(0, 5)],
      ['flat500', barsFlat],
      ['zeroVol500', barsZeroVol],
    ];
    for (const entry of INDICATOR_CATALOG) {
      const mod = await loadIndicator(entry.id);
      for (const [label, sample] of cases) {
        const raw = mod.calculate(sample);
        assert.ok(raw && typeof raw === 'object', `${entry.id} on ${label} returned invalid result`);
        for (const [plotId, arr] of Object.entries(raw.plots || {})) {
          if (!Array.isArray(arr)) continue;
          assert.equal(arr.length, sample.length, `${entry.id}.${plotId} on ${label} length mismatch`);
          for (const pt of arr) {
            const v = typeof pt === 'object' && pt !== null ? pt.value : pt;
            if (typeof v === 'number') {
              assert.ok(!(!Number.isFinite(v) && !Number.isNaN(v)), `${entry.id}.${plotId} on ${label} contains Infinity`);
            }
          }
        }
      }
    }
  });

  it('nadaraya-watson-envelope는 repaint=false(비리페인팅) 및 h=0에서도 안전하게 유효 플롯을 생성한다', async () => {
    const mod = await loadIndicator('nadaraya-watson-envelope');
    const nonRepaint500 = mod.calculate(bars500, { repaint: false });
    const p0 = nonRepaint500.plots.plot0.filter((pt) => Number.isFinite(pt.value)).length;
    const p1 = nonRepaint500.plots.plot1.filter((pt) => Number.isFinite(pt.value)).length;
    assert.ok(p0 > 400 && p1 > 400, `expected >400 finite non-repaint points, got ${p0}, ${p1}`);

    const nonRepaint200 = mod.calculate(bars500.slice(0, 200), { repaint: false });
    assert.ok(nonRepaint200.plots.plot0.filter((pt) => Number.isFinite(pt.value)).length > 150);

    const zeroH = mod.calculate(bars500.slice(0, 50), { h: 0, repaint: true });
    assert.equal(zeroH.plots.plot0.length, 50);
  });

  it('ichimoku plot2(후행스팬) 길이가 입력 봉 길이와 일치하고 500봉·5봉 모두 안전하다', async () => {
    const mod = await loadIndicator('ichimoku');
    const r500 = mod.calculate(bars500);
    assert.equal(r500.plots.plot2.length, 500);
    assert.equal(r500.plots.plot2.filter((p) => Number.isFinite(p.value)).length, 475);
    assert.ok(Number.isNaN(r500.plots.plot2[499].value));

    const r5 = mod.calculate(bars500.slice(0, 5));
    assert.equal(r5.plots.plot2.length, 5);
  });

  it('pivot-points-standard는 6개 피벗 유형을 모두 계산하고 단기봉에서는 예외 대신 경고를 반환한다', async () => {
    const mod = await loadIndicator('pivot-points-standard');
    for (const pivotType of ['Traditional', 'Fibonacci', 'Woodie', 'Classic', 'DM', 'Camarilla']) {
      const r = mod.calculate(bars500, { pivotType });
      assert.ok((r.lines?.length || 0) > 0, `${pivotType} produced no lines`);
    }
    const shortRes = mod.calculate(bars500.slice(0, 5));
    assert.equal(shortRes.lines.length, 0);
    assert.ok(typeof shortRes.warning === 'string' && shortRes.warning.length > 0);
  });
});

describe('R11: 전략 엔진 수수료·미래참조 검증', () => {
  const stratBars = Array.from({ length: 120 }, (_, i) => {
    const price = 100 + Math.sin(i / 8) * 15 + i * 0.2;
    return {
      time: 1700000000 + i * 3600,
      open: price,
      high: price + 2,
      low: price - 2,
      close: price + 0.5,
      volume: 1000,
    };
  });
  const nowClosed = stratBars.at(-1).time + 7200;
  const metadata = { currency: 'USDT', timezone: 'Etc/UTC', mintick: 0.01, mincontract: 0.001, type: 'crypto' };

  const buildCode = (extraArgs = '') => `//@version=6
strategy("R11 Test", initial_capital=10000, default_qty_type=strategy.fixed, default_qty_value=10${extraArgs})
fast = ta.ema(close, 5)
slow = ta.ema(close, 15)
if ta.crossover(fast, slow)
    strategy.entry("L", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("L")`;

  it('수수료(percent / cash_per_order / cash_per_contract)가 실현손익과 총 수수료에 정확히 반영된다', async () => {
    const base = await runBacktest(PineTS, {
      code: buildCode(''),
      bars: stratBars,
      symbol: 'BTCUSDT',
      interval: '1h',
      market: 'binance',
      metadata,
      now: nowClosed,
    });
    const pct = await runBacktest(PineTS, {
      code: buildCode(', commission_type=strategy.commission.percent, commission_value=0.1'),
      bars: stratBars,
      symbol: 'BTCUSDT',
      interval: '1h',
      market: 'binance',
      metadata,
      now: nowClosed,
    });
    const cashOrder = await runBacktest(PineTS, {
      code: buildCode(', commission_type=strategy.commission.cash_per_order, commission_value=5'),
      bars: stratBars,
      symbol: 'BTCUSDT',
      interval: '1h',
      market: 'binance',
      metadata,
      now: nowClosed,
    });
    const cashContract = await runBacktest(PineTS, {
      code: buildCode(', commission_type=strategy.commission.cash_per_contract, commission_value=0.5'),
      bars: stratBars,
      symbol: 'BTCUSDT',
      interval: '1h',
      market: 'binance',
      metadata,
      now: nowClosed,
    });

    assert.equal(base.commission, 0);
    assert.ok(pct.commission > 0, 'percent commission must be > 0');
    assert.ok(Math.abs((base.realized - pct.realized) - pct.commission) < 1e-6, 'percent commission deduction mismatch');

    // 1 closed trade (2 orders) + 1 open trade (1 order) = 3 orders * $5 = $15
    assert.ok(Math.abs(cashOrder.commission - 15) < 1e-6, `expected $15 cash_per_order commission, got ${cashOrder.commission}`);
    assert.ok(Math.abs((base.realized - cashOrder.realized) - 15) < 1e-6);

    // 3 orders * 10 contracts * $0.5 = $15
    assert.ok(Math.abs(cashContract.commission - 15) < 1e-6, `expected $15 cash_per_contract commission, got ${cashContract.commission}`);
    assert.ok(Math.abs((base.realized - cashContract.realized) - 15) < 1e-6);
  });

  it('미래참조 방지: 기본 체결은 다음 봉 시가(open)이며 미마감 봉의 극단 가격 변동을 완전히 차단한다', async () => {
    const clean = await runBacktest(PineTS, {
      code: buildCode(''),
      bars: stratBars,
      symbol: 'BTCUSDT',
      interval: '1h',
      market: 'binance',
      metadata,
      now: nowClosed,
    });
    assert.equal(clean.processOrdersOnClose, false);
    assert.ok(clean.trades.length >= 1);

    // Verify entry price matches exact open price of the entry bar (no lookahead to close/high/low)
    const firstTrade = clean.trades[0];
    const entryBar = stratBars.find((b) => b.time * 1000 === firstTrade.entry);
    assert.ok(entryBar, 'entry bar must exist');
    assert.ok(Math.abs(firstTrade.entryPrice - entryBar.open) <= metadata.mintick, `default entry (${firstTrade.entryPrice}) must fill at next-bar open (${entryBar.open}) within mintick`);

    // Append an unclosed future bar with extreme spike; now is mid-bar so it must be excluded
    const withUnclosed = [
      ...stratBars,
      { time: stratBars.at(-1).time + 3600, open: 5000, high: 9000, low: 1, close: 8000, volume: 999999 },
    ];
    const midBarNow = stratBars.at(-1).time + 3600 + 1800;
    const filtered = await runBacktest(PineTS, {
      code: buildCode(''),
      bars: withUnclosed,
      symbol: 'BTCUSDT',
      interval: '1h',
      market: 'binance',
      metadata,
      now: midBarNow,
    });
    assert.equal(filtered.bars, clean.bars);
    assert.equal(filtered.realized, clean.realized);
    assert.deepEqual(filtered.trades, clean.trades);
  });
});

describe('R11: 엘리엇 파동 계산·규칙·엣지케이스 검증', () => {
  const elliott = getIndicator('elliott-auto');

  it('상승 5파 충격파 + ABC 조정파를 정확히 탐지하고 9개 라벨(0~5, A~C)을 생성한다', () => {
    // 0=100, 1=120, 2=110, 3=150 (w3=40 > w1=20, w5=25), 4=135 (> w1=120), 5=160, A=140, B=150 (<5), C=130 (<A)
    const bars = makeWaveBars([100, 120, 110, 150, 135, 160, 140, 150, 130], 3);
    const values = elliott.calc(bars, { periods: 3 }, null, { barState: { isConfirmed: true } });
    const draws = elliott.draws({ bars, values });
    const labels = draws.filter((d) => d.kind === 'label').map((d) => d.text);
    assert.deepEqual(labels, ['0', '1', '2', '3', '4', '5', 'A', 'B', 'C']);
    const polylines = draws.filter((d) => d.kind === 'polyline');
    assert.equal(polylines.length, 2, 'impulse + correction polylines');
  });

  it('하락 5파 충격파 + ABC 반등 조정을 정확히 탐지한다', () => {
    // Bearish: 0=200, 1=180, 2=190, 3=140, 4=160 (<180), 5=120, A=145, B=130 (>120), C=155 (>145)
    const bars = makeWaveBars([200, 180, 190, 140, 160, 120, 145, 130, 155], 3);
    const values = elliott.calc(bars, { periods: 3 }, null, { barState: { isConfirmed: true } });
    const draws = elliott.draws({ bars, values });
    const labels = draws.filter((d) => d.kind === 'label').map((d) => d.text);
    assert.deepEqual(labels, ['0', '1', '2', '3', '4', '5', 'A', 'B', 'C']);
  });

  it('충격파 불변 규칙 위반(2파 기점 이탈 / 3파 최단 / 4파 1파 침범)을 모두 거부한다', () => {
    const invalidCases = [
      ['wave2_retrace', [100, 120, 95, 150, 135, 160]],
      ['wave3_shortest', [100, 130, 120, 135, 131, 170]], // w1=30, w3=15, w5=39
      ['wave4_overlap', [100, 125, 110, 150, 120, 165]], // w4=120 <= w1=125
    ];
    for (const [name, seq] of invalidCases) {
      const bars = makeWaveBars(seq, 3);
      const values = elliott.calc(bars, { periods: 3 }, null, { barState: { isConfirmed: true } });
      const draws = elliott.draws({ bars, values });
      assert.equal(draws.length, 0, `${name} should not form a valid impulse`);
    }
  });

  it('settings 미전달, 빈 배열, 미마감 봉, draws() 불완전 입력에서도 예외 없이 안전하게 동작한다', () => {
    const bars = makeWaveBars([100, 120, 110, 150, 135, 160], 3);
    assert.doesNotThrow(() => elliott.calc(bars, undefined, null, { barState: { isConfirmed: true } }));
    assert.deepEqual(elliott.calc([], undefined, null, { barState: { isConfirmed: true } }), { count: [] });
    assert.deepEqual(elliott.draws({ bars: [], values: { count: [] } }), []);
    assert.deepEqual(elliott.draws({ bars: bars.slice(0, 3), values: { count: [100, null, null] } }), []);
  });
});
