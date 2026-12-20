import { candleEnd, timeframe, tradingDay } from './markets.js';

export const strategyExample = `//@version=6
strategy("이동평균 교차", initial_capital=10000000, default_qty_type=strategy.percent_of_equity, default_qty_value=10, commission_type=strategy.commission.percent, commission_value=0.05)
fast = ta.ema(close, 5)
slow = ta.ema(close, 20)
if ta.crossover(fast, slow)
    strategy.entry("매수", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("매수")`;

export function pineInput(bars, interval, market) {
  const frame = timeframe(interval);
  const period = frame.months ? frame.months + 'M' : frame.weekly ? frame.seconds / 604800 + 'W'
    : frame.seconds >= 86400 ? frame.seconds / 86400 + 'D' : String(frame.seconds / 60);
  return { period, bars: bars.map(bar => ({
    ...bar, openTime: bar.time * 1000, closeTime: candleEnd(frame, bar.time, market) * 1000,
  })) };
}

export async function runBacktest(PineTS, { code, bars, symbol, interval, market, metadata, now }) {
  if (typeof code !== 'string' || !/^\s*\/\/@version\s*=\s*([5-9]|\d{2,})\b/m.test(code)) {
    throw Error('//@version=5 이상의 Pine 전략 코드를 입력하세요.');
  }
  if (!/^\s*strategy\s*\(/m.test(code)) throw Error('strategy() 선언이 있는 Pine 전략을 입력하세요.');
  const { period, bars: input } = pineInput(bars, interval, market);
  const daily = timeframe(interval).seconds >= 86400;
  // Daily stock bars carry the exchange's trading date as a UTC midnight label.
  const cutoff = daily && (market === 'kr' || market === 'us') ? tradingDay(now, market) : now;
  const closed = input.filter(bar => bar.closeTime <= cutoff * 1000);
  if (closed.length < 2) throw Error('마감한 봉을 두 개 이상 불러오세요.');
  const tickerid = market + ':' + symbol;
  const provider = {
    getMarketData(ticker, tf) {
      if (ticker !== tickerid || tf !== period) throw Error('이 테스트는 현재 종목·주기의 봉만 제공합니다.');
      return closed;
    },
    getSymbolInfo() {
      return { ticker: symbol, tickerid, prefix: market, ...metadata, pointvalue: 1 };
    },
  };
  const engine = new PineTS(provider, tickerid, period);
  engine.setTimezone(metadata.timezone);
  const result = await engine.run(code);
  const state = result.strategy;
  if (!state) throw Error('PineTS에서 전략 결과를 받지 못했습니다.');
  if (state.account_currency !== metadata.currency) throw Error('계좌 통화와 종목 호가 통화를 일치시켜 주세요. 환율 환산 데이터가 없습니다.');
  if (state.config.use_bar_magnifier) throw Error('하위 봉 데이터가 필요한 Bar Magnifier는 지원하지 않습니다.');
  if (state.config.slippage && !(metadata.mintick > 0)) throw Error('공급처에서 호가 단위를 확인할 수 없어 틱 슬리피지를 적용할 수 없습니다.');
  const closedCommission = state.closedtrades.reduce((sum, t) => sum + (Number.isFinite(t.commission) ? t.commission : 0), 0);
  const openCommission = state.opentrades.reduce((sum, t) => sum + (Number.isFinite(t.commission) ? t.commission : 0), 0);
  return {
    symbol, market, interval, daily, currency: state.account_currency, bars: closed.length,
    from: closed[0].openTime, to: closed.at(-1).openTime, title: state.config.title,
    capital: state.initial_capital, realized: state.netprofit, drawdown: state.max_drawdown,
    drawdownPercent: state.max_drawdown_percent_value, openTrades: state.opentrades.length,
    commission: closedCommission + openCommission,
    commissionType: state.config.commission_type ?? 'percent',
    commissionValue: Number.isFinite(state.config.commission_value) ? state.config.commission_value : 0,
    winTrades: state.wintrades ?? 0,
    lossTrades: state.losstrades ?? 0,
    processOrdersOnClose: Boolean(state.config.process_orders_on_close),
    trades: state.closedtrades.map(t => ({ entry: t.entry_time, exit: t.exit_time, size: t.size,
      entryPrice: t.entry_price, exitPrice: t.exit_price, profit: t.profit })),
  };
}
