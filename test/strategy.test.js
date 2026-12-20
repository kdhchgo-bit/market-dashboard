import test from 'node:test';
import assert from 'node:assert/strict';
import { PineTS } from 'pinets';
import { runBacktest, strategyExample } from '../src/strategy-engine.js';

const start = Date.UTC(2026, 9, 12) / 1000;
const bars = [100,102,110,112,1000].map((price, i) => ({
  time: start+i*60, open: price, high: price+2, low: price-2, close: price+1, volume: 100,
}));
const code = `//@version=6
strategy("테스트", initial_capital=1000)
if bar_index == 0
    strategy.entry("L", strategy.long, qty=1)
if bar_index == 2
    strategy.close("L")`;
const input = { code, bars, market: 'spot', symbol: 'BTCUSDT', interval: '1m', now: start + 4*60+30,
  metadata: { currency: 'USDT', timezone: 'Etc/UTC', mintick: 0.01, mincontract: 0.00001, type: 'crypto' } };

test('strategy tester reports the native next-open fills and realized P&L using completed candles only', async () => {
  const report = await runBacktest(PineTS, input);
  assert.equal(report.bars, 4);
  assert.equal(report.to, (start + 3*60)*1000);
  assert.equal(report.capital, 1000);
  assert.equal(report.currency, 'USDT');
  assert.equal(report.trades.length, 1);
  assert.deepEqual(report.trades[0], { entry: bars[1].time*1000, exit: bars[3].time*1000, size: 1,
    entryPrice: 102, exitPrice: 112, profit: 10 });
  assert.equal(report.realized, 10);
  assert.ok(report.drawdown > 0 && report.drawdownPercent > 0);
});

test('the Korean strategy example runs, and US daily candles wait for the exchange date to finish', async () => {
  const report = await runBacktest(PineTS, { ...input, market: 'us', symbol: 'AAPL', interval: 'D',
    metadata: { type: 'stock', timezone: 'America/New_York', mincontract: 1, currency: 'USD' },
    bars: bars.map((b,i) => ({ ...b, time: start+i*86400 })), code: strategyExample,
    now: start+4*86400+3600 }); // Date in New York is still start + 3 days.
  assert.equal(report.bars, 3);
  assert.equal(report.to, (start+2*86400)*1000);
  assert.equal(report.capital, 10000000);
  assert.equal(report.title, '이동평균 교차');
});

test('foreign account currency and plain indicator scripts do not publish backtest statistics', async () => {
  await assert.rejects(runBacktest(PineTS, { ...input, code: code.replace('initial_capital=1000', 'initial_capital=1000, currency="EUR"') }), /환율/);
  await assert.rejects(runBacktest(PineTS, { ...input, code: '//@version=6\nindicator("선")\nplot(close)' }), /strategy/);
});
