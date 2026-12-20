import { createChart, createLinkGroup, DataLoadingController, followerRange } from 'openalgo-charts';
import { formatUserError } from './error-format.js';
import { createMarketFeed } from './market-data.js';
import { chartIntervals, timeframe } from './markets.js';

const layoutKey = 'market-desk-split';
const defaultFrames = ['4h', '15m', 'D', '1h'];
const LAYOUT_PRESETS = Object.freeze({ '1x1': 1, '1x2': 2, '2x2': 4 });
const LEGACY_PRESETS = Object.freeze({ '1': '1x1', '2': '1x2', '4': '2x2' });
const EXCHANGE_LABELS = Object.freeze({
  crypto: '바이낸스 선물',
  spot: '바이낸스 현물',
  upbit: '업비트 현물',
  kr: '국내 주식',
  us: '미국 주식',
});

function formatExchangeLabel(exchange) {
  return EXCHANGE_LABELS[exchange] ?? String(exchange ?? '');
}

function safeChartTheme(primary) {
  const raw = primary?.chart?.theme?.();
  return raw && typeof raw === 'object' ? raw : undefined;
}

function followTime(primary, chart) {
  const range = followerRange(primary.dataLayer, chart.dataLayer, primary.getVisibleLogicalRange());
  if (range) chart.setVisibleLogicalRange(range);
}

function comparisonPane(primary, grid, group, slot, suggestions) {
  const section = document.createElement('section');
  section.className = 'split-pane';
  section.dataset.slot = String(slot + 1);
  section.setAttribute('aria-label', '보조 차트 ' + (slot + 1));
  const header = document.createElement('div');
  header.className = 'split-pane-head';
  const slotBadge = document.createElement('span');
  slotBadge.className = 'split-slot-badge';
  slotBadge.textContent = String(slot + 2);
  slotBadge.setAttribute('aria-hidden', 'true');
  const symbol = document.createElement('strong');
  const period = document.createElement('input');
  const frameKey = layoutKey + '-frame-' + slot;
  const saved = localStorage.getItem(frameKey);
  const candidates = defaultFrames.filter(code => code !== primary.interval());
  let interval = timeframe(saved) ? saved : (candidates[slot] ?? defaultFrames[slot % defaultFrames.length] ?? '1h');
  period.value = interval;
  period.setAttribute('aria-label', '보조 차트 ' + (slot + 1) + ' 봉 주기');
  period.setAttribute('list', suggestions.id);
  period.title = '봉 주기 입력 (예: 7m, 4h, D, W, M)';
  const status = document.createElement('span');
  status.className = 'split-quote';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'split-retry-btn';
  retry.textContent = '다시 조회';
  retry.title = '현재 종목·주기의 시세를 다시 조회합니다.';
  retry.setAttribute('aria-label', '보조 차트 ' + (slot + 1) + ' 다시 조회');
  retry.hidden = true;
  const surface = document.createElement('div');
  surface.className = 'split-surface';
  header.append(slotBadge, symbol, period, status, retry);
  section.append(header, surface);
  grid.append(section);

  const chartOpts = { timezone: primary.chart.timezone() };
  const resolvedTheme = safeChartTheme(primary);
  if (resolvedTheme) chartOpts.theme = resolvedTheme;
  const chart = createChart(surface, chartOpts);
  const series = chart.addSeries('candlestick');
  const feed = createMarketFeed({
    onFootprints() {},
    onHistory(source, bar, tick) {
      if (tick > 0 && series.priceScale().options.minMove !== tick) series.priceScale().setOptions({ minMove: tick });
      status.title = source + (bar ? ' · 최근 봉 ' + new Date(bar.time * 1000).toLocaleString('ko-KR', { timeZone: chart.timezone() }) : '');
    },
  });
  // Only the main pane subscribes to trades. Comparison panes poll the same history route.
  const data = new DataLoadingController({ getBars: feed.getBars }, { pollIntervalMs: 15000, refreshWindowBars: 2 });
  retry.onclick = () => { void data.refresh(); };
  chart.setHistoryLoader(() => { void data.loadMore().finally(() => { if (!chart.isDestroyed) chart.historyLoadComplete(); }); });
  let displayed;
  data.subscribe(state => {
    const bars = state.bars;
    if (displayed !== bars) {
      const firstLoad = !displayed?.length && bars.length;
      if (state.reason === 'prepend' && displayed?.length) series.prependData(bars.filter(b => b.time < displayed[0].time));
      else series.setData(bars);
      displayed = bars;
      if (firstLoad) {
        if (group.options().viewport) followTime(primary.chart, chart);
        else chart.resetScale();
      }
    }
    const last = bars.at(-1);
    retry.hidden = state.status !== 'error' && state.status !== 'stale' && state.status !== 'empty';
    section.setAttribute('aria-busy', String(state.status === 'loading'));
    if (state.status === 'error' || state.status === 'stale') {
      const errorMsg = formatUserError(state.error, '시세 갱신이 지연되었습니다. 다시 조회를 눌러 재시도하세요.');
      status.dataset.state = 'error';
      status.textContent = errorMsg;
      status.title = errorMsg;
    } else if (last) {
      status.dataset.state = 'ready';
      status.textContent = series.priceScale().format(last.close);
      if (!status.title) status.title = symbol.title + ' · 현재가 ' + status.textContent;
    } else if (state.status === 'loading') {
      status.dataset.state = 'loading';
      status.textContent = '시세 조회 중…';
      status.title = '선택한 종목과 봉 주기의 시세를 불러오는 중입니다.';
    } else {
      const emptyMsg = '조회 구간에 봉이 없습니다. 봉 주기를 바꾸거나 다시 조회하세요.';
      status.dataset.state = 'empty';
      status.textContent = emptyMsg;
      status.title = emptyMsg;
    }
  });
  function reload() {
    const req = { exchange: primary.exchange(), symbol: primary.symbol(), interval };
    if (!feed.select(req)) return;
    symbol.textContent = req.symbol;
    symbol.title = formatExchangeLabel(req.exchange) + ' · ' + req.symbol;
    status.title = '';
    series.setData([]);
    series.priceScale().setOptions({ minMove: 0 });
    chart.setDataContext(req);
    const to = Math.floor(Date.now() / 1000);
    void data.load({ ...req, from: Math.max(0, to - timeframe(interval).seconds * 260), to });
  }
  function applyInterval() {
    const code = period.value.trim();
    if (!timeframe(code)) {
      period.setCustomValidity('지원하는 봉 주기를 입력하세요 (예: 7m, 4h, 3D, W, M)');
      period.reportValidity();
      return;
    }
    period.value = code;
    interval = code;
    localStorage.setItem(frameKey, code);
    reload();
  }
  period.oninput = () => period.setCustomValidity('');
  period.onchange = applyInterval;
  period.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); applyInterval(); }
    if (event.key === 'Escape') { period.value = interval; period.setCustomValidity(''); period.blur(); }
  };
  group.add(chart);
  reload();
  if (document.hidden) data.setVisible(false);
  return { chart, reload, data, dispose() { feed.stop(); data.destroy(); group.remove(chart); chart.destroy(); section.remove(); } };
}

export function mountSplitChart(primary) {
  const layout = document.getElementById('chart-layout');
  const grid = document.getElementById('chart-grid');
  const timeLabel = document.getElementById('chart-time-link');
  const timeLink = timeLabel?.querySelector('input');
  if (!layout || !grid || !timeLabel || !timeLink || !primary?.chart) {
    return { setLayout() {}, destroy() {} };
  }
  const suggestions = document.createElement('datalist');
  suggestions.id = 'comparison-timeframes';
  suggestions.replaceChildren(...chartIntervals.map(code => new Option(code, code)));
  layout.after(suggestions);
  const panes = [];
  const saved = localStorage.getItem(layoutKey);
  const normalized = LEGACY_PRESETS[saved] ?? saved;
  const preset = Object.hasOwn(LAYOUT_PRESETS, normalized) ? normalized : '1x1';
  const options = [...(layout.options ?? [])];
  if (options.some(opt => opt.value === preset)) {
    layout.value = preset;
  } else {
    const legacy = String(LAYOUT_PRESETS[preset]);
    layout.value = options.some(opt => opt.value === legacy) ? legacy : preset;
  }
  timeLink.checked = localStorage.getItem(layoutKey + '-time') === 'true';
  const group = createLinkGroup({ crosshair: true, viewport: timeLink.checked });
  group.add(primary.chart);
  let resizeRafId = null;
  function cancelPendingResize() {
    if (resizeRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(resizeRafId);
    }
    resizeRafId = null;
  }
  function setLayout() {
    const count = LAYOUT_PRESETS[layout.value] ?? (Number(layout.value) || 1);
    grid.dataset.panes = String(count);
    timeLabel.hidden = count === 1;
    timeLink.disabled = count === 1;
    timeLabel.title = count === 1
      ? '2분할 이상에서 시간축 연동을 사용할 수 있습니다.'
      : '분할 차트 간 시간축 이동·확대를 함께 연동합니다.';
    while (panes.length >= count) panes.pop().dispose();
    while (panes.length < count - 1) panes.push(comparisonPane(primary, grid, group, panes.length, suggestions));
    localStorage.setItem(layoutKey, layout.value);
    cancelPendingResize();
    if (typeof requestAnimationFrame === 'function') {
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        if (destroyed) return;
        primary.chart?.resize?.();
        for (const pane of panes) pane.chart?.resize?.();
      });
    }
  }
  const onTimeLinkChange = () => {
    group.setOptions({ viewport: timeLink.checked });
    if (timeLink.checked) for (const pane of panes) followTime(primary.chart, pane.chart);
    localStorage.setItem(layoutKey + '-time', String(timeLink.checked));
  };
  layout.onchange = setLayout;
  timeLink.onchange = onTimeLinkChange;
  const unsubs = [
    primary.on('symbol', () => panes.forEach(pane => pane.reload())),
    primary.on('theme', ({ chartTheme }) => {
      if (chartTheme && typeof chartTheme === 'object') {
        panes.forEach(pane => pane.chart.setTheme(chartTheme));
      }
    }),
    primary.chart.on('timezone:changed', ({ timezone }) => panes.forEach(pane => pane.chart.setTimezone(timezone))),
  ];
  const visibility = () => panes.forEach(pane => pane.data.setVisible(!document.hidden));
  document.addEventListener('visibilitychange', visibility);
  let destroyed = false;
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelPendingResize();
    if (layout.onchange === setLayout) layout.onchange = null;
    if (timeLink.onchange === onTimeLinkChange) timeLink.onchange = null;
    for (const off of unsubs) {
      if (typeof off === 'function') {
        try { off(); } catch {}
      }
    }
    unsubs.length = 0;
    document.removeEventListener('visibilitychange', visibility);
    while (panes.length) panes.pop().dispose();
    group.destroy();
    suggestions.remove();
  }
  unsubs.push(primary.chart.on('destroy', destroy));
  setLayout();
  return { setLayout, destroy };
}
