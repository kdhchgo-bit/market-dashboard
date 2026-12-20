import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { formatQualityBadge, renderQualityBadge } from '../src/status-ui.js';
import { syncStatusBarTooltips } from '../src/tv-ui-chrome.js';
import { markets } from '../src/markets.js';

function createMockElement(tag = 'span') {
  const attrs = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    textContent: '',
    children: [],
    className: '',
    get title() {
      return attrs.get('title') ?? '';
    },
    set title(value) {
      if (value === '' || value === null || value === undefined) attrs.delete('title');
      else attrs.set('title', String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    get firstChild() {
      return this.children[0] ?? null;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter(c => c !== child);
      return child;
    },
  };
  return el;
}

test('V09-(1): formatQualityBadge recognizes "없습니다" notes so KR empty prints/bars do not say "호가 없음"', () => {
  // KR 10호가 visible while prints are empty -> "없음" (not "호가 없음")
  const krEmptyPrints = formatQualityBadge(
    { mode: 'unavailable', sideInferred: true, sampleOnly: true, note: '체결 내역이 없습니다.' },
    'kr',
  );
  assert.equal(krEmptyPrints.items[0].label, '없음');
  assert.equal(krEmptyPrints.items[0].tone, 'unavailable');
  assert.ok(!krEmptyPrints.title.includes('호가 없음'), `tooltip must not say 호가 없음: ${krEmptyPrints.title}`);
  assert.ok(krEmptyPrints.title.includes('국장'), 'tooltip includes market label');
  assert.ok(krEmptyPrints.title.includes('체결 내역이 없습니다.'), 'tooltip includes full note');

  // Empty bars ("시세가 없습니다.") -> "없음"
  const krEmptyBars = formatQualityBadge(
    { mode: 'unavailable', note: '조회 구간에 시세가 없습니다.' },
    'kr',
  );
  assert.equal(krEmptyBars.items[0].label, '없음');
  assert.equal(krEmptyBars.title, '국장 · 없음 · 조회 구간에 시세가 없습니다.');

  // Empty orderbook ("호가 데이터가 없습니다.") -> still "호가 없음"
  const krEmptyBook = formatQualityBadge(
    { mode: 'unavailable', note: '호가 데이터가 없습니다.' },
    'kr',
  );
  assert.equal(krEmptyBook.items[0].label, '호가 없음');
  assert.equal(krEmptyBook.title, '국장 · 호가 없음 · 호가 데이터가 없습니다.');

  // DOM rendering syncs tooltip accurately on container and badge spans
  const doc = { createElement: tag => createMockElement(tag) };
  const host = createMockElement('div');
  Object.defineProperty(host, 'ownerDocument', { get: () => doc });
  renderQualityBadge(host, { mode: 'unavailable', note: '체결 내역이 없습니다.' }, 'kr');
  assert.equal(host.children[0].textContent, '없음');
  assert.equal(host.title, '국장 · 없음 · 체결 내역이 없습니다.');
  assert.equal(host.children[0].title, '국장 · 없음 · 체결 내역이 없습니다.');
});

test('V09-(2): syncStatusBarTooltips preserves full title set by main.js while providing fallback when title is absent', () => {
  const feedEl = createMockElement('span');
  const quoteEl = createMockElement('span');
  const fpEl = createMockElement('span');
  const hmEl = createMockElement('span');

  const fullFeedNotice = '국장 · 공개 체결 표본의 가격 변화로 방향을 추정합니다. 방향을 알 수 없는 체결은 집계에서 제외합니다.';
  feedEl.textContent = '공개 체결 표본의 가격 변화로…';
  feedEl.title = fullFeedNotice;

  const fullQuoteTitle = 'Yahoo Finance (지연 시세) · 최근 봉 2026-12-05 05:00 KST';
  quoteEl.textContent = 'Yahoo Finance · 지연 · 05:00';
  quoteEl.title = fullQuoteTitle;

  const fullFpTitle = '공개 체결 표본 데이터로 일부 봉만 집계됩니다.';
  fpEl.textContent = '표본 · 일부 봉';
  fpEl.title = fullFpTitle;

  // Element without explicit title gets fallback auto-title and updates when text changes
  hmEl.textContent = '09:00~ 수집';

  const byId = {
    'feed-status': feedEl,
    'quote-status': quoteEl,
    'footprint-status-badge': fpEl,
    'heatmap-collected-badge': hmEl,
  };
  const doc = { getElementById: id => byId[id] ?? null };

  syncStatusBarTooltips(doc);

  assert.equal(feedEl.title, fullFeedNotice, 'feed-status full title must not be overwritten');
  assert.equal(quoteEl.title, fullQuoteTitle, 'quote-status full title must not be overwritten');
  assert.equal(fpEl.title, fullFpTitle, 'footprint-status-badge full title must not be overwritten');
  assert.equal(hmEl.title, '09:00~ 수집', 'missing title still receives textContent fallback');

  // Auto-title tracks textContent changes until main.js sets an explicit title
  hmEl.textContent = '09:05~ 수집';
  syncStatusBarTooltips(doc);
  assert.equal(hmEl.title, '09:05~ 수집');

  // Once main.js sets an explicit rich title, syncStatusBarTooltips preserves it
  hmEl.title = '호가 히트맵 09:05부터 지연 호가 수집 중';
  syncStatusBarTooltips(doc);
  assert.equal(hmEl.title, '호가 히트맵 09:05부터 지연 호가 수집 중');
});

test('V09-(3): updateFootprintStatusBadge shows "체결 없음" instead of "표본 · 일부 봉" when 0 trades exist', async () => {
  const mainSrc = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const wsSrc = await readFile(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
  assert.ok(!mainSrc.includes('\r\n'), 'src/main.js uses LF');
  assert.ok(!wsSrc.includes('\r\n'), 'src/chart-workspace.js uses LF');
  assert.ok(wsSrc.includes('footprintBarsCount: Array.isArray(state?.footprintBars) ? state.footprintBars.length : 0'));

  const badgeMatch = mainSrc.match(/function updateFootprintStatusBadge\(payload\)\s*\{[\s\S]*?\n\}/);
  assert.ok(badgeMatch, 'updateFootprintStatusBadge exists');

  const badgeEl = { textContent: '', title: '', hidden: true };
  const runBadge = new Function('footprintStatusBadge', 'workspace', 'BACKFILL_PHASE_LABELS', 'formatBackfillDuration', `${badgeMatch[0]}; return updateFootprintStatusBadge;`)(
    badgeEl,
    null,
    {},
    () => '',
  );

  // 0 footprint bars -> must NOT say "표본 · 일부 봉"
  runBadge({
    activeFootprint: true,
    footprintSampleOnly: true,
    footprintBarsCount: 0,
    quality: { mode: 'unavailable', note: '체결 내역이 없습니다.' },
  });
  assert.equal(badgeEl.hidden, false);
  assert.equal(badgeEl.textContent, '체결 없음');
  assert.equal(badgeEl.title, '체결 내역이 없습니다.');

  // fetchedTicks: 0 without bars -> "체결 없음"
  runBadge({
    activeFootprint: true,
    footprintSampleOnly: true,
    footprintBackfill: { state: 'completed', fetchedTicks: 0 },
  });
  assert.equal(badgeEl.textContent, '체결 없음');

  // Non-zero footprint bars with valid quality -> "표본 · 일부 봉"
  runBadge({
    activeFootprint: true,
    footprintSampleOnly: true,
    footprintBarsCount: 3,
    quality: { mode: 'delayed', note: '매경 공개 체결 · 30초 폴링' },
  });
  assert.equal(badgeEl.hidden, false);
  assert.equal(badgeEl.textContent, '표본 · 일부 봉');
  assert.equal(badgeEl.title, '공개 체결 표본 데이터로 일부 봉만 집계됩니다.');
});

test('V09-(4): US Yahoo Finance quoteStatus displays delayed indicator without fabricating delay duration', async () => {
  const mainSrc = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const fnMatch = mainSrc.match(/function isDelayedQuoteSource\(source, exchange, quality\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'isDelayedQuoteSource helper exists in src/main.js');

  const isDelayedQuoteSource = new Function('markets', `${fnMatch[0]}; return isDelayedQuoteSource;`)(markets);

  // US Yahoo Finance is always marked delayed (even if quality was later updated by prints/depth)
  assert.equal(isDelayedQuoteSource('Yahoo Finance', 'us', { mode: 'delayed' }), true);
  assert.equal(isDelayedQuoteSource('Yahoo Finance', 'us', { mode: 'sample' }), true);
  assert.equal(isDelayedQuoteSource('Yahoo Finance', 'us', { mode: 'unavailable' }), true);

  // KR public Npay 증권 is delayed
  assert.equal(isDelayedQuoteSource('Npay 증권', 'kr', { mode: 'delayed' }), true);

  // Realtime sources must NOT be marked delayed
  assert.equal(isDelayedQuoteSource('Alpaca IEX', 'us', { mode: 'realtime' }), false);
  assert.equal(isDelayedQuoteSource('키움', 'kr', { mode: 'realtime' }), false);
  assert.equal(isDelayedQuoteSource('Binance USDⓈ-M', 'crypto', { mode: 'realtime' }), false);
  assert.equal(isDelayedQuoteSource('업비트', 'upbit', { mode: 'realtime' }), false);

  // Verify main.js status format includes "지연" / "(지연 시세)" and never fabricates "15분 지연"
  assert.ok(mainSrc.includes("${shortSource}${delayedQuote ? ' · 지연' : ''} · ${formatKstBarStamp(payload.latestBarTime)}"));
  assert.ok(mainSrc.includes("${fullSource}${delayedQuote ? ' (지연 시세)' : ''} · 최근 봉 ${formatKstDateTime(payload.latestBarTime)} KST"));
  assert.ok(!mainSrc.includes('15분 지연'), 'must not fabricate exact delay minutes');
});
