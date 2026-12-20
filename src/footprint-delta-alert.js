// 풋프린트 델타 % 알림 (앱 쪽 별도 감시 규칙).
// 델타 % = 봉 delta / 총거래량 × 100. 계산은 footprint-calc 의 computeFootprintSummary 를 재사용한다.
// 실체결 기반 봉만 판정한다. 추정 봉은 이 모듈에 전달되지 않으며, 부분 수신(partial)·zeroTrade·셀 없는 봉은 결손으로 본다.
import { computeFootprintSummary } from './footprint-calc.js';
import { timeframe } from './markets.js';

export const DELTA_ALERT_STORAGE_KEY = 'market-desk-footprint-delta-alerts-v1';
export const DELTA_ALERT_CONDITIONS = [
  { value: 'gte', label: '이상' },
  { value: 'lte', label: '이하' },
  { value: 'crossUp', label: '상향 돌파' },
  { value: 'crossDown', label: '하향 돌파' },
  { value: 'revBuy', label: '매수 반전' },
  { value: 'revSell', label: '매도 반전' },
];
export const DELTA_REVERSAL_DEFAULTS = { lookback: 1, fromPct: 20, toPct: 25 };
export const DELTA_ALERT_TRIGGERS = [
  { value: 'close', label: '봉 확정 시' },
  { value: 'live', label: '실시간 (봉당 1회)' },
];
const MAX_RULES = 50;
const MAX_SCAN = 40;
const VOLUME_BARS = 20;
// 백필로 뒤늦게 들어온 옛 봉에는 알리지 않는다(최신 봉에서 이 봉 수 이내만).
const MAX_LATE_BARS = 3;
const isReversal = condition => condition === 'revBuy' || condition === 'revSell';
const blank = v => v === '' || v === null || v === undefined;
const labelOf = (list, v) => list.find(x => x.value === v)?.label ?? v;

export function normalizeDeltaRule(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  if (typeof r.exchange !== 'string' || !r.exchange || typeof r.symbol !== 'string' || !r.symbol ||
      typeof r.interval !== 'string' || !r.interval) throw Error('시장·종목·봉 주기를 확인하세요.');
  if (!DELTA_ALERT_CONDITIONS.some(c => c.value === r.condition)) throw Error('조건을 선택하세요.');
  if (!DELTA_ALERT_TRIGGERS.some(c => c.value === r.trigger)) throw Error('발동 방식을 선택하세요.');
  const rule = {
    id: typeof r.id === 'string' && r.id ? r.id.slice(0, 64) : `fpd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    exchange: r.exchange, symbol: r.symbol, interval: r.interval,
    condition: r.condition, trigger: r.trigger,
  };
  if (isReversal(r.condition)) {
    const pick = k => (blank(r[k]) ? DELTA_REVERSAL_DEFAULTS[k] : Number(r[k]));
    rule.lookback = pick('lookback');
    rule.fromPct = pick('fromPct');
    rule.toPct = pick('toPct');
    if (![1, 2, 3].includes(rule.lookback)) throw Error('직전 봉 수는 1 ~ 3 이어야 합니다.');
    if (![rule.fromPct, rule.toPct].every(v => v > 0 && v <= 100)) throw Error('반전 X·Y 값은 0 초과 100 이하 숫자여야 합니다.');
  } else {
    rule.threshold = Number(r.threshold);
    if (blank(r.threshold) || !Number.isFinite(rule.threshold) || rule.threshold < -100 || rule.threshold > 100)
      throw Error('델타 % 값은 -100 ~ 100 사이 숫자여야 합니다.');
  }
  if (!blank(r.volumeMult)) {
    rule.volumeMult = Number(r.volumeMult);
    if (!(rule.volumeMult > 0 && rule.volumeMult <= 100)) throw Error('거래량 배수는 0 초과 100 이하 숫자여야 합니다.');
  }
  if (!blank(r.priceLow) || !blank(r.priceHigh)) {
    rule.priceLow = Number(r.priceLow);
    rule.priceHigh = Number(r.priceHigh);
    if (blank(r.priceLow) || blank(r.priceHigh) || !(rule.priceLow > 0) || !Number.isFinite(rule.priceHigh) || rule.priceHigh < rule.priceLow)
      throw Error('가격대는 하한과 상한을 모두 입력하고, 하한이 상한보다 클 수 없습니다.');
  }
  return rule;
}

export function describeDeltaRule(rule) {
  const sign = rule.threshold > 0 ? '+' : '';
  const label = labelOf(DELTA_ALERT_CONDITIONS, rule.condition);
  let what = `델타 % ${sign}${rule.threshold}% ${label}`;
  if (rule.condition === 'revBuy') what = `${label} (직전 ${rule.lookback}봉 -${rule.fromPct}% 이하 → +${rule.toPct}% 이상)`;
  if (rule.condition === 'revSell') what = `${label} (직전 ${rule.lookback}봉 +${rule.fromPct}% 이상 → -${rule.toPct}% 이하)`;
  const volume = rule.volumeMult ? ` · 거래량 ${VOLUME_BARS}봉 평균 ${rule.volumeMult}배 이상` : '';
  const price = rule.priceLow ? ` · 가격대 ${rule.priceLow}~${rule.priceHigh}` : '';
  return `${rule.symbol} ${rule.interval} · ${what}${volume}${price} · ${labelOf(DELTA_ALERT_TRIGGERS, rule.trigger)}`;
}

const isReal = b => !b.zeroTrade && !b.estimated && !b.isEstimate && !b.partial && Array.isArray(b.cells) && b.cells.length > 0;

function hit(condition, threshold, prev, cur) {
  if (condition === 'gte') return cur >= threshold;
  if (condition === 'lte') return cur <= threshold;
  if (!Number.isFinite(prev)) return false;
  return condition === 'crossUp' ? prev < threshold && cur >= threshold : prev > threshold && cur <= threshold;
}

// 직전 N봉은 모두 실체결이고 시간이 이어져야 한다. 그중 하나가 반대쪽 X 에 닿은 뒤 이번 봉에서 처음 Y 에 닿으면 반전.
function reversalHit(rule, bars, pctAt, i, step) {
  const side = rule.condition === 'revBuy' ? 1 : -1;
  if (!(side * pctAt(i) >= rule.toPct) || i < rule.lookback) return false;
  let armed = false;
  for (let k = i - rule.lookback; k < i; k++) {
    const pct = pctAt(k);
    if (!Number.isFinite(pct) || bars[k + 1].time - bars[k].time > step * 1.5) return false;
    if (side * pct <= -rule.fromPct) armed = true;
    else if (side * pct >= rule.toPct) armed = false;
  }
  return armed;
}

function passesVolume(rule, sums, pctAt, i) {
  if (!rule.volumeMult) return true;
  let total = 0, count = 0;
  for (let k = i - 1; k >= 0 && count < VOLUME_BARS; k--) {
    if (Number.isFinite(pctAt(k))) { total += sums[k].volume; count++; }
  }
  return count === VOLUME_BARS && sums[i].volume >= (total / count) * rule.volumeMult;
}

function passesPrice(rule, bar) {
  if (!rule.priceLow) return true;
  const prices = bar.cells.map(c => c?.price).filter(Number.isFinite);
  const high = Number.isFinite(bar.high) ? bar.high : Math.max(...prices);
  const low = Number.isFinite(bar.low) ? bar.low : Math.min(...prices);
  return high >= rule.priceLow && low <= rule.priceHigh;
}

// rule.cursor / rule.liveTime / rule.livePrev 는 실행 중 상태(저장하지 않음). 반환: [{ time, pct }]
export function evaluateDeltaRule(rule, rawBars) {
  const all = Array.isArray(rawBars)
    ? rawBars.filter(b => b && Number.isFinite(b.time)).sort((a, b) => a.time - b.time) : [];
  if (all.length === 0) return [];
  const events = [];
  if (rule.cursor === undefined) {
    // 규칙을 처음 보는 시점: 이미 확정된 과거 봉에는 알리지 않는다.
    rule.cursor = all.length > 1 ? all[all.length - 2].time : all[0].time - 1;
  }
  const bars = all.slice(-(MAX_SCAN + VOLUME_BARS));
  const lastIdx = bars.length - 1;
  const last = bars[lastIdx];
  const sums = computeFootprintSummary(bars);
  const pctAt = i => (i >= 0 && isReal(bars[i]) && sums[i].volume > 0 ? sums[i].deltaPct : NaN);
  const prevReal = i => { for (let k = i - 1; k >= 0; k--) if (Number.isFinite(pctAt(k))) return pctAt(k); return NaN; };
  const step = timeframe(rule.interval)?.seconds ?? Infinity;
  const matches = (i, prev) => {
    const cur = pctAt(i);
    if (!Number.isFinite(cur)) return false;
    const condition = isReversal(rule.condition)
      ? reversalHit(rule, bars, pctAt, i, step)
      : hit(rule.condition, rule.threshold, prev, cur);
    return condition && passesVolume(rule, sums, pctAt, i) && passesPrice(rule, bars[i]);
  };
  if (rule.trigger === 'close') {
    for (let i = 0; i < lastIdx; i++) {
      if (bars[i].time <= rule.cursor) continue;
      if (last.time - bars[i].time <= step * MAX_LATE_BARS && matches(i, prevReal(i))) events.push({ time: bars[i].time, pct: pctAt(i) });
      rule.cursor = bars[i].time;
    }
    return events;
  }
  // live: 가장 최근 봉(형성 중)의 현재 델타 %
  const cur = pctAt(lastIdx);
  if (!Number.isFinite(cur)) return events;
  const prev = rule.liveTime === last.time ? rule.livePrev : prevReal(lastIdx);
  if (rule.liveFired !== last.time && matches(lastIdx, prev)) {
    rule.liveFired = last.time;
    events.push({ time: last.time, pct: cur });
  }
  rule.liveTime = last.time;
  rule.livePrev = cur;
  return events;
}

export function createDeltaAlertManager({ storage, notify, onChange, doc = globalThis.document } = {}) {
  let rules = [];
  // 알림 탭의 버튼 옆에 규칙 수를 보여 준다(알림 엔진 목록과는 별개).
  const showCount = () => {
    const button = doc?.getElementById?.('alerts-delta-create');
    if (typeof button?.after !== 'function') return;
    let el = doc.getElementById('alerts-delta-count');
    if (!el) {
      el = doc.createElement('small');
      el.id = 'alerts-delta-count';
      el.setAttribute('style', 'color: var(--muted); font-size: var(--ui-text-sm)');
      button.after(el);
    }
    el.textContent = `풋프린트 델타 % 규칙 ${rules.length}건 (위 버튼에서 관리)`;
    el.hidden = rules.length === 0;
  };
  const persist = () => {
    // normalizeDeltaRule 이 설정 값만 골라내므로 실행 중 상태는 저장되지 않는다.
    try { storage?.setItem?.(DELTA_ALERT_STORAGE_KEY, JSON.stringify(rules.map(normalizeDeltaRule))); } catch { /* 저장 실패는 무시 */ }
  };
  try {
    const saved = JSON.parse(storage?.getItem?.(DELTA_ALERT_STORAGE_KEY) ?? '[]');
    if (Array.isArray(saved)) for (const s of saved.slice(0, MAX_RULES)) { try { rules.push(normalizeDeltaRule(s)); } catch { /* 손상된 항목 제외 */ } }
  } catch { /* 저장값이 깨졌으면 빈 목록 */ }
  showCount();
  return {
    list: () => rules.slice(),
    add(raw) {
      if (rules.length >= MAX_RULES) throw Error(`델타 % 알림은 최대 ${MAX_RULES}개까지 만들 수 있습니다.`);
      const rule = normalizeDeltaRule({ ...raw, id: undefined });
      rules.push(rule); persist(); showCount(); onChange?.(); return rule;
    },
    remove(id) { const n = rules.length; rules = rules.filter(r => r.id !== id); if (rules.length !== n) { persist(); showCount(); onChange?.(); } },
    // 실체결 풋프린트 봉 갱신마다 호출
    onBars({ exchange, symbol, interval, bars }) {
      const fired = [];
      for (const rule of rules) {
        if (rule.exchange !== exchange || rule.symbol !== symbol || rule.interval !== interval) continue;
        for (const e of evaluateDeltaRule(rule, bars)) {
          const sign = e.pct > 0 ? '+' : '';
          const msg = `${rule.symbol} ${rule.interval} 풋프린트 델타 ${sign}${e.pct.toFixed(1)}% (${describeDeltaRule(rule)})`;
          fired.push({ rule, ...e, message: msg });
          notify?.(msg, 'info');
        }
      }
      return fired;
    },
  };
}

const DIALOG_CSS = `
#fpd-dialog { position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; padding: var(--ui-space-4); background: rgba(0, 0, 0, 0.4); }
#fpd-dialog .fpd-box { display: flex; flex-direction: column; width: 480px; min-width: min(360px, 100%); max-width: min(560px, 100%); max-height: 100%; overflow: hidden; background: var(--panel); color: var(--text); border: 1px solid var(--border); border-radius: var(--ui-radius-lg); box-shadow: var(--shadow-pop); font-size: var(--ui-text-md); }
#fpd-dialog .fpd-head, #fpd-dialog .fpd-foot { display: flex; flex: none; align-items: center; justify-content: space-between; gap: var(--ui-space-2); padding: var(--ui-space-3) var(--ui-space-4); }
#fpd-dialog .fpd-head { border-bottom: 1px solid var(--border); }
#fpd-dialog .fpd-foot { border-top: 1px solid var(--border); }
#fpd-dialog .fpd-body { display: flex; flex-direction: column; gap: var(--ui-space-2); min-height: 0; overflow: auto; padding: var(--ui-space-3) var(--ui-space-4); }
#fpd-dialog h2, #fpd-dialog p { margin: 0; }
#fpd-dialog h2 { font-size: var(--ui-text-lg); }
#fpd-dialog p { color: var(--muted); font-size: var(--ui-text-sm); }
#fpd-dialog label { display: flex; flex: none; align-items: center; justify-content: space-between; gap: var(--ui-space-2); }
#fpd-dialog input, #fpd-dialog select, #fpd-dialog button { box-sizing: border-box; flex: none; height: 30px; }
#fpd-dialog input, #fpd-dialog select { width: 180px; padding: 0 var(--ui-space-2); background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: var(--ui-radius-sm); }
#fpd-dialog ul { margin: 0; padding: 0; list-style: none; }
#fpd-dialog li { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-2); padding: var(--ui-space-1) 0; }
#fpd-dialog output { color: var(--bad); }
#fpd-dialog [hidden] { display: none; }
`;

export function openDeltaAlertDialog({ doc = document, manager, getScope, onNotify }) {
  const existing = doc.getElementById('fpd-dialog');
  if (existing) { if (existing.fpdClose) existing.fpdClose(); else existing.remove(); }
  const opener = doc.activeElement;
  const scope = getScope?.();
  const root = doc.createElement('div');
  root.id = 'fpd-dialog';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', '풋프린트 델타 % 알림');
  const style = doc.createElement('style');
  style.textContent = DIALOG_CSS;
  root.appendChild(style);
  const box = doc.createElement('div');
  box.className = 'fpd-box';
  const mk = (tag, text, attrs = {}) => { const e = doc.createElement(tag); if (text) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const field = (label, control) => { const w = mk('label', label + ' '); w.appendChild(control); return w; };
  const body = mk('div', '', { class: 'fpd-body' });
  body.appendChild(mk('p',scope ? `대상: ${scope.symbol} · ${scope.interval} (실체결 봉만 사용, 추정 봉 제외)` : '활성 차트가 없습니다.'));
  const cond = mk('select', '', { 'data-fpd': 'condition' });
  for (const c of DELTA_ALERT_CONDITIONS) cond.appendChild(mk('option', c.label, { value: c.value }));
  const val = mk('input', '', { type: 'number', min: '-100', max: '100', step: 'any', value: '30', 'data-fpd': 'threshold' });
  const trig = mk('select', '', { 'data-fpd': 'trigger' });
  for (const c of DELTA_ALERT_TRIGGERS) trig.appendChild(mk('option', c.label, { value: c.value }));
  const num = (name, attrs = {}) => mk('input', '', { type: 'number', step: 'any', 'data-fpd': name, ...attrs });
  const lookback = mk('select', '', { 'data-fpd': 'lookback' });
  for (const n of [1, 2, 3]) lookback.appendChild(mk('option', `${n}봉`, { value: String(n) }));
  const fromPct = num('fromPct', { min: '0', max: '100' });
  const toPct = num('toPct', { min: '0', max: '100' });
  cond.value = 'gte';
  trig.value = 'close';
  lookback.value = String(DELTA_REVERSAL_DEFAULTS.lookback);
  val.value = '30';
  fromPct.value = String(DELTA_REVERSAL_DEFAULTS.fromPct);
  toPct.value = String(DELTA_REVERSAL_DEFAULTS.toPct);
  const volumeMult = num('volumeMult', { min: '0', placeholder: '끔 (예: 1.0)' });
  const priceLow = num('priceLow', { min: '0', placeholder: '선택' });
  const priceHigh = num('priceHigh', { min: '0', placeholder: '선택' });
  for (const input of [volumeMult, priceLow, priceHigh]) input.value = '';
  const valueField = field('값(%)', val);
  const reversalFields = [field('직전 봉 수', lookback), field('직전 반대 델타 X(%)', fromPct), field('이번 봉 델타 Y(%)', toPct)];
  const reversalHint = mk('p', '매수 반전: 직전 N봉 중 -X% 이하가 있고 이번 봉이 +Y% 이상. 매도 반전은 부호가 반대입니다. 직전 N봉에 결손·부분 수신 봉이 있으면 판정하지 않습니다.');
  const syncFields = () => {
    const reversal = isReversal(cond.value);
    valueField.hidden = reversal;
    for (const el of [...reversalFields, reversalHint]) el.hidden = !reversal;
  };
  cond.addEventListener('change', syncFields);
  syncFields();
  const err = mk('output', '', { role: 'alert' });
  const list = mk('ul');
  const refresh = () => {
    list.textContent = '';
    for (const r of manager.list()) {
      const li = mk('li', describeDeltaRule(r) + ' ');
      const del = mk('button', '삭제', { type: 'button', 'data-fpd-delete': r.id });
      del.addEventListener('click', () => { manager.remove(r.id); refresh(); cond.focus?.(); });
      li.appendChild(del); list.appendChild(li);
    }
    if (!list.children.length) list.appendChild(mk('li', '등록된 델타 % 알림이 없습니다.'));
  };
  const add = mk('button', '알림 추가', { type: 'button', class: 'primary', 'data-fpd': 'add' });
  add.addEventListener('click', () => {
    err.textContent = '';
    try {
      if (!scope) throw Error('활성 차트가 없습니다.');
      const rule = manager.add({
        ...scope, condition: cond.value, trigger: trig.value, threshold: val.value,
        lookback: lookback.value, fromPct: fromPct.value, toPct: toPct.value,
        volumeMult: volumeMult.value, priceLow: priceLow.value, priceHigh: priceHigh.value,
      });
      onNotify?.(`알림 추가: ${describeDeltaRule(rule)}`, 'info');
      refresh();
    } catch (e) { err.textContent = e.message; }
  });
  const closeButton = mk('button', '닫기', { type: 'button', 'data-fpd': 'close' });
  // window 캡처 단계에서 받아, 뒤의 패널·차트 단축키가 Esc 등을 먼저 처리하지 못하게 한다.
  const keyTarget = doc.defaultView ?? root;
  const close = () => {
    keyTarget.removeEventListener?.('keydown', onKeyDown, true);
    root.remove();
    if (opener?.isConnected) opener.focus?.();
  };
  function onKeyDown(event) {
    if (root.isConnected === false) { keyTarget.removeEventListener?.('keydown', onKeyDown, true); return; }
    event.stopPropagation?.();
    // IME 조합 취소용 Esc 는 창을 닫지 않는다.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault?.(); close(); return; }
    if (event.key !== 'Tab') return;
    const controls = [...(root.querySelectorAll?.('button, input, select') ?? [])].filter(el => !el.closest('[hidden]'));
    if (!controls.length) return;
    const index = controls.indexOf(doc.activeElement);
    const edge = event.shiftKey ? index <= 0 : index < 0 || index === controls.length - 1;
    if (edge) { event.preventDefault?.(); controls[event.shiftKey ? controls.length - 1 : 0].focus(); }
  }
  closeButton.addEventListener('click', close);
  keyTarget.addEventListener('keydown', onKeyDown, true);
  root.fpdClose = close;
  const head = mk('div', '', { class: 'fpd-head' });
  head.append(mk('h2', '풋프린트 델타 % 알림'), closeButton);
  body.append(field('델타 %', cond), valueField, ...reversalFields, reversalHint, field('발동', trig),
    field(`거래량 필터 (${VOLUME_BARS}봉 평균의 배수)`, volumeMult), field('가격대 하한', priceLow), field('가격대 상한', priceHigh),
    mk('p', `거래량 필터는 직전 실체결 봉 ${VOLUME_BARS}개가 있어야 판정합니다. 가격대는 매물대를 직접 입력하며, 봉의 고가~저가가 겹칠 때만 알립니다.`),
    mk('p', '풋프린트를 켜 둔 동안, 앱이 실행 중일 때만 감시합니다.'), list);
  const foot = mk('div', '', { class: 'fpd-foot' });
  foot.append(err, add);
  box.append(head, body, foot);
  root.appendChild(box);
  doc.body.appendChild(root);
  refresh();
  cond.focus?.();
  return root;
}
