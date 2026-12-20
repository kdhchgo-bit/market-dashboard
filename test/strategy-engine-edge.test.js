import test from 'node:test';
import assert from 'node:assert/strict';
import { PineTS } from 'pinets';
import { pineInput, runBacktest, strategyExample } from '../src/strategy-engine.js';

const baseStart = Date.UTC(2026, 9, 12, 0, 0, 0) / 1000; // 2026-10-12T00:00:00Z (Monday)

function makeBars(prices, startSec = baseStart, stepSec = 60) {
  return prices.map((price, i) => ({
    time: startSec + i * stepSec,
    open: price,
    high: price + 2,
    low: price - 2,
    close: price + 1,
    volume: 100 + i,
  }));
}

const baseCryptoInput = {
  code: `//@version=6
strategy("기본", initial_capital=1000, currency=currency.USDT)
if bar_index == 0
    strategy.entry("L", strategy.long, qty=1)
if bar_index == 2
    strategy.close("L")`,
  bars: makeBars([100, 102, 110, 112]),
  market: 'crypto',
  symbol: 'BTCUSDT',
  interval: '1m',
  now: baseStart + 4 * 60,
  metadata: {
    currency: 'USDT',
    timezone: 'Etc/UTC',
    mintick: 0.01,
    mincontract: 0.00001,
    type: 'crypto',
  },
};

test('pineInput converts supported timeframes and computes UTC ms openTime/closeTime', () => {
  const cases = [
    { interval: '1m', period: '1', start: baseStart, end: baseStart + 60 },
    { interval: '5m', period: '5', start: baseStart, end: baseStart + 5 * 60 },
    { interval: '15m', period: '15', start: baseStart, end: baseStart + 15 * 60 },
    { interval: '1h', period: '60', start: baseStart, end: baseStart + 3600 },
    { interval: '4h', period: '240', start: baseStart, end: baseStart + 4 * 3600 },
    { interval: 'D', period: '1D', start: baseStart, end: baseStart + 86400 },
    { interval: 'W', period: '1W', start: baseStart, end: baseStart + 7 * 86400 },
    {
      interval: 'M',
      period: '1M',
      start: Date.UTC(2026, 1, 1) / 1000, // 2026-02-01 (28-day month)
      end: Date.UTC(2026, 2, 1) / 1000,   // 2026-03-01
    },
  ];

  for (const { interval, period, start, end } of cases) {
    const rawBar = { time: start, open: 10, high: 12, low: 9, close: 11, volume: 50 };
    const result = pineInput([rawBar], interval, 'crypto');
    assert.equal(result.period, period, `period mismatch for ${interval}`);
    assert.equal(result.bars.length, 1);
    assert.deepEqual(result.bars[0], {
      ...rawBar,
      openTime: start * 1000,
      closeTime: end * 1000,
    });
  }

  // KR 1h bar starting at 14:30 KST (05:30 UTC) clips closeTime at 15:30 KST (06:30 UTC).
  const krLateStart = Date.UTC(2026, 9, 12, 5, 30, 0) / 1000;
  const krRes = pineInput(
    [{ time: krLateStart, open: 70000, high: 70500, low: 69900, close: 70200, volume: 1000 }],
    '1h',
    'kr',
  );
  assert.equal(krRes.period, '60');
  assert.equal(krRes.bars[0].openTime, krLateStart * 1000);
  assert.equal(krRes.bars[0].closeTime, Date.UTC(2026, 9, 12, 6, 30, 0));
});

test('pineInput throws on invalid intervals', () => {
  for (const bad of ['0m', '1441m', '25h', '1s', 'invalid', '', null, undefined]) {
    assert.throws(() => pineInput([], bad, 'crypto'), TypeError);
  }
});

test('runBacktest rejects empty/whitespace code, missing //@version=5+, and missing strategy()', async () => {
  for (const code of ['', '   \n\t  ', null, undefined, 'strategy("no version")', '//@version=4\nstrategy("v4")']) {
    await assert.rejects(
      runBacktest(PineTS, { ...baseCryptoInput, code }),
      /\/\/@version=5 이상의 Pine 전략 코드를 입력하세요\./,
    );
  }

  for (const code of [
    '//@version=5\nplot(close)',
    '//@version=6\nindicator("지표")\nplot(close)',
    '//@version=6\n// strategy("commented")\nplot(close)',
  ]) {
    await assert.rejects(
      runBacktest(PineTS, { ...baseCryptoInput, code }),
      /strategy\(\) 선언이 있는 Pine 전략을 입력하세요\./,
    );
  }
});

test('runBacktest rejects fewer than 2 closed bars across intraday and exchange-daily cutoffs', async () => {
  await assert.rejects(
    runBacktest(PineTS, { ...baseCryptoInput, bars: [] }),
    /마감한 봉을 두 개 이상 불러오세요\./,
  );
  await assert.rejects(
    runBacktest(PineTS, { ...baseCryptoInput, bars: makeBars([100]) }),
    /마감한 봉을 두 개 이상 불러오세요\./,
  );
  // Two 1m bars, but `now` is 30s into the second bar -> only 1 bar is closed.
  await assert.rejects(
    runBacktest(PineTS, {
      ...baseCryptoInput,
      bars: makeBars([100, 102]),
      now: baseStart + 90,
    }),
    /마감한 봉을 두 개 이상 불러오세요\./,
  );
  // US daily bars: 2026-10-13 12:00 UTC is 08:00 EDT (tradingDay = Oct 13), so only Oct 12 is closed.
  await assert.rejects(
    runBacktest(PineTS, {
      ...baseCryptoInput,
      market: 'us',
      symbol: 'AAPL',
      interval: 'D',
      bars: makeBars([100, 102, 105], baseStart, 86400),
      now: baseStart + 86400 + 12 * 3600,
      metadata: { currency: 'USD', timezone: 'America/New_York', mintick: 0.01, mincontract: 1, type: 'stock' },
      code: '//@version=5\nstrategy("US", initial_capital=1000)\nstrategy.entry("L", strategy.long, qty=1)',
    }),
    /마감한 봉을 두 개 이상 불러오세요\./,
  );
});

test('runBacktest rejects unsupported bar magnifier and invalid slippage mintick combinations', async () => {
  await assert.rejects(
    runBacktest(PineTS, {
      ...baseCryptoInput,
      code: '//@version=6\nstrategy("Mag", currency=currency.USDT, use_bar_magnifier=true)\nstrategy.entry("L", strategy.long, qty=1)',
    }),
    /하위 봉 데이터가 필요한 Bar Magnifier는 지원하지 않습니다\./,
  );

  for (const mintick of [0, -0.01, undefined]) {
    await assert.rejects(
      runBacktest(PineTS, {
        ...baseCryptoInput,
        code: '//@version=6\nstrategy("NegSlip", currency=currency.USDT, slippage=-1)\nstrategy.entry("L", strategy.long, qty=1)',
        metadata: { ...baseCryptoInput.metadata, mintick },
      }),
      /공급처에서 호가 단위를 확인할 수 없어 틱 슬리피지를 적용할 수 없습니다\./,
    );
  }

  // Note: when mintick > 0 is present, strategy-engine delegates slippage=-1 to PineTS without rejecting.
  const negSlipAllowed = await runBacktest(PineTS, {
    ...baseCryptoInput,
    code: `//@version=6
strategy("NegSlipWithTick", initial_capital=1000, currency=currency.USDT, slippage=-1)
if bar_index == 0
    strategy.entry("L", strategy.long, qty=1)
if bar_index == 2
    strategy.close("L")`,
  });
  assert.equal(negSlipAllowed.trades.length, 1);
  assert.equal(negSlipAllowed.trades[0].entryPrice, 101.99);
  assert.equal(negSlipAllowed.trades[0].exitPrice, 112.01);
});

test('runBacktest validates result metrics across kr (KRW), us (USD), and crypto (USDT)', async () => {
  const krReport = await runBacktest(PineTS, {
    code: `//@version=5
strategy("삼성전자", initial_capital=1000000, currency=currency.KRW)
if bar_index == 0
    strategy.entry("매수", strategy.long, qty=2)
if bar_index == 2
    strategy.close("매수")`,
    bars: makeBars([50000, 50100, 50500, 51000], baseStart, 86400),
    market: 'kr',
    symbol: '005930',
    interval: 'D',
    now: baseStart + 4 * 86400, // 09:00 KST on day +4 -> 4 daily bars (0..3) closed
    metadata: { currency: 'KRW', timezone: 'Asia/Seoul', mintick: 1, mincontract: 1, type: 'stock' },
  });
  assert.equal(krReport.symbol, '005930');
  assert.equal(krReport.market, 'kr');
  assert.equal(krReport.interval, 'D');
  assert.equal(krReport.daily, true);
  assert.equal(krReport.currency, 'KRW');
  assert.equal(krReport.bars, 4);
  assert.equal(krReport.from, baseStart * 1000);
  assert.equal(krReport.to, (baseStart + 3 * 86400) * 1000);
  assert.equal(krReport.title, '삼성전자');
  assert.equal(krReport.capital, 1000000);
  assert.equal(krReport.openTrades, 0);
  assert.equal(krReport.trades.length, 1);
  assert.deepEqual(krReport.trades[0], {
    entry: (baseStart + 86400) * 1000,
    exit: (baseStart + 3 * 86400) * 1000,
    size: 2,
    entryPrice: 50100,
    exitPrice: 51000,
    profit: 1800,
  });
  assert.equal(krReport.realized, 1800);
  assert.ok(Number.isFinite(krReport.drawdown) && krReport.drawdown >= 0);
  assert.ok(Number.isFinite(krReport.drawdownPercent) && krReport.drawdownPercent >= 0);

  const usReport = await runBacktest(PineTS, {
    code: `//@version=6
strategy("AAPL Test", initial_capital=5000, currency=currency.USD)
if bar_index == 0
    strategy.entry("Long", strategy.long, qty=10)
if bar_index == 2
    strategy.close("Long")`,
    bars: makeBars([150, 152, 148, 160], baseStart, 86400),
    market: 'us',
    symbol: 'AAPL',
    interval: 'D',
    now: baseStart + 4 * 86400 + 6 * 3600, // 02:00 EDT on day +4 -> 4 daily bars (0..3) closed
    metadata: { currency: 'USD', timezone: 'America/New_York', mintick: 0.01, mincontract: 1, type: 'stock' },
  });
  assert.equal(usReport.symbol, 'AAPL');
  assert.equal(usReport.market, 'us');
  assert.equal(usReport.daily, true);
  assert.equal(usReport.currency, 'USD');
  assert.equal(usReport.bars, 4);
  assert.equal(usReport.capital, 5000);
  assert.equal(usReport.openTrades, 0);
  assert.equal(usReport.trades.length, 1);
  assert.equal(usReport.realized, 80); // (160 - 152) * 10
  assert.ok(usReport.drawdown > 0 && usReport.drawdownPercent > 0);

  const cryptoReport = await runBacktest(PineTS, {
    ...baseCryptoInput,
    code: `//@version=6
strategy("ETHUSDT", initial_capital=10000, currency=currency.USDT)
if bar_index == 0
    strategy.entry("L", strategy.long, qty=1)
if bar_index == 2
    strategy.close("L")`,
    symbol: 'ETHUSDT',
    interval: '15m',
    bars: makeBars([2000, 2020, 2050, 2100], baseStart, 900),
    now: baseStart + 4 * 900,
  });
  assert.equal(cryptoReport.symbol, 'ETHUSDT');
  assert.equal(cryptoReport.market, 'crypto');
  assert.equal(cryptoReport.interval, '15m');
  assert.equal(cryptoReport.daily, false);
  assert.equal(cryptoReport.currency, 'USDT');
  assert.equal(cryptoReport.bars, 4);
  assert.equal(cryptoReport.capital, 10000);
  assert.equal(cryptoReport.openTrades, 0);
  assert.equal(cryptoReport.trades.length, 1);
  assert.equal(cryptoReport.realized, 80); // 2100 - 2020
  assert.ok(cryptoReport.drawdown > 0 && cryptoReport.drawdownPercent > 0);

  // Currency mismatch between account currency and metadata currency is rejected.
  await assert.rejects(
    runBacktest(PineTS, {
      ...baseCryptoInput,
      code: '//@version=6\nstrategy("MismatchUSD", initial_capital=1000, currency=currency.USD)\nstrategy.entry("L", strategy.long, qty=1)',
    }),
    /환율 환산 데이터가 없습니다\./,
  );
});

test('strategyExample runs cleanly on synthetic trending bars with valid trades, realized P&L, and drawdown', async () => {
  // Downtrend (bars 0-19) -> sharp uptrend (bars 20-34) -> pullback & reversal downtrend (bars 35-54)
  // guarantees EMA(5) crosses over EMA(20) and later crosses under EMA(20).
  const closes = [
    ...Array.from({ length: 20 }, (_, i) => 120 - i),
    ...Array.from({ length: 15 }, (_, i) => 102 + i * 4),
    ...Array.from({ length: 20 }, (_, i) => 156 - i * 4),
  ];
  const bars = closes.map((close, i) => ({
    time: baseStart + i * 86400,
    open: close - 0.5,
    high: close + 2,
    low: close - 2,
    close,
    volume: 1000 + i * 10,
  }));

  const report = await runBacktest(PineTS, {
    code: strategyExample,
    bars,
    market: 'us',
    symbol: 'MSFT',
    interval: 'D',
    now: baseStart + (bars.length + 1) * 86400,
    metadata: { currency: 'USD', timezone: 'America/New_York', mintick: 0.01, mincontract: 1, type: 'stock' },
  });

  assert.equal(report.title, '이동평균 교차');
  assert.equal(report.currency, 'USD');
  assert.equal(report.capital, 10000000);
  assert.equal(report.bars, bars.length);
  assert.equal(report.openTrades, 0);
  assert.ok(report.trades.length >= 1, `expected >= 1 closed trade, got ${report.trades.length}`);
  for (const t of report.trades) {
    assert.ok(Number.isFinite(t.entry) && Number.isFinite(t.exit) && t.exit > t.entry);
    assert.ok(Number.isFinite(t.size) && t.size > 0);
    assert.ok(Number.isFinite(t.entryPrice) && t.entryPrice > 0);
    assert.ok(Number.isFinite(t.exitPrice) && t.exitPrice > 0);
    assert.ok(Number.isFinite(t.profit));
  }
  assert.ok(Number.isFinite(report.realized));
  assert.ok(Number.isFinite(report.drawdown) && report.drawdown > 0);
  assert.ok(Number.isFinite(report.drawdownPercent) && report.drawdownPercent > 0);
});
