import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSummaryJournal, validateJournalEntry } from '../feeds/summary-journal.mjs';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-sj-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function validEntry(overrides = {}) {
  return {
    symbol: 'BTCUSDT',
    view: '진입 후보',
    side: 'long',
    reasons: ['거래량 급증', '5분봉 상단 돌파'],
    invalidation: '90000 하향 이탈 시 무효',
    confidence: 0.75,
    data_quality: { mode: 'realtime' },
    t: '2026-11-27T09:15:00.000Z',
    ...overrides,
  };
}

test('가짜 시계 5분봉 정각 마감 및 markResync 플래그 검증', async (t) => {
  const dataDirectory = makeTempDir(t);
  let currentMs = Date.parse('2026-11-27T09:05:01.000Z');

  const sj = createSummaryJournal({
    dataDirectory,
    now: () => currentMs,
    watchlist: [{ market: 'crypto', symbol: 'BTCUSDT' }],
    onGenerateSummary: async (ctx) => ({
      lastPrice: 95000,
      ctxBarStart: ctx.barStart,
      ctxBarEnd: ctx.barEnd,
    }),
  });

  // 1) 09:05:01 -> 직전 5분봉 [09:00, 09:05)
  const created1 = await sj.tick();
  assert.equal(created1.length, 1);
  assert.equal(created1[0].barStart, Date.parse('2026-11-27T09:00:00.000Z') / 1000);
  assert.equal(created1[0].barEnd, Date.parse('2026-11-27T09:05:00.000Z') / 1000);
  assert.equal(created1[0].t, '2026-11-27T09:05:00.000Z');
  assert.equal(created1[0].resyncOccurred, false);
  assert.equal(created1[0].holdRecommendation, false);

  // 같은 봉 구간 내 재호출 시 중복 생성되지 않음
  currentMs = Date.parse('2026-11-27T09:06:30.000Z');
  const dup = await sj.tick();
  assert.equal(dup.length, 0);

  // 09:05~09:10 구간 중 재동기화 발생
  sj.markResync({
    market: 'crypto',
    symbol: 'BTCUSDT',
    at: Date.parse('2026-11-27T09:07:15.000Z'),
    reason: 'ws-gap',
  });

  // 2) 09:10:01 -> 직전 5분봉 [09:05, 09:10), resyncOccurred & holdRecommendation true
  currentMs = Date.parse('2026-11-27T09:10:01.000Z');
  const created2 = await sj.tick();
  assert.equal(created2.length, 1);
  assert.equal(created2[0].barStart, Date.parse('2026-11-27T09:05:00.000Z') / 1000);
  assert.equal(created2[0].barEnd, Date.parse('2026-11-27T09:10:00.000Z') / 1000);
  assert.equal(created2[0].t, '2026-11-27T09:10:00.000Z');
  assert.equal(created2[0].resyncOccurred, true);
  assert.equal(created2[0].holdRecommendation, true);

  // 3) 09:15:01 -> 직전 5분봉 [09:10, 09:15), 재동기화 없음
  currentMs = Date.parse('2026-11-27T09:15:01.000Z');
  const created3 = await sj.tick();
  assert.equal(created3.length, 1);
  assert.equal(created3[0].barStart, Date.parse('2026-11-27T09:10:00.000Z') / 1000);
  assert.equal(created3[0].barEnd, Date.parse('2026-11-27T09:15:00.000Z') / 1000);
  assert.equal(created3[0].t, '2026-11-27T09:15:00.000Z');
  assert.equal(created3[0].resyncOccurred, false);
  assert.equal(created3[0].holdRecommendation, false);
});

test('커서(since) 누락·중복 없음 및 주기 건너뛰기 검증', async (t) => {
  const dataDirectory = makeTempDir(t);
  let currentMs = Date.parse('2026-11-27T09:05:01.000Z');

  const sj = createSummaryJournal({
    dataDirectory,
    now: () => currentMs,
    watchlist: [{ market: 'crypto', symbol: 'ETHUSDT' }],
    onGenerateSummary: async (ctx) => ({ barLabel: ctx.barEnd }),
  });

  // 09:05 마감 요약 생성 및 커서 확보
  await sj.tick();
  const initial = sj.listSummaries({ since: 0 });
  assert.equal(initial.summaries.length, 1);
  const cursor0905 = initial.nextCursor;
  assert.equal(cursor0905, Date.parse('2026-11-27T09:05:00.000Z') / 1000);

  // 09:10 마감: 요약은 생성되지만 AI가 listSummaries를 건너뜀
  currentMs = Date.parse('2026-11-27T09:10:01.000Z');
  await sj.tick();

  // 09:15 마감: 요약 생성 후 09:05 커서로 조회
  currentMs = Date.parse('2026-11-27T09:15:01.000Z');
  await sj.tick();

  const catchUp = sj.listSummaries({ since: cursor0905 });
  assert.equal(catchUp.summaries.length, 2);
  assert.deepEqual(
    catchUp.summaries.map((s) => s.barEnd),
    [
      Date.parse('2026-11-27T09:10:00.000Z') / 1000,
      Date.parse('2026-11-27T09:15:00.000Z') / 1000,
    ],
  );
  assert.equal(catchUp.nextCursor, Date.parse('2026-11-27T09:15:00.000Z') / 1000);

  // 최신 커서로 다시 조회 시 중복 반환 없음
  const emptyFollowUp = sj.listSummaries({ since: catchUp.nextCursor });
  assert.equal(emptyFollowUp.summaries.length, 0);
  assert.equal(emptyFollowUp.nextCursor, catchUp.nextCursor);
});

test('validateJournalEntry / appendJournal 잘못된 형식 거부 검증', (t) => {
  const dataDirectory = makeTempDir(t);
  const sj = createSummaryJournal({ dataDirectory });

  const invalidCases = [
    ['잘못된 view', validEntry({ view: '매수' })],
    ['잘못된 side', validEntry({ side: 'buy' })],
    ['confidence 음수 (-0.1)', validEntry({ confidence: -0.1 })],
    ['confidence 초과 (1.5)', validEntry({ confidence: 1.5 })],
    ['confidence NaN', validEntry({ confidence: Number.NaN })],
    ['빈 reasons 배열', validEntry({ reasons: [] })],
    ['공백 reasons 항목', validEntry({ reasons: ['   '] })],
    ['빈 symbol', validEntry({ symbol: '' })],
    ['공백 symbol', validEntry({ symbol: '   ' })],
    ['잘못된 data_quality 문자열', validEntry({ data_quality: 'broken' })],
    ['잘못된 data_quality 객체', validEntry({ data_quality: { mode: 'unknown' } })],
  ];

  for (const [label, payload] of invalidCases) {
    assert.throws(
      () => validateJournalEntry(payload),
      (err) => err?.code === 'INVALID_ARGUMENT',
      `validateJournalEntry should reject: ${label}`,
    );
    assert.throws(
      () => sj.appendJournal(payload),
      (err) => err?.code === 'INVALID_ARGUMENT',
      `appendJournal should reject: ${label}`,
    );
  }
});

test('appendJournal 일 단위 jsonl 저장 및 readJournal 조회 검증', (t) => {
  const dataDirectory = makeTempDir(t);
  const sj = createSummaryJournal({ dataDirectory });

  const entry1 = validEntry({
    symbol: ' BTCUSDT ',
    view: '진입 후보',
    side: 'long',
    reasons: [' 거래량 증가 ', '지지선 확인'],
    confidence: 0.85,
    data_quality: { mode: 'realtime' },
    t: '2026-11-27T09:15:00.000Z',
  });

  const entry2 = validEntry({
    symbol: '005930',
    view: '관망',
    side: '-',
    reasons: ['방향성 탐색'],
    invalidation: '',
    confidence: 0,
    data_quality: 'delayed',
    t: '2026-11-27T09:20:00.000Z',
  });

  const saved1 = sj.appendJournal(entry1);
  const saved2 = sj.appendJournal(entry2);

  assert.equal(saved1.symbol, 'BTCUSDT');
  assert.deepEqual(saved1.reasons, ['거래량 증가', '지지선 확인']);
  assert.equal(saved2.symbol, '005930');

  const expectedFile = path.join(dataDirectory, 'journal', '2026-11-27.jsonl');
  assert.equal(fs.existsSync(expectedFile), true);

  const lines = fs
    .readFileSync(expectedFile, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.equal(lines.length, 2);

  const loaded = sj.readJournal({ date: '2026-11-27' });
  assert.equal(loaded.length, 2);
  assert.deepEqual(loaded, [saved1, saved2]);
});

test('밀리초 since 입력 정규화 회귀 테스트', async (t) => {
  const dataDirectory = makeTempDir(t);
  let currentMs = Date.parse('2026-11-27T09:05:01.000Z');

  const sj = createSummaryJournal({
    dataDirectory,
    now: () => currentMs,
    watchlist: [{ market: 'crypto', symbol: 'BTCUSDT' }],
    onGenerateSummary: async (ctx) => ({ barLabel: ctx.barEnd }),
  });

  await sj.tick();
  currentMs = Date.parse('2026-11-27T09:10:01.000Z');
  await sj.tick();

  const bar0905Ms = Date.parse('2026-11-27T09:05:00.000Z');
  const bar0910Sec = Date.parse('2026-11-27T09:10:00.000Z') / 1000;

  const byNumberMs = sj.listSummaries({ since: bar0905Ms });
  assert.equal(byNumberMs.summaries.length, 1);
  assert.equal(byNumberMs.summaries[0].barEnd, bar0910Sec);
  assert.equal(byNumberMs.nextCursor, bar0910Sec);

  const byStringMs = sj.listSummaries({ since: String(bar0905Ms) });
  assert.equal(byStringMs.summaries.length, 1);
  assert.equal(byStringMs.summaries[0].barEnd, bar0910Sec);
  assert.equal(byStringMs.nextCursor, bar0910Sec);
});

test('다중 종목 동일 barEnd + limit 커서 누락 방지 회귀 테스트', async (t) => {
  const dataDirectory = makeTempDir(t);
  let currentMs = Date.parse('2026-11-27T09:05:01.000Z');

  const sj = createSummaryJournal({
    dataDirectory,
    now: () => currentMs,
    watchlist: [
      { market: 'crypto', symbol: 'BTCUSDT' },
      { market: 'crypto', symbol: 'ETHUSDT' },
      { market: 'crypto', symbol: 'SOLUSDT' },
    ],
    onGenerateSummary: async (ctx) => ({ symbol: ctx.symbol, barEnd: ctx.barEnd }),
  });

  await sj.tick();
  currentMs = Date.parse('2026-11-27T09:10:01.000Z');
  await sj.tick();

  const bar0905Sec = Date.parse('2026-11-27T09:05:00.000Z') / 1000;
  const bar0910Sec = Date.parse('2026-11-27T09:10:00.000Z') / 1000;

  // limit=4는 두 번째 barEnd 그룹 중간에 걸리므로 첫 번째 완전한 그룹(3개)만 반환
  const page1 = sj.listSummaries({ since: 0, limit: 4 });
  assert.equal(page1.summaries.length, 3);
  assert.ok(page1.summaries.every((s) => s.barEnd === bar0905Sec));
  assert.deepEqual(
    page1.summaries.map((s) => s.symbol),
    ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
  );
  assert.equal(page1.nextCursor, bar0905Sec);

  // 다음 커서로 조회 시 두 번째 barEnd 그룹의 모든 종목이 누락 없이 반환
  const page2 = sj.listSummaries({ since: page1.nextCursor, limit: 4 });
  assert.equal(page2.summaries.length, 3);
  assert.ok(page2.summaries.every((s) => s.barEnd === bar0910Sec));
  assert.deepEqual(
    page2.summaries.map((s) => s.symbol),
    ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
  );
  assert.equal(page2.nextCursor, bar0910Sec);

  // 첫 그룹 크기(3)보다 작은 limit=2에서도 교착 없이 동일 barEnd 그룹 전체를 반환
  const smallLimitPage = sj.listSummaries({ since: 0, limit: 2 });
  assert.equal(smallLimitPage.summaries.length, 3);
  assert.ok(smallLimitPage.summaries.every((s) => s.barEnd === bar0905Sec));
  assert.equal(smallLimitPage.nextCursor, bar0905Sec);
});
