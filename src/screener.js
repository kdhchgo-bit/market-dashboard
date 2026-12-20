import { deskClient } from './desk-client.js';
import { markets } from './markets.js';

const watchKey = 'market-desk.screener.watchlist.v1';
const prefsKey = 'market-desk.screener.prefs.v1';
const PAGE_SIZE = 25;
const SORT_KEYS = new Set(['rank', 'name', 'close', 'rsi', 'relativeVolume', 'barTime']);
const keyOf = row => row.exchange + '/' + row.symbol;
const priceInt = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
const priceStd = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const priceSub = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 4 });
const priceMicro = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 6 });

export function formatScreenerClose(exchange, value) {
  if (value == null || value === '') return '–';
  const num = Number(value);
  if (!Number.isFinite(num)) return '–';
  const abs = Math.abs(num);
  if (exchange === 'kr') return priceInt.format(Math.round(num));
  if (exchange === 'us') {
    if (abs >= 1) return priceStd.format(num);
    return abs >= 0.01 ? priceSub.format(num) : priceMicro.format(num);
  }
  if (exchange === 'upbit') {
    if (abs >= 100) return priceInt.format(Math.round(num));
    return abs >= 1 ? priceStd.format(num) : priceSub.format(num);
  }
  if (abs >= 100) return priceStd.format(num);
  if (abs >= 1) return priceSub.format(num);
  return priceMicro.format(num);
}
const instant = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const daily = new Intl.DateTimeFormat('ko-KR', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });

function readWatchlist() {
  try {
    const entries = JSON.parse(localStorage.getItem(watchKey) || '[]');
    return new Map(entries.filter(r => r && Object.hasOwn(markets, r.exchange) && typeof r.symbol === 'string' &&
      markets[r.exchange].format.test(r.symbol) && typeof r.name === 'string').map(r => [keyOf(r), r]));
  } catch { return new Map(); }
}

function readPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(prefsKey) || 'null');
    if (!raw || typeof raw !== 'object') return null;
    return {
      rsiMin: typeof raw.rsiMin === 'string' ? raw.rsiMin : '',
      rsiMax: typeof raw.rsiMax === 'string' ? raw.rsiMax : '',
      volumeMin: typeof raw.volumeMin === 'string' ? raw.volumeMin : '',
      search: typeof raw.search === 'string' ? raw.search : '',
      sortKey: SORT_KEYS.has(raw.sortKey) ? raw.sortKey : null,
      sortDir: raw.sortDir === 'desc' ? 'desc' : 'asc',
    };
  } catch {
    return null;
  }
}

function formatScreenerError(error) {
  const raw = String(error?.message || '').trim();
  if (!raw) return '시세를 불러오지 못했습니다.';
  if (/timeout|timed out|no answer within|시간 초과/i.test(raw)) {
    return '응답 시간이 초과되었습니다. 다시 시도하세요.';
  }
  if (/failed to fetch|network|econnrefused|enotfound|fetch failed/i.test(raw)) {
    return '네트워크 연결에 실패했습니다. 연결을 확인하세요.';
  }
  if (/401|403|unauthorized|forbidden/i.test(raw)) {
    return 'API 키 인증 또는 권한을 확인하세요.';
  }
  if (/429|rate limit/i.test(raw)) {
    return '요청 한도에 도달했습니다. 잠시 후 다시 시도하세요.';
  }
  if (/HTTP 5\d\d|502|503|504/i.test(raw)) {
    return '시세 제공처가 일시적으로 응답하지 않습니다. 잠시 후 다시 시도하세요.';
  }
  if (/[가-힣]/.test(raw)) return raw;
  return '시세를 불러오지 못했습니다. 다시 시도하세요.';
}

export function mountScreener({ getMarket, selectSymbol, createAlerts, container, getAccess, onOpenSettings, onOpenWatchlist } = {}) {
  const panel = container ?? document.getElementById('screener');
  if (!panel) {
    return { setActive() {}, refresh: async () => {}, destroy() {} };
  }
  const toggle = document.getElementById('screener-toggle');
  panel.classList.add('screener-panel');
  panel.innerHTML = `
    <div class="editor-head"><h1>종목 스크리너</h1><div class="scan-head-actions"><button type="button" data-refresh>시세 갱신</button>${toggle ? '<button type="button" data-close>닫기</button>' : ''}</div></div>
    <div class="scan-controls scan-primary">
      <label>시장<select name="market"><option value="kr">국장</option><option value="us">미장</option><option value="crypto">코인</option></select></label>
      <label>봉 주기<select name="period"><option value="15m">15분</option><option value="1h">1시간</option><option value="D" selected>일봉</option></select></label>
      <label>목록<select name="view"><option value="all">시총순 연결 종목</option><option value="saved">관심종목</option></select></label>
    </div>
    <div class="scan-controls scan-filters">
      <label>RSI 이상<input name="rsiMin" type="number" min="0" max="100" step="any" placeholder="0"></label>
      <label>RSI 이하<input name="rsiMax" type="number" min="0" max="100" step="any" placeholder="100"></label>
      <label>거래량 배수<input name="volumeMin" type="number" min="0" step="any" placeholder="배수"></label>
      <label class="scan-search-label">검색<input data-search type="search" placeholder="이름·심볼"></label>
      <button type="button" class="scan-reset" data-reset-filters title="필터 초기화" disabled>초기화</button>
    </div>
    <div class="scan-access-guide" data-screener-access-guide hidden><span data-screener-access-text></span><button type="button" class="scan-guide-btn" data-open-settings="true">API 키 설정</button></div>
    <div class="scan-status-bar">
      <p data-progress role="status" aria-live="off" aria-atomic="true"></p>
      <p data-results role="status" aria-live="polite" aria-atomic="true"></p>
    </div>
    <div class="scan-table"><table><thead><tr><th aria-label="관심">관심</th><th aria-sort="none"><button type="button" class="scan-sort" data-sort="rank" title="순위 정렬">순위</button></th><th aria-sort="none"><button type="button" class="scan-sort" data-sort="name" title="종목명 정렬">종목</button></th><th aria-sort="none"><button type="button" class="scan-sort" data-sort="close" title="종가 정렬">종가</button></th><th aria-sort="none"><button type="button" class="scan-sort" data-sort="rsi" title="RSI 정렬">RSI</button></th><th aria-sort="none"><button type="button" class="scan-sort" data-sort="relativeVolume" title="상대 거래량 정렬">거래량</button></th><th aria-sort="none"><button type="button" class="scan-sort" data-sort="barTime" title="기준 봉 정렬">기준 봉 / 출처</button></th></tr></thead><tbody></tbody></table></div>
    <div class="scan-pager" data-pager hidden><button type="button" class="scan-page-btn" data-page-prev aria-label="이전 페이지">이전</button><span class="scan-page-info" data-page-info></span><button type="button" class="scan-page-btn" data-page-next aria-label="다음 페이지">다음</button></div>
    <details class="scan-bulk"><summary>일괄 알림</summary>
      <div class="scan-controls">
        <label>적용 대상<select name="target"><option value="results">현재 필터 결과</option><option value="watch">이 시장 관심종목 전체</option></select></label>
        <label>지표<select name="metric"><option value="rsi">RSI(14)</option><option value="ewo">EWO(5, 35)</option><option value="price">종가</option></select></label>
        <label>조건<select name="condition"><option value="crossingUp">상향 돌파</option><option value="crossingDown">하향 돌파</option><option value="greaterThan">초과</option><option value="lessThan">미만</option></select></label>
        <label>기준값<input type="number" name="value" step="any" value="50"></label>
        <button type="button" class="primary" data-alert></button>
      </div>
      <p class="scan-alert-reason" data-alert-reason hidden></p>
      <p>선택한 봉의 마감마다 같은 조건을 각 종목에 적용합니다. 종가 기준값은 종목별 호가 통화를 따릅니다.</p>
      <output data-alert-status role="status"></output>
    </details>
    <small data-source></small>`;
  const find = selector => panel.querySelector(selector);
  const fields = Object.fromEntries([...panel.querySelectorAll('[name]')].map(el => [el.name, el]));
  let saved = readWatchlist();
  let rows = [], visible = [], total = 0, withinTop100 = 0, rankedAt, asOf, complete = false, failure = '';
  let request, submitting = false, destroyed = false, syncingWatchlist = false, started = false;
  let sortKey = null, sortDir = 'asc', selectedKey = '', chartMarket, currentPage = 1;
  const searchInput = find('[data-search]');
  const resetFiltersBtn = find('[data-reset-filters]');
  const filtersWrapEl = find('.scan-filters');
  const pagerEl = find('[data-pager]');
  const pagePrevBtn = find('[data-page-prev]');
  const pageNextBtn = find('[data-page-next]');
  const pageInfoEl = find('[data-page-info]');
  const alertReasonEl = find('[data-alert-reason]');
  const accessGuideEl = find('[data-screener-access-guide]');
  const accessGuideTextEl = find('[data-screener-access-text]');
  const accessGuideBtn = accessGuideEl?.querySelector?.('[data-open-settings]') ?? null;
  accessGuideBtn?.addEventListener('click', () => onOpenSettings?.());

  function syncAccessGuide() {
    if (!accessGuideEl || !accessGuideTextEl) return;
    if (typeof getAccess !== 'function') {
      accessGuideEl.hidden = true;
      return;
    }
    const acc = getAccess() || {};
    const mkt = fields.market.value;
    if (mkt === 'kr' && !acc.kr) {
      accessGuideTextEl.textContent = '키움 API 키가 없어 공개 지연 시세로 조회합니다. 실시간·전종목 조회는 API 키를 등록하세요.';
      accessGuideEl.hidden = false;
      if (accessGuideBtn) accessGuideBtn.hidden = typeof onOpenSettings !== 'function';
      return;
    }
    if (mkt === 'us' && !acc.us) {
      accessGuideTextEl.textContent = '미국 주식 API 키가 없어 공개 지연 시세로 조회합니다. 실시간 분봉·시세는 API 키를 등록하세요.';
      accessGuideEl.hidden = false;
      if (accessGuideBtn) accessGuideBtn.hidden = typeof onOpenSettings !== 'function';
      return;
    }
    accessGuideEl.hidden = true;
  }

  function resetFilters() {
    fields.rsiMin.value = '';
    fields.rsiMax.value = '';
    fields.volumeMin.value = '';
    if (searchInput) searchInput.value = '';
    currentPage = 1;
    savePrefs();
    showRows();
    const tableWrap = find('.scan-table');
    if (tableWrap) tableWrap.scrollTop = 0;
  }

  function applyPrefs(prefs) {
    if (!prefs) return;
    fields.rsiMin.value = prefs.rsiMin;
    fields.rsiMax.value = prefs.rsiMax;
    fields.volumeMin.value = prefs.volumeMin;
    if (searchInput) searchInput.value = prefs.search;
    sortKey = prefs.sortKey;
    sortDir = prefs.sortDir;
  }

  function savePrefs() {
    try {
      localStorage.setItem(prefsKey, JSON.stringify({
        rsiMin: fields.rsiMin.value,
        rsiMax: fields.rsiMax.value,
        volumeMin: fields.volumeMin.value,
        search: searchInput?.value || '',
        sortKey,
        sortDir,
      }));
    } catch {}
  }

  function activeFilterCount() {
    let count = 0;
    if (fields.rsiMin.value !== '') count += 1;
    if (fields.rsiMax.value !== '') count += 1;
    if (fields.volumeMin.value !== '') count += 1;
    if ((searchInput?.value || '').trim() !== '') count += 1;
    return count;
  }

  function hasActiveFilters() {
    return activeFilterCount() > 0;
  }

  function updateResetButton() {
    const count = activeFilterCount();
    filtersWrapEl?.setAttribute('data-active-count', String(count));
    if (!resetFiltersBtn) return;
    resetFiltersBtn.disabled = count === 0;
    const reason = count === 0
      ? '적용된 필터가 없어 초기화할 항목이 없습니다.'
      : '적용된 필터 ' + count + '개 초기화';
    resetFiltersBtn.title = reason;
    resetFiltersBtn.setAttribute('aria-label', reason);
  }

  function compareRows(a, b) {
    if (!sortKey) return 0;
    const va = a?.[sortKey], vb = b?.[sortKey];
    const aEmpty = va == null || (typeof va === 'number' && !Number.isFinite(va));
    const bEmpty = vb == null || (typeof vb === 'number' && !Number.isFinite(vb));
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    const mul = sortDir === 'asc' ? 1 : -1;
    if (typeof va === 'string' || typeof vb === 'string') {
      return String(va).localeCompare(String(vb), 'ko') * mul;
    }
    return (va - vb) * mul;
  }

  function updateSortHeaders() {
    for (const btn of panel.querySelectorAll('.scan-sort[data-sort]')) {
      const th = btn.closest('th');
      if (!th) continue;
      if (btn.dataset.sort === sortKey) {
        th.setAttribute('aria-sort', sortDir === 'asc' ? 'ascending' : 'descending');
      } else {
        th.setAttribute('aria-sort', 'none');
      }
    }
  }

  function marketList() {
    return [...saved.values()].filter(r => markets[r.exchange].group === fields.market.value);
  }
  function alertTargets() {
    return fields.target.value === 'watch' ? marketList() : visible.filter(row => Number.isFinite(row.close));
  }
  function setAlertButton() {
    const count = alertTargets().length;
    const alertBtn = find('[data-alert]');
    alertBtn.textContent = submitting ? '등록 중' : count + '개 알림 등록';
    const value = fields.value.valueAsNumber;
    const valueInvalid = !Number.isFinite(value)
      || (fields.metric.value === 'price' && value <= 0)
      || (fields.metric.value === 'rsi' && (value < 0 || value > 100));
    if (valueInvalid) fields.value.setAttribute('aria-invalid', 'true');
    else fields.value.removeAttribute?.('aria-invalid');
    let disabledReason = '';
    if (submitting) disabledReason = '알림을 등록하는 중입니다.';
    else if (fields.target.value === 'results' && !complete) disabledReason = '시세 조회가 완료된 뒤 일괄 알림을 등록할 수 있습니다.';
    else if (!count) disabledReason = fields.target.value === 'watch' ? '현재 시장에 등록된 관심종목이 없습니다.' : '알림을 등록할 수 있는 종목이 없습니다.';
    else if (!Number.isFinite(value)) disabledReason = '기준값을 숫자로 입력하세요.';
    else if (fields.metric.value === 'price' && value <= 0) disabledReason = '종가 기준값은 0보다 큰 값이어야 합니다.';
    else if (fields.metric.value === 'rsi' && (value < 0 || value > 100)) disabledReason = 'RSI 기준값은 0~100 사이여야 합니다.';
    alertBtn.disabled = Boolean(disabledReason);
    alertBtn.title = disabledReason || (count + '개 종목에 일괄 알림을 등록합니다.');
    if (alertReasonEl) {
      alertReasonEl.textContent = disabledReason;
      alertReasonEl.hidden = !disabledReason;
    }
  }
  function showRows() {
    const map = new Map(rows.map(r => [keyOf(r), r]));
    const universe = fields.view.value === 'all' ? rows : marketList().map(r => map.get(keyOf(r)) ?? r);
    const min = fields.rsiMin.valueAsNumber, max = fields.rsiMax.valueAsNumber, vol = fields.volumeMin.valueAsNumber;
    const rangeInvalid = Number.isFinite(min) && Number.isFinite(max) && min > max;
    const rsiMinInvalid = !fields.rsiMin.validity.valid || rangeInvalid;
    const rsiMaxInvalid = !fields.rsiMax.validity.valid || rangeInvalid;
    const volMinInvalid = !fields.volumeMin.validity.valid;
    for (const [el, bad] of [[fields.rsiMin, rsiMinInvalid], [fields.rsiMax, rsiMaxInvalid], [fields.volumeMin, volMinInvalid]]) {
      if (bad) el.setAttribute('aria-invalid', 'true');
      else el.removeAttribute?.('aria-invalid');
    }
    const filtersValid = !rsiMinInvalid && !rsiMaxInvalid && !volMinInvalid;
    const q = (searchInput?.value || '').trim().toLowerCase();
    visible = filtersValid ? universe.filter(row => (!Number.isFinite(min) || Number.isFinite(row.rsi) && row.rsi >= min) &&
      (!Number.isFinite(max) || Number.isFinite(row.rsi) && row.rsi <= max) &&
      (!Number.isFinite(vol) || Number.isFinite(row.relativeVolume) && row.relativeVolume >= vol) &&
      (!q || String(row.name || '').toLowerCase().includes(q) || String(row.symbol || '').toLowerCase().includes(q))) : [];
    if (sortKey && visible.length > 1) {
      visible = [...visible].sort(compareRows);
    }
    updateSortHeaders();
    updateResetButton();
    syncAccessGuide();
    const missing = rows.filter(row => row.rsi == null || row.relativeVolume == null).length;
    const loading = !complete && !failure;
    find('[data-progress]').setAttribute('aria-live', failure || complete ? 'polite' : 'off');
    find('[data-progress]').dataset.state = failure ? 'error' : complete ? 'ready' : 'loading';
    find('[data-progress]').textContent = failure
      || (!started && loading ? '시세 조회 대기' : (complete ? '조회 완료' : '조회 중') + ' · ' + rows.length + (total ? '/' + total : '') + '개');
    find('[data-results]').setAttribute('aria-live', complete || !filtersValid ? 'polite' : 'off');
    find('[data-results]').dataset.state = filtersValid ? 'ok' : 'error';
    find('[data-results]').textContent = !filtersValid
      ? 'RSI 범위(0~100)와 거래량 배수(0 이상)를 확인하세요.'
      : (loading && rows.length === 0
        ? (started ? '시총 순위 종목을 불러오는 중…' : '종목과 지표를 불러올 준비가 되었습니다.')
        : '표시 ' + visible.length + '개 · 지표 미수신 또는 봉 부족 ' + missing + '개');
    find('[data-refresh]')?.setAttribute('aria-busy', String(loading));
    find('.scan-table')?.setAttribute('aria-busy', String(loading));
    const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
    currentPage = Math.max(1, Math.min(currentPage, totalPages));
    const pageStart = (currentPage - 1) * PAGE_SIZE;
    const pageRows = visible.slice(pageStart, pageStart + PAGE_SIZE);
    if (pagerEl) {
      pagerEl.hidden = visible.length === 0;
      if (visible.length > 0) {
        const fromIdx = pageStart + 1;
        const toIdx = pageStart + pageRows.length;
        if (pageInfoEl) {
          pageInfoEl.textContent = currentPage + ' / ' + totalPages + ' 페이지 (' + fromIdx + '–' + toIdx + ' / ' + visible.length + '개)';
        }
        if (pagePrevBtn) {
          pagePrevBtn.disabled = currentPage <= 1;
          pagePrevBtn.title = currentPage <= 1 ? '첫 페이지입니다.' : '이전 페이지로 이동';
        }
        if (pageNextBtn) {
          pageNextBtn.disabled = currentPage >= totalPages;
          pageNextBtn.title = currentPage >= totalPages ? '마지막 페이지입니다.' : '다음 페이지로 이동';
        }
      }
    }
    const frag = document.createDocumentFragment();
    for (const row of pageRows) {
      const key = keyOf(row), picked = saved.has(key);
      const tr = document.createElement('tr');
      tr.dataset.key = key;
      if (key === selectedKey) {
        tr.dataset.selected = 'true';
        tr.setAttribute('aria-current', 'true');
      }
      const star = document.createElement('button');
      star.className = 'scan-star';
      star.type = 'button';
      star.title = row.name + (picked ? ' 관심 해제' : ' 관심 추가');
      star.setAttribute('aria-label', star.title);
      star.setAttribute('aria-pressed', String(picked));
      star.textContent = picked ? '★' : '☆';
      tr.insertCell().append(star);
      const rankCell = tr.insertCell();
      rankCell.className = 'scan-rank';
      rankCell.textContent = row.rank ?? '–';
      const symbol = document.createElement('button');
      symbol.className = 'scan-symbol';
      symbol.type = 'button';
      symbol.textContent = row.name;
      symbol.title = row.name + ' (' + markets[row.exchange].name + ' · ' + row.symbol + ')';
      const route = document.createElement('small');
      route.textContent = row.symbol;
      route.title = markets[row.exchange].name + ' · ' + row.symbol;
      tr.insertCell().append(symbol, route);
      tr.insertCell().textContent = formatScreenerClose(row.exchange, row.close);
      const rsiCell = tr.insertCell();
      rsiCell.textContent = row.rsi == null ? '–' : row.rsi.toFixed(1);
      if (row.rsi != null) {
        if (row.rsi >= 70) rsiCell.dataset.rsiZone = 'overbought';
        else if (row.rsi <= 30) rsiCell.dataset.rsiZone = 'oversold';
      }
      const volCell = tr.insertCell();
      volCell.textContent = row.relativeVolume == null ? '–' : row.relativeVolume.toFixed(2) + '×';
      if (row.relativeVolume != null && row.relativeVolume >= 2) volCell.dataset.volZone = 'high';
      const stamp = tr.insertCell();
      if (row.barTime != null) {
        const t = row.barTime * 1000;
        stamp.textContent = fields.period.value === 'D' ? daily.format(t) : instant.format(t);
        const source = document.createElement('small');
        source.textContent = row.source;
        stamp.append(source);
        if (row.detail) {
          const why = document.createElement('small');
          why.textContent = row.detail;
          stamp.append(why);
        }
      } else stamp.textContent = row.error ?? (complete ? '조회 대상 밖' : '조회 대기');
      frag.append(tr);
    }
    if (!visible.length) {
      const tr = document.createElement('tr'), cell = tr.insertCell();
      cell.colSpan = 7;
      const emptyBox = document.createElement('div');
      emptyBox.className = 'scan-empty-state';
      const emptyMsg = document.createElement('p');
      emptyMsg.className = 'scan-empty-msg';
      const emptyActions = document.createElement('div');
      emptyActions.className = 'scan-empty-actions';
      const addEmptyAction = (label, attr, handler, primary = false) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = primary ? 'scan-empty-btn primary' : 'scan-empty-btn';
        btn.setAttribute(attr, 'true');
        btn.textContent = label;
        btn.addEventListener('click', handler);
        emptyActions.append(btn);
        return btn;
      };

      if (failure) {
        cell.dataset.state = 'error';
        emptyMsg.textContent = failure;
        addEmptyAction('다시 시도', 'data-screener-retry', () => { void refresh(); }, true);
        if (typeof onOpenSettings === 'function' && (/API\s*키|인증|권한/i.test(failure) || fields.market.value === 'kr' || fields.market.value === 'us')) {
          addEmptyAction('API 키 설정', 'data-open-settings', () => onOpenSettings());
        }
      } else if (!filtersValid) {
        cell.dataset.state = 'error';
        emptyMsg.textContent = 'RSI 범위(0~100)와 거래량 배수(0 이상)를 확인하세요.';
        const emptySub = document.createElement('p');
        emptySub.className = 'scan-empty-sub';
        emptySub.textContent = rangeInvalid
          ? 'RSI 이상 값이 RSI 이하 값보다 큽니다. 범위를 조정하거나 필터를 초기화하세요.'
          : 'RSI는 0~100 사이, 거래량 배수는 0 이상의 숫자로 입력하세요.';
        emptyBox.append(emptyMsg, emptySub);
        addEmptyAction('필터 초기화', 'data-screener-reset-empty', resetFilters, true);
      } else if (fields.view.value === 'saved' && !marketList().length) {
        emptyMsg.textContent = '종목 옆 ☆를 눌러 관심종목에 담으세요.';
        const emptySub = document.createElement('p');
        emptySub.className = 'scan-empty-sub';
        emptySub.textContent = '현재 선택한 시장에 등록된 관심종목이 없습니다.';
        emptyBox.append(emptyMsg, emptySub);
        addEmptyAction('전체 종목 보기', 'data-screener-show-all', () => {
          fields.view.value = 'all';
          showRows();
        }, true);
        if (typeof onOpenWatchlist === 'function') {
          addEmptyAction('관심종목 열기', 'data-open-watchlist', () => onOpenWatchlist());
        }
      } else if (!started) {
        emptyMsg.textContent = '시세 조회를 시작하면 시총 순위 종목과 지표를 불러옵니다.';
        addEmptyAction('시세 조회 시작', 'data-screener-retry', () => { void refresh(); }, true);
      } else if (complete) {
        emptyMsg.textContent = '해당 조건에 맞는 종목이 없습니다.';
        const emptySub = document.createElement('p');
        emptySub.className = 'scan-empty-sub';
        if (hasActiveFilters()) {
          emptySub.textContent = '검색어나 RSI·거래량 필터 조건을 완화하거나 필터를 초기화하세요.';
          emptyBox.append(emptyMsg, emptySub);
          addEmptyAction('필터 초기화', 'data-screener-reset-empty', resetFilters, true);
        } else {
          emptySub.textContent = '시세를 다시 조회하거나 API 키·연결 상태를 확인하세요.';
          emptyBox.append(emptyMsg, emptySub);
          addEmptyAction('시세 다시 조회', 'data-screener-retry', () => { void refresh(); }, true);
          if ((fields.market.value === 'kr' || fields.market.value === 'us') && typeof onOpenSettings === 'function') {
            addEmptyAction('API 키 설정', 'data-open-settings', () => onOpenSettings());
          }
        }
      } else {
        emptyMsg.textContent = '시세를 받아오는 중입니다.';
        const emptySub = document.createElement('p');
        emptySub.className = 'scan-empty-sub';
        emptySub.textContent = '시총 순위 종목과 지표를 순차적으로 불러오고 있습니다.';
        emptyBox.append(emptyMsg, emptySub);
      }

      if (!emptyBox.children.length) emptyBox.append(emptyMsg);
      if (emptyActions.children.length) emptyBox.append(emptyActions);
      cell.append(emptyBox);
      frag.append(tr);
    }
    find('tbody').replaceChildren(frag);
    const coverage = fields.market.value === 'crypto' && total ? ' · 상위 100위 내 연결 ' + withinTop100 + '개, 다음 순위에서 ' + (total - withinTop100) + '개 보충' : '';
    find('[data-source]').textContent = rankedAt ? '시총 목록 ' + daily.format(new Date(rankedAt)) + coverage + ' · 조회 기준 ' + instant.format(asOf * 1000) +
      ' 한국시간(KST). 상대 거래량은 완료된 봉의 거래량을 직전 20봉 평균과 비교합니다. 주식 당일 일봉은 현지 20시부터, 코인 일봉은 세계표준시(UTC) 날짜가 지난 뒤 반영합니다.' : '';
    setAlertButton();
  }

  async function refresh() {
    if (destroyed) return;
    request?.abort();
    const current = new AbortController();
    request = current;
    started = true;
    currentPage = 1;
    rows = []; total = 0; rankedAt = asOf = undefined; complete = false; failure = '';
    find('[data-alert-status]').textContent = '';
    showRows();
    let offset = 0;
    try {
      do {
        const params = { group: fields.market.value, interval: fields.period.value, offset };
        if (asOf != null) params.asOf = asOf;
        const batch = await deskClient.getScreener(params, { signal: current.signal });
        if (destroyed || current.signal.aborted) return;
        if (rankedAt && rankedAt !== batch.rankedAt) throw Error('시총 목록이 바뀌었습니다. 시세를 다시 갱신하세요.');
        ({ asOf, rankedAt, total, withinTop100 } = batch);
        rows.push(...(batch?.items ?? []));
        offset = batch?.next;
        complete = offset == null;
        showRows();
      } while (!complete);
    } catch (error) {
      if (destroyed || current.signal.aborted) return;
      failure = (rows.length > 0 ? '조회 중단 (' + rows.length + '개 수신) · ' : '조회 실패 · ') + formatScreenerError(error);
      showRows();
    }
  }
  function setActive(active) {
    if (destroyed) return;
    if (active) {
      // 차트의 시장이 바뀐 경우에만 따라간다. 탭을 오갈 때 직접 고른 시장은 유지한다.
      const nextChartMarket = getMarket?.();
      if (nextChartMarket && nextChartMarket !== chartMarket) fields.market.value = nextChartMarket;
      chartMarket = nextChartMarket;
      saved = readWatchlist();
      refresh();
    } else {
      request?.abort();
      request = null;
    }
  }
  function open(on) {
    panel.hidden = !on;
    toggle?.setAttribute('aria-expanded', String(on));
    setActive(on);
    if (on) fields.market?.focus?.();
    else toggle?.focus();
  }
  const onToggleClick = () => open(panel.hidden);
  // 닫기 버튼을 숨긴 화면(별도 창)에서는 Escape로 닫지 않는다. 다시 열 방법이 없다.
  const onPanelKeyDown = event => { if (event.key === 'Escape' && !find('[data-close]')?.hidden) open(false); };
  if (toggle) {
    toggle.addEventListener('click', onToggleClick);
    const closeBtn = find('[data-close]');
    if (closeBtn) closeBtn.onclick = () => open(false);
    panel.addEventListener('keydown', onPanelKeyDown);
  }
  find('[data-refresh]').onclick = refresh;
  const initialPrefs = readPrefs();
  if (initialPrefs) {
    applyPrefs(initialPrefs);
    updateSortHeaders();
    updateResetButton();
  }
  const onFilterInput = () => {
    currentPage = 1;
    savePrefs();
    showRows();
  };
  if (resetFiltersBtn) {
    resetFiltersBtn.onclick = resetFilters;
  }
  if (pagePrevBtn) {
    pagePrevBtn.onclick = () => {
      if (currentPage <= 1) return;
      currentPage -= 1;
      showRows();
      const tableWrap = find('.scan-table');
      if (tableWrap) tableWrap.scrollTop = 0;
    };
  }
  if (pageNextBtn) {
    pageNextBtn.onclick = () => {
      const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
      if (currentPage >= totalPages) return;
      currentPage += 1;
      showRows();
      const tableWrap = find('.scan-table');
      if (tableWrap) tableWrap.scrollTop = 0;
    };
  }
  fields.market.onchange = fields.period.onchange = refresh;
  fields.view.onchange = () => {
    currentPage = 1;
    showRows();
  };
  for (const input of [fields.rsiMin, fields.rsiMax, fields.volumeMin]) input.oninput = onFilterInput;
  if (searchInput) searchInput.oninput = onFilterInput;
  const thead = find('thead');
  if (thead) {
    thead.onclick = event => {
      const btn = event.target?.closest?.('.scan-sort[data-sort]');
      if (!btn) return;
      const key = btn.dataset.sort;
      if (sortKey === key) {
        sortDir = sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        sortKey = key;
        sortDir = key === 'rank' || key === 'name' ? 'asc' : 'desc';
      }
      currentPage = 1;
      savePrefs();
      showRows();
      const tableWrap = find('.scan-table');
      if (tableWrap) tableWrap.scrollTop = 0;
    };
  }
  find('tbody').onclick = event => {
    const tr = event.target.closest('tr[data-key]');
    const row = tr && visible.find(r => keyOf(r) === tr.dataset.key);
    if (!row) return;
    if (event.target.closest('.scan-star')) {
      const key = tr.dataset.key;
      const priorRows = [...find('tbody').querySelectorAll('tr[data-key]')];
      const priorIndex = priorRows.findIndex(el => el.dataset.key === key);
      saved = readWatchlist();
      if (saved.has(key)) saved.delete(key);
      else {
        if (marketList().length >= 100) { find('[data-progress]').textContent = '시장별 관심종목은 최대 100개입니다.'; return; }
        saved.set(key, { exchange: row.exchange, symbol: row.symbol, name: row.name });
      }
      try { localStorage.setItem(watchKey, JSON.stringify([...saved.values()])); }
      catch { find('[data-progress]').textContent = '관심종목을 이 PC에 저장하지 못했습니다.'; return; }
      showRows();
      const rowEls = [...find('tbody').querySelectorAll('tr[data-key]')];
      const targetRow = rowEls.find(el => el.dataset.key === key)
        ?? rowEls[Math.min(priorIndex, rowEls.length - 1)];
      targetRow?.querySelector('.scan-star')?.focus();
      if (typeof window !== 'undefined') {
        syncingWatchlist = true;
        try {
          window.dispatchEvent(new CustomEvent('desk:watchlist-changed'));
        } finally {
          syncingWatchlist = false;
        }
      }
    } else {
      selectedKey = tr.dataset.key;
      for (const el of find('tbody').querySelectorAll('tr[data-key]')) {
        if (el.dataset.key === selectedKey) {
          el.dataset.selected = 'true';
          el.setAttribute('aria-current', 'true');
        } else {
          delete el.dataset.selected;
          el.removeAttribute('aria-current');
        }
      }
      selectSymbol?.(row.exchange, row.symbol);
    }
  };
  const onWatchlistChanged = () => {
    if (syncingWatchlist) return;
    saved = readWatchlist();
    if (!panel.hidden) showRows();
  };
  const onStorage = event => {
    let changed = false;
    if (!event.key || event.key === watchKey) {
      saved = readWatchlist();
      changed = true;
    }
    if (!event.key || event.key === prefsKey) {
      applyPrefs(readPrefs() ?? { rsiMin: '', rsiMax: '', volumeMin: '', search: '', sortKey: null, sortDir: 'asc' });
      changed = true;
    }
    if (changed && !panel.hidden) showRows();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('desk:watchlist-changed', onWatchlistChanged);
    window.addEventListener('storage', onStorage);
  }
  fields.target.onchange = fields.value.oninput = setAlertButton;
  fields.metric.onchange = () => {
    fields.value.value = { rsi: '50', ewo: '0', price: '' }[fields.metric.value];
    setAlertButton();
  };
  find('[data-alert]').onclick = async () => {
    if (find('[data-alert]').disabled) return;
    submitting = true; setAlertButton();
    const status = find('[data-alert-status]');
    status.textContent = '';
    try {
      const instruments = alertTargets().map(({ exchange, symbol }) => ({ exchange, symbol }));
      const result = await createAlerts({ instruments, interval: fields.period.value, metric: fields.metric.value,
        condition: fields.condition.value, value: fields.value.valueAsNumber });
      status.textContent = '새로 등록 ' + result.created + '개 · 기존 알림 ' + result.existing + '개';
    } catch (error) { status.textContent = '알림을 등록하지 못했습니다. ' + formatScreenerError(error); }
    finally { submitting = false; setAlertButton(); }
  };

  showRows();

  return {
    setActive,
    refresh,
    refreshAccess: syncAccessGuide,
    destroy() {
      destroyed = true;
      request?.abort();
      request = null;
      if (toggle) {
        toggle.removeEventListener('click', onToggleClick);
        panel.removeEventListener('keydown', onPanelKeyDown);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('desk:watchlist-changed', onWatchlistChanged);
        window.removeEventListener('storage', onStorage);
      }
      panel.replaceChildren();
    },
  };
}
