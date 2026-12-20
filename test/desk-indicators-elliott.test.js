import test from 'node:test';
import assert from 'node:assert/strict';
import { getIndicator, IndicatorDrawings } from 'openalgo-charts';
import { PineTS } from 'pinets';
import '../src/desk-indicators.js';
import { pineInput, runBacktest } from '../src/strategy-engine.js';

const ewoDescriptor = getIndicator('ewo');
const elliottDescriptor = getIndicator('elliott-auto');

function makeLinearBars(midpoints, { spread = 1, volume = 100, startTime = 1700000000, step = 60 } = {}) {
  return midpoints.map((mid, i) => ({
    time: startTime + i * step,
    open: mid,
    high: mid + spread,
    low: mid - spread,
    close: mid,
    ...(volume === undefined ? {} : { volume }),
  }));
}

function makeRampBars(turns, stepsPerLeg = 6) {
  const prices = [turns[0]];
  for (let i = 1; i < turns.length; i++) {
    for (let j = 1; j <= stepsPerLeg; j++) {
      prices.push(turns[i - 1] + ((turns[i] - turns[i - 1]) * j) / stepsPerLeg);
    }
  }
  return prices.map((price, i) => ({
    time: 1700000000 + i * 60,
    open: price,
    high: price,
    low: price,
    close: price,
    volume: 100,
  }));
}

// ---------------------------------------------------------------------------
// 1. src/desk-indicators.js (EWO + indicator registration)
// ---------------------------------------------------------------------------

test('desk-indicators registers ewo and elliott-auto with expected metadata', () => {
  assert.ok(ewoDescriptor, 'ewo indicator should be registered');
  assert.equal(ewoDescriptor.id, 'ewo');
  assert.equal(ewoDescriptor.category, 'Momentum');
  assert.equal(ewoDescriptor.placement, 'pane');
  assert.deepEqual(
    ewoDescriptor.inputs.map(input => ({ key: input.key, default: input.default, min: input.min, max: input.max })),
    [
      { key: 'fast', default: 5, min: 1, max: 500 },
      { key: 'slow', default: 35, min: 1, max: 500 },
    ],
  );
  assert.equal(ewoDescriptor.plots.length, 1);
  assert.equal(ewoDescriptor.plots[0].key, 'ewo');

  assert.ok(elliottDescriptor, 'elliott-auto indicator should be registered');
  assert.equal(elliottDescriptor.id, 'elliott-auto');
  assert.equal(elliottDescriptor.placement, 'onchart');
});

test('ewo handles empty and short bar series by returning null-padded arrays of matching length', () => {
  assert.deepEqual(ewoDescriptor.calc([], { fast: 5, slow: 35 }), { ewo: [] });

  const threeBars = makeLinearBars([10, 20, 30]);
  assert.deepEqual(ewoDescriptor.calc(threeBars, { fast: 5, slow: 35 }), {
    ewo: [null, null, null],
  });

  // fast (2) has enough bars by index 1, but slow (5) still yields NaN on 4 bars.
  const fourBars = makeLinearBars([10, 20, 30, 40]);
  assert.deepEqual(ewoDescriptor.calc(fourBars, { fast: 2, slow: 5 }), {
    ewo: [null, null, null, null],
  });
});

test('ewo produces exact deterministic outputs for custom and default periods', () => {
  const bars = makeLinearBars([10, 20, 30, 40, 50, 60]);
  const result = ewoDescriptor.calc(bars, { fast: 2, slow: 4 });
  assert.deepEqual(result, { ewo: [null, null, null, 10, 10, 10] });

  // For midpoint[i] = i + 1, SMA(5) - SMA(35) = (35 - 5) / 2 = 15 for all i >= 34.
  const fortyMidpoints = Array.from({ length: 40 }, (_, i) => i + 1);
  const defaultResult = ewoDescriptor.calc(makeLinearBars(fortyMidpoints), { fast: 5, slow: 35 });
  assert.equal(defaultResult.ewo.length, 40);
  assert.ok(defaultResult.ewo.slice(0, 34).every(v => v === null));
  assert.deepEqual(defaultResult.ewo.slice(34), [15, 15, 15, 15, 15, 15]);
});

test('ewo ignores zero/missing volume and propagates NaN candles as null until the window clears', () => {
  const normal = makeLinearBars([10, 20, 30, 40, 50, 60], { volume: 500 });
  const zeroVol = makeLinearBars([10, 20, 30, 40, 50, 60], { volume: 0 });
  const noVol = makeLinearBars([10, 20, 30, 40, 50, 60], { volume: undefined });

  const expected = ewoDescriptor.calc(normal, { fast: 2, slow: 4 });
  assert.deepEqual(ewoDescriptor.calc(zeroVol, { fast: 2, slow: 4 }), expected);
  assert.deepEqual(ewoDescriptor.calc(noVol, { fast: 2, slow: 4 }), expected);

  const nanBars = makeLinearBars([10, 20, 30, 40, 50, 60, 70]);
  nanBars[2] = { ...nanBars[2], high: Number.NaN };
  // Slow=3 covers index 2 at indices 2, 3, 4; index 5 has clean [3,4,5] -> SMA2(50,60)-SMA3(40,50,60) = 55 - 50 = 5.
  const nanResult = ewoDescriptor.calc(nanBars, { fast: 2, slow: 3 });
  assert.deepEqual(nanResult, { ewo: [null, null, null, null, null, 5, 5] });
});

// ---------------------------------------------------------------------------
// 2. src/elliott.js (elliott-auto edge cases)
// ---------------------------------------------------------------------------

test('elliott-auto handles empty bars and series shorter than the pivot window', () => {
  for (const isConfirmed of [true, false]) {
    const emptyValues = elliottDescriptor.calc([], { periods: 3 }, {}, { barState: { isConfirmed } });
    assert.deepEqual(emptyValues, { count: [] });
    assert.deepEqual(elliottDescriptor.draws({ bars: [], values: emptyValues }), []);

    // With periods=5, a single Williams fractal requires at least 2*5 + 1 = 11 bars.
    for (const len of [1, 5, 10]) {
      const shortBars = makeRampBars([100, 110, 105]).slice(0, len);
      const values = elliottDescriptor.calc(shortBars, { periods: 5 }, {}, { barState: { isConfirmed } });
      assert.equal(values.count.length, len);
      assert.ok(values.count.every(v => v === null));
      assert.deepEqual(elliottDescriptor.draws({ bars: shortBars, values }), []);
    }
  }
});

test('elliott-auto produces no wave count on flat price bars or outside-bar spikes', () => {
  const flatBars = makeLinearBars(new Array(30).fill(100), { spread: 0, volume: 0 });
  const flatValues = elliottDescriptor.calc(flatBars, { periods: 2 }, {}, { barState: { isConfirmed: true } });
  assert.equal(flatValues.count.length, 30);
  assert.ok(flatValues.count.every(v => v === null));
  assert.deepEqual(elliottDescriptor.draws({ bars: flatBars, values: flatValues }), []);

  // Single outside bar (both highest high and lowest low in the window) is skipped safely.
  const spikeBars = makeLinearBars(new Array(15).fill(100), { spread: 1 });
  spikeBars[7] = { ...spikeBars[7], high: 500, low: 10 };
  const spikeValues = elliottDescriptor.calc(spikeBars, { periods: 2 }, {}, { barState: { isConfirmed: true } });
  assert.equal(spikeValues.count.length, 15);
  assert.ok(spikeValues.count.every(v => v === null));
  assert.deepEqual(elliottDescriptor.draws({ bars: spikeBars, values: spikeValues }), []);
});

test('elliott-auto handles extreme amplitude swings, NaN bars, and omitted confirmation context', () => {
  const scale = 1e6;
  const turns = [104, 100, 112, 106, 128, 118, 132, 123, 127, 115, 122, 120].map(p => p * scale);
  const largeBars = makeRampBars(turns);
  const largeValues = elliottDescriptor.calc(largeBars, { periods: 2 }, {}, { barState: { isConfirmed: true } });
  const largeDrawings = elliottDescriptor.draws({ bars: largeBars, values: largeValues });
  new IndicatorDrawings().setItems(largeDrawings);
  const largeLabels = largeDrawings.filter(d => d.kind === 'label');
  assert.deepEqual(largeLabels.map(l => l.text), ['0', '1', '2', '3', '4', '5', 'A', 'B', 'C']);
  assert.deepEqual(largeLabels.map(l => l.at.price), turns.slice(1, 10));
  assert.deepEqual(largeDrawings.filter(d => d.kind === 'polyline').map(l => l.points.length), [6, 4]);

  // Sub-unit bearish extreme swing
  const microTurns = [104, 100, 112, 106, 128, 118, 132, 123, 127, 115, 122, 120].map(p => (240 - p) * 1e-4);
  const microBars = makeRampBars(microTurns);
  const microValues = elliottDescriptor.calc(microBars, { periods: 2 }, {}, { barState: { isConfirmed: true } });
  const microDrawings = elliottDescriptor.draws({ bars: microBars, values: microValues });
  assert.equal(microDrawings.filter(d => d.kind === 'label').length, 9);
  assert.equal(microDrawings.find(d => d.kind === 'polyline').color, '#f48290');

  // Omitted context behaves like unconfirmed bar (slices off trailing bar).
  const unconfirmed = elliottDescriptor.calc(largeBars, { periods: 2 });
  assert.equal(unconfirmed.count.length, largeBars.length);

  // NaN values inside bars do not throw.
  const nanBars = makeRampBars([100, 120, 105, 135, 115, 150]);
  nanBars[10] = { ...nanBars[10], high: Number.NaN, low: Number.NaN };
  const nanValues = elliottDescriptor.calc(nanBars, { periods: 2 }, {}, { barState: { isConfirmed: true } });
  assert.equal(nanValues.count.length, nanBars.length);
});

// ---------------------------------------------------------------------------
// 3. src/strategy-engine.js (pineInput + runBacktest edge cases)
// ---------------------------------------------------------------------------

test('pineInput maps timeframe units, converts timestamps to ms, and handles empty or invalid intervals', () => {
  const t0 = Date.UTC(2026, 9, 12, 1, 0, 0) / 1000;
  const sampleBar = [{ time: t0, open: 10, high: 12, low: 9, close: 11, volume: 50 }];

  const expectedPeriods = [
    ['1m', '1'],
    ['15m', '15'],
    ['1h', '60'],
    ['4h', '240'],
    ['D', '1D'],
    ['3D', '3D'],
    ['W', '1W'],
    ['2W', '2W'],
    ['M', '1M'],
    ['Q', '3M'],
    ['Y', '12M'],
  ];
  for (const [interval, expectedPeriod] of expectedPeriods) {
    const out = pineInput(sampleBar, interval, 'spot');
    assert.equal(out.period, expectedPeriod);
    assert.equal(out.bars.length, 1);
    assert.equal(out.bars[0].openTime, t0 * 1000);
    assert.ok(out.bars[0].closeTime > out.bars[0].openTime);
  }

  assert.deepEqual(pineInput([], '5m', 'crypto'), { period: '5', bars: [] });

  // KR 15m bar starting at 08:50 UTC+9 (= 23:50 UTC previous day) clamps closeTime at 09:00 KST session cut.
  const krPreOpen = Date.UTC(2026, 9, 11, 23, 50, 0) / 1000;
  const krMapped = pineInput([{ time: krPreOpen, open: 1, high: 1, low: 1, close: 1 }], '15m', 'kr');
  assert.equal(krMapped.bars[0].closeTime, (krPreOpen + 10 * 60) * 1000);

  for (const badInterval of ['bad', '0m', '25h', '']) {
    assert.throws(() => pineInput(sampleBar, badInterval, 'spot'), TypeError);
  }
});

const baseStart = Date.UTC(2026, 9, 12) / 1000;
const baseBars = [100, 102, 110, 112].map((price, i) => ({
  time: baseStart + i * 60,
  open: price,
  high: price + 2,
  low: price - 2,
  close: price + 1,
  volume: 100,
}));
const validCode = `//@version=5
strategy("테스트", initial_capital=1000)
if bar_index == 0
    strategy.entry("L", strategy.long, qty=1)
if bar_index == 2
    strategy.close("L")`;
const baseInput = {
  code: validCode,
  bars: baseBars,
  market: 'spot',
  symbol: 'BTCUSDT',
  interval: '1m',
  now: baseStart + 4 * 60,
  metadata: { currency: 'USDT', timezone: 'Etc/UTC', mintick: 0.01, mincontract: 0.00001, type: 'crypto' },
};

test('runBacktest rejects missing or <5 //@version header and missing strategy() declaration', async () => {
  for (const badCode of [
    null,
    123,
    '',
    'strategy("NoVersion", initial_capital=1000)',
    '//@version=4\nstrategy("OldVersion", initial_capital=1000)',
  ]) {
    await assert.rejects(
      runBacktest(PineTS, { ...baseInput, code: badCode }),
      /\/\/@version=5 이상의 Pine 전략 코드를 입력하세요\./,
    );
  }

  await assert.rejects(
    runBacktest(PineTS, { ...baseInput, code: '//@version=5\nindicator("NotAStrategy")\nplot(close)' }),
    /strategy\(\) 선언이 있는 Pine 전략을 입력하세요\./,
  );

  // Version 5 and 10 with extra whitespace are accepted.
  const v10Code = validCode.replace('//@version=5', '  //@version = 10');
  const v10Report = await runBacktest(PineTS, { ...baseInput, code: v10Code });
  assert.equal(v10Report.capital, 1000);
});

test('runBacktest rejects empty bars and fewer than 2 closed bars (including kr daily cutoff)', async () => {
  await assert.rejects(
    runBacktest(PineTS, { ...baseInput, bars: [] }),
    /마감한 봉을 두 개 이상 불러오세요\./,
  );
  await assert.rejects(
    runBacktest(PineTS, { ...baseInput, bars: baseBars.slice(0, 1) }),
    /마감한 봉을 두 개 이상 불러오세요\./,
  );
  // 4 bars exist, but cutoff only covers the first bar's closeTime (baseStart + 60).
  await assert.rejects(
    runBacktest(PineTS, { ...baseInput, now: baseStart + 90 }),
    /마감한 봉을 두 개 이상 불러오세요\./,
  );

  // KR daily bars: tradingDay(now, 'kr') must reach at least 2 closed daily candles.
  const krDailyBars = [0, 1, 2].map(d => ({
    time: baseStart + d * 86400,
    open: 100,
    high: 105,
    low: 95,
    close: 102,
    volume: 1000,
  }));
  await assert.rejects(
    runBacktest(PineTS, {
      ...baseInput,
      market: 'kr',
      symbol: '005930',
      interval: 'D',
      bars: krDailyBars,
      metadata: { currency: 'KRW', timezone: 'Asia/Seoul', mintick: 1, mincontract: 1, type: 'stock' },
      // 2026-10-13 10:00 UTC = 19:00 KST (tradingDay = Oct 13), so only Oct 12 bar (closeTime = Oct 13 00:00 UTC) is closed.
      now: baseStart + 86400 + 10 * 3600,
    }),
    /마감한 봉을 두 개 이상 불러오세요\./,
  );
});

test('runBacktest rejects invalid params, unsupported magnifier, missing mintick for slippage, and empty engine result', async () => {
  await assert.rejects(
    runBacktest(PineTS, { ...baseInput, interval: 'invalid' }),
    TypeError,
  );
  await assert.rejects(
    runBacktest(PineTS, { ...baseInput, metadata: undefined }),
    TypeError,
  );
  await assert.rejects(
    runBacktest(PineTS, {
      ...baseInput,
      code: '//@version=5\nstrategy("M", use_bar_magnifier=true)\nstrategy.entry("L", strategy.long)',
    }),
    /하위 봉 데이터가 필요한 Bar Magnifier는 지원하지 않습니다\./,
  );
  await assert.rejects(
    runBacktest(PineTS, {
      ...baseInput,
      code: '//@version=5\nstrategy("S", slippage=2)\nstrategy.entry("L", strategy.long)',
      metadata: { ...baseInput.metadata, mintick: 0 },
    }),
    /공급처에서 호가 단위를 확인할 수 없어 틱 슬리피지를 적용할 수 없습니다\./,
  );

  // Mock PineTS checks provider wiring and missing strategy payload error.
  class NullStrategyPineTS {
    constructor(provider, tickerid, period) {
      this.provider = provider;
      this.tickerid = tickerid;
      this.period = period;
    }
    setTimezone() {}
    async run() {
      assert.throws(
        () => this.provider.getMarketData('other:SYM', this.period),
        /이 테스트는 현재 종목·주기의 봉만 제공합니다\./,
      );
      assert.throws(
        () => this.provider.getMarketData(this.tickerid, '999'),
        /이 테스트는 현재 종목·주기의 봉만 제공합니다\./,
      );
      const info = this.provider.getSymbolInfo();
      assert.equal(info.pointvalue, 1);
      assert.equal(info.tickerid, 'spot:BTCUSDT');
      return { strategy: null };
    }
  }
  await assert.rejects(
    runBacktest(NullStrategyPineTS, baseInput),
    /PineTS에서 전략 결과를 받지 못했습니다\./,
  );
});

test('runBacktest validates currency and unit mapping for KRW and USD markets', async () => {
  const krReport = await runBacktest(PineTS, {
    ...baseInput,
    market: 'kr',
    symbol: '005930',
    metadata: { currency: 'KRW', timezone: 'Asia/Seoul', mintick: 1, mincontract: 1, type: 'stock' },
    code: '//@version=5\nstrategy("KRW전략", initial_capital=1000000, currency=currency.KRW)\nstrategy.entry("L", strategy.long, qty=1)',
  });
  assert.equal(krReport.currency, 'KRW');
  assert.equal(krReport.market, 'kr');
  assert.equal(krReport.symbol, '005930');
  assert.equal(krReport.daily, false);
  assert.equal(krReport.capital, 1000000);

  await assert.rejects(
    runBacktest(PineTS, {
      ...baseInput,
      market: 'kr',
      symbol: '005930',
      metadata: { currency: 'KRW', timezone: 'Asia/Seoul', mintick: 1, mincontract: 1, type: 'stock' },
      code: '//@version=5\nstrategy("Mismatch", initial_capital=1000, currency=currency.USD)\nstrategy.entry("L", strategy.long)',
    }),
    /계좌 통화와 종목 호가 통화를 일치시켜 주세요\. 환율 환산 데이터가 없습니다\./,
  );
});
