import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { markets } from '../src/markets.js';
import { resolveInstrumentInput } from '../src/chart-workspace.js';
import {
  formatWatchlistPrice,
  formatWatchlistChange,
  searchWatchlistSymbols,
} from '../src/watchlist.js';
import { searchAll, searchSymbols } from '../feeds/catalog.mjs';

const ROOT = resolve(import.meta.dirname, '..');

test('U4-1 (R8_b01): screener.css fits all 7 columns inside default 340px right-dock without horizontal overflow', () => {
  // Default right dock width stays 340px (T14-P1 contract).
  const pmSrc = readFileSync(resolve(ROOT, 'src/panel-manager.js'), 'utf8');
  assert.match(pmSrc, /rightWidth:\s*340\b/);

  const css = readFileSync(resolve(ROOT, 'src/screener.css'), 'utf8');
  assert.doesNotMatch(css, /\r\n/, 'src/screener.css must use LF line endings');
  assert.match(css, /#right-dock\s+#screener[\s\S]*container-type:\s*inline-size;/);

  const containerMatch = css.match(/@container\s*\(max-width:\s*(\d+)px\)\s*\{([\s\S]*)\}\s*$/);
  assert.ok(containerMatch, 'screener.css must define a narrow @container rule for right-dock default width');
  const breakpoint = Number(containerMatch[1]);
  assert.ok(breakpoint >= 340, `container breakpoint (${breakpoint}px) must cover 340px right-dock`);

  const body = containerMatch[2];
  assert.match(body, /#right-dock\s+#screener\s+\.scan-table[\s\S]*overflow-x:\s*hidden;/);
  assert.match(body, /#right-dock\s+#screener\s+table[\s\S]*table-layout:\s*fixed;/);
  assert.match(body, /#right-dock\s+#screener\s+th[\s\S]*white-space:\s*normal;/);
  assert.match(body, /#right-dock\s+#screener\s+:is\(th,\s*td\):last-child[\s\S]*white-space:\s*normal;/);

  // Sum of fixed column widths must leave comfortable room for the symbol column inside ~302px inner width.
  const extractWidth = (selectorRegex) => {
    const m = body.match(selectorRegex);
    assert.ok(m, `missing fixed width for ${selectorRegex}`);
    return Number(m[1]);
  };
  const col1 = extractWidth(/:first-child\s*\{[^}]*width:\s*(\d+)px;/);
  const col2 = extractWidth(/:nth-child\(2\)\s*\{[^}]*width:\s*(\d+)px;/);
  const col4 = extractWidth(/:nth-child\(4\)\s*\{[^}]*width:\s*(\d+)px;/);
  const col5 = extractWidth(/:nth-child\(5\)\s*\{[^}]*width:\s*(\d+)px;/);
  const col6 = extractWidth(/:nth-child\(6\)\s*\{[^}]*width:\s*(\d+)px;/);
  const col7 = extractWidth(/:last-child\s*\{[^}]*width:\s*(\d+)px;/);

  const fixedSum = col1 + col2 + col4 + col5 + col6 + col7;
  // 340px dock - 1px border - 20px padding - 2px table border - 15px scrollbar = 302px available.
  const remainingForSymbol = 302 - fixedSum;
  assert.ok(
    remainingForSymbol >= 60,
    `fixed columns (${fixedSum}px) must leave >=60px for symbol column in 302px inner width, got ${remainingForSymbol}px`,
  );
  assert.ok(col7 >= 58, `7th column (기준 봉 / 출처) width (${col7}px) must be readable without clipping`);
});

test('U4-2: market-service INTERACTIVE_METHODS includes search.all for immediate symbol and watchlist search', () => {
  const src = readFileSync(resolve(ROOT, 'market-service.mjs'), 'utf8');
  assert.doesNotMatch(src, /\r\n/, 'market-service.mjs must use LF line endings');
  const setMatch = src.match(/const INTERACTIVE_METHODS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(setMatch, 'INTERACTIVE_METHODS set must exist');
  assert.match(setMatch[1], /'search\.all'/, "INTERACTIVE_METHODS must include 'search.all'");
  assert.match(setMatch[1], /'search\.symbols'/, "INTERACTIVE_METHODS must keep 'search.symbols'");
  assert.match(setMatch[1], /'search\.screener'/, "INTERACTIVE_METHODS must keep 'search.screener'");
});

test('U4-3: KR, US, and Upbit instrument prefix switching resolves cleanly and preserves market constraints', () => {
  const kr = resolveInstrumentInput('KR:005930', 'crypto');
  assert.deepEqual({ ok: kr.ok, exchange: kr.exchange, symbol: kr.symbol }, { ok: true, exchange: 'kr', symbol: '005930' });

  const kospi = resolveInstrumentInput('KOSPI:000660', 'us');
  assert.deepEqual({ ok: kospi.ok, exchange: kospi.exchange, symbol: kospi.symbol }, { ok: true, exchange: 'kr', symbol: '000660' });

  const us = resolveInstrumentInput('NASDAQ:NVDA', 'kr');
  assert.deepEqual({ ok: us.ok, exchange: us.exchange, symbol: us.symbol }, { ok: true, exchange: 'us', symbol: 'NVDA' });

  const upbit = resolveInstrumentInput('UPBIT:KRW-BTC', 'kr');
  assert.deepEqual({ ok: upbit.ok, exchange: upbit.exchange, symbol: upbit.symbol }, { ok: true, exchange: 'upbit', symbol: 'KRW-BTC' });

  const upbitFromUs = resolveInstrumentInput('upbit:krw-eth', 'us');
  assert.deepEqual({ ok: upbitFromUs.ok, exchange: upbitFromUs.exchange, symbol: upbitFromUs.symbol }, { ok: true, exchange: 'upbit', symbol: 'KRW-ETH' });

  // Format check per market
  assert.equal(markets.kr.format.test('005930'), true);
  assert.equal(markets.us.format.test('AAPL'), true);
  assert.equal(markets.upbit.format.test('KRW-BTC'), true);
});

test('U4-4: Upbit Korean/English search ranks exact bilingual token (KRW-BTC) ahead of BCH/BSV', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes('api.upbit.com/v1/market/all')) {
      return new Response(JSON.stringify([
        { market: 'KRW-BCH', korean_name: '비트코인캐시', english_name: 'Bitcoin Cash' },
        { market: 'KRW-BSV', korean_name: '비트코인에스브이', english_name: 'Bitcoin SV' },
        { market: 'KRW-BTG', korean_name: '비트코인골드', english_name: 'Bitcoin Gold' },
        { market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' },
      ]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error('Unexpected fetch: ' + href);
  };

  const koResults = await searchSymbols('upbit', '비트코인');
  assert.ok(koResults.length >= 4);
  assert.equal(koResults[0].symbol, 'KRW-BTC', 'Korean query 비트코인 should rank KRW-BTC first');

  const enResults = await searchSymbols('upbit', 'Bitcoin');
  assert.ok(enResults.length >= 4);
  assert.equal(enResults[0].symbol, 'KRW-BTC', 'English query Bitcoin should rank KRW-BTC first');

  const scoped = await searchAll('kr', 'UPBIT:비트코인');
  assert.equal(scoped[0].exchange, 'upbit');
  assert.equal(scoped[0].symbol, 'KRW-BTC');
});

test('U4-5: watchlist search strips venue suffix and formats KR, US, and Upbit prices cleanly', async () => {
  const mockClient = {
    async search({ q }) {
      return {
        items: [
          { exchange: 'kr', symbol: '005930', name: '삼성전자 · KOSPI' },
          { exchange: 'us', symbol: 'AAPL', name: 'Apple Inc. · NASDAQ' },
          { exchange: 'upbit', symbol: 'KRW-BTC', name: '비트코인 Bitcoin · 업비트' },
          { exchange: 'kr', symbol: 'BAD_SYM', name: 'Invalid' },
        ].filter(x => x.name.includes(q) || x.symbol.includes(q.toUpperCase())),
      };
    },
  };

  const res = await searchWatchlistSymbols(mockClient, '005930', { market: 'kr' });
  assert.deepEqual(res, [{ exchange: 'kr', symbol: '005930', name: '삼성전자' }]);

  const upbitRes = await searchWatchlistSymbols(mockClient, 'KRW-BTC', { market: 'upbit' });
  assert.deepEqual(upbitRes, [{ exchange: 'upbit', symbol: 'KRW-BTC', name: '비트코인 Bitcoin' }]);

  assert.equal(formatWatchlistPrice('kr', 78400), '78,400');
  assert.equal(formatWatchlistPrice('upbit', 138500000), '138,500,000');
  assert.equal(formatWatchlistPrice('us', 189.25), '189.25');
  assert.deepEqual(formatWatchlistChange(2.35), { text: '+2.35%', dir: 'up' });
  assert.deepEqual(formatWatchlistChange(-1.4), { text: '-1.40%', dir: 'down' });
});
