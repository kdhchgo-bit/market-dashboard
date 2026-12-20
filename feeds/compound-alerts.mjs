import { createHash } from 'node:crypto';

export function createCompoundRule(rules, { keys, repeat = 'everyTime' }) {
  if (!Array.isArray(keys) || keys.length !== 2 || keys[0] === keys[1])
    throw Error('서로 다른 알림 조건 두 개를 선택하세요.');
  if (!['once', 'everyTime'].includes(repeat)) throw Error('반복 방식을 확인하세요.');
  const parents = [...keys].sort().map(key => rules.find(r => r.key === key));
  if (parents.some(p => !p || p.managed === 'compound')) throw Error('저장된 단일 조건 두 개를 선택하세요.');
  const scope = parents[0].alert.scope;
  if (['exchange', 'symbol', 'interval'].some(k => parents[1].alert.scope[k] !== scope[k]))
    throw Error('두 조건의 거래소, 종목, 봉 주기가 같아야 합니다.');
  const id = 'and-' + createHash('sha256').update(JSON.stringify([parents.map(p => p.key), repeat])).digest('hex').slice(0, 24);
  const key = [scope.exchange, scope.symbol, scope.interval, id].join('/');
  if (rules.some(r => r.key === key)) throw Error('같은 조건 조합과 반복 방식이 이미 등록되어 있습니다.');

  const parts = parents.map(parent => {
    const { id, scope, source, condition, title } = parent.alert;
    return structuredClone({
      alert: { id, scope, source, condition, title, state: 'armed', policy: 'onBarClose', repeat: 'everyTime', cooldownSeconds: 0 },
      study: parent.study, geometry: parent.geometry,
    });
  });
  return { key, managed: 'compound', parts, alert: {
    id, scope: { ...scope }, title: parts.map(p => p.alert.title).join(' AND '),
    source: { kind: 'compound' }, policy: 'onBarClose', repeat, state: 'armed',
  } };
}

/**
 * Returns compound rules whose constituent parts reference the given drawingId.
 */
export function findCompoundRulesForDrawing(rules, drawingId) {
  if (!Array.isArray(rules) || typeof drawingId !== 'string' || !drawingId) return [];
  return rules.filter(
    rule =>
      rule?.managed === 'compound' &&
      Array.isArray(rule.parts) &&
      rule.parts.some(
        part => part?.alert?.source?.kind === 'drawing' && part.alert.source.drawingId === drawingId,
      ),
  );
}

export const MAX_EVERY_TIME_HITS_PER_POLL = 10;

// Each child runs the regular chart engine with a private lifecycle. A poll may
// close multiple bars, so intersect their timestamps rather than two booleans.
export function watchCompound(rule, seed, triggered, watch) {
  const hits = [new Set(), new Set()];
  const watchers = [];
  try {
    for (const [i, part] of rule.parts.entries()) {
      watchers.push(watch(part, seed, event => hits[i].add(event.time)));
    }
  } catch (error) {
    watchers.forEach(w => w.close());
    throw error;
  }
  const initialClosed = Math.min(...rule.parts.map(p => p.alert.lastClosedTime ?? -Infinity));
  if (Number.isFinite(initialClosed) && !Number.isFinite(rule.alert.lastClosedTime)) {
    rule.alert.lastClosedTime = initialClosed;
  }
  return {
    advance(bars) {
      const alert = rule.alert;
      if (alert.state !== 'armed') return;
      hits.forEach(times => times.clear());
      watchers.forEach(w => w.advance(bars));
      const lastClosedTime = alert.lastClosedTime ?? -Infinity;
      const matched = [];
      for (const time of hits[0]) {
        if (!hits[1].has(time) || time <= lastClosedTime) continue;
        const bar = bars.find(b => b.time === time);
        if (bar) matched.push({ time, bar });
      }
      matched.sort((a, b) => a.time - b.time);
      const toFire = alert.repeat === 'everyTime' && matched.length > MAX_EVERY_TIME_HITS_PER_POLL
        ? matched.slice(-MAX_EVERY_TIME_HITS_PER_POLL)
        : matched;
      for (const { time, bar } of toFire) {
        alert.lastTriggeredTime = time;
        alert.lastTriggeredAt = Date.now() / 1000;
        if (alert.repeat === 'once') alert.state = 'triggered';
        triggered({ title: alert.title, ...(alert.message ? { message: alert.message } : {}), time, price: bar.close });
        if (alert.state === 'triggered') break;
      }
      const closed = Math.min(...rule.parts.map(p => p.alert.lastClosedTime ?? -Infinity));
      if (Number.isFinite(closed)) alert.lastClosedTime = Math.max(alert.lastClosedTime ?? -Infinity, closed);
    },
    close() { watchers.forEach(w => w.close()); },
  };
}
