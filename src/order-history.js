import { bookToBuckets } from '/vendor/open-dom-heatmap/book.js';
import { deskClient } from './desk-client.js';
import { markets } from './markets.js';

const fmt = new Intl.NumberFormat('ko-KR', { maximumSignificantDigits: 8 });
const clock = time => new Date(time * 1000).toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit' });
const pad = n => String(n).padStart(2, '0');
function localInput(time) {
  const d = new Date(time);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function csvCell(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Book and footprint share one wall-clock axis. Leave unsampled columns empty.
function draw(canvas, data, selected) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  const left = 10, right = Math.max(left + 1, width - 76), upper = 21, lower = height - 85;
  const span = Math.max(1, data.to - data.from);
  const x = t => left + (t - data.from) / span * (right - left);
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(canvas) : null;
  const bgCol = cs?.getPropertyValue?.('--canvas')?.trim() || '#131722';
  const borderCol = cs?.getPropertyValue?.('--border')?.trim() || '#2a2e39';
  const lineCol = cs?.getPropertyValue?.('--line')?.trim() || borderCol;
  const textCol = cs?.getPropertyValue?.('--text')?.trim() || '#d1d4dc';
  const mutedCol = cs?.getPropertyValue?.('--muted')?.trim() || '#787b86';
  const accentCol = cs?.getPropertyValue?.('--accent')?.trim() || '#2962ff';
  const okCol = cs?.getPropertyValue?.('--ok')?.trim() || '#089981';
  const badCol = cs?.getPropertyValue?.('--bad')?.trim() || '#f23645';
  const accentSoftCol = cs?.getPropertyValue?.('--accent-soft')?.trim() || 'rgba(41, 98, 255, 0.16)';

  ctx.fillStyle = bgCol;
  ctx.fillRect(0, 0, width, height);

  // Subtle vertical axis divider & section separator
  ctx.fillStyle = borderCol;
  ctx.fillRect(right, upper, 1, height - upper - 18);
  ctx.fillRect(left, lower + 2, right - left, 1);

  ctx.font = '11px -apple-system, BlinkMacSystemFont, "Malgun Gothic", system-ui, sans-serif';
  ctx.fillStyle = textCol;
  ctx.fillText('호가 잔량', left, 13);

  const bins = Math.max(10, Math.floor((lower - upper) / 3));
  let quoteAt;
  if (data.books.length) {
    let low = Infinity, high = -Infinity;
    for (const book of data.books) {
      for (const [price] of book.bids) low = Math.min(low, price);
      for (const [price] of book.asks) high = Math.max(high, price);
    }
    const bucket = Math.max((high - low) / (bins - 1), Math.abs(low) * 1e-12, 1e-12);
    const kLo = Math.floor(low / bucket), kHi = Math.ceil(high / bucket);
    const rowHeight = (lower - upper) / (kHi - kLo + 1);
    const cols = data.books.map(book => ({
      time: book.time,
      mid: (book.bids[0][0] + book.asks[0][0]) / 2,
      v: bookToBuckets(book.bids, book.asks, { bucket, kLo, kHi }).v,
    }));
    let max = 0;
    for (const col of cols) for (const value of col.v) max = Math.max(max, value);

    // Subtle horizontal price gridlines
    ctx.fillStyle = lineCol;
    for (const f of [0.25, 0.5, 0.75]) {
      const gy = Math.round(lower - f * (lower - upper));
      ctx.fillRect(left, gy, right - left, 1);
    }

    cols.forEach((col, i) => {
      const end = Math.min(col.time + 15, cols[i + 1]?.time ?? data.to, data.to);
      for (let k = 0; k < col.v.length; k++) {
        if (!col.v[k]) continue;
        const alpha = 0.24 + 0.76 * Math.sqrt(col.v[k] / max);
        ctx.fillStyle = ((k + kLo) * bucket < col.mid ? 'rgba(8,153,129,' : 'rgba(242,54,69,') + alpha.toFixed(3) + ')';
        ctx.fillRect(x(col.time), lower - (k + 1) * rowHeight, Math.max(1.5, x(end) - x(col.time)), Math.max(1.5, rowHeight));
      }
    });
    ctx.fillStyle = mutedCol;
    for (const f of [0.06, 0.5, 0.94]) {
      ctx.fillText(fmt.format((kLo + f * (kHi - kLo)) * bucket), right + 6, lower - f * (lower - upper) + 3);
    }
    quoteAt = (t, y) => {
      if (y < upper || y >= lower) return '';
      const b = data.books.findLast(book => book.time <= t);
      if (!b || t >= b.time + 15) return '이 시각에 저장된 호가가 없습니다.';
      const k = kLo + Math.floor((lower - y) / rowHeight), rows = [];
      for (const [side, label] of [['bids', '매수'], ['asks', '매도']]) {
        const levels = b[side].filter(([p]) => (side === 'bids' ? Math.floor(p / bucket + 1e-9) : Math.ceil(p / bucket - 1e-9)) === k);
        if (levels.length) {
          const first = levels[0][0], last = levels.at(-1)[0];
          const price = first === last ? fmt.format(first) : fmt.format(Math.min(first, last)) + '~' + fmt.format(Math.max(first, last));
          rows.push(label + ' ' + price + ' · 잔량 ' + fmt.format(levels.reduce((sum, level) => sum + level[1], 0)));
        }
      }
      return new Date(b.time * 1000).toLocaleTimeString('ko-KR', { hour12: false }) + ' 수신 · ' + (rows.join(' / ') || '해당 가격대 잔량 없음');
    };
  } else {
    ctx.fillStyle = mutedCol;
    ctx.fillText('이 구간에 저장된 호가가 없습니다.', left, upper + 23);
    if (width >= 280 && lower - upper >= 56) {
      ctx.fillText(
        data.enabled
          ? '기록 중입니다. 잠시 후 다시 조회하거나 다른 구간을 선택하세요.'
          : '상단 [기록 켜기]를 누르면 15초마다 호가와 체결이 저장됩니다.',
        left,
        upper + 41,
      );
    }
  }

  const midY = lower + 36;
  ctx.fillStyle = borderCol;
  ctx.fillRect(left, midY, right - left, 1);
  ctx.fillStyle = textCol;
  ctx.fillText('체결 델타', left, lower + 14);
  const maxDelta = Math.max(0, ...data.bars.map(b => Math.abs(b.buy - b.sell)));
  if (maxDelta > 0) {
    ctx.fillStyle = mutedCol;
    ctx.fillText('±' + fmt.format(maxDelta), right + 6, midY + 4);
  }
  for (const b of data.bars) {
    if (!b.buy && !b.sell) continue;
    const delta = b.buy - b.sell, h = maxDelta ? delta / maxDelta * 16 : 0;
    ctx.fillStyle = delta >= 0 ? okCol : badCol;
    ctx.fillRect(x(b.time), h > 0 ? midY - h : midY, Math.max(1.5, x(b.time + 60) - x(b.time) - 1), Math.max(1.5, Math.abs(h)));
  }
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    const t = data.from + f * (data.to - data.from);
    ctx.fillStyle = mutedCol;
    ctx.fillText(clock(t), x(t) - (f === 0 ? 0 : f === 1 ? 28 : 14), height - 4);
  }
  if (selected >= data.from && selected < data.to) {
    const sx = x(selected);
    const sw = Math.max(2, x(selected + 60) - sx);
    const sh = height - upper - 18;
    ctx.fillStyle = accentSoftCol;
    ctx.fillRect(sx, upper, sw, sh);
    ctx.strokeStyle = accentCol;
    ctx.strokeRect(sx, upper, sw, sh);
  }
  const axisTime = offset => data.from + (offset - left) / (right - left) * (data.to - data.from);
  return {
    minuteAt: offset => Math.max(data.from, Math.min(data.to - 60, Math.floor(axisTime(offset) / 60) * 60)),
    bookAt: (offset, y) => offset < left || offset >= right ? '' : quoteAt?.(axisTime(offset), y) ?? '',
  };
}

export function mountOrderHistory(getWidgetOrWidget, container) {
  const getWidget = typeof getWidgetOrWidget === 'function' ? getWidgetOrWidget : () => getWidgetOrWidget;
  const panel = container ?? document.querySelector('#order-history');
  const legacyToggle = !container ? document.querySelector('#order-history-toggle') : null;
  if (!panel) {
    return { setActive() {}, refresh() {}, destroy() {} };
  }

  panel.classList.add('order-history-panel');
  panel.innerHTML = `<div class="oh-head">
      <div class="oh-title-group"><h2>체결·호가 이력</h2><label class="oh-scope-label">종목 <select data-scope></select></label></div>
      <div class="oh-head-right"><p data-status role="status" aria-live="polite"></p><button type="button" data-record aria-pressed="false" disabled title="먼저 이력을 조회한 뒤 기록을 켜거나 끌 수 있습니다.">기록 켜기</button></div>
    </div>
    <form class="oh-fields">
      <label>종료 시각 (PC 시간) <input type="datetime-local" data-end required></label>
      <label>조회 구간 <select data-range><option value="30">30분</option><option value="60" selected>1시간</option><option value="120">2시간</option></select></label>
      <button type="submit" class="primary">조회</button><button type="button" data-latest>최근 구간</button><button type="button" data-export disabled title="먼저 이력을 조회하세요.">CSV 내보내기</button>
      <span class="oh-meta"><span data-source></span> · 최대 4종목 · 최근 7일 · 호가 15초(20단계) · 체결 1분</span>
    </form>
    <canvas tabindex="0" aria-label="시간별 호가 잔량과 체결 델타. 클릭하거나 좌우 방향키·Home·End 키로 1분을 선택합니다."></canvas>
    <div class="oh-readout">
      <p data-summary aria-live="polite"></p>
      <p data-quote aria-live="polite">초록은 매수, 빨강은 매도 잔량입니다. 호가에 마우스를 올리면 가격과 수량이 표시됩니다.</p>
    </div>
    <details><summary>선택한 분의 가격별 풋프린트</summary><div class="oh-scroll"><table><thead><tr>
      <th>가격</th><th>매도 체결</th><th>매수 체결</th><th>미분류</th><th>델타</th></tr></thead><tbody></tbody></table></div><p data-detail-empty class="oh-detail-empty" hidden>선택한 분에 기록된 가격별 체결이 없습니다.</p></details>`;

  const el = s => panel.querySelector(s);
  const scope = el('[data-scope]');
  const record = el('[data-record]');
  const exportBtn = el('[data-export]');
  const end = el('[data-end]');
  const range = el('[data-range]');
  const canvas = el('canvas');
  const summary = el('[data-summary]');
  const status = el('[data-status]');
  const details = el('details');
  const body = el('tbody');
  const detailEmpty = el('[data-detail-empty]');
  const quote = el('[data-quote]');
  const quoteHint = quote.textContent;

  let dataset, selected, chartAxis;
  let currentLevels = [];
  let sequence = 0, detailSequence = 0;
  let fetching, detailFetching;
  let listing = false, follow = true, active = false, initialized = false;
  let refreshTimer, exportTimer = null, exportUrl = null;
  let chartKey = '';
  let manualScope = false;

  const target = () => (scope.value ? scope.value.split('/') : ['', '']);
  const current = () => {
    const widget = getWidget?.();
    const exchange = widget?.exchange?.();
    const symbol = widget?.symbol?.();
    return exchange && symbol ? exchange + '/' + symbol : '';
  };
  const latest = () => {
    end.value = localInput(Math.floor(Date.now() / 60000) * 60000 + 60000);
  };

  function populate(items = []) {
    const cur = current();
    // 차트 종목을 보고 있었다면 차트를 따라가고, 사용자가 다른 종목을 수동 선택했다면 그대로 둔다.
    const following = !manualScope || !scope.value || (cur && scope.value === cur);
    if (following && chartKey && cur && cur !== chartKey) selected = undefined;
    const chosen = following ? (cur || scope.value) : scope.value;
    if (cur) chartKey = cur;
    const symbols = new Set([cur, ...items.map(r => r.market + '/' + r.symbol), chosen].filter(Boolean));
    scope.replaceChildren(...[...symbols].filter(k => !k.includes('undefined')).map(k => {
      const [m, s] = k.split('/');
      const name = Object.hasOwn(markets, m) ? markets[m].name : m;
      return new Option((k === cur ? '현재 차트 · ' : '') + name + ' ' + s, k);
    }));
    if (chosen && [...scope.options].some(o => o.value === chosen)) {
      scope.value = chosen;
    }
  }

  async function call(params, options) {
    return deskClient.getOrderHistory(params, options);
  }

  function paint() {
    if (dataset && active) chartAxis = draw(canvas, dataset, selected);
  }

  function showMinute(time) {
    selected = time;
    const b = dataset?.bars.find(bar => bar.time === time);
    summary.textContent = (b ? clock(time) + ' · 체결량 ' + fmt.format(b.buy + b.sell + b.unknown) + ' · 매수 ' + fmt.format(b.buy)
      + ' · 매도 ' + fmt.format(b.sell) + ' · 미분류 ' + fmt.format(b.unknown) + ' · 델타 ' + (b.buy || b.sell ? fmt.format(b.buy - b.sell) : '—')
      : clock(time) + ' · 기록된 체결 없음') + ' · 차트를 클릭해 분 선택';
    paint();
    void loadDetail();
  }

  function setStatus(text, kind = 'info') {
    status.textContent = text;
    if (status.dataset) status.dataset.kind = kind;
  }

  function showDetailNotice(text) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.textContent = text;
    tr.append(td);
    body.replaceChildren(tr);
  }

  function setDetailEmpty(show) {
    if (!detailEmpty) return;
    detailEmpty.hidden = !show;
  }

  function syncRecordButton() {
    if (listing) {
      record.disabled = true;
      record.title = '이력을 조회하는 중입니다.';
      return;
    }
    if (!dataset) {
      const [market, symbol] = target();
      record.disabled = true;
      record.title = market && symbol
        ? '먼저 이력을 조회한 뒤 기록을 켜거나 끌 수 있습니다.'
        : '차트에서 종목을 먼저 선택하세요.';
      return;
    }
    record.disabled = false;
    record.title = dataset.enabled
      ? '이 종목의 백그라운드 호가·체결 기록을 중지합니다.'
      : '이 종목의 백그라운드 호가·체결 기록을 시작합니다 (최대 4종목 동시 기록).';
  }

  function syncExportButton() {
    if (!exportBtn) return;
    if (listing) {
      exportBtn.disabled = true;
      exportBtn.title = '이력을 조회하는 중입니다.';
      return;
    }
    if (!dataset) {
      exportBtn.disabled = true;
      exportBtn.title = '먼저 이력을 조회하세요.';
      return;
    }
    const hasRows = Boolean(dataset.bars?.length || currentLevels.length);
    exportBtn.disabled = !hasRows;
    exportBtn.title = hasRows
      ? '조회된 분별 체결 요약과 선택한 분의 가격별 체결을 CSV 파일로 내보냅니다.'
      : '내보낼 체결 이력 데이터가 없습니다.';
  }

  function clearExportHandle() {
    if (exportTimer !== null) {
      clearTimeout(exportTimer);
      exportTimer = null;
    }
    if (exportUrl && typeof URL?.revokeObjectURL === 'function') {
      URL.revokeObjectURL(exportUrl);
      exportUrl = null;
    }
  }

  async function loadDetail() {
    const id = ++detailSequence;
    detailFetching?.abort();
    detailFetching = new AbortController();
    currentLevels = [];
    syncExportButton();
    body.replaceChildren();
    setDetailEmpty(false);
    if (!active || !details.open) return;
    if (!dataset?.bars.some(b => b.time === selected)) {
      body.replaceChildren();
      setDetailEmpty(true);
      return;
    }
    const [market, symbol] = target();
    if (!market || !symbol) return;
    showDetailNotice('가격별 체결을 불러오는 중...');
    try {
      const data = await call({ market, symbol, from: selected, to: selected + 60, minute: selected }, { signal: detailFetching.signal });
      if (id !== detailSequence || !active) return;
      if (!data.levels?.length) {
        currentLevels = [];
        syncExportButton();
        body.replaceChildren();
        setDetailEmpty(true);
        return;
      }
      currentLevels = data.levels;
      syncExportButton();
      setDetailEmpty(false);
      const fragment = document.createDocumentFragment();
      for (const r of data.levels) {
        const tr = document.createElement('tr');
        const delta = r.buy || r.sell ? r.buy - r.sell : null;
        const cols = [r.price, r.sell, r.buy, r.unknown, delta];
        for (let idx = 0; idx < cols.length; idx++) {
          const value = cols[idx];
          const td = document.createElement('td');
          td.textContent = value === null ? '—' : fmt.format(value);
          if (idx === 4 && value !== null && value !== 0 && td.dataset) {
            td.dataset.delta = value > 0 ? 'pos' : 'neg';
          }
          tr.append(td);
        }
        fragment.append(tr);
      }
      body.replaceChildren(fragment);
    } catch (error) {
      if (id === detailSequence && error?.name !== 'AbortError') {
        currentLevels = [];
        syncExportButton();
        setDetailEmpty(false);
        showDetailNotice('가격별 체결을 불러오지 못했습니다. 잠시 후 다시 시도하세요.');
        setStatus(error?.message || '이력 저장소 응답 오류', 'error');
      }
    }
  }

  async function query() {
    if (!active) return;
    const id = ++sequence;
    fetching?.abort();
    fetching = new AbortController();
    const [market, symbol] = target();
    if (!market || !symbol) {
      dataset = undefined;
      currentLevels = [];
      setStatus('선택된 종목이 없습니다. 차트에서 종목을 먼저 선택하세요.', 'info');
      syncRecordButton();
      syncExportButton();
      return;
    }
    const to = Math.floor(new Date(end.value).getTime() / 1000);
    if (!Number.isFinite(to)) {
      setStatus('종료 시각을 올바르게 입력하세요.', 'error');
      end.focus?.();
      return;
    }
    listing = true;
    panel.setAttribute('aria-busy', 'true');
    syncRecordButton();
    syncExportButton();
    setStatus('이력 조회 중', 'loading');
    ++detailSequence;
    detailFetching?.abort();
    dataset = undefined;
    currentLevels = [];
    chartAxis = undefined;
    body.replaceChildren();
    setDetailEmpty(false);
    summary.textContent = '';
    quote.textContent = quoteHint;
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    try {
      const data = await call({ market, symbol, from: to - Number(range.value) * 60, to }, { signal: fetching.signal });
      if (id !== sequence || !active) return;
      dataset = data;
      populate(data.instruments);
      record.setAttribute('aria-pressed', String(data.enabled));
      record.textContent = data.enabled ? '기록 끄기' : '기록 켜기';
      setStatus([data.enabled ? '백그라운드 기록 중' : '기록 꺼짐', data.bookStatus, data.tradeStatus,
        data.gapAt ? '최근 체결 공백 감지 ' + new Date(data.gapAt * 1000).toLocaleString('ko-KR') : '',
        data.error, '조회한 호가 ' + data.books.length + '개'].filter(Boolean).join(' · '), data.error ? 'error' : (data.enabled ? 'ok' : 'info'));
      el('[data-source]').textContent = market === 'kr' ? 'Npay 10호가 수신 시각 · 매일경제 지연 체결 표본, 가격 변화로 방향 추정'
        : market === 'us' ? 'Cboe EDGX 호가 수신 시각 · Nasdaq 체결 표본, 가격 변화로 방향 추정'
        : (markets[market]?.name ?? market) + ' 호가 수신 시각 · 거래소의 매수·매도 체결 방향';
      showMinute(selected >= data.from && selected < data.to ? selected : data.bars.at(-1)?.time ?? data.to - 60);
    } catch (error) {
      if (id === sequence && error?.name !== 'AbortError') {
        setStatus(error?.message || '이력 저장소 응답 오류', 'error');
      }
    } finally {
      if (id === sequence) {
        listing = false;
        panel.setAttribute('aria-busy', 'false');
        syncRecordButton();
        syncExportButton();
      }
    }
  }

  record.onclick = async () => {
    if (listing || !dataset) return;
    const [market, symbol] = target();
    const enabled = !dataset.enabled, id = sequence;
    record.disabled = true;
    record.title = '기록 설정을 변경하는 중입니다.';
    try {
      await deskClient.setOrderHistoryRecording({ market, symbol, enabled });
      if (active && id === sequence) await query();
    } catch (error) {
      if (id === sequence) {
        setStatus(error?.message || '이력 저장소 응답 오류', 'error');
        syncRecordButton();
      }
    }
  };

  if (exportBtn) {
    exportBtn.onclick = () => {
      if (!dataset || (!dataset.bars?.length && !currentLevels.length)) return;
      if (typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
        setStatus('이 환경에서는 CSV 내보내기를 지원하지 않습니다.', 'error');
        return;
      }
      const [market, symbol] = target();
      const rows = [];
      if (dataset.bars?.length) {
        rows.push(['구분', '시각', '매수 체결', '매도 체결', '미분류', '델타'].map(csvCell).join(','));
        for (const b of dataset.bars) {
          const delta = b.buy || b.sell ? b.buy - b.sell : '';
          rows.push(['분별 요약', new Date(b.time * 1000).toLocaleString('ko-KR'), b.buy, b.sell, b.unknown, delta].map(csvCell).join(','));
        }
      }
      if (currentLevels.length) {
        if (rows.length) rows.push('');
        rows.push(['구분', '가격', '매도 체결', '매수 체결', '미분류', '델타'].map(csvCell).join(','));
        for (const r of currentLevels) {
          const delta = r.buy || r.sell ? r.buy - r.sell : '';
          rows.push([`풋프린트 (${clock(selected)})`, r.price, r.sell, r.buy, r.unknown, delta].map(csvCell).join(','));
        }
      }
      try {
        clearExportHandle();
        const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8' });
        exportUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = exportUrl;
        const safeSym = String(symbol || 'symbol').replace(/[^a-zA-Z0-9._-]+/g, '_');
        const safeMarket = String(market || 'market').replace(/[^a-zA-Z0-9._-]+/g, '_');
        link.download = `order-history-${safeMarket}-${safeSym}.csv`;
        link.click?.();
        exportTimer = setTimeout(() => { clearExportHandle(); }, 1000);
        setStatus('체결 이력을 CSV 파일로 내보냈습니다.', 'ok');
      } catch (error) {
        clearExportHandle();
        setStatus(error?.message ? `내보내기 실패: ${error.message}` : '체결 이력을 내보내지 못했습니다.', 'error');
      }
    };
  }

  details.ontoggle = () => { void loadDetail(); };
  canvas.onclick = e => {
    if (chartAxis) showMinute(chartAxis.minuteAt(e.clientX - canvas.getBoundingClientRect().left));
  };
  canvas.onpointermove = e => {
    const bounds = canvas.getBoundingClientRect();
    quote.textContent = chartAxis?.bookAt(e.clientX - bounds.left, e.clientY - bounds.top) || quoteHint;
  };
  canvas.onpointerleave = () => { quote.textContent = quoteHint; };
  canvas.onkeydown = e => {
    if (!dataset || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const base = Number.isFinite(selected) ? selected : (dataset.bars.at(-1)?.time ?? dataset.to - 60);
    const maxMin = Math.max(dataset.from, dataset.to - 60);
    const nextMin = e.key === 'Home'
      ? dataset.from
      : e.key === 'End'
        ? maxMin
        : Math.min(maxMin, Math.max(dataset.from, base + (e.key === 'ArrowRight' ? 60 : -60)));
    showMinute(nextMin);
  };
  end.oninput = () => { follow = false; };
  el('form').onsubmit = e => { e.preventDefault(); follow = false; void query(); };
  scope.onchange = () => {
    const cur = current();
    manualScope = Boolean(scope.value && cur && scope.value !== cur);
    selected = undefined;
    void query();
  };
  el('[data-latest]').onclick = () => { follow = true; latest(); selected = undefined; void query(); };

  function stopPollingAndRequests() {
    ++sequence;
    ++detailSequence;
    clearInterval(refreshTimer);
    refreshTimer = undefined;
    fetching?.abort();
    fetching = undefined;
    detailFetching?.abort();
    detailFetching = undefined;
  }

  function startPolling() {
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      if (active && follow && !listing && dataset?.enabled && !document.hidden) {
        latest();
        void query();
      }
    }, 15000);
  }

  function refresh() {
    const cur = current();
    if (!scope.options.length || (cur && cur !== chartKey) || (!manualScope && cur && scope.value !== cur)) {
      populate(dataset?.instruments ?? []);
    }
    if (!end.value || follow) latest();
    if (active) void query();
  }

  function setActive(visible) {
    const next = Boolean(visible);
    if (next === active) return;
    active = next;
    if (legacyToggle) legacyToggle.setAttribute('aria-expanded', String(active));
    if (active) {
      if (!initialized) {
        initialized = true;
        scope.replaceChildren();
        chartKey = '';
        manualScope = false;
        populate([]);
        latest();
        selected = undefined;
        follow = true;
      } else {
        populate(dataset?.instruments ?? []);
        if (follow) latest();
      }
      startPolling();
      void query();
    } else {
      stopPollingAndRequests();
    }
  }

  const onLegacyToggle = () => {
    const willOpen = panel.hidden;
    panel.hidden = !willOpen;
    setActive(willOpen);
  };
  legacyToggle?.addEventListener('click', onLegacyToggle);

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(paint) : null;
  ro?.observe(canvas);

  return {
    setActive,
    refresh,
    destroy() {
      active = false;
      stopPollingAndRequests();
      clearExportHandle();
      legacyToggle?.removeEventListener('click', onLegacyToggle);
      ro?.disconnect();
      panel.replaceChildren();
    },
  };
}
