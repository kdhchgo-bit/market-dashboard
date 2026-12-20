import { deskClient } from './desk-client.js';
import { formatUserError } from './error-format.js';
import { markets } from './markets.js';
export { strategyExample } from './strategy-engine.js';

const RUN_LABEL = '백테스트 실행';
const RUN_TITLE = '현재 종목의 마감 봉으로 Pine 전략을 실행합니다 (Ctrl+Enter)';
const RUNNING_LABEL = '계산 중…';
const RUNNING_TITLE = '백테스트를 계산하고 있습니다. 완료될 때까지 잠시 기다려 주세요.';

const el = (tag, text = '', className = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
};
const number = value => Number.isFinite(value) ? value.toLocaleString('ko-KR', { maximumFractionDigits: 8 }) : '—';
const signTone = value => !Number.isFinite(value) || value === 0 ? 'flat' : (value > 0 ? 'pos' : 'neg');
const formatStrategyError = (raw, fallback) => {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed && /[가-힣]/.test(trimmed) && !/\r?\n\s*at\s/.test(trimmed)) return trimmed;
  }
  return formatUserError(raw, fallback);
};
const metricCard = (label, value, tone = '') => {
  const card = el('div', '', 'strategy-metric');
  card.setAttribute('role', 'listitem');
  const dt = el('span', label, 'strategy-metric-label');
  const dd = el('strong', value, 'strategy-metric-value');
  if (tone) dd.setAttribute('data-tone', tone);
  card.append(dt, dd);
  return card;
};
const makeErrorEl = text => {
  const node = el('p', text, 'strategy-error');
  node.setAttribute('role', 'alert');
  return node;
};

async function symbolInfo(market, symbol) {
  if (market === 'kr' || market === 'us') return { currency: market === 'kr' ? 'KRW' : 'USD',
    timezone: market === 'kr' ? 'Asia/Seoul' : 'America/New_York', mincontract: 1, type: 'stock' };
  if (market === 'upbit') return { currency: symbol.split('-')[0], timezone: 'Asia/Seoul', type: 'crypto' };
  let rows;
  try {
    rows = await deskClient.getSymbols({ market, q: symbol }, { signal: AbortSignal.timeout(8000) });
  } catch {
    throw Error('종목의 호가 통화를 조회할 수 없습니다.');
  }
  const row = Array.isArray(rows) ? rows.find(r => r?.symbol === symbol) : undefined;
  const currency = row?.quoteCurrency ?? (typeof row?.name === 'string' ? row.name.match(/ \/ (\S+)/)?.[1] : undefined);
  if (!currency) throw Error('이 종목의 호가 통화를 확인할 수 없습니다.');
  return { currency, timezone: 'Etc/UTC', mintick: row.tickSize, mincontract: row.minContract, type: 'crypto' };
}

function showResult(panel, result) {
  const time = new Intl.DateTimeFormat('ko-KR', result.daily
    ? { dateStyle: 'short', timeZone: 'UTC' }
    : { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul', hour12: false });
  const money = value => number(value) + ' ' + result.currency;
  const marketName = markets[result.market]?.name ?? result.market;

  panel.append(
    el('strong', result.title, 'strategy-result-title'),
    el('p', [marketName, result.symbol, result.interval,
      result.bars + '개 마감 봉', time.format(result.from) + ' ~ ' + time.format(result.to), result.daily ? '봉 시작일' : 'KST'].join(' · '), 'strategy-result-meta'),
  );

  const metrics = el('div', '', 'strategy-metrics');
  metrics.setAttribute('role', 'list');
  metrics.append(
    metricCard('초기 자본', money(result.capital)),
    metricCard('실현손익', money(result.realized), signTone(result.realized)),
  );
  if (Number.isFinite(result.capital) && result.capital > 0 && Number.isFinite(result.realized)) {
    const pct = (result.realized / result.capital) * 100;
    const pctText = (pct > 0 ? '+' : '') + pct.toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '%';
    metrics.append(metricCard('수익률', pctText, signTone(pct)));
  }
  metrics.append(
    metricCard('최대 낙폭', money(result.drawdown) + ' (' + number(result.drawdownPercent) + '%)', result.drawdown > 0 ? 'neg' : 'flat'),
    metricCard('거래 현황', '종료 ' + result.trades.length + '건 · 미청산 ' + result.openTrades + '건'),
  );
  if (Number.isFinite(result.commission) && result.commission > 0) {
    metrics.append(metricCard('수수료', money(result.commission)));
  }
  panel.append(metrics);

  if (result.processOrdersOnClose) {
    panel.append(el('small', '주의: 종가 체결(process_orders_on_close) 설정으로 미래참조 가능성이 있습니다.', 'strategy-warning'));
  }
  if (!result.trades.length) {
    panel.append(el('p', '종료된 체결 내역이 없습니다. 진입·청산 조건이나 차트 봉 구간을 조정한 뒤 다시 실행해 보세요.', 'strategy-trades-empty'));
    return;
  }

  const details = el('details', '', 'strategy-trades');
  details.append(el('summary', '체결 내역 보기 (' + result.trades.length + '건)', 'strategy-trades-summary'));
  const wrap = el('div', '', 'strategy-table-wrap');
  const table = el('table', '', 'strategy-trades-table');
  const thead = el('thead');
  const headRow = el('tr');
  for (const [col, cls] of [
    ['#', 'num'],
    ['방향', ''],
    ['수량', 'num'],
    ['진입 시각', ''],
    ['진입가', 'num'],
    ['청산 시각', ''],
    ['청산가', 'num'],
    ['손익', 'num'],
  ]) {
    headRow.append(el('th', col, cls));
  }
  thead.append(headRow);
  const tbody = el('tbody');
  const reversed = result.trades.toReversed();
  for (let i = 0; i < reversed.length; i += 1) {
    const t = reversed[i];
    const row = el('tr');
    const isShort = t.size < 0;
    const sideCell = el('td');
    const sideBadge = el('span', isShort ? '매도' : '매수', 'strategy-side');
    sideBadge.setAttribute('data-side', isShort ? 'sell' : 'buy');
    sideCell.append(sideBadge);
    const profitCell = el('td', money(t.profit), 'num strategy-profit');
    profitCell.setAttribute('data-tone', signTone(t.profit));
    row.append(
      el('td', String(reversed.length - i), 'num'),
      sideCell,
      el('td', number(Math.abs(t.size)), 'num'),
      el('td', time.format(t.entry)),
      el('td', number(t.entryPrice), 'num'),
      el('td', time.format(t.exit)),
      el('td', number(t.exitPrice), 'num'),
      profitCell,
    );
    tbody.append(row);
  }
  table.append(thead, tbody);
  wrap.append(table);
  details.append(wrap);
  panel.append(details);
}

export function mountStrategyTester(getWidgetOrWidget, { resultsContainer, onResult } = {}) {
  const getWidget = typeof getWidgetOrWidget === 'function' ? getWidgetOrWidget : () => getWidgetOrWidget;
  const byId = id => document.getElementById(id);
  const language = byId('language'), code = byId('code'), button = el('button', RUN_LABEL);
  button.id = 'strategy-run';
  button.type = 'button';
  button.className = 'primary';
  button.title = RUN_TITLE;
  button.setAttribute('aria-busy', 'false');
  byId('run')?.after(button);
  const panel = el('section'), note = el('p', '체결은 현재 종목의 마감 OHLC 봉으로 모의 계산합니다. 수수료·수량은 코드 설정을 따릅니다.', 'strategy-note');
  panel.className = 'strategy-results';
  panel.setAttribute('aria-label', '전략 백테스트 결과');
  panel.setAttribute('aria-live', 'polite');
  panel.setAttribute('aria-busy', 'false');
  (resultsContainer ?? byId('editor'))?.append(panel);
  const controls = ['run', 'clear', 'study-visible', 'script-status'].map(byId);
  let worker, timeout, generation = 0, destroyed = false, boundWidget = null, unbindWidget = () => {};
  function setButtonRunning(running) {
    button.disabled = running;
    button.textContent = running ? RUNNING_LABEL : RUN_LABEL;
    button.title = running ? RUNNING_TITLE : RUN_TITLE;
    button.setAttribute('aria-busy', running ? 'true' : 'false');
    panel.setAttribute('aria-busy', running ? 'true' : 'false');
  }
  function stop() {
    worker?.terminate();
    worker = undefined;
    clearTimeout(timeout);
    setButtonRunning(false);
  }
  function reset() {
    generation++;
    stop();
    panel.replaceChildren(note);
  }
  function bindWidget(nextWidget) {
    const target = nextWidget ?? null;
    if (target === boundWidget) return;
    unbindWidget();
    boundWidget = target;
    if (!boundWidget || typeof boundWidget.on !== 'function') {
      unbindWidget = () => {};
      return;
    }
    const handleWidgetChange = () => {
      if (destroyed) return;
      const activeWidget = getWidget() ?? null;
      if (activeWidget !== target) {
        generation++;
        stop();
        bindWidget(activeWidget);
        return;
      }
      reset();
    };
    const offSymbol = target.on('symbol', handleWidgetChange);
    const offInterval = target.on('interval', handleWidgetChange);
    unbindWidget = () => {
      if (typeof offSymbol === 'function') offSymbol();
      else target.off?.('symbol', handleWidgetChange);
      if (typeof offInterval === 'function') offInterval();
      else target.off?.('interval', handleWidgetChange);
    };
  }
  function syncWidget() {
    if (!destroyed) bindWidget(getWidget());
  }
  function mode() {
    syncWidget();
    const active = language?.value === 'strategy';
    reset();
    button.hidden = !active;
    panel.hidden = resultsContainer ? false : !active;
    for (const control of controls) if (control) control.hidden = active;
  }
  function onCodeInput() {
    syncWidget();
    reset();
  }
  function onCodeKeydown(event) {
    if (destroyed || language?.value !== 'strategy') return;
    if ((event?.ctrlKey || event?.metaKey) && event?.key === 'Enter') {
      event.preventDefault?.();
      button.click();
    } else if (event?.key === 'Escape' && worker) {
      event.preventDefault?.();
      reset();
    }
  }
  button.onclick = async () => {
    if (destroyed) return;
    reset();
    const generationAtRun = generation;
    syncWidget();
    const widget = getWidget();
    const symbol = widget?.symbol?.(), market = widget?.exchange?.(), interval = widget?.interval?.();
    const source = code?.value.trim() ?? '', state = widget?.dataController?.getState();
    try {
      if (!widget || !source || !state?.bars.length || !['ready','stale','refreshing'].includes(state.status)
        || state.request?.symbol !== symbol || state.request?.exchange !== market || state.request?.interval !== interval)
        throw Error('선택한 종목과 주기의 봉이 로드된 후 전략 코드를 실행하세요.');
      const bars = state.bars.slice(), now = Date.now()/1000;
      setButtonRunning(true);
      const loading = el('p', '마감 봉으로 전략 계산 중…', 'strategy-loading');
      loading.setAttribute('role', 'status');
      panel.replaceChildren(loading);
      onResult?.();
      const metadata = await symbolInfo(market, symbol);
      if (destroyed || generation !== generationAtRun) return;
      const current = new Worker(new URL('./study-worker.js', import.meta.url), { type: 'module' });
      worker = current;
      const finish = message => {
        if (current !== worker) return;
        stop();
        if (destroyed) return;
        panel.replaceChildren();
        try {
          if (!message || typeof message !== 'object') {
            throw Error('전략 실행 결과를 처리할 수 없습니다.');
          }
          if (message.error) {
            panel.append(makeErrorEl(formatStrategyError(message.error, '전략 실행 중 오류가 발생했습니다. 코드 문법을 확인한 뒤 다시 시도하세요.')));
          } else if (!message.backtest) throw Error('전략 실행 결과를 처리할 수 없습니다.');
          else {
            showResult(panel, message.backtest);
            panel.append(note);
            if (!metadata.mintick || !metadata.mincontract)
              panel.append(el('small', '종목 정보에 없는 호가·수량 단위에는 PineTS 기본 처리 방식을 사용합니다.', 'strategy-footnote'));
          }
        } catch {
          panel.replaceChildren(makeErrorEl('전략 실행 결과를 표시할 수 없습니다.'));
        }
        onResult?.();
      };
      timeout = setTimeout(() => finish({ error: '전략 실행 제한 시간(10초)을 초과했습니다. 봉 개수나 반복 계산을 줄인 뒤 다시 시도하세요.' }), 10000);
      current.onmessage = event => {
        try {
          finish(event?.data);
        } catch {
          finish({ error: '전략 실행 결과를 표시할 수 없습니다.' });
        }
      };
      current.onerror = () => finish({ error: '전략 실행기를 불러오지 못했습니다.' });
      current.postMessage({ language: 'strategy', code: source, bars, market, symbol, interval, metadata, now });
    } catch (error) {
      if (destroyed || generation !== generationAtRun) return;
      stop();
      panel.replaceChildren(makeErrorEl(formatStrategyError(error?.message ?? error, '전략을 실행하지 못했습니다. 종목과 코드를 확인한 뒤 다시 시도하세요.')));
      onResult?.();
    }
  };
  language?.addEventListener('change', mode);
  code?.addEventListener('input', onCodeInput);
  code?.addEventListener('keydown', onCodeKeydown);
  syncWidget();
  mode();
  return {
    run: () => button.click(),
    setActive(active) {
      if (active !== false) syncWidget();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      generation++;
      stop();
      unbindWidget();
      boundWidget = null;
      language?.removeEventListener('change', mode);
      code?.removeEventListener('input', onCodeInput);
      code?.removeEventListener('keydown', onCodeKeydown);
      button.onclick = null;
      button.remove();
      panel.remove();
    },
  };
}
