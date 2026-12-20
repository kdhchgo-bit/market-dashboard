import { CONDITION_OPTIONS, TRIGGER_OPTIONS, openAlertDialog } from './indicator-alert-dialog.js';
import { deskClient } from './desk-client.js';
import { formatUserError } from './error-format.js';
import {
  formatAlertNumber,
  localizeAlertExchange,
  localizeAlertPlotKey,
  refreshDrawingAlertBadgesForWidget,
} from './drawing-alerts.js';

const byId = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);
const keyOf = ({ scope: s, id }) => [s.exchange, s.symbol, s.interval, id].join('/');
const states = { armed: '감시 중', disabled: '꺼짐', triggered: '발생 완료', expired: '만료됨' };
const clock = millis => new Date(millis).toLocaleString('ko-KR', { hour12: false });
const historyKey = e => `${e.at}|${e.time ?? ''}|${e.key ?? ''}|${e.exchange ?? ''}|${e.symbol}|${e.interval}|${e.title}|${e.value}`;
const STORAGE_KEY = 'market-desk-server-alerts';
const SYNC_STORAGE_KEY = 'market-desk-alerts-sync';
const MAX_ACKNOWLEDGED = 1000;
const BLOCKED_DRAWING_TOOLS = new Set(['info-line', 'trend-angle', 'arrow']);
const PANEL_STYLE_ATTR = 'data-desk-alerts-style';

const CONDITION_LABEL_BY_VALUE = new Map(
  CONDITION_OPTIONS.map(c => [c.value, c.label.split(' (')[0]]),
);
const TRIGGER_LABEL_BY_VALUE = new Map(
  TRIGGER_OPTIONS.map(t => [t.value, t.label]),
);

const PANEL_CSS = `
.desk-alerts-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
}

.desk-alerts-panel > * {
  flex-shrink: 0;
  min-width: 0;
}

.desk-alerts-panel[hidden],
.desk-alerts-panel [hidden] {
  display: none;
}

.desk-alerts-panel .alert-settings {
  flex-wrap: wrap;
  gap: 8px 16px;
}

.desk-alerts-panel .alert-settings label {
  min-height: 28px;
  color: var(--text, #d1d4dc);
  cursor: pointer;
}

.desk-alerts-panel [data-alerts-create],
.desk-alerts-panel #alerts-create,
.desk-alerts-panel .compound-alert button,
.desk-alerts-panel .compound-alert select {
  min-height: 30px;
  height: 30px;
  border-radius: 6px;
}

.desk-alerts-panel [data-alerts-create],
.desk-alerts-panel #alerts-create,
.desk-alerts-panel .compound-alert button {
  padding: 0 12px;
}

.desk-alerts-panel button:focus-visible,
.desk-alerts-panel select:focus-visible,
.desk-alerts-panel input:focus-visible,
.desk-alerts-panel summary:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: 1px;
}

.desk-alerts-panel .alert-filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 4px 0;
}

.desk-alerts-panel .alert-filter-btn {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 6px;
  background: var(--surface, #1e222d);
  color: var(--muted, #787b86);
  font-size: 12px;
  cursor: pointer;
}

.desk-alerts-panel .alert-filter-btn:hover {
  border-color: var(--ui-border-hover, #62738b);
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.045));
  color: var(--text, #d1d4dc);
}

.desk-alerts-panel .alert-filter-btn[aria-pressed="true"] {
  border-color: var(--accent, #2962ff);
  background: var(--ui-bg-active, rgba(41, 98, 255, 0.14));
  color: var(--text, #d1d4dc);
  font-weight: 600;
}

.desk-alerts-panel [data-alerts-status]:empty,
.desk-alerts-panel #alerts-status:empty {
  display: none;
}

.desk-alerts-panel [data-alerts-status][data-state="error"],
.desk-alerts-panel #alerts-status[data-state="error"] {
  color: var(--ui-bad-text, var(--bad, #f23645));
  background: var(--ui-bad-subtle-bg, rgba(242, 54, 69, 0.1));
  border: 1px solid var(--ui-bad-subtle-border, rgba(242, 54, 69, 0.35));
  border-radius: 6px;
  padding: 8px 10px;
  font-weight: 500;
}

.desk-alerts-panel [data-alerts-status][data-state="ok"],
.desk-alerts-panel #alerts-status[data-state="ok"] {
  color: var(--ui-ok-text, var(--ok, #089981));
  font-weight: 500;
}

.desk-alerts-panel .alert-retry-btn {
  align-self: flex-start;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 6px;
  background: var(--surface, #1e222d);
  color: var(--text, #d1d4dc);
  font-size: 12px;
  cursor: pointer;
}

.desk-alerts-panel .alert-retry-btn:hover {
  border-color: var(--ui-border-hover, #62738b);
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.045));
}

.desk-alerts-panel .compound-alert {
  min-width: 0;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--surface, #1e222d);
}

.desk-alerts-panel .compound-alert summary {
  font-weight: 600;
  color: var(--text, #d1d4dc);
}

.desk-alerts-panel .compound-alert > div {
  gap: 8px;
  margin-top: 8px;
}

.desk-alerts-panel .compound-alert select {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  padding: 0 8px;
}

.desk-alerts-panel .compound-alert select:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.desk-alerts-panel .compound-alert button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.desk-alerts-panel .alert-state-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.45;
  border: 1px solid transparent;
}

.desk-alerts-panel .alert-state-badge--armed {
  background: var(--ui-ok-bg, rgba(8, 153, 129, 0.16));
  color: var(--ui-ok-text, var(--ok, #089981));
  border-color: var(--ui-ok-border, rgba(8, 153, 129, 0.35));
}

.desk-alerts-panel .alert-state-badge--disabled {
  background: var(--ui-neutral-bg, rgba(174, 185, 200, 0.14));
  color: var(--muted, #787b86);
  border-color: var(--border, #2a2e39);
}

.desk-alerts-panel .alert-state-badge--triggered,
.desk-alerts-panel .alert-state-badge--warn {
  background: var(--ui-warn-bg, rgba(255, 152, 0, 0.14));
  color: var(--ui-warn-text, var(--warn, #ff9800));
  border-color: var(--ui-warn-border, rgba(255, 152, 0, 0.35));
}

.desk-alerts-panel .alert-state-badge--expired {
  background: var(--ui-bad-bg, rgba(242, 54, 69, 0.14));
  color: var(--ui-bad-text, var(--bad, #f23645));
  border-color: var(--ui-bad-border, rgba(242, 54, 69, 0.35));
}

.desk-alerts-panel [data-alerts-list] > li,
.desk-alerts-panel #alerts-list > li {
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  column-gap: 8px;
  row-gap: 4px;
  padding: 8px 0;
}

.desk-alerts-panel li > strong {
  display: inline;
  margin-right: 6px;
  vertical-align: middle;
}

.desk-alerts-panel [data-alerts-list] > li > strong,
.desk-alerts-panel #alerts-list > li > strong {
  grid-column: 1;
  min-width: 0;
  margin-right: 0;
  overflow-wrap: anywhere;
  color: var(--text, #d1d4dc);
}

.desk-alerts-panel [data-alerts-list] > li > .alert-state-badge,
.desk-alerts-panel #alerts-list > li > .alert-state-badge {
  grid-column: 2;
  grid-row: 1;
  justify-self: end;
  white-space: nowrap;
}

.desk-alerts-panel [data-alerts-list] > li > small,
.desk-alerts-panel #alerts-list > li > small,
.desk-alerts-panel [data-alerts-list] > li > .alert-row-actions,
.desk-alerts-panel #alerts-list > li > .alert-row-actions,
.desk-alerts-panel [data-alerts-list] > li.alert-empty-state,
.desk-alerts-panel #alerts-list > li.alert-empty-state {
  grid-column: 1 / -1;
}

.desk-alerts-panel .alert-row-meta {
  color: var(--muted, #787b86);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.desk-alerts-panel .alert-row-error {
  color: var(--ui-bad-text, var(--bad, #f23645));
  font-weight: 500;
}

.desk-alerts-panel .alert-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 2px;
}

.desk-alerts-panel .alert-row-actions button {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 6px;
  background: var(--surface, #1e222d);
  color: var(--text, #d1d4dc);
  font-size: 12px;
  cursor: pointer;
}

.desk-alerts-panel .alert-row-actions button:hover {
  border-color: var(--ui-border-hover, #62738b);
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.045));
}

.desk-alerts-panel .alert-row-actions button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.desk-alerts-panel .alert-empty-state {
  color: var(--muted, #787b86);
  font-size: 12px;
  padding: 10px 0 4px;
}

.desk-alerts-panel .alert-empty-guide {
  margin: 0;
  padding: 0 0 8px;
  color: var(--muted, #787b86);
  font-size: 12px;
  line-height: 1.45;
}

.alert-tab-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  margin-left: 5px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--ui-ok-bg, rgba(8, 153, 129, 0.18));
  color: var(--ui-ok-text, var(--ok, #089981));
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  vertical-align: middle;
}

.alert-tab-badge[data-state="triggered"] {
  background: var(--accent, #2962ff);
  color: #ffffff;
  box-shadow: 0 0 0 2px var(--ui-bg-active, rgba(41, 98, 255, 0.25));
}

.alert-tab-badge[data-state="done"] {
  background: var(--ui-warn-bg, rgba(255, 152, 0, 0.16));
  color: var(--ui-warn-text, var(--warn, #ff9800));
}
`;

function ensurePanelStyle(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  const host = doc.head || doc.documentElement;
  if (!host || typeof host.appendChild !== 'function') return;
  if (doc.querySelector?.(`style[${PANEL_STYLE_ATTR}]`) || host.querySelector?.(`style[${PANEL_STYLE_ATTR}]`)) return;
  const style = doc.createElement('style');
  style.setAttribute(PANEL_STYLE_ATTR, 'true');
  style.textContent = PANEL_CSS;
  host.appendChild(style);
}

function resolveTriggerKey(alert) {
  if (!alert) return 'once';
  if (alert.payload?.trigger) return alert.payload.trigger;
  if (alert.cooldownSeconds === 60) return 'perMinute';
  if (alert.policy === 'onBarClose' && alert.repeat === 'everyTime') return 'onBarClose';
  if (alert.repeat === 'everyTime') return 'perBar';
  return 'once';
}

function summarizeAlertDetail(alert) {
  if (!alert) return '';
  const parts = [];
  const condKey = alert.payload?.uiCondition ?? alert.condition;
  const condLabel = CONDITION_LABEL_BY_VALUE.get(condKey);
  if (condLabel) parts.push(condLabel);

  const market = alert.scope?.exchange;
  const src = alert.source;
  if (src?.kind === 'indicator') {
    const plotText = src.plotKey
      ? localizeAlertPlotKey(src.plotKey, alert.payload?.plotTitle ?? src.plotTitle ?? '')
      : '';
    const bound = Number.isFinite(src.upperValue)
      ? `${formatAlertNumber(src.value, { market })}~${formatAlertNumber(src.upperValue, { market })}`
      : (Number.isFinite(src.value) ? formatAlertNumber(src.value, { market }) : '');
    const combined = [plotText, bound].filter(Boolean).join(' ');
    if (combined) parts.push(combined);
  } else if (src?.kind === 'price') {
    const bound = Number.isFinite(src.upperPrice)
      ? `${formatAlertNumber(src.price, { market })}~${formatAlertNumber(src.upperPrice, { market })}`
      : (Number.isFinite(src.price) ? formatAlertNumber(src.price, { market }) : '');
    if (bound) parts.push(bound);
  }

  if (Number.isFinite(alert.payload?.delta)) {
    const unit = String(condKey ?? '').endsWith('Pct') ? '%' : '';
    parts.push(`Δ${formatAlertNumber(alert.payload.delta, { market })}${unit}`);
  }

  const triggerLabel =
    !alert.payload?.trigger && alert.policy === 'onBarClose' && alert.repeat === 'once'
      ? '봉 마감 · 한 번'
      : TRIGGER_LABEL_BY_VALUE.get(resolveTriggerKey(alert));
  if (triggerLabel) parts.push(triggerLabel);

  if (Number.isFinite(alert.expiresAt)) {
    parts.push('만료 ' + clock(alert.expiresAt * 1000));
  }
  return parts.join(' · ');
}

function toInitialValues(alert) {
  if (!alert) return {};
  const source = alert.source ?? {};
  return {
    condition: alert.payload?.uiCondition ?? alert.condition,
    value: source.value ?? source.price,
    upperValue: source.upperValue ?? source.upperPrice,
    delta: alert.payload?.delta,
    trigger: resolveTriggerKey(alert),
    expiresAt: alert.expiresAt,
    title: alert.title,
    message: alert.message,
  };
}

function captureVerticalLine(widget, alert, drawing) {
  if (widget?.series) return capture(widget, alert);
  const targetTime = drawing?.points?.[0]?.time ?? alert.payload?.targetTime;
  if (!Number.isFinite(targetTime)) throw Error('수직선의 기준 시각을 확인할 수 없습니다.');
  const resolvedDrawing = drawing ?? {
    id: alert.source?.drawingId,
    tool: 'vertical-line',
    points: [{ time: targetTime }],
  };
  return { targetTime, geometry: { drawing: resolvedDrawing, targetTime } };
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function readAcknowledged() {
  try {
    if (typeof localStorage === 'undefined') return new Set();
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function writeAcknowledged(known) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(known));
    }
  } catch {}
}

function broadcastAlertSync() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SYNC_STORAGE_KEY, `${Date.now()}:${Math.random().toString(36).slice(2, 6)}`);
    }
  } catch {}
}

function capture(widget, alert) {
  if (!widget?.chart || !widget?.series) throw Error('활성 차트를 찾을 수 없습니다.');
  if (widget.chart.seriesTransform(widget.series)) throw Error('백그라운드 알림은 일반 시세 봉에서 설정하세요.');
  if (alert.scope.symbol !== widget.symbol() || alert.scope.interval !== widget.interval() || alert.scope.exchange !== widget.exchange())
    throw Error('알림을 만든 종목과 봉 주기에서 수정하세요.');
  const source = alert.source;
  if (source.kind === 'indicator') {
    const instance = widget.chart.indicators().find(i => i.id === source.instanceId);
    if (!instance) throw Error('차트에 지표를 먼저 추가하세요.');
    return { study: { id: instance.indicatorId, settings: instance.settings() } };
  }
  if (source.kind === 'drawing') {
    const drawing = widget.draw?.get(source.drawingId);
    if (drawing?.tool === 'vertical-line') {
      const targetTime = drawing.points?.[0]?.time;
      if (!Number.isFinite(targetTime)) throw Error('수직선의 기준 시각을 확인할 수 없습니다.');
      return { targetTime, geometry: { drawing, targetTime } };
    }
    const bars = widget.series.getData();
    if (!drawing || drawing.paneIndex !== widget.chart.primaryPaneIndex() || source.input) throw Error('가격 차트에서 그린 선을 선택하세요.');
    if (bars.length < 2) throw Error('봉 두 개 이상을 불러온 후 등록하세요.');
    const x = time => widget.chart.timeToCoordinate(time);
    const refTime = bars.at(-1).time, refX = x(refTime), step = refX - x(bars.at(-2).time);
    if (!(step > 0)) throw Error('추세선의 기준 봉을 확인할 수 없습니다.');
    const xs = drawing.points.map(p => (x(p.time) - refX) / step);
    return { geometry: { drawing, refTime, xs, log: widget.series.priceScale().options.mode === 'logarithmic' } };
  }
  return {};
}

function ensurePanelDom(panel) {
  if (!panel || typeof document === 'undefined') return false;
  if (panel.querySelector?.('[data-alerts-list], #alerts-list')) return false;
  if (!panel.getAttribute?.('aria-label')) panel.setAttribute?.('aria-label', '백그라운드 알림');
  panel.classList?.add('desk-alerts-panel');

  const settings = element('div', '');
  settings.className = 'alert-settings';
  const enabledLabel = element('label', '');
  const enabledInput = document.createElement('input');
  enabledInput.type = 'checkbox';
  enabledInput.dataset.alertsEnabled = '';
  enabledLabel.append(enabledInput, ' 전체 감시');
  const desktopLabel = element('label', '');
  const desktopInput = document.createElement('input');
  desktopInput.type = 'checkbox';
  desktopInput.dataset.alertsDesktop = '';
  desktopLabel.append(desktopInput, ' Windows 알림');
  settings.append(enabledLabel, desktopLabel);

  const desc = element('p', '백그라운드 알림 엔진이 실행되는 동안 15초마다 시세를 조회합니다. 조건을 저장하면 차트 탭을 닫아도 감시합니다.');
  const createBtn = element('button', '차트 알림 설정');
  createBtn.type = 'button';
  createBtn.className = 'primary';
  createBtn.dataset.alertsCreate = '';
  const statusOut = element('output', '');
  statusOut.setAttribute('role', 'status');
  statusOut.dataset.alertsStatus = '';
  const rulesHead = element('h2', '등록한 조건');
  const rulesList = element('ul', '');
  rulesList.dataset.alertsList = '';
  const historyHead = element('h2', '발생 기록');
  const historyList = element('ol', '');
  historyList.dataset.alertsHistory = '';

  panel.replaceChildren(settings, desc, createBtn, statusOut, rulesHead, rulesList, historyHead, historyList);
  return true;
}

function compoundEditor(send, createBtn, panel) {
  if (typeof document === 'undefined' || !createBtn?.after) {
    return { update() {}, destroy() {} };
  }
  panel?.querySelectorAll?.('.compound-alert')?.forEach(node => node.remove());
  const section = element('details', '');
  section.className = 'compound-alert';
  section.append(element('summary', '두 조건 AND 알림'));
  const fields = element('div', '');
  section.append(fields);
  const first = document.createElement('select'), second = document.createElement('select'), repeat = document.createElement('select');
  for (const [select, name] of [[first, '첫 조건'], [second, '함께 충족할 조건'], [repeat, '반복']]) {
    const label = element('label', name);
    label.append(select);
    fields.append(label);
  }
  repeat.add(new Option('충족한 봉마다', 'everyTime'));
  repeat.add(new Option('처음 한 번', 'once'));
  const submit = element('button', '복합 알림 등록');
  submit.type = 'button';
  const hint = element('small', '');
  fields.append(hint, submit);
  createBtn.after(section);
  let choices = [], version;
  function options(select, rows) {
    const prior = select.value;
    select.replaceChildren(...rows.map(({ key, alert: a }) => {
      const s = a.scope, source = a.source;
      const value = source.plotKey
        ? localizeAlertPlotKey(source.plotKey, a.payload?.plotTitle ?? source.plotTitle ?? '')
        : Number.isFinite(source.price)
          ? formatAlertNumber(source.price, { market: s.exchange })
          : (source.drawingId ?? source.id);
      return new Option([s.symbol, localizeAlertExchange(s.exchange), s.interval, a.title, value].filter(v => v != null && v !== '').join(' · '), key);
    }));
    if (rows.some(r => r.key === prior)) select.value = prior;
    select.disabled = rows.length === 0;
  }
  function partners() {
    const left = choices.find(r => r.key === first.value);
    const available = left ? choices.filter(r => r.key !== left.key && ['exchange', 'symbol', 'interval'].every(k => r.alert.scope[k] === left.alert.scope[k])) : [];
    options(second, available);
    submit.disabled = !available.length;
    if (choices.length === 0) {
      first.title = '먼저 개별 알림을 1개 이상 저장하세요.';
      second.title = '먼저 개별 알림을 2개 이상 저장하세요.';
      submit.title = '같은 종목과 봉 주기의 개별 알림 두 개가 필요합니다.';
      hint.textContent = '같은 종목과 봉 주기로 개별 알림 두 개를 먼저 저장하세요.';
    } else if (!available.length) {
      first.title = '';
      second.title = '선택한 조건과 같은 종목·봉 주기의 다른 개별 알림이 없습니다.';
      submit.title = '같은 종목과 봉 주기의 다른 개별 알림이 있어야 등록할 수 있습니다.';
      hint.textContent = '선택한 조건과 같은 종목·봉 주기의 다른 개별 알림이 없어 조합할 수 없습니다.';
    } else {
      first.title = '';
      second.title = '';
      submit.title = '';
      hint.textContent = '두 조건을 봉 마감 값으로 평가합니다. 등록 후 원래 알림을 꺼도 조합은 계속 감시합니다.';
    }
  }
  first.onchange = partners;
  submit.onclick = async () => {
    submit.disabled = true;
    submit.title = '복합 알림을 등록하는 중입니다.';
    try { await send({ action: 'combine', keys: [first.value, second.value], repeat: repeat.value }); }
    finally { partners(); }
  };
  partners();
  return {
    update(rules) {
      const rows = rules.filter(r => r.managed !== 'compound');
      const signature = JSON.stringify(rows.map(r => [r.key, r.alert.title, r.alert.source]));
      if (signature === version) return;
      version = signature;
      choices = rows;
      options(first, choices);
      partners();
    },
    isOpen() {
      return Boolean(section.open);
    },
    close() {
      section.open = false;
    },
    destroy() {
      first.onchange = null;
      submit.onclick = null;
      section.remove();
    },
  };
}

export function mountAlerts(getWidgetOrWidget, { container, onNotify, onOpenPanel, onEditAlert, onWorkspaceChange, syncDrawings = false } = {}) {
  const getWidget = typeof getWidgetOrWidget === 'function' ? getWidgetOrWidget : () => getWidgetOrWidget;
  const panel = container ?? byId('desk-alerts');
  const toggle = byId('alerts-toggle');
  if (typeof document !== 'undefined') ensurePanelStyle(document);
  const ownsDom = ensurePanelDom(panel);
  panel?.classList?.add('desk-alerts-panel');
  const findControl = (selector, id) => panel?.querySelector?.(`${selector}, #${id}`) ?? byId(id);

  const note = findControl('[data-alerts-status]', 'alerts-status');
  const enabled = findControl('[data-alerts-enabled]', 'alerts-enabled');
  const desktop = findControl('[data-alerts-desktop]', 'alerts-desktop');
  const createBtn = findControl('[data-alerts-create]', 'alerts-create');
  const closeBtn = findControl('[data-alerts-close]', 'alerts-close');
  const list = findControl('[data-alerts-list]', 'alerts-list');
  const history = findControl('[data-alerts-history]', 'alerts-history');

  let state, syncing = false, pending = 0, sequence = Promise.resolve(), reads = 0;
  let destroyed = false;
  let keepErrorOnRefresh = false;
  let active = panel ? !panel.hidden : false;
  let attachedWidget = null;
  let widgetCleanups = [];
  const knownWidgets = new Set();
  const wrappedVisuals = new WeakMap();
  const visualsRestorers = [];
  let lastGetterWidget = getWidget?.() ?? null;
  let historySeeded = false;
  let activeFilter = 'all';
  let unreadTriggeredCount = 0;
  const seenHistory = new Set();
  const tabButton = byId('tab-alerts');
  let tabBadge = null;

  function updateTabBadge(currentState) {
    if (!tabButton || typeof document === 'undefined') return;
    const rules = currentState?.rules ?? [];
    const armedCount = rules.filter(r => r.alert?.state === 'armed').length;
    const triggeredCount = rules.filter(r => r.alert?.state === 'triggered').length;
    const showUnread = unreadTriggeredCount > 0;
    const count = showUnread ? unreadTriggeredCount : (armedCount > 0 ? armedCount : triggeredCount);
    if (!count) {
      if (tabBadge) {
        tabBadge.hidden = true;
        tabBadge.textContent = '';
      }
      return;
    }
    if (!tabBadge) {
      tabBadge = tabButton.querySelector?.('.alert-tab-badge') ?? document.createElement('span');
      tabBadge.className = 'alert-tab-badge';
      tabBadge.dataset.alertsTabBadge = 'true';
      if (!tabBadge.parentNode) tabButton.appendChild(tabBadge);
    }
    const badgeState = showUnread ? 'triggered' : (armedCount > 0 ? 'armed' : 'done');
    tabBadge.hidden = false;
    tabBadge.dataset.state = badgeState;
    tabBadge.textContent = showUnread ? `${count}` : `${count}`;
    tabBadge.title = showUnread
      ? `새로 발동된 알림 ${count}건`
      : armedCount > 0
        ? `감시 중인 알림 ${count}건`
        : `발동 완료 알림 ${count}건`;
  }

  // Filter bar (mounted cleanly only when panel supports insertion)
  let filterBar = null;
  const filterButtons = [];
  if (typeof document !== 'undefined' && list?.parentNode) {
    const siblings = Array.isArray(list.parentNode.children)
      ? list.parentNode.children
      : (list.parentNode.children ? Array.from(list.parentNode.children) : []);
    const idx = siblings.indexOf(list);
    const prevSibling = idx > 0 ? siblings[idx - 1] : null;
    const canInsertAfterPrev = Boolean(prevSibling && typeof prevSibling.after === 'function');
    const canInsertBeforeList = typeof list.before === 'function';
    if (canInsertAfterPrev || canInsertBeforeList) {
      const bar = element('div', '');
      bar.className = 'alert-filter-bar';
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', '알림 상태 필터');
      for (const [value, label] of [
        ['all', '전체'],
        ['armed', '감시 중'],
        ['disabled', '꺼짐'],
        ['done', '완료·만료'],
      ]) {
        const btn = element('button', label);
        btn.type = 'button';
        btn.className = 'alert-filter-btn';
        btn.dataset.alertsFilter = value;
        btn.setAttribute('aria-pressed', value === activeFilter ? 'true' : 'false');
        btn.onclick = () => {
          if (destroyed || activeFilter === value) return;
          activeFilter = value;
          for (const fb of filterButtons) {
            fb.setAttribute('aria-pressed', fb.dataset.alertsFilter === activeFilter ? 'true' : 'false');
          }
          if (state) render(state);
        };
        filterButtons.push(btn);
        bar.append(btn);
      }
      if (canInsertAfterPrev) {
        prevSibling.after(bar);
        filterBar = bar;
      } else {
        list.before(bar);
        filterBar = bar;
      }
    }
  }

  // A chart saved before background alerts can still contain locally authored rules.
  const acknowledged = readAcknowledged();

  function mergeAcknowledged(keys = []) {
    const stored = readAcknowledged();
    let changed = false;
    for (const k of stored) {
      if (!acknowledged.has(k)) acknowledged.add(k);
    }
    for (const k of keys) {
      if (typeof k === 'string' && k && !acknowledged.has(k)) {
        acknowledged.add(k);
        changed = true;
      }
    }
    while (acknowledged.size > MAX_ACKNOWLEDGED) {
      const oldest = acknowledged.values().next().value;
      acknowledged.delete(oldest);
      changed = true;
    }
    if (changed || acknowledged.size !== stored.size) {
      writeAcknowledged([...acknowledged]);
    }
  }

  function open(visible) {
    if (destroyed) return;
    const nextVisible = Boolean(visible);
    if (nextVisible && typeof onOpenPanel === 'function') {
      active = true;
      toggle?.setAttribute?.('aria-expanded', 'true');
      onOpenPanel(true);
      return;
    }
    active = nextVisible;
    if (panel) panel.hidden = !nextVisible;
    toggle?.setAttribute?.('aria-expanded', String(nextVisible));
  }

  let retryBtn = null;
  if (typeof document !== 'undefined' && typeof note?.after === 'function') {
    retryBtn = element('button', '다시 불러오기');
    retryBtn.type = 'button';
    retryBtn.className = 'alert-retry-btn';
    retryBtn.dataset.alertsRetry = '';
    retryBtn.hidden = true;
    retryBtn.onclick = async () => {
      if (destroyed || retryBtn.disabled) return;
      retryBtn.disabled = true;
      try {
        await refresh();
      } finally {
        if (!destroyed) retryBtn.disabled = false;
      }
    };
    note.after(retryBtn);
  }

  let rulesGuide = null;
  if (typeof document !== 'undefined' && typeof list?.after === 'function') {
    rulesGuide = element('p', '');
    rulesGuide.className = 'alert-empty-guide';
    rulesGuide.dataset.alertsRulesGuide = '';
    rulesGuide.hidden = true;
    list.after(rulesGuide);
  }

  let historyGuide = null;
  if (typeof document !== 'undefined' && typeof history?.after === 'function') {
    historyGuide = element('p', '');
    historyGuide.className = 'alert-empty-guide';
    historyGuide.dataset.alertsHistoryGuide = '';
    historyGuide.hidden = true;
    history.after(historyGuide);
  }

  function failure(error) {
    if (destroyed) return;
    const detail = formatUserError(error, '알림 엔진 연결 실패');
    const message = '저장 또는 조회 실패 · ' + detail;
    if (note) {
      note.textContent = message;
      note.dataset.state = 'error';
    }
    if (retryBtn) retryBtn.hidden = false;
    onNotify?.(message, 'error');
    open(true);
  }

  function actionButton(label, command) {
    const button = element('button', label);
    button.type = 'button';
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        await send(command);
      } finally {
        if (!destroyed) button.disabled = false;
      }
    };
    return button;
  }

  function resolveAlertLineBadge(alert, currentState) {
    const rules = currentState?.rules ?? [];
    const matched = alert ? rules.find(r => r?.alert?.id === alert.id || (alert.scope && r?.key === keyOf(alert))) : null;
    const effectiveState = matched?.alert?.state ?? alert?.state ?? 'armed';
    if (effectiveState === 'armed') {
      if (currentState && currentState.enabled === false) return '감시 꺼짐';
      if (matched?.status?.error) return '확인 필요';
      if (matched && matched.status && !matched.status.checked) return '연결 대기';
      return '감시 중';
    }
    if (effectiveState === 'triggered') return '발동됨';
    if (effectiveState === 'disabled') return '꺼짐';
    if (effectiveState === 'expired') return '만료됨';
    return states[effectiveState] ?? '감시 중';
  }

  function localizeAlertLineLeftLabel(leftLabel, alert) {
    if (typeof leftLabel !== 'string' || !leftLabel) return leftLabel;
    let next = leftLabel
      .replace(/ \(lower\)$/g, ' (하한)')
      .replace(/ \(upper\)$/g, ' (상한)')
      .replace(/ \(lower\) /g, ' (하한) ')
      .replace(/ \(upper\) /g, ' (상한) ');
    if (alert?.source?.kind === 'indicator' && alert.source.plotKey) {
      const koPlot = localizeAlertPlotKey(alert.source.plotKey, alert.payload?.plotTitle ?? alert.source.plotTitle ?? '');
      if (koPlot && koPlot !== alert.source.plotKey) {
        next = next.replace(`(${alert.source.plotKey})`, `(${koPlot})`);
      }
    }
    return next;
  }

  function localizeWidgetAlertLines(widget, currentState = state) {
    const visuals = widget?.alerts?._visuals;
    const lineEntries = visuals?._lines;
    if (!(lineEntries instanceof Map)) return;
    const alertsById = new Map((widget.alerts?.list?.() ?? []).map(a => [a.id, a]));
    for (const [alertId, entry] of lineEntries.entries()) {
      const alert = alertsById.get(alertId);
      const badge = resolveAlertLineBadge(alert, currentState);
      for (const line of entry?.lines ?? []) {
        if (!line || typeof line.options !== 'function' || typeof line.setOptions !== 'function') continue;
        const opts = line.options();
        if (!opts) continue;
        const nextLeft = localizeAlertLineLeftLabel(opts.leftLabel, alert);
        if (opts.badge !== badge || opts.leftLabel !== nextLeft) {
          line.setOptions({ ...opts, badge, leftLabel: nextLeft });
        }
      }
    }
  }

  function syncWidgetAlerts(widget, next) {
    if (!widget?.alerts) return;
    syncing = true;
    try {
      for (const k of readAcknowledged()) acknowledged.add(k);
      const records = new Map(next.rules.filter(r => !r.managed).map(r => [r.key, r.alert]));
      for (const alert of widget.alerts.list?.() ?? []) {
        const saved = records.get(keyOf(alert));
        if (!saved) {
          if (acknowledged.has(keyOf(alert))) widget.alerts.remove?.(alert.id);
          continue;
        }
        const fields = Object.keys({ ...alert, ...saved });
        if (fields.some(k => JSON.stringify(alert[k]) !== JSON.stringify(saved[k]))) {
          try {
            widget.alerts.update?.(alert.id, Object.fromEntries(fields.map(k => [k, saved[k]])));
          } catch {
            // Ignore alerts unsupported by the widget's local alert manager.
          }
        }
      }
      const present = new Set((widget.alerts.list?.() ?? []).map(a => a.id));
      for (const saved of records.values()) {
        const s = saved.scope, source = saved.source;
        if (present.has(saved.id) || s.symbol !== widget.symbol?.() || s.exchange !== widget.exchange?.() || s.interval !== widget.interval?.()) continue;
        if (source.kind === 'drawing' && !widget.draw?.get?.(source.drawingId) ||
            source.kind === 'indicator' && !(widget.chart?.indicators?.() ?? []).some(i => i.id === source.instanceId)) continue;
        if (source.kind === 'drawing' && (source.tool === 'vertical-line' || widget.draw?.get?.(source.drawingId)?.tool === 'vertical-line')) continue;
        try {
          widget.alerts.add?.(saved);
          present.add(saved.id);
        } catch {
          // Ignore alerts unsupported by the widget's local alert manager (e.g. vertical-line).
        }
      }
      mergeAcknowledged(records.keys());
    } finally {
      syncing = false;
    }
    localizeWidgetAlertLines(widget, next);
    refreshDrawingAlertBadgesForWidget(widget, next?.rules);
  }

  function detachWidget() {
    for (const unbind of widgetCleanups) {
      try { unbind(); } catch {}
    }
    widgetCleanups = [];
    attachedWidget = null;
  }

  function subscribeChart(chart, event, handler) {
    if (!chart?.on) return () => {};
    const unbind = chart.on(event, handler);
    return () => {
      if (typeof unbind === 'function') unbind();
      else chart.off?.(event, handler);
    };
  }

  function attachWidget(nextWidget) {
    if (destroyed) return;
    if (!nextWidget) {
      detachWidget();
      return;
    }
    if (nextWidget === attachedWidget) {
      nextWidget.alerts?.setPaused?.(true);
      if (state) syncWidgetAlerts(nextWidget, state);
      else localizeWidgetAlertLines(nextWidget, state);
      return;
    }
    detachWidget();
    attachedWidget = nextWidget;
    knownWidgets.add(nextWidget);
    const visuals = nextWidget.alerts?._visuals;
    if (visuals && typeof visuals.update === 'function' && !wrappedVisuals.has(visuals)) {
      const originalVisualsUpdate = visuals.update;
      const boundOriginal = originalVisualsUpdate.bind(visuals);
      const wrappedUpdate = (alert, target, paused, ...rest) => {
        const result = boundOriginal(alert, target, paused, ...rest);
        localizeWidgetAlertLines(nextWidget, state);
        return result;
      };
      visuals.update = wrappedUpdate;
      wrappedVisuals.set(visuals, { original: originalVisualsUpdate, wrapped: wrappedUpdate });
      visualsRestorers.push(() => {
        if (visuals.update === wrappedUpdate) {
          visuals.update = originalVisualsUpdate;
        }
        wrappedVisuals.delete(visuals);
      });
    }
    nextWidget.alerts?.setPaused?.(true);
    localizeWidgetAlertLines(nextWidget, state);

    for (const action of ['create', 'edit']) {
      const eventName = action === 'create' ? 'alert:created' : 'alert:updated';
      widgetCleanups.push(subscribeChart(nextWidget.chart, eventName, ({ alert } = {}) => {
        if (destroyed || syncing || !alert) return;
        const prior = state?.rules?.find(r => r.key === keyOf(alert))?.alert;
        if (
          action === 'edit' &&
          prior &&
          prior.state !== alert.state &&
          prior.title === alert.title &&
          prior.condition === alert.condition &&
          JSON.stringify(prior.source) === JSON.stringify(alert.source) &&
          JSON.stringify(prior.payload ?? null) === JSON.stringify(alert.payload ?? null) &&
          prior.policy === alert.policy &&
          prior.repeat === alert.repeat &&
          prior.message === alert.message &&
          prior.expiresAt === alert.expiresAt &&
          prior.cooldownSeconds === alert.cooldownSeconds
        ) {
          void send({ action: 'toggle', key: keyOf(alert), enabled: alert.state === 'armed' }, nextWidget);
          return;
        }
        try {
          void send({
            action: action === 'edit' && !prior ? 'create' : action,
            alert,
            previousState: prior?.state,
            ...capture(nextWidget, alert),
          }, nextWidget);
        } catch (error) {
          if (action === 'create' || !prior) {
            syncing = true;
            try { nextWidget.alerts?.remove?.(alert.id); } finally { syncing = false; }
          } else if (state) {
            syncWidgetAlerts(nextWidget, state);
          }
          failure(error);
        }
      }));
    }

    widgetCleanups.push(subscribeChart(nextWidget.chart, 'alert:removed', ({ alert, reason } = {}) => {
      if (!destroyed && !syncing && reason === 'removed' && alert) {
        void send({ action: 'remove', key: keyOf(alert) }, nextWidget);
      }
    }));

    const drawingRules = drawingId => {
      if (!drawingId || !state?.rules?.length) return [];
      const symbol = nextWidget.symbol?.();
      const exchange = nextWidget.exchange?.();
      const interval = nextWidget.interval?.();
      return state.rules.filter(r =>
        !r.managed &&
        r.alert?.source?.kind === 'drawing' &&
        r.alert.source.drawingId === drawingId &&
        r.alert.scope?.symbol === symbol &&
        r.alert.scope?.exchange === exchange &&
        r.alert.scope?.interval === interval
      );
    };

    const drawingBus = typeof nextWidget.draw?.on === 'function'
      ? nextWidget.draw
      : (nextWidget.draw ? nextWidget.chart : null);

    if (drawingBus && syncDrawings) {
      widgetCleanups.push(subscribeChart(drawingBus, 'draw:add', ({ drawing } = {}) => {
        if (destroyed || syncing || !drawing?.id) return;
        onWorkspaceChange?.();
      }));

      widgetCleanups.push(subscribeChart(drawingBus, 'draw:update', ({ drawing } = {}) => {
        if (destroyed || syncing || !drawing?.id) return;
        onWorkspaceChange?.();
        for (const { alert } of drawingRules(drawing.id)) {
          try {
            void send({
              action: 'edit',
              alert,
              previousState: alert.state,
              ...capture(nextWidget, alert),
            }, nextWidget);
          } catch (error) {
            failure(error);
          }
        }
      }));

      widgetCleanups.push(subscribeChart(drawingBus, 'draw:remove', ({ drawing } = {}) => {
        if (destroyed || syncing || !drawing?.id) return;
        onWorkspaceChange?.();
        for (const { key } of drawingRules(drawing.id)) {
          void send({ action: 'remove', key }, nextWidget);
        }
      }));
    }

    if (state) syncWidgetAlerts(nextWidget, state);
  }

  function resolveTargetWidget() {
    const fromGetter = getWidget?.() ?? null;
    if (typeof getWidgetOrWidget === 'function' && fromGetter !== lastGetterWidget) {
      lastGetterWidget = fromGetter;
      if (fromGetter !== attachedWidget) {
        attachWidget(fromGetter);
      }
    }
    return attachedWidget ?? fromGetter;
  }

  function openDialog({ widget, source, alert, key, drawing }) {
    const isEdit = Boolean(alert?.id);
    const isVerticalLine = drawing?.tool === 'vertical-line' || source?.tool === 'vertical-line';
    const useManualSave = isVerticalLine || isEdit;
    const enrichedSource = source?.kind === 'indicator' && !source.title
      ? {
          ...source,
          title: widget?.chart?.indicators?.()?.find(i => i.id === source.instanceId)?.name ?? alert?.title,
        }
      : source;
    openAlertDialog({
      widget,
      source: enrichedSource,
      alertId: alert?.id,
      initialValues: isEdit ? toInitialValues(alert) : undefined,
      autoSave: !useManualSave,
      onSave: useManualSave
        ? (alertInput) => {
            const nowSec = Math.floor(Date.now() / 1000);
            const nextState = alert?.state === 'expired' &&
              (alertInput.expiresAt === undefined || alertInput.expiresAt > nowSec)
              ? 'armed'
              : (alert?.state ?? 'armed');
            const nextAlert = {
              ...(alert ?? {}),
              ...alertInput,
              id: alert?.id ?? alertInput.id ?? (globalThis.crypto?.randomUUID?.() ?? `alert-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
              scope: alert?.scope ?? {
                exchange: widget?.exchange?.() ?? '',
                symbol: widget?.symbol?.() ?? '',
                interval: widget?.interval?.() ?? '',
              },
              state: nextState,
            };
            if (alertInput.expiresAt === undefined) delete nextAlert.expiresAt;
            if (alertInput.message === undefined) delete nextAlert.message;
            try {
              const matchesWidgetScope = Boolean(
                widget?.series &&
                nextAlert.scope?.symbol === widget.symbol?.() &&
                nextAlert.scope?.exchange === widget.exchange?.() &&
                nextAlert.scope?.interval === widget.interval?.()
              );
              const hasWidgetSource = matchesWidgetScope && (
                nextAlert.source?.kind === 'indicator'
                  ? (widget.chart?.indicators?.() ?? []).some(i => i.id === nextAlert.source.instanceId)
                  : nextAlert.source?.kind === 'drawing'
                    ? Boolean(widget.draw?.get?.(nextAlert.source.drawingId))
                    : true
              );
              const hasVerticalTarget = Boolean(drawing?.points?.[0]?.time ?? nextAlert.payload?.targetTime);
              const extra = isVerticalLine
                ? (isEdit && !hasVerticalTarget ? {} : captureVerticalLine(widget, nextAlert, drawing))
                : (widget?.series && (nextAlert.source?.kind === 'drawing' || nextAlert.source?.kind === 'indicator') && (!isEdit || hasWidgetSource)
                    ? capture(widget, nextAlert)
                    : {});
              void send({
                action: isEdit ? 'edit' : 'create',
                ...(isEdit ? { key, previousState: alert.state } : {}),
                alert: nextAlert,
                ...extra,
              }, widget);
            } catch (error) {
              failure(error);
            }
          }
        : undefined,
    });
  }

  const compound = compoundEditor(cmd => send(cmd), createBtn, panel);

  function matchesFilter(rule) {
    if (activeFilter === 'all') return true;
    const st = rule.alert?.state;
    if (activeFilter === 'armed') return st === 'armed';
    if (activeFilter === 'disabled') return st === 'disabled';
    if (activeFilter === 'done') return st === 'triggered' || st === 'expired';
    return true;
  }

  function updateFilterLabels(rules) {
    if (!filterButtons.length) return;
    const counts = { all: rules.length, armed: 0, disabled: 0, done: 0 };
    for (const r of rules) {
      const st = r.alert?.state;
      if (st === 'armed') counts.armed += 1;
      else if (st === 'disabled') counts.disabled += 1;
      else if (st === 'triggered' || st === 'expired') counts.done += 1;
    }
    const labels = {
      all: `전체 (${counts.all})`,
      armed: `감시 중 (${counts.armed})`,
      disabled: `꺼짐 (${counts.disabled})`,
      done: `완료·만료 (${counts.done})`,
    };
    for (const fb of filterButtons) {
      const k = fb.dataset.alertsFilter;
      if (k && labels[k]) fb.textContent = labels[k];
    }
  }

  function render(next) {
    if (destroyed || !next) return;
    state = next;
    if (retryBtn) retryBtn.hidden = true;
    if (keepErrorOnRefresh) {
      keepErrorOnRefresh = false;
    } else if (note?.dataset?.state === 'error') {
      note.textContent = '';
      delete note.dataset.state;
    }
    if (enabled) enabled.checked = Boolean(state.enabled);
    if (desktop) desktop.checked = Boolean(state.desktop);
    compound.update(state.rules);
    updateFilterLabels(state.rules);

    if (list) {
      list.replaceChildren();
      const visibleRules = state.rules.filter(matchesFilter);
      for (const { key, alert, status, managed } of visibleRules) {
        const li = document.createElement('li'), scope = alert.scope, armed = alert.state === 'armed';
        const stateName = armed && !state.enabled ? '전체 감시 꺼짐' : armed && status?.error ? '시세 확인 필요' : armed && !status?.checked ? '연결 대기' : states[alert.state];
        const badgeVariant = armed && !state.enabled ? 'disabled' : armed && status?.error ? 'warn' : (alert.state ?? 'armed');
        const titleEl = element('strong', alert.title);
        const badge = element('span', stateName);
        badge.className = `alert-state-badge alert-state-badge--${badgeVariant}`;
        badge.title = armed && !state.enabled
          ? '상단의 "전체 감시"가 꺼져 있어 감시가 일시 중단되었습니다.'
          : armed && status?.error
            ? '시세 확인에 실패했습니다. 네트워크 또는 차트 연결 상태를 확인하세요.'
            : armed && !status?.checked
              ? '시세 엔진에서 첫 시세를 확인하는 중입니다.'
              : alert.state === 'disabled'
                ? '이 알림이 꺼져 있습니다. "다시 켜기"를 누르면 감시를 재개합니다.'
                : alert.state === 'expired'
                  ? '만료 시각이 지나 감시가 중단되었습니다. "편집"에서 만료 시각을 변경해 다시 켤 수 있습니다.'
                  : alert.state === 'triggered'
                    ? '조건이 충족되어 발동 완료되었습니다. 반복 감시하려면 "편집"에서 반복 설정을 바꾸세요.'
                    : '백그라운드 알림 엔진이 15초마다 시세를 감시하고 있습니다.';
        li.append(titleEl, badge, element('small', [scope.symbol, localizeAlertExchange(scope.exchange), scope.interval, stateName].join(' · ')));
        if (managed === 'compound') {
          li.append(element('small', 'AND · 봉 마감 · ' + (alert.repeat === 'once' ? '처음 한 번' : '충족한 봉마다')));
        } else {
          const detail = summarizeAlertDetail(alert);
          if (detail) {
            const meta = element('small', detail);
            meta.className = 'alert-row-meta';
            li.append(meta);
          }
        }
        if (status?.error) {
          const errEl = element('small', formatUserError(status.error, '시세 연결을 확인하고 다시 시도하세요.'));
          errEl.className = 'alert-row-error';
          li.append(errEl);
        } else if (status?.time && armed && state.enabled) {
          li.append(element('small', '최근 봉 ' + clock(status.time * 1000)));
        }
        const actions = element('div', '');
        actions.className = 'alert-row-actions';
        const toggleActionBtn = actionButton(armed ? '끄기' : '다시 켜기', { action: 'toggle', key, enabled: !armed });
        toggleActionBtn.setAttribute('aria-label', `${alert.title} ${armed ? '끄기' : '다시 켜기'}`);
        const removeActionBtn = actionButton('삭제', { action: 'remove', key });
        removeActionBtn.setAttribute('aria-label', `${alert.title} 삭제`);
        actions.append(toggleActionBtn, removeActionBtn);
        if (!managed) {
          const editBtn = element('button', '편집');
          editBtn.type = 'button';
          editBtn.setAttribute('aria-label', `${alert.title} 편집`);
          editBtn.onclick = () => {
            if (!onOpenPanel) open(false);
            const widget = resolveTargetWidget();
            if (typeof onEditAlert === 'function') {
              onEditAlert({ key, alert, widget });
              return;
            }
            const drawing = alert.source?.kind === 'drawing'
              ? widget?.draw?.get?.(alert.source.drawingId)
              : null;
            openDialog({ widget, source: alert.source, alert, key, drawing });
          };
          actions.append(editBtn);
        }
        li.append(actions);
        list.append(li);
      }
      if (!state.rules.length) {
        const empty = element('li', '등록한 조건이 없습니다.');
        empty.className = 'alert-empty-state';
        list.append(empty);
        if (rulesGuide) {
          rulesGuide.textContent = '위의 "차트 알림 설정" 버튼을 누르거나 차트에서 우클릭해 알림을 추가하세요.';
          rulesGuide.hidden = false;
        }
      } else if (!visibleRules.length) {
        const empty = element('li', '선택한 상태의 알림이 없습니다.');
        empty.className = 'alert-empty-state';
        list.append(empty);
        if (rulesGuide) {
          rulesGuide.textContent = '다른 상태 필터를 선택하거나 "전체" 버튼을 눌러 모든 조건을 확인하세요.';
          rulesGuide.hidden = false;
        }
      } else if (rulesGuide) {
        rulesGuide.textContent = '';
        rulesGuide.hidden = true;
      }
    }

    if (history) {
      history.replaceChildren(...state.history.map(e => {
        const li = element('li', e.symbol + ' · ' + e.title);
        const valText = e.value != null && e.value !== ''
          ? ' · 발생값 ' + formatAlertNumber(e.value, { market: e.exchange })
          : '';
        li.append(element('small', e.interval + valText + ' · ' + clock(e.at)));
        if (e.message) li.append(element('small', e.message));
        return li;
      }));
      if (!state.history.length) {
        const empty = element('li', '아직 발생한 알림이 없습니다.');
        empty.className = 'alert-empty-state';
        history.append(empty);
        if (historyGuide) {
          historyGuide.textContent = '등록한 조건이 충족되면 이곳에 발생 시각과 값이 기록됩니다.';
          historyGuide.hidden = false;
        }
      } else if (historyGuide) {
        historyGuide.textContent = '';
        historyGuide.hidden = true;
      }
    }

    if (!historySeeded) {
      historySeeded = true;
      for (const e of state.history) seenHistory.add(historyKey(e));
    } else {
      let newTriggers = 0;
      for (const e of state.history) {
        const hk = historyKey(e);
        if (seenHistory.has(hk)) continue;
        seenHistory.add(hk);
        newTriggers += 1;
        const formattedVal = e.value != null ? ` (${formatAlertNumber(e.value, { market: e.exchange })})` : '';
                const msgPart = e.message ? ` · ${e.message}` : '';
        onNotify?.(`${e.symbol} · ${e.title}${formattedVal}${msgPart}`, 'info');
      }
      if (newTriggers > 0) {
        unreadTriggeredCount += newTriggers;
      }
    }
    updateTabBadge(state);

    const target = resolveTargetWidget();
    if (target) {
      knownWidgets.add(target);
      syncWidgetAlerts(target, next);
    }
    for (const w of knownWidgets) {
      if (!w || w === target) continue;
      if (w.destroyed) {
        knownWidgets.delete(w);
        continue;
      }
      syncWidgetAlerts(w, next);
    }
  }

  async function request(body) {
    if (!body) return deskClient.getAlerts();
    const res = await deskClient.mutateAlerts(body);
    return res.snapshot;
  }

  async function refresh() {
    if (destroyed || pending) return;
    const token = ++reads;
    try {
      const next = await request();
      if (!destroyed && !pending && token === reads) render(next);
    } catch (error) {
      if (destroyed) return;
      const visible = panel ? !panel.hidden : active;
      if (visible) failure(error);
    }
  }

  function send(body, sourceWidget = resolveTargetWidget()) {
    if (destroyed) return sequence;
    pending++;
    reads++;
    sequence = sequence.then(async () => {
      try {
        const next = await request(body);
        if (destroyed) return;
        if (body?.action === 'remove' && typeof body.key === 'string') mergeAcknowledged([body.key]);
        else if ((body?.action === 'create' || body?.action === 'edit') && body.alert) mergeAcknowledged([keyOf(body.alert)]);
        broadcastAlertSync();
        if (pending === 1) render(next);
        else state = next;
        onWorkspaceChange?.();
        if (retryBtn) retryBtn.hidden = true;
        if (note) {
          if (body?.action === 'toggle') note.textContent = body.enabled ? '알림 감시를 재개했습니다.' : '알림을 일시정지했습니다.';
          else note.textContent = '이 PC에 저장했습니다.';
          note.dataset.state = 'ok';
        }
      } catch (error) {
        if (destroyed) return;
        if (body.action === 'create' && state && !state.rules.some(r => r.key === keyOf(body.alert))) {
          syncing = true;
          try { sourceWidget?.alerts?.remove?.(body.alert.id); } finally { syncing = false; }
        } else if (body.action === 'edit' || body.action === 'toggle' || body.action === 'remove') {
          keepErrorOnRefresh = true;
          queueMicrotask(() => { if (!destroyed) void refresh(); });
        }
        failure(error);
      } finally {
        pending--;
      }
    });
    return sequence;
  }

  const onEnabledChange = () => { void send({ action: 'settings', enabled: Boolean(enabled?.checked) }); };
  const onDesktopChange = () => { void send({ action: 'settings', desktop: Boolean(desktop?.checked) }); };
  const onToggleClick = () => {
    const currentlyHidden = panel ? panel.hidden : !active;
    open(currentlyHidden);
    if (currentlyHidden) void refresh();
  };
  const onCloseClick = () => open(false);
  const onCreateClick = () => {
    if (!onOpenPanel) open(false);
    const widget = resolveTargetWidget();
    const selected = widget?.draw?.selected?.() ?? widget?.draw?.selection?.()?.[0];
    const drawingId = typeof selected === 'string' ? selected : selected?.id;
    const drawing = drawingId ? widget?.draw?.get?.(drawingId) : (selected && typeof selected === 'object' ? selected : null);
    const alertInfo = drawingId ? widget?.draw?.alertInfo?.(drawingId) : null;
    const isBlockedTool = drawing?.tool && BLOCKED_DRAWING_TOOLS.has(drawing.tool);
    const isVerticalLine = drawing?.tool === 'vertical-line';
    if (drawingId && !isBlockedTool && (isVerticalLine || alertInfo?.available)) {
      openDialog({
        widget,
        drawing,
        source: {
          kind: 'drawing',
          drawingId: drawing?.id ?? drawingId,
          ...(isVerticalLine ? { tool: 'vertical-line', points: drawing.points, time: drawing.points?.[0]?.time } : {}),
        },
      });
      return;
    }
    if (typeof widget?.openAlerts === 'function') {
      widget.openAlerts();
      return;
    }
    if (!widget) {
      if (note) {
        note.textContent = '활성 차트가 없습니다. 차트에서 종목을 먼저 연 뒤 알림을 설정하세요.';
        note.dataset.state = 'error';
      }
      open(true);
      return;
    }
    if (!isBlockedTool && widget) {
      const lastClose = widget.series?.getData?.()?.at?.(-1)?.close ?? 0;
      openDialog({
        widget,
        source: { kind: 'price', price: lastClose, title: widget.symbol?.() || '현재가' },
      });
    } else if (isBlockedTool && note) {
      note.textContent = '선택한 작도 도구는 알림을 지원하지 않습니다. 추세선·수평선·수직선 또는 가격 알림을 사용하세요.';
      note.dataset.state = 'error';
      open(true);
    }
  };

  const onPanelKeyDown = event => {
    if (destroyed || event?.key !== 'Escape') return;
    if (compound?.isOpen?.()) {
      compound.close();
      event.preventDefault?.();
      return;
    }
    const canCloseStandalone = !onOpenPanel && ((closeBtn && !closeBtn.hidden) || (toggle && !toggle.hidden));
    if (canCloseStandalone && panel && !panel.hidden) {
      open(false);
      toggle?.focus?.();
      event.preventDefault?.();
    }
  };

  const onStorage = ev => {
    if (destroyed) return;
    if (ev?.key === STORAGE_KEY) {
      for (const k of readAcknowledged()) acknowledged.add(k);
    } else if (ev?.key === SYNC_STORAGE_KEY) {
      void refresh();
    }
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onStorage);
  }

  enabled?.addEventListener('change', onEnabledChange);
  desktop?.addEventListener('change', onDesktopChange);
  toggle?.addEventListener('click', onToggleClick);
  closeBtn?.addEventListener('click', onCloseClick);
  createBtn?.addEventListener('click', onCreateClick);
  panel?.addEventListener?.('keydown', onPanelKeyDown);

  attachWidget(lastGetterWidget);
  void refresh();
  const timer = setInterval(() => {
    if (!destroyed && (typeof document === 'undefined' || !document.hidden)) void refresh();
  }, 5000);

  function setActive(visible) {
    if (destroyed) return;
    active = Boolean(visible);
    if (!onOpenPanel && panel) panel.hidden = !active;
    toggle?.setAttribute?.('aria-expanded', String(active));
    if (active) {
      unreadTriggeredCount = 0;
      updateTabBadge(state);
      resolveTargetWidget();
      void refresh();
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    active = false;
    clearInterval(timer);
    detachWidget();
    for (const restore of visualsRestorers) {
      try { restore(); } catch {}
    }
    visualsRestorers.length = 0;
    knownWidgets.clear();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', onStorage);
    }
    enabled?.removeEventListener('change', onEnabledChange);
    desktop?.removeEventListener('change', onDesktopChange);
    toggle?.removeEventListener('click', onToggleClick);
    closeBtn?.removeEventListener('click', onCloseClick);
    createBtn?.removeEventListener('click', onCreateClick);
    panel?.removeEventListener?.('keydown', onPanelKeyDown);
    for (const fb of filterButtons) fb.onclick = null;
    filterBar?.remove?.();
    if (retryBtn) retryBtn.onclick = null;
    retryBtn?.remove?.();
    rulesGuide?.remove?.();
    historyGuide?.remove?.();
    tabBadge?.remove?.();
    tabBadge = null;
    compound.destroy();
    if (ownsDom && panel) panel.replaceChildren();
  }

  return {
    setActive,
    refresh,
    attachWidget,
    getRules: () => state?.rules ?? [],
    destroy,
  };
}
