import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateDeltaRule, normalizeDeltaRule, createDeltaAlertManager, describeDeltaRule } from '../src/footprint-delta-alert.js';

// bid=매도, ask=매수. 델타 % = (ask-bid)/(ask+bid)*100
const bar = (time, ask, bid, extra = {}) => ({ time, cells: [{ price: 1, askVol: ask, bidVol: bid }], ...extra });
const base = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
const rule = (o = {}) => normalizeDeltaRule({ ...base, condition: 'gte', trigger: 'close', threshold: 30, ...o });

test('검증: 범위·필수값 오류는 한국어 메시지', () => {
  assert.throws(() => rule({ threshold: 101 }), /-100/);
  assert.throws(() => rule({ threshold: '' }), /-100/);
  assert.throws(() => rule({ condition: 'x' }), /조건/);
  assert.throws(() => rule({ symbol: '' }), /종목/);
});

test('봉 확정: 과거 봉은 무시하고 새로 확정된 봉만, 형성 중 봉은 제외', () => {
  const r = rule();
  const bars = [bar(1, 90, 10), bar(2, 10, 90), bar(3, 80, 20)]; // 3번은 형성 중
  assert.deepEqual(evaluateDeltaRule(r, bars), []); // 첫 관찰: 2번까지가 과거
  bars.push(bar(4, 70, 30)); // 3 확정(+60%)
  const ev = evaluateDeltaRule(r, bars);
  assert.equal(ev.length, 1); assert.equal(ev[0].time, 3); assert.equal(Math.round(ev[0].pct), 60);
  assert.deepEqual(evaluateDeltaRule(r, bars), []); // 중복 없음
});

test('상향/하향 돌파와 이하 조건', () => {
  const up = rule({ condition: 'crossUp', threshold: 20 });
  const bars = [bar(1, 50, 50), bar(2, 50, 50)];
  evaluateDeltaRule(up, bars);
  bars.push(bar(3, 70, 30), bar(4, 90, 10), bar(5, 50, 50)); // 3: 0->40 돌파, 4: 이미 위
  const ev = evaluateDeltaRule(up, bars);
  assert.deepEqual(ev.map(e => e.time), [3]);
  const down = rule({ condition: 'crossDown', threshold: -20 });
  const b2 = [bar(1, 50, 50), bar(2, 50, 50)];
  evaluateDeltaRule(down, b2);
  b2.push(bar(3, 20, 80), bar(4, 10, 90), bar(5, 50, 50));
  assert.deepEqual(evaluateDeltaRule(down, b2).map(e => e.time), [3]);
  const le = rule({ condition: 'lte', threshold: -50 });
  const b3 = [bar(1, 50, 50), bar(2, 50, 50)]; evaluateDeltaRule(le, b3);
  b3.push(bar(3, 20, 80), bar(4, 50, 50));
  assert.deepEqual(evaluateDeltaRule(le, b3).map(e => e.time), [3]);
});

test('실시간: 형성 중 봉에서 봉당 1회만', () => {
  const r = rule({ trigger: 'live', threshold: 50 });
  assert.deepEqual(evaluateDeltaRule(r, [bar(1, 50, 50), bar(2, 60, 40)]), []);
  assert.equal(evaluateDeltaRule(r, [bar(1, 50, 50), bar(2, 80, 20)]).length, 1);
  assert.equal(evaluateDeltaRule(r, [bar(1, 50, 50), bar(2, 90, 10)]).length, 0);
  assert.equal(evaluateDeltaRule(r, [bar(1, 50, 50), bar(2, 90, 10), bar(3, 95, 5)]).length, 1); // 다음 봉은 다시
});

test('추정/무거래 봉과 거래량 0 봉은 제외', () => {
  const r = rule({ trigger: 'live', threshold: 10 });
  assert.deepEqual(evaluateDeltaRule(r, [bar(1, 99, 1, { estimated: true }), bar(2, 99, 1, { zeroTrade: true }), { time: 3, cells: [] }]), []);
  assert.deepEqual(evaluateDeltaRule(r, [bar(1, 0, 0)]), []);
});

test('관리자: 범위가 맞는 규칙만 통지, 저장·복원, 한도', () => {
  const mem = new Map(); const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const msgs = [];
  const m = createDeltaAlertManager({ storage, notify: x => msgs.push(x) });
  const added = m.add({ ...base, condition: 'gte', trigger: 'live', threshold: 50 });
  m.onBars({ ...base, interval: '5m', bars: [bar(1, 90, 10)] });
  assert.equal(msgs.length, 0);
  m.onBars({ ...base, bars: [bar(1, 90, 10)] });
  assert.equal(msgs.length, 1); assert.match(msgs[0], /풋프린트 델타 \+80\.0%/);
  assert.equal(createDeltaAlertManager({ storage }).list().length, 1);
  assert.match(describeDeltaRule(added), /이상/);
  m.remove(added.id); assert.equal(createDeltaAlertManager({ storage }).list().length, 0);
});

test('연결: 화면 코드는 fetch/api 직접 호출 없이 계산 함수를 재사용', () => {
  const src = readFileSync(new URL('../src/footprint-delta-alert.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bfetch\s*\(|\/api\//);
  assert.match(src, /computeFootprintSummary/);
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="alerts-delta-create"/);
  assert.match(readFileSync(new URL('../src/main.js', import.meta.url), 'utf8'), /onFootprintBars/);
});
