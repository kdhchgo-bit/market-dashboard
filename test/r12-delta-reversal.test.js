import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateDeltaRule, normalizeDeltaRule, createDeltaAlertManager, openDeltaAlertDialog, DELTA_ALERT_STORAGE_KEY } from '../src/footprint-delta-alert.js';

const base = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
const rule = (o = {}) => normalizeDeltaRule({ ...base, condition: 'revBuy', trigger: 'close', ...o });
// pct: 델타 %, 시간은 i번째 분봉
const bar = (i, pct, { volume = 100, price = 100, ...extra } = {}) => ({
  time: i * 60, cells: [{ price, askVol: volume * (100 + pct) / 200, bidVol: volume * (100 - pct) / 200 }], ...extra,
});
const flat = n => Array.from({ length: n }, (_, i) => bar(i, 0));
// 앞의 봉들을 과거로 본 뒤 새 봉을 하나씩 확정시켜 발동한 봉 번호를 모은다.
function run(r, history, next) {
  const bars = [...history, bar(history.length, 0)];
  evaluateDeltaRule(r, bars);
  bars.pop();
  const fired = [];
  for (const b of [...next, bar(history.length + next.length, 0)]) {
    bars.push(b);
    fired.push(...evaluateDeltaRule(r, bars).map(e => e.time / 60));
  }
  return fired;
}

test('반전 기본값과 입력 검증', () => {
  const r = rule();
  assert.deepEqual([r.lookback, r.fromPct, r.toPct, r.threshold], [1, 20, 25, undefined]);
  assert.throws(() => rule({ lookback: 4 }), /1 ~ 3/);
  assert.throws(() => rule({ fromPct: -20 }), /X·Y/);
  assert.throws(() => rule({ volumeMult: 0 }), /거래량/);
  assert.throws(() => rule({ priceLow: 100 }), /가격대/);
  assert.throws(() => rule({ priceLow: 110, priceHigh: 100 }), /가격대/);
});

test('매수·매도 반전: 경계값 포함, 한쪽만 충족하면 발동 없음', () => {
  assert.deepEqual(run(rule(), flat(3), [bar(3, -20), bar(4, 25)]), [4]);
  assert.deepEqual(run(rule(), flat(3), [bar(3, -19), bar(4, 40)]), []);
  assert.deepEqual(run(rule(), flat(3), [bar(3, -40), bar(4, 24)]), []);
  assert.deepEqual(run(rule({ condition: 'revSell' }), flat(3), [bar(3, 30), bar(4, -30)]), [4]);
  assert.deepEqual(run(rule({ condition: 'revSell' }), flat(3), [bar(3, -30), bar(4, 30)]), []);
});

test('직전 N봉: 범위 안의 반대 델타만 인정하고 같은 반전은 한 번만', () => {
  const seq = [bar(3, -30), bar(4, 0), bar(5, 30), bar(6, 30)];
  assert.deepEqual(run(rule(), flat(3), seq), []);
  assert.deepEqual(run(rule({ lookback: 2 }), flat(3), seq), [5]);
  assert.deepEqual(run(rule({ lookback: 3 }), flat(3), seq), [5]);
});

test('직전 N봉에 추정·부분 수신·무거래·누락 봉이 있으면 판정하지 않는다', () => {
  for (const extra of [{ estimated: true }, { partial: true }, { zeroTrade: true }]) {
    assert.deepEqual(run(rule({ lookback: 2 }), flat(3), [bar(3, -30), bar(4, 0, extra), bar(5, 30)]), []);
    assert.deepEqual(run(rule(), flat(3), [bar(3, -30), bar(4, 30, extra)]), []);
  }
  const gap = [bar(0, 0), bar(1, -30)];
  const r = rule();
  evaluateDeltaRule(r, gap);
  assert.deepEqual(evaluateDeltaRule(r, [...gap, bar(3, 30), bar(4, 0)]), []); // 2번 봉 누락
});

test('실시간: 형성 중 봉이 부분 수신이면 직전 확정 봉으로 대신 발동하지 않는다', () => {
  const r = rule({ trigger: 'live' });
  assert.deepEqual(evaluateDeltaRule(r, [bar(0, -30), bar(1, 30), bar(2, 30, { partial: true })]), []);
});

test('백필로 뒤늦게 들어온 옛 봉에는 알리지 않는다', () => {
  const r = rule({ condition: 'gte', threshold: 10 });
  const live = bar(100, 0);
  evaluateDeltaRule(r, [live]);
  const history = Array.from({ length: 100 }, (_, i) => bar(i, 50));
  assert.deepEqual(evaluateDeltaRule(r, [...history, live]), []);
});

test('거래량 필터: 직전 20봉 평균의 k배 이상, 20봉 미만이면 판정 안 함', () => {
  const next = v => [bar(25, -30), bar(26, 30, { volume: v })];
  assert.deepEqual(run(rule({ volumeMult: 1.5 }), flat(25), next(150)), [26]);
  assert.deepEqual(run(rule({ volumeMult: 1.5 }), flat(25), next(149)), []);
  assert.deepEqual(run(rule({ volumeMult: 1 }), flat(5), [bar(5, -30), bar(6, 30, { volume: 999 })]), []);
});

test('가격대 필터: 고저가 겹칠 때만, 고저가 없으면 체결 셀 가격 사용', () => {
  const zone = { priceLow: 105, priceHigh: 110 };
  const go = extra => run(rule(zone), flat(3), [bar(3, -30), bar(4, 30, extra)]);
  assert.deepEqual(go({ high: 105, low: 99 }), [4]);
  assert.deepEqual(go({ high: 120, low: 110 }), [4]);
  assert.deepEqual(go({ high: 104, low: 99 }), []);
  assert.deepEqual(go({ price: 107 }), [4]);
  assert.deepEqual(go({ price: 100 }), []);
});

const memory = init => {
  const mem = new Map(init ? [[DELTA_ALERT_STORAGE_KEY, init]] : []);
  return { mem, getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
};

test('저장: 기존 형식 규칙은 그대로, 새 필드는 복원되고 실행 상태는 저장 안 함', () => {
  const old = { id: 'fpd-old', ...base, condition: 'gte', trigger: 'close', threshold: 30 };
  const storage = memory(JSON.stringify([old]));
  const m = createDeltaAlertManager({ storage });
  assert.deepEqual(m.list(), [old]);
  m.onBars({ ...base, bars: flat(3) });
  const added = m.add({ ...base, condition: 'revSell', trigger: 'close', lookback: '3', volumeMult: '1', priceLow: '90', priceHigh: '110' });
  const saved = JSON.parse(storage.mem.get(DELTA_ALERT_STORAGE_KEY));
  assert.deepEqual(saved[0], old);
  assert.deepEqual(createDeltaAlertManager({ storage }).list()[1], added);
  assert.equal('cursor' in saved[0], false);
});

test('설정 창: 반전 선택 시 필드 전환 후 저장, 모듈 스타일은 정의된 CSS 변수만 사용', () => {
  const nodes = [];
  const element = tag => {
    const handlers = {};
    const el = {
      tag, attrs: {}, children: [], style: {}, textContent: '', value: '', hidden: false,
      setAttribute(k, v) { this.attrs[k] = v; },
      appendChild(c) { this.children.push(c); return c; },
      append(...c) { this.children.push(...c); },
      addEventListener(type, fn) { handlers[type] = fn; },
      fire(type) { handlers[type]?.({}); },
      remove() {},
    };
    nodes.push(el);
    return el;
  };
  const doc = { createElement: element, getElementById: () => null, body: element('body') };
  const manager = createDeltaAlertManager({ storage: memory() });
  openDeltaAlertDialog({ doc, manager, getScope: () => base });
  const q = name => nodes.find(n => n.attrs['data-fpd'] === name);
  q('condition').value = 'revBuy';
  q('condition').fire('change');
  q('add').fire('click');
  const [saved] = manager.list();
  assert.deepEqual([saved.condition, saved.trigger, saved.lookback, saved.fromPct, saved.toPct], ['revBuy', 'close', 1, 20, 25]);
  assert.equal('volumeMult' in saved || 'priceLow' in saved, false);

  const css = nodes.find(n => n.tag === 'style').textContent;
  const style = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  const root = style.match(/:root\s*\{([^}]*)\}/)[1];
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(root.includes(`${name}:`), name);
});
