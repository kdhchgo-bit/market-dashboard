import { mkdir, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { catalog, json } from './catalog.mjs';

async function equityLeaders(market) {
  const kr = market === 'kr';
  const venues = kr ? ['KOSPI', 'KOSDAQ'] : ['NASDAQ', 'NYSE', 'AMEX'];
  const lists = await Promise.all(venues.map(async venue => {
    const url = kr ? 'https://m.stock.naver.com/api/stocks/marketValue/' + venue
      : 'https://api.stock.naver.com/stock/exchange/' + venue + '/marketValue';
    const rows = [];
    for (let page = 1; rows.length < 100; page++) {
      const result = await json(url + '?page=' + page + '&pageSize=100');
      if (!Array.isArray(result?.stocks)) throw new TypeError(market + ' 시총 순위 응답 형식이 올바르지 않습니다.');
      for (const stock of result.stocks) {
        if (stock.stockEndType !== 'stock' || !(Number(stock.marketValueRaw) > 0)) continue;
        if (!kr && (stock.currencyType?.code !== 'USD' || /우선주/.test(stock.stockName) ||
            /\b(?:preferred (?:shares?|stock)|prf series)\b/i.test(stock.stockNameEng))) continue;
        const symbol = (kr ? stock.itemCode : stock.symbolCode).replace(/ ([AB])$/, '.$1');
        rows.push({ symbol, name: stock.stockName, cap: Number(stock.marketValueRaw), venue,
          exchange: market, instrument: symbol, asOf: stock.localTradedAt });
      }
      if (page * 100 >= result.totalCount || result.stocks.length < 100) break;
    }
    return rows;
  }));
  const sorted = lists.flat().sort((a, b) => b.cap - a.cap);
  const seen = new Set();
  const rows = sorted.filter(r => !seen.has(r.symbol) && seen.add(r.symbol)).slice(0, 100);
  if (rows.length < 100) throw new Error(market + ' 시총 순위 100개를 받지 못했습니다.');
  return rows.map((r, i) => ({ rank: i + 1, ...r }));
}

async function cryptoLeaders() {
  const base = 'https://api.coinpaprika.com/v1/';
  const [assets, spotPairs, futuresPairs, spotList, futuresList, upbitList] = await Promise.all([
    json(base + 'tickers'), json(base + 'exchanges/binance/markets'), json(base + 'exchanges/binance-futures/markets'),
    catalog('spot'), catalog('crypto'), catalog('upbit'),
  ]);
  if (!Array.isArray(assets) || !Array.isArray(spotPairs) || !Array.isArray(futuresPairs)) {
    throw new TypeError('코인 시총 순위 응답 형식이 올바르지 않습니다.');
  }
  const routes = new Map();
  for (const [exchange, pairs, list] of [['spot', spotPairs, spotList], ['crypto', futuresPairs, futuresList]]) {
    const listed = new Set(list.map(r => r.symbol));
    const priority = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'BNB'];
    for (const quote of priority) {
      for (const p of pairs) {
        const [symbol, currency] = p.pair.split('/');
        const instrument = symbol + currency;
        if (currency !== quote || p.outlier || !listed.has(instrument) || routes.has(p.base_currency_id)) continue;
        routes.set(p.base_currency_id, { exchange, instrument });
      }
    }
  }
  const normalize = name => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const upbitMarkets = new Map(upbitList.filter(r => r.symbol.startsWith('KRW-')).map(r => [r.symbol, normalize(r.englishName)]));
  const ranked = assets.filter(c => c?.rank > 0 && Number.isFinite(c?.quotes?.USD?.market_cap) && c.quotes.USD.market_cap > 0)
    .sort((a, b) => b.quotes.USD.market_cap - a.quotes.USD.market_cap);
  const rows = [];
  let connected = 0;
  for (const [i, coin] of ranked.entries()) {
    const krw = 'KRW-' + coin.symbol.toUpperCase();
    const route = routes.get(coin.id) ?? (upbitMarkets.get(krw) === normalize(coin.name) ? { exchange: 'upbit', instrument: krw } : null);
    if (i < 100 || route) rows.push({ rank: i + 1, id: coin.id, symbol: coin.symbol, name: coin.name,
      cap: coin.quotes.USD.market_cap, asOf: coin.last_updated, ...route });
    if (route && ++connected === 100) break;
  }
  if (connected !== 100) throw new Error('코인 거래쌍 100개를 확인하지 못했습니다.');
  return rows;
}

const [kr, us, crypto] = await Promise.all([equityLeaders('kr'), equityLeaders('us'), cryptoLeaders()]);
const snapshot = { fetchedAt: new Date().toISOString(), kr, us, crypto };
const file = new URL('../data/market-cap.json', import.meta.url);
const staging = new URL('./삭제/', file);
await mkdir(staging, { recursive: true });
const temp = new URL(randomUUID() + '.json', staging);
await writeFile(temp, JSON.stringify(snapshot, null, 2) + '\n');
await rename(temp, file);
for (const [market, rows] of Object.entries({ kr, us, crypto })) {
  console.log(market, '상위 100위 중 연결', rows.slice(0, 100).filter(r => r.exchange).length, '지원 100번째 순위', rows.at(-1).rank);
}
