import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { AlertController, getBarCondition, getIndicator, parseAlertsDocument } from 'openalgo-charts';
import { getDrawingTool, hasDrawingTool } from 'openalgo-charts/draw';
import '../src/desk-indicators.js';
import { markets, timeframe } from '../src/markets.js';
import { createCompoundRule, watchCompound } from './compound-alerts.mjs';

const studyIds = new Set(['ewo', 'sma', 'ema', 'wma', 'rsi', 'macd', 'bollinger', 'volume', 'atr', 'awesome-oscillator']);
const excludedDrawingTools = new Set(['info-line', 'trend-angle', 'arrow']);
const keyOf = ({ scope: s, id }) => [s.exchange, s.symbol, s.interval, id].join('/');
const retention = 1400;
const MAX_ALERT_RULES = 500;
const MAX_ALERT_HISTORY = 500;
const MAX_ALERT_TEXT_LEN = 500;
const MAX_ALERT_JSON_DEPTH = 24;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_WIN_ENV_KEYS = ['SYSTEMROOT', 'COMSPEC', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'PATH', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'];

function stripDangerousKeys(value, depth = 0) {
  if (depth > MAX_ALERT_JSON_DEPTH) throw Error('알림 데이터 중첩 깊이가 허용 한도를 초과했습니다.');
  if (Array.isArray(value)) return value.map(item => stripDangerousKeys(item, depth + 1));
  if (value && typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      clean[k] = stripDangerousKeys(v, depth + 1);
    }
    return clean;
  }
  return value;
}

function sanitizeAlertText(value, maxLen = MAX_ALERT_TEXT_LEN) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, maxLen);
}

function checkedRule(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw Error('알림 규칙 형식이 올바르지 않습니다.');
  }
  const input = stripDangerousKeys(rawInput);
  const [alert] = parseAlertsDocument([input.alert]).alerts;
  if (typeof alert.title === 'string') alert.title = sanitizeAlertText(alert.title);
  if (typeof alert.message === 'string') alert.message = sanitizeAlertText(alert.message);
  const { exchange, symbol, interval, variant } = alert.scope;
  if (!Object.hasOwn(markets, exchange) || typeof symbol !== 'string' || !markets[exchange].format.test(symbol) || !timeframe(interval) || variant)
    throw Error('이 시장·종목·봉 또는 데이터 변형은 백그라운드 감시를 지원하지 않습니다.');
  const rule = { key: keyOf(alert), alert };
  const source = alert.source;
  if (source.kind === 'barCondition' && !getBarCondition(source.id)) throw Error('지원하지 않는 봉 조건입니다.');
  if (source.kind === 'indicator') {
    const study = input.study;
    if (!studyIds.has(study?.id)) throw Error('백그라운드 감시 지표: EWO, SMA, EMA, WMA, RSI, MACD, 볼린저밴드, 거래량, ATR, AO');
    const descriptor = getIndicator(study.id);
    if (!descriptor.plots.some(plot => plot.key === source.plotKey)) throw Error('지표 출력을 확인하세요.');
    const settings = {};
    for (const field of descriptor.inputs) {
      const value = study.settings?.[field.key] ?? field.default;
      if (field.type === 'number' && (!Number.isFinite(value) || value < (field.min ?? -Infinity) || value > Math.min(1200, field.max ?? Infinity))) throw Error('지표 기간 또는 숫자 설정을 확인하세요.');
      if (field.type === 'interval' && value || field.type === 'source' && !['close','open','high','low','hl2','hlc3','ohlc4','volume'].includes(value)) throw Error('현재 봉 주기의 시세를 입력으로 쓰는 지표를 선택하세요.');
      settings[field.key] = value;
    }
    rule.study = { id: study.id, settings };
  }
  if (source.kind === 'drawing') {
    const g = input.geometry, d = g?.drawing;
    if (excludedDrawingTools.has(d?.tool)) {
      throw Error('인포라인·트렌드앵글·화살표는 작도 알림을 지원하지 않습니다.');
    }
    if (d?.tool === 'vertical-line') {
      if (source.input || !hasDrawingTool(d.tool) || d.id !== source.drawingId ||
          !Array.isArray(d.points) || !d.points.length || d.points.length > 32 || d.space === 'viewport' ||
          !Number.isFinite(d.points[0]?.time))
        throw Error('가격 차트의 수직선(기준 시각)을 선택하세요.');
      rule.geometry = {
        drawing: { ...d, style: d.style ?? {}, points: d.points.map((p, i) => i === 0 ? { ...p, time: p.time } : { ...p }) },
        targetTime: d.points[0].time,
        log: !!g.log,
      };
    } else {
      if (source.input || !hasDrawingTool(d?.tool) || !getDrawingTool(d.tool).alertValue || d.id !== source.drawingId ||
          !Array.isArray(d.points) || !d.points.length || d.points.length > 32 || d.space === 'viewport' ||
          !Array.isArray(g.xs) || g.xs.length !== d.points.length || !g.xs.every(Number.isFinite) || !Number.isFinite(g.refTime) ||
          !d.points.every(p => Number.isFinite(p.time) && Number.isFinite(p.price) && (!g.log || p.price > 0))) throw Error('가격 차트의 추세선·수평선·채널·피보나치 레벨을 선택하세요.');
      rule.geometry = { drawing: { ...d, style: d.style ?? {} }, xs: g.xs, refTime: g.refTime, log: !!g.log };
    }
  }
  return rule;
}

function batchRules({ instruments, interval, metric, condition, value }) {
  const conditions = { crossingUp: '상향 돌파', crossingDown: '하향 돌파', greaterThan: '초과', lessThan: '미만' };
  const labels = { price: '가격', rsi: 'RSI(14)', ewo: 'EWO(5,35)' };
  if (!Array.isArray(instruments) || !instruments.length || instruments.length > 100 ||
      !Object.hasOwn(labels, metric) || !Object.hasOwn(conditions, condition) || !Number.isFinite(value) ||
      metric === 'rsi' && (value < 0 || value > 100)) throw Error('종목 1~100개와 알림 조건을 확인하세요.');
  const unique = new Map();
  for (const { exchange, symbol } of instruments) {
    const id = ['batch', metric, condition, value].join('-');
    const source = metric === 'price' ? { kind: 'price', price: value }
      : { kind: 'indicator', instanceId: id, plotKey: metric, value };
    const rule = checkedRule({
      alert: { id, scope: { exchange, symbol, interval }, source, condition, policy: 'onBarClose', repeat: 'everyTime',
        title: labels[metric] + ' ' + value + ' ' + conditions[condition] },
      study: metric === 'rsi' ? { id: metric, settings: { length: 14 } } : { id: metric },
    });
    rule.managed = 'batch';
    unique.set(rule.key, rule);
  }
  return [...unique.values()];
}

function drawingValues(rule, getBars) {
  const g = rule.geometry, d = g.drawing, tool = getDrawingTool(d.tool);
  return {
    get: id => id === d.id ? d : undefined,
    alertInfo: () => ({ available: true, paneIndex: 0, levels: tool.alertLevels?.(d) ?? [{ id: 'line', title: '선' }] }),
    valueAt(id, time, level) {
      const bars = getBars(), anchor = bars.findIndex(b => b.time === g.refTime), index = bars.findIndex(b => b.time === time);
      if (id !== d.id || anchor < 0 || index < 0) return;
      const pts = d.points.map((p, i) => ({ x: g.xs[i], y: g.log ? Math.log(p.price) : p.price }));
      const value = tool.alertValue({ drawing: d, time, pts, x: index - anchor, fromY: g.log ? Math.exp : y => y }, level);
      if (Number.isFinite(value?.price)) return { ...value, paneIndex: 0 };
    },
  };
}

function watchVerticalLine(rule, seed, triggered) {
  const targetTime = rule.geometry.targetTime ?? rule.geometry.drawing.points[0].time;
  const seedLast = seed.at(-1)?.time ?? -Infinity;
  const persistedClosed = rule.alert?.lastClosedTime;
  let lastTime = Number.isFinite(persistedClosed)
    ? (Number.isFinite(seedLast) ? Math.min(persistedClosed, seedLast) : persistedClosed)
    : seedLast;
  const alreadyPast = lastTime >= targetTime ||
    (Number.isFinite(rule.alert?.lastTriggeredTime) && rule.alert.lastTriggeredTime >= targetTime);
  if (Number.isFinite(lastTime) && rule.alert && !Number.isFinite(rule.alert.lastClosedTime)) {
    rule.alert.lastClosedTime = lastTime;
  }
  return {
    advance(next) {
      const alert = rule.alert;
      if (alert.state !== 'armed' || !next.length) return;
      const latest = next.at(-1);
      if (latest.time <= lastTime) return;
      const prevTime = lastTime;
      lastTime = latest.time;
      alert.lastClosedTime = latest.time;
      if (alreadyPast) return;
      if (prevTime < targetTime && latest.time >= targetTime) {
        const hitBar = next.find(b => b.time > prevTime && b.time >= targetTime) ?? latest;
        alert.lastTriggeredTime = hitBar.time;
        alert.lastTriggeredAt = Date.now() / 1000;
        if (alert.repeat === 'once') alert.state = 'triggered';
        triggered({ title: alert.title, message: alert.message, time: hitBar.time, price: hitBar.close });
      }
    },
    close() {},
  };
}

// Both views use the chart library's trigger, range, cooldown and drawing semantics.
function watch(rule, seed, triggered) {
  if (rule.managed === 'compound') return watchCompound(rule, seed, triggered, watch);
  if (rule.geometry?.drawing?.tool === 'vertical-line') return watchVerticalLine(rule, seed, triggered);
  let bars = seed, values;
  const bus = new EventEmitter(), study = rule.study && getIndicator(rule.study.id);
  const host = {
    primaryBars: () => bars, getDataContext: () => rule.alert.scope,
    on(event, fn) { bus.on(event, fn); return () => bus.off(event, fn); },
    emit: (event, data) => bus.emit(event, data),
    indicators: () => study ? [{
      id: rule.alert.source.instanceId, indicatorId: study.id, paneIndex: study.placement === 'pane' ? 1 : 0,
      series: key => study.plots.some(plot => plot.key === key),
      values: () => values ??= study.calc(bars, rule.study.settings, new Map()),
    }] : [],
  };
  bus.on('alert:triggered', triggered);
  const ctl = new AlertController(host, { visuals: false, drawings: rule.geometry && drawingValues(rule, () => bars) });
  ctl.fromJSON([rule.alert]);
  const seeded = ctl.list()[0];
  if (seeded) rule.alert = seeded;
  return {
    advance(next) {
      bars = next;
      values = undefined;
      host.emit('data:update', { kind: 'update', time: bars.at(-1).time });
      rule.alert = ctl.list()[0];
    },
    close: () => ctl.destroy(),
  };
}

function notifyDesktop(event) {
  if (process.platform !== 'win32') return;
  const command = `Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$icon = New-Object System.Windows.Forms.NotifyIcon
try {
  $icon.Icon = [System.Drawing.SystemIcons]::Information
  $icon.Visible = $true
  $icon.ShowBalloonTip(5000, $env:DESK_ALERT_TITLE, $env:DESK_ALERT_TEXT, [System.Windows.Forms.ToolTipIcon]::Info)
  Start-Sleep -Seconds 6
} finally { $icon.Dispose() }`;
  const safeEnv = {};
  for (const key of SAFE_WIN_ENV_KEYS) {
    if (typeof process.env[key] === 'string') safeEnv[key] = process.env[key];
  }
  safeEnv.DESK_ALERT_TITLE = sanitizeAlertText('Market Desk · ' + (event?.symbol ?? ''), 120);
  safeEnv.DESK_ALERT_TEXT = sanitizeAlertText([event?.title, event?.message, event?.value].filter(v => v != null).join(' · '), 300);
  const child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    windowsHide: true, stdio: 'ignore', env: safeEnv,
  });
  child.on('error', error => console.error('알림 표시 실패', error.message));
}

function defaultState() {
  return { enabled: true, desktop: process.platform === 'win32', rules: [], history: [] };
}

function isValidAlert(alert) {
  return !!alert && typeof alert === 'object' && !Array.isArray(alert) &&
    typeof alert.id === 'string' && alert.id.length > 0 && alert.id.length <= 200 &&
    !!alert.scope && typeof alert.scope === 'object' && !Array.isArray(alert.scope) &&
    typeof alert.scope.exchange === 'string' && Object.hasOwn(markets, alert.scope.exchange) &&
    typeof alert.scope.symbol === 'string' && markets[alert.scope.exchange].format.test(alert.scope.symbol) &&
    typeof alert.scope.interval === 'string' && Boolean(timeframe(alert.scope.interval)) &&
    !!alert.source && typeof alert.source === 'object' && !Array.isArray(alert.source) &&
    (alert.source.kind !== 'drawing' || typeof alert.source.drawingId === 'string') &&
    typeof alert.state === 'string';
}

function validateIndicatorPart(part) {
  if (part.alert.source?.kind !== 'indicator') return;
  if (!studyIds.has(part.study?.id)) {
    throw Error('지원하지 않는 지표 알림 규칙입니다.');
  }
  const settings = part.study?.settings;
  if (settings !== undefined) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw Error('지표 설정 형식이 올바르지 않습니다.');
    }
    for (const v of Object.values(settings)) {
      if (typeof v === 'number' && (!Number.isFinite(v) || v > 1200 || v < -1200)) {
        throw Error('지표 설정 값이 허용 범위를 벗어났습니다.');
      }
    }
  }
}

function normalizeDrawingPart(part) {
  if (part.alert.source.kind !== 'drawing') return;
  const g = part.geometry, d = g?.drawing;
  if (excludedDrawingTools.has(d?.tool)) {
    throw Error('지원하지 않는 작도 알림 규칙입니다.');
  }
  if (d?.tool !== 'vertical-line') return;
  if (!g || typeof g !== 'object' || d.id !== part.alert.source.drawingId || d.space === 'viewport' ||
      !Array.isArray(d.points) || !d.points.length || d.points.length > 32 || !Number.isFinite(d.points[0]?.time) ||
      (g.targetTime !== undefined && !Number.isFinite(g.targetTime)))
    throw Error('수직선 알림 규칙 구조가 올바르지 않습니다.');
  g.targetTime ??= d.points[0].time;
  d.style ??= {};
}

function parseState(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput))
    throw Error('알림 상태 파일이 올바른 객체 형식이 아닙니다.');
  const raw = stripDangerousKeys(rawInput);
  if (!Array.isArray(raw.rules) || !Array.isArray(raw.history))
    throw Error('알림 규칙 또는 기록 목록이 배열이 아닙니다.');
  if (raw.rules.length > MAX_ALERT_RULES || raw.history.length > MAX_ALERT_HISTORY)
    throw Error('알림 규칙 또는 기록 개수가 허용 한도를 초과했습니다.');
  for (const rule of raw.rules) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) || typeof rule.key !== 'string' || !isValidAlert(rule.alert))
      throw Error('알림 규칙 구조가 올바르지 않습니다.');
    normalizeDrawingPart(rule);
    validateIndicatorPart(rule);
    if (rule.managed === 'compound') {
      if (rule.alert.source?.kind !== 'compound' || !Array.isArray(rule.parts) || rule.parts.length !== 2 ||
          rule.parts.some(part => !part || typeof part !== 'object' || Array.isArray(part) || !isValidAlert(part.alert)))
        throw Error('복합 알림 규칙 구조가 올바르지 않습니다.');
      for (const part of rule.parts) {
        normalizeDrawingPart(part);
        validateIndicatorPart(part);
      }
    }
  }
  const base = defaultState();
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    desktop: typeof raw.desktop === 'boolean' ? raw.desktop : base.desktop,
    rules: raw.rules,
    history: raw.history,
  };
}

function loadState(file) {
  if (!existsSync(file)) return { state: defaultState() };
  try {
    const state = parseState(JSON.parse(readFileSync(file, 'utf8')));
    return { state };
  } catch (error) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let backup = `${file}.corrupt-${stamp}`;
    if (existsSync(backup)) backup = `${backup}-${randomBytes(2).toString('hex')}`;
    try {
      renameSync(file, backup);
    } catch {
      try {
        copyFileSync(file, backup);
      } catch (copyError) {
        console.error('손상된 알림 파일 백업 실패', copyError.message);
        backup = undefined;
      }
    }
    console.error('손상된 알림 파일을 복구했습니다.', error.message, backup ? `백업: ${backup}` : '');
    return { state: defaultState(), ...(backup ? { recoveredFrom: backup } : {}) };
  }
}

function atomicWriteJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = openSync(tmp, 'w');
    writeFileSync(fd, JSON.stringify(data), 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, file);
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(tmp); } catch {}
    throw error;
  }
}

export function createMonitor(load, file, pollMs = 15000, { notify = notifyDesktop } = {}) {
  const { state, recoveredFrom } = loadState(file);
  const cache = new Map(), watches = new Map(), status = new Map();
  let running = false, closed = false, dirty = false, timer, generation = 0, activeDeliveries = null, activeEpoch = null;
  const save = (data = state) => atomicWriteJson(file, data);
  const forget = key => { watches.get(key)?.close(); watches.delete(key); status.delete(key); };
  function change(change) {
    if (closed) throw Error('알림 감시가 종료되었습니다.');
    const prior = state.rules.find(r => r.key === change.key);
    const draft = { ...state, rules: [...state.rules] };
    let result;
    if (change.action === 'settings') {
      for (const key of ['desktop','enabled']) if (typeof change[key] === 'boolean') draft[key] = change[key];
    } else if (change.action === 'bulk') {
      const batch = batchRules(change);
      const keys = new Set(state.rules.map(r => r.key));
      const fresh = batch.filter(r => !keys.has(r.key));
      result = { created: fresh.length, existing: batch.length - fresh.length };
      if (!fresh.length) return result;
      draft.rules.push(...fresh);
    } else if (change.action === 'combine') {
      draft.rules.push(createCompoundRule(state.rules, change));
    } else if (change.action === 'create' || change.action === 'edit') {
      let normalizedInput = change;
      if (change.action === 'edit') {
        const lookupKey = change.key ?? (change.alert?.scope && typeof change.alert?.id === 'string' ? keyOf(change.alert) : undefined);
        const existing = lookupKey ? state.rules.find(r => r.key === lookupKey) : undefined;
        if (existing && !existing.managed) {
          const sameScope = ['exchange', 'symbol', 'interval'].every(k => change.alert?.scope?.[k] === existing.alert.scope[k]);
          const nextSource = change.alert?.source;
          const oldSource = existing.alert.source;
          if (sameScope && nextSource?.kind === oldSource?.kind) {
            if (nextSource.kind === 'indicator' && !change.study && existing.study && nextSource.instanceId === oldSource.instanceId) {
              normalizedInput = { ...change, study: structuredClone(existing.study) };
            } else if (nextSource.kind === 'drawing' && !change.geometry && existing.geometry && nextSource.drawingId === oldSource.drawingId) {
              normalizedInput = { ...change, geometry: structuredClone(existing.geometry) };
            }
          }
        }
      }
      const next = checkedRule(normalizedInput);
      const targetKey = change.action === 'edit' ? (change.key ?? next.key) : next.key;
      const index = state.rules.findIndex(r => r.key === targetKey);
      if (change.action === 'create' && index >= 0) throw Error('같은 알림이 이미 있습니다. 알림 목록을 다시 불러오세요.');
      if (change.action === 'edit' && index < 0) throw Error('이미 삭제된 알림입니다.');
      if (index >= 0 && state.rules[index].managed) throw Error('일괄·복합 알림은 백그라운드 알림 목록에서 관리하세요.');
      if (index < 0) draft.rules.push(next);
      else {
        const old = state.rules[index].alert;
        for (const field of ['lastTriggeredAt','lastTriggeredTime','lastTouchedTime','lastClosedTime']) if (old[field] !== undefined) next.alert[field] = old[field];
        if (change.previousState === next.alert.state) next.alert.state = old.state;
        draft.rules[index] = next;
      }
    } else if (prior && change.action === 'remove') {
      draft.rules.splice(draft.rules.indexOf(prior), 1);
    } else if (prior && change.action === 'toggle' && typeof change.enabled === 'boolean') {
      if (change.enabled && prior.alert.expiresAt <= Date.now()/1000) throw Error('만료 시각을 먼저 변경하세요.');
      const nextAlert = { ...prior.alert, state: change.enabled ? 'armed' : 'disabled' };
      let nextParts = prior.parts;
      if (change.enabled && prior.alert.state !== 'armed') {
        delete nextAlert.lastClosedTime;
        delete nextAlert.lastTouchedTime;
        if (Array.isArray(prior.parts)) {
          nextParts = prior.parts.map(part => {
            const pa = { ...part.alert };
            delete pa.lastClosedTime;
            delete pa.lastTouchedTime;
            return { ...part, alert: pa };
          });
        }
      }
      draft.rules[draft.rules.indexOf(prior)] = { ...prior, ...(nextParts ? { parts: nextParts } : {}), alert: nextAlert };
    } else throw Error('알림 또는 변경 항목을 확인하세요.');
    save(draft);
    dirty = false;
    Object.assign(state, draft);
    if (!state.enabled) { for (const key of watches.keys()) forget(key); cache.clear(); }
    else if (change.action === 'edit') {
      if (prior) forget(prior.key);
      forget(keyOf(change.alert));
    } else if (prior) forget(prior.key);
    generation++;
    queueMicrotask(poll);
    return result;
  }
  async function poll() {
    if (closed || running || !state.enabled) return;
    running = true;
    const epoch = generation, groups = new Map();
    activeDeliveries = [];
    activeEpoch = epoch;
    try {
      for (const rule of state.rules) {
        if (rule.alert.state !== 'armed') continue;
        if (rule.alert.expiresAt <= Date.now()/1000) { rule.alert.state = 'expired'; forget(rule.key); dirty = true; continue; }
        const s = rule.alert.scope;
        const key = [s.exchange, s.symbol, s.interval].join('/');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(rule);
      }
      for (const key of cache.keys()) if (!groups.has(key)) cache.delete(key);
      async function sample([key, rules]) {
        const { exchange, symbol, interval } = rules[0].alert.scope;
        const seconds = timeframe(interval).seconds, stock = markets[exchange].group !== 'crypto';
        const to = Math.floor(Date.now()/1000), previous = cache.get(key);
        const parts = rules.flatMap(r => r.parts ?? [r]);
        const warmup = Math.max(260, ...parts.flatMap(r => Object.values(r.study?.settings ?? {}).filter(Number.isFinite))) + 40;
        const span = seconds * warmup * (stock ? 2 : 1) + (stock && seconds < 86400 ? 5 * 86400 : 0);
        const from = previous && previous.warmup >= warmup ? Math.min(to - 2 * seconds, previous.bars.at(-1).time) : Math.max(0, to - span);
        try {
          const { bars: incoming } = await load(exchange, symbol, interval, Math.max(0, from), to);
          if (closed || epoch !== generation) return;
          if (!incoming.length && !previous) throw Error('조회 구간에 시세가 없습니다.');
          if (!incoming.length) return;
          const merged = new Map(previous?.bars.map(bar => [bar.time, bar]) ?? []);
          for (const bar of incoming) merged.set(bar.time, bar);
          const bars = [...merged.values()].sort((a,b) => a.time - b.time).slice(-retention);
          cache.set(key, { bars, warmup });
          for (const rule of rules) {
            try {
              const geometries = (rule.parts ?? [rule]).map(part => part.geometry).filter(g => g && g.drawing?.tool !== 'vertical-line');
              if (geometries.some(g => !bars.some(b => b.time === g.refTime))) throw Error('추세선 기준 봉이 조회 범위 밖입니다. 현재 차트에서 알림을 다시 설정하세요.');
              let watcher = watches.get(rule.key);
              const before = JSON.stringify(rule.alert);
              if (!watcher) {
                const isVertical = rule.geometry?.drawing?.tool === 'vertical-line';
                const savedCursor = isVertical
                  ? rule.alert.lastClosedTime
                  : (rule.alert.policy === 'onTouch'
                      ? (rule.alert.lastTouchedTime ?? rule.alert.lastClosedTime)
                      : rule.alert.lastClosedTime);
                let seedBars = bars;
                let needsCatchup = false;
                if (Number.isFinite(savedCursor)) {
                  let idx = -1;
                  for (let i = bars.length - 1; i >= 0; i--) {
                    if (bars[i].time <= savedCursor) { idx = i; break; }
                  }
                  if (isVertical) {
                    if (bars.at(-1).time > savedCursor) {
                      seedBars = idx >= 0 ? bars.slice(0, idx + 1) : [];
                      needsCatchup = true;
                    }
                  } else if (rule.alert.policy === 'onTouch') {
                    if (idx >= 1 && idx + 1 < bars.length) {
                      const candidate = bars.slice(0, idx + 1);
                      if (geometries.every(g => candidate.some(b => b.time === g.refTime))) {
                        seedBars = candidate;
                        needsCatchup = true;
                      }
                    }
                  } else if (idx >= 0 && idx + 2 < bars.length) {
                    const candidate = bars.slice(0, idx + 2);
                    if (candidate.length >= 2 && geometries.every(g => candidate.some(b => b.time === g.refTime))) {
                      seedBars = candidate;
                      needsCatchup = true;
                    }
                  }
                }
                watcher = watch(rule, seedBars, e => {
                  if (closed || !activeDeliveries || activeEpoch !== generation) return;
                  const entry = {
                    key: rule.key,
                    alertId: rule.alert.id,
                    sourceKind: rule.alert.source?.kind,
                    symbol,
                    exchange,
                    interval,
                    title: e.title ?? rule.alert.title,
                    message: e.message ?? rule.alert.message,
                    value: e.price,
                    time: e.time,
                    at: Date.now(),
                  };
                  // 절전·재연결 뒤 따라잡기에서 같은 발생을 다시 기록하지 않는다. key 가 없는 옛 기록은 제목·시각으로 맞춘다.
                  if (Number.isFinite(e.time) && state.history.some(
                    h => h.exchange === exchange && h.symbol === symbol && h.interval === interval && h.title === entry.title && h.time === e.time
                      && (h.key === undefined || h.key === entry.key),
                  )) {
                    return;
                  }
                  state.history.unshift(entry);
                  state.history.length = Math.min(200, state.history.length);
                  if (state.desktop) activeDeliveries.push(entry);
                  dirty = true;
                });
                watches.set(rule.key, watcher);
                if (needsCatchup) watcher.advance(bars);
              } else watcher.advance(bars);
              for (const g of geometries) {
                if (g.refTime === bars.at(-1).time) continue;
                const distance = bars.length - 1 - bars.findIndex(b => b.time === g.refTime);
                g.xs = g.xs.map(x => x - distance);
                g.refTime = bars.at(-1).time;
                dirty = true;
              }
              if (JSON.stringify(rule.alert) !== before) dirty = true;
              if (rule.alert.state !== 'armed') forget(rule.key);
              else status.set(rule.key, { time: bars.at(-1).time, checked: to });
            } catch (error) { forget(rule.key); status.set(rule.key, { error: error.message }); }
          }
        } catch (error) { if (!closed && epoch === generation) for (const rule of rules) status.set(rule.key, { error: error.message }); }
      }
      const jobs = [...groups];
      for (let i = 0; i < jobs.length && !closed && epoch === generation; i += 4) await Promise.all(jobs.slice(i, i + 4).map(sample));
    } finally {
      const deliveries = activeDeliveries;
      activeDeliveries = null;
      activeEpoch = null;
      running = false;
      if (!closed && dirty) {
        dirty = false;
        try { save(); } catch (e) { dirty = true; console.error('알림 상태 저장 실패', e.message); }
      }
      if (!closed && state.desktop && deliveries?.length) {
        const summary = deliveries.length === 1 ? deliveries[0] : {
          symbol: '알림 ' + deliveries.length + '건',
          title: [...new Set(deliveries.map(e => e.symbol))].slice(0, 5).join(', '), message: '백그라운드 알림에서 발생 기록을 확인하세요.',
        };
        notify(summary);
      }
      if (!closed && generation !== epoch && state.enabled) queueMicrotask(poll);
    }
  }
  timer = setInterval(poll, pollMs);
  if (pollMs >= 1000) timer.unref();
  queueMicrotask(poll);
  return {
    change, poll,
    snapshot: () => ({
      enabled: state.enabled,
      desktop: state.desktop,
      history: state.history,
      rules: state.rules.map(r => ({ key: r.key, alert: r.alert, managed: r.managed, status: status.get(r.key) })),
      ...(recoveredFrom ? { recoveredFrom } : {}),
    }),
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      generation++;
      for (const key of watches.keys()) forget(key);
      cache.clear();
      if (dirty) {
        dirty = false;
        try { save(); } catch (e) { console.error('알림 종료 저장 실패', e.message); }
      }
    },
  };
}
