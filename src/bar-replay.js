import { createChart, ReplayController } from 'openalgo-charts';
import { deskClient } from './desk-client.js';
import { formatUserError } from './error-format.js';
import { candleStart, candleEnd, markets, timeframe } from './markets.js';

const day = 86400;
const inputTime = seconds => new Date((seconds + 9 * 3600) * 1000).toISOString().slice(0, 16);
const stamp = seconds => inputTime(seconds).replace('T', ' ');
const price = new Intl.NumberFormat('ko-KR', { maximumSignificantDigits: 9 });

async function readBars(instrument, from, to, signal) {
  const safeFrom = Math.max(0, Math.floor(from));
  const safeTo = Math.floor(to);
  if (safeTo <= safeFrom) return [];
  const reply = await deskClient.getBars(
    { market: instrument.market, symbol: instrument.symbol, interval: instrument.interval, from: safeFrom, to: safeTo },
    { signal },
  );
  return reply.bars ?? [];
}

function sanitizeOrderedBars(list, endOf, predicate) {
  if (!Array.isArray(list) || !list.length) return [];
  const valid = [];
  for (const bar of list) {
    if (!bar || !Number.isFinite(bar.time)) continue;
    const end = endOf(bar);
    if (!Number.isFinite(end) || end < bar.time) continue;
    if (!predicate(bar, end)) continue;
    valid.push(bar);
  }
  valid.sort((a, b) => a.time - b.time);
  const out = [];
  let prevEnd = -Infinity;
  let prevTime = -Infinity;
  for (const bar of valid) {
    if (bar.time <= prevTime) continue;
    if (bar.time < prevEnd) continue;
    out.push(bar);
    prevTime = bar.time;
    prevEnd = endOf(bar);
  }
  return out;
}

// Keep the selected start at the front even for providers that cap each response.
async function upcoming(instrument, cutoff, live, frame, signal) {
  const endOf = bar => candleEnd(frame, bar.time, instrument.market);
  let from = cutoff;
  let to = Math.min(live - 1, from + frame.seconds * 120 - 1);
  const intradayStock = markets[instrument.market].group !== 'crypto' && frame.seconds < day;
  while (to > from) {
    const bars = await readBars(instrument, from, to, signal);
    const closed = sanitizeOrderedBars(bars, endOf, (bar, end) => bar.time >= from && end <= to + 1 && end <= live);
    if (closed.length) return closed.slice(0, 120);
    if (!intradayStock || to >= live - 1 || to - cutoff > 7 * day) break;
    from = to + 1;
    to = Math.min(live - 1, from + day - 1);
  }
  return [];
}

const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'url', 'tel', 'email', 'password',
  'number', 'date', 'datetime-local', 'month', 'time', 'week',
]);

function isTextInput(target) {
  if (!target || typeof target.tagName !== 'string') return false;
  if (typeof target.closest === 'function' && target.closest('[contenteditable]:not([contenteditable="false"])')) return true;
  const tag = target.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = (target.getAttribute?.('type') || 'text').toLowerCase();
  return TEXT_INPUT_TYPES.has(type);
}

/**
 * Mounts the non-modal inline bar-replay panel inside the given host container.
 */
export function mountBarReplay(getWidgetOrWidget, { host, toggleButton, onClose } = {}) {
  const getWidget = typeof getWidgetOrWidget === 'function' ? getWidgetOrWidget : () => getWidgetOrWidget;
  const fallbackDoc = typeof document !== 'undefined' ? document : null;
  const hostEl = host === undefined ? fallbackDoc?.getElementById('bar-replay-host') : host;
  const toggleBtn = toggleButton === undefined ? fallbackDoc?.getElementById('bar-replay-open') : toggleButton;
  const doc = hostEl?.ownerDocument ?? fallbackDoc;
  if (!hostEl || !doc) {
    return { open() {}, close() {}, toggle() {}, isOpen: () => false, destroy() {} };
  }

  const panel = doc.createElement('section');
  panel.id = 'bar-replay';
  panel.hidden = true;
  panel.tabIndex = -1;
  panel.setAttribute('aria-labelledby', 'replay-title');
  panel.innerHTML = `
    <header>
      <div class="br-head-left">
        <h2 id="replay-title">봉 리플레이</h2>
        <strong class="br-symbol"></strong>
      </div>
      <form class="br-form"><label>시작 시각 (KST) <input type="datetime-local" aria-label="시작 시각 (KST)" title="리플레이를 시작할 기준 시각 (한국 시각)" required></label><button type="submit" class="br-load" title="선택한 시작 시각부터 과거 봉 불러오기">불러오기</button></form>
      <button type="button" class="br-close" aria-label="봉 리플레이 닫기" title="리플레이 종료 (Esc)">닫기</button>
    </header>
    <div class="br-chart"></div>
    <div class="br-transport">
      <button type="button" class="br-play" aria-pressed="false" title="과거 봉을 먼저 불러오면 재생할 수 있습니다." disabled>재생</button>
      <button type="button" class="br-step" title="과거 봉을 먼저 불러오면 한 봉씩 이동할 수 있습니다." disabled>다음 봉</button>
      <label class="br-speed-label">속도 <select aria-label="재생 속도" title="봉 리플레이 재생 배속 선택"><option value="1">1배</option><option value="2">2배</option><option value="4">4배</option><option value="8">8배</option></select></label>
      <button type="button" class="br-more" title="현재 구간 이후의 과거 봉 이어서 불러오기" hidden>다음 구간</button>
      <div class="br-progress" aria-hidden="true"><div class="br-progress-fill"></div></div>
      <span class="br-clock" aria-live="off"></span>
      <span class="br-shortcut-hint" aria-hidden="true">Space 재생 · → 다음 봉 · Esc 종료</span>
    </div>
    <div class="br-meta-row">
      <div class="br-ohlc" aria-live="off"></div>
      <output class="br-status" role="status"></output>
    </div>`;

  hostEl.hidden = true;
  hostEl.replaceChildren(panel);
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-controls', panel.id);
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.removeAttribute('aria-haspopup');
  }

  const find = selector => panel.querySelector(selector);
  const form = find('form'), date = find('input'), loadBtn = find('.br-load'), surface = find('.br-chart'), play = find('.br-play'), step = find('.br-step');
  const more = find('.br-more'), speed = find('select'), progressFill = find('.br-progress-fill'), clock = find('.br-clock'), ohlc = find('.br-ohlc'), status = find('.br-status');
  let chart = null, series = null, instrument = null, frame = null, replay = null, request = null, nextCutoff = null;
  let opened = false, destroyed = false, returnFocusEl = null;

  function setStatus(text, kind = 'info') {
    if (status.textContent !== text) status.textContent = text;
    if (status.dataset) status.dataset.kind = kind;
  }

  function setProgress(pct) {
    if (progressFill?.style) {
      const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
      progressFill.style.width = clamped.toFixed(1) + '%';
    }
  }

  function syncControlTitles({ loading = false, ended = false, playing = false, hasMore = false, hasReplay = false } = {}) {
    if (loadBtn) {
      loadBtn.title = loading ? '과거 봉을 불러오는 중입니다.' : '선택한 시작 시각부터 과거 봉 불러오기';
    }
    if (loading) {
      play.title = '과거 봉을 불러오는 중입니다.';
      step.title = '과거 봉을 불러오는 중입니다.';
    } else if (!hasReplay) {
      play.title = '과거 봉을 먼저 불러오면 재생할 수 있습니다.';
      step.title = '과거 봉을 먼저 불러오면 한 봉씩 이동할 수 있습니다.';
    } else if (ended) {
      play.title = hasMore
        ? '현재 구간의 마지막 봉입니다. "다음 구간"을 눌러 이어서 재생하세요.'
        : '최신 완성 봉까지 재생했습니다. 다른 시작 시각을 선택하거나 닫기(Esc)로 종료하세요.';
      step.title = hasMore
        ? '현재 구간의 마지막 봉입니다. "다음 구간"을 눌러 이어서 확인하세요.'
        : '최신 완성 봉까지 확인했습니다. 다른 시작 시각을 선택하거나 닫기(Esc)로 종료하세요.';
    } else {
      play.title = playing ? '일시정지 (Space)' : '재생 (Space)';
      step.title = '다음 봉으로 이동 (→)';
    }
    if (more) {
      more.title = hasMore
        ? '현재 구간이 끝났습니다. 눌러서 다음 구간의 과거 봉을 이어서 불러오세요.'
        : '현재 구간 이후의 과거 봉 이어서 불러오기';
    }
  }

  function clear({ destroyChart = false } = {}) {
    request?.abort();
    request = null;
    if (destroyChart) {
      replay?.pause();
      series?.setData([]);
      chart?.destroy();
      chart = series = null;
    } else {
      replay?.stop();
      series?.setData([]);
    }
    replay = null;
    nextCutoff = null;
    more.hidden = true;
    play.disabled = step.disabled = true;
    play.textContent = '재생';
    play.setAttribute('aria-pressed', 'false');
    if (loadBtn) { loadBtn.disabled = false; loadBtn.setAttribute('aria-busy', 'false'); }
    syncControlTitles({ loading: false, hasReplay: false });
    setProgress(0);
    clock.textContent = '';
    ohlc.textContent = '';
  }

  function draw(state) {
    const ended = state.index === state.total - 1;
    const playing = Boolean(state.playing && !ended);
    const hasMore = ended && nextCutoff != null;
    play.disabled = step.disabled = ended;
    play.textContent = playing ? '일시정지' : '재생';
    play.setAttribute('aria-pressed', String(playing));
    more.hidden = !hasMore;
    syncControlTitles({ loading: false, ended, playing, hasMore, hasReplay: true });
    const bar = state.bar;
    const pct = state.total > 0 && state.index >= 0 ? ((state.index + 1) / state.total) * 100 : 0;
    setProgress(pct);
    const progress = state.total > 0 && state.index >= 0 ? ' · ' + (state.index + 1) + '/' + state.total : '';
    clock.textContent = bar ? '봉 시작 ' + stamp(bar.time) + ' KST' + progress : '';
    ohlc.textContent = bar
      ? ['시 ' + price.format(bar.open), '고 ' + price.format(bar.high), '저 ' + price.format(bar.low), '종 ' + price.format(bar.close)].join('　')
      : '';
    if (ohlc.dataset) {
      ohlc.dataset.dir = bar ? (bar.close > bar.open ? 'up' : bar.close < bar.open ? 'down' : 'flat') : '';
    }
    const endNotice = ended
      ? (hasMore ? '조회 구간 끝' : '조회 구간 끝 · 최신 완성 봉입니다. 다른 시각을 선택하거나 Esc로 종료하세요.')
      : '';
    const nextStatus = [!bar ? '다음 봉을 눌러 첫 봉을 확인하세요.' : '', endNotice]
      .filter(Boolean)
      .join('　');
    setStatus(nextStatus);
  }

  async function load(cutoff) {
    clear();
    if (loadBtn) { loadBtn.disabled = true; loadBtn.setAttribute('aria-busy', 'true'); }
    syncControlTitles({ loading: true, hasReplay: false });
    setStatus('과거 봉 조회 중', 'loading');
    const currentRequest = new AbortController();
    request = currentRequest;
    const signal = currentRequest.signal;
    const now = Math.floor(Date.now() / 1000), live = candleStart(frame, now, instrument.market);
    const stock = markets[instrument.market].group !== 'crypto';
    try {
      if (!Number.isFinite(cutoff) || cutoff >= live) throw Error('완성된 과거 봉이 있는 시각을 선택하세요.');
      const start = Math.max(0, cutoff - 80 * frame.seconds * (stock ? 2 : 1) - (stock && frame.seconds < day ? 4 * day : 0));
      const [rawBefore, rawAfter] = await Promise.all([
        readBars(instrument, start, cutoff - 1, signal),
        upcoming(instrument, cutoff, live, frame, signal),
      ]);
      if (!opened || destroyed || signal.aborted || request !== currentRequest) return;
      const endOf = b => candleEnd(frame, b.time, instrument.market);
      const before = sanitizeOrderedBars(rawBefore, endOf, (b, end) => (b.time === cutoff || (b.time < cutoff && end <= cutoff)) && end <= live).slice(-81);
      const after = sanitizeOrderedBars(rawAfter, endOf, (b, end) => b.time >= cutoff && end <= live);
      if (!after.length) throw Error('이 기간에 재생할 완성 봉이 없습니다. 거래일이나 다른 날짜를 선택하세요.');
      const bars = sanitizeOrderedBars([...before, ...after], endOf, (b, end) => end <= live);
      if (!bars.some(b => b.time >= cutoff)) throw Error('이 기간에 재생할 완성 봉이 없습니다. 거래일이나 다른 날짜를 선택하세요.');
      nextCutoff = endOf(bars.at(-1)) < live ? endOf(bars.at(-1)) : null;
      replay = new ReplayController(chart, {
        series, bars, timing: { barEndTime: endOf }, startTime: cutoff, onFrame: draw,
      });
      chart.resetScale();
    } catch (error) {
      if (!signal.aborted && !destroyed && request === currentRequest) {
        setStatus(formatUserError(error, '과거 봉 데이터를 불러오지 못했습니다. 시작 시각을 확인하고 다시 시도하세요.'), 'error');
      }
    } finally {
      if (request === currentRequest) {
        request = null;
        if (!destroyed && loadBtn) { loadBtn.disabled = false; loadBtn.setAttribute('aria-busy', 'false'); }
        if (!destroyed && !replay) syncControlTitles({ loading: false, hasReplay: false });
      }
    }
  }

  function restoreFocus() {
    const fallback = toggleBtn && toggleBtn.isConnected !== false ? toggleBtn : null;
    const canRestore = returnFocusEl
      && returnFocusEl.isConnected !== false
      && returnFocusEl !== doc.body
      && !(typeof panel.contains === 'function' && panel.contains(returnFocusEl));
    let target = canRestore ? returnFocusEl : fallback;
    returnFocusEl = null;
    if (target && (target.hidden || target.closest?.('[hidden]'))) {
      const moreBtn = typeof doc.getElementById === 'function' ? doc.getElementById('desk-bar-more') : null;
      target = moreBtn && !moreBtn.hidden && !moreBtn.closest?.('[hidden]') ? moreBtn : null;
    }
    if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  }

  function open() {
    if (destroyed) return;
    const primary = getWidget();
    if (!primary) return;
    const nextInstrument = { market: primary.exchange(), symbol: primary.symbol(), interval: primary.interval() };
    const nextFrame = timeframe(nextInstrument.interval);
    if (!nextFrame || !markets[nextInstrument.market]) return;

    if (!opened) {
      const active = doc.activeElement;
      returnFocusEl = active && typeof active.focus === 'function' ? active : null;
    }
    clear({ destroyChart: true });

    instrument = nextInstrument;
    frame = nextFrame;
    const now = Math.floor(Date.now() / 1000);
    const live = candleStart(frame, now, instrument.market);
    date.max = inputTime(now);
    const history = primary.series?.getData?.() ?? [];
    const picked = history.at(-Math.min(40, history.length))?.time;
    const defaultTime = Number.isFinite(picked) && picked < live
      ? picked
      : Math.max(0, live - 20 * frame.seconds);
    date.value = inputTime(defaultTime);
    const symbolEl = find('.br-symbol');
    const symbolText = instrument.symbol + ' · ' + markets[instrument.market].name + ' · ' + instrument.interval;
    symbolEl.textContent = symbolText;
    symbolEl.title = symbolText;

    opened = true;
    hostEl.hidden = false;
    panel.hidden = false;
    toggleBtn?.setAttribute('aria-expanded', 'true');

    const rawTheme = primary.chart?.theme?.();
    const chartOpts = { timezone: 'Asia/Seoul' };
    if (rawTheme && typeof rawTheme === 'object') chartOpts.theme = rawTheme;
    chart = createChart(surface, chartOpts);
    series = chart.addSeries('candlestick');
    chart.setDataContext({ symbol: instrument.symbol, exchange: instrument.market, interval: instrument.interval });
    panel.focus({ preventScroll: true });

    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.dispatchEvent(new Event('submit', { cancelable: true }));
  }

  function close() {
    if (!opened) return;
    opened = false;
    clear({ destroyChart: true });
    setStatus('');
    panel.hidden = true;
    hostEl.hidden = true;
    toggleBtn?.setAttribute('aria-expanded', 'false');
    restoreFocus();
    onClose?.();
  }

  function toggle() {
    if (opened) close();
    else open();
  }

  const onToggleClick = () => toggle();
  const onKeyDown = event => {
    if (!opened || destroyed || event.defaultPrevented) return;
    const target = event.target;
    const inPanel = Boolean(target && typeof panel.contains === 'function' && panel.contains(target));
    if (event.key === 'Escape') {
      if (!inPanel && isTextInput(target)) return;
      if (doc.querySelector?.('[role="dialog"][aria-modal="true"]:not([hidden]), .fp-settings-dialog:not([hidden]), .hm-settings-backdrop:not([hidden]), .tpo-settings-popover:not([hidden]), .tpo-settings.tpo-settings--anchored:not([hidden]), #desk-bar-more-menu:not([hidden]), #workspace-menu [role="menu"]:not([hidden]), .quick-interval-popup:not([hidden]), .il-menu:not([hidden]), .oac-menu:not([hidden]), .oac-ctx:not([hidden]), .oac-symbol-picker, .hmp-popover.is-open')) return;
      event.preventDefault();
      close();
      return;
    }
    if (!inPanel || isTextInput(target) || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === ' ' && !play.disabled) {
      if (target?.tagName?.toUpperCase?.() === 'BUTTON' && target !== play) return;
      event.preventDefault();
      play.onclick?.();
    } else if (event.key === 'ArrowRight' && !step.disabled) {
      event.preventDefault();
      step.onclick?.();
    }
  };

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    opened = false;
    returnFocusEl = null;
    clear({ destroyChart: true });
    setStatus('');
    panel.hidden = true;
    hostEl.hidden = true;
    toggleBtn?.setAttribute('aria-expanded', 'false');
    toggleBtn?.removeEventListener('click', onToggleClick);
    panel.removeEventListener('keydown', onKeyDown);
    doc.removeEventListener('keydown', onKeyDown);
    panel.remove();
  }

  const readSpeed = () => {
    const n = Number(speed.value);
    return Number.isFinite(n) && n > 0 ? n : 1;
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (!frame || !instrument) return;
    const raw = String(date.value || '').trim();
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? raw + ':00+09:00' : raw + '+09:00';
    const at = Date.parse(iso) / 1000;
    if (!Number.isFinite(at)) {
      clear();
      setStatus('유효한 시작 시각을 입력한 뒤 불러오기를 누르세요.', 'error');
      return;
    }
    void load(candleStart(frame, at, instrument.market));
  };
  date.oninput = () => {
    clear();
    setStatus('시작 시각을 선택하고 불러오기를 누르세요.');
  };
  step.onclick = () => {
    if (!replay) return;
    replay.pause();
    replay.step();
    draw(replay.state());
  };
  play.onclick = () => {
    if (!replay) return;
    if (replay.state().playing) replay.pause();
    else replay.play({ speed: readSpeed() });
    draw(replay.state());
  };
  speed.onchange = () => { if (replay?.state().playing) replay.play({ speed: readSpeed() }); };
  more.onclick = () => {
    const target = nextCutoff;
    if (target != null) {
      date.value = inputTime(target);
      void load(target);
    }
  };
  find('.br-close').onclick = () => close();

  toggleBtn?.addEventListener('click', onToggleClick);
  panel.addEventListener('keydown', onKeyDown);
  doc.addEventListener('keydown', onKeyDown);

  return { open, close, toggle, isOpen: () => opened, destroy };
}
