import { deskClient } from './desk-client.js';
import { markets } from './markets.js';

const WATCH_KEY = 'market-desk.screener.watchlist.v1';
const QUOTE_TTL_MS = 15000;
const QUOTE_CONCURRENCY = 2;
const SORT_KEY = 'market-desk.watchlist.sort.v1';
const GROUP_LIMIT = 100;
const SEARCH_LIMIT = 20;
// 보이는 동안의 자동 갱신: 최소 30초, 종목이 많으면 늘려 분당 약 30건 이하로 유지한다.
const POLL_MIN_MS = 30000;
const POLL_PER_ITEM_MS = 2000;
const QUOTE_LOOKBACK_SEC = 20 * 86400; // 주식 장기 휴장에도 직전 일봉이 남는 범위
const SORT_COLUMNS = [
  { key: 'name', label: '종목', first: 'asc' },
  { key: 'price', label: '현재가', first: 'desc' },
  { key: 'change', label: '등락률', first: 'desc' },
];
const keyOf = row => row.exchange + '/' + row.symbol;

const krwFmt = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
const stdFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const smallFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 });

export function formatWatchlistPrice(exchange, price) {
  const num = Number(price);
  if (!Number.isFinite(num) || num <= 0) return '—';
  if (exchange === 'kr' || exchange === 'upbit') {
    return num >= 100 ? krwFmt.format(Math.round(num)) : smallFmt.format(num);
  }
  if (num < 1) return smallFmt.format(num);
  return stdFmt.format(num);
}

export function formatWatchlistChange(changePct) {
  if (changePct == null || changePct === '') return { text: '—', dir: 'flat' };
  const num = Number(changePct);
  if (!Number.isFinite(num)) return { text: '—', dir: 'flat' };
  const sign = num > 0 ? '+' : '';
  const dir = num > 0 ? 'up' : num < 0 ? 'down' : 'flat';
  return { text: `${sign}${num.toFixed(2)}%`, dir };
}

function formatWatchlistSearchError(error) {
  const raw = String(error?.message || '').trim();
  if (!raw) return '검색하지 못했습니다. Enter를 눌러 다시 시도하세요.';
  if (/timeout|timed out|no answer within|시간 초과/i.test(raw)) {
    return '검색 응답 시간이 초과되었습니다. Enter를 눌러 다시 시도하세요.';
  }
  if (/failed to fetch|network|econnrefused|enotfound|fetch failed/i.test(raw)) {
    return '네트워크 연결을 확인한 뒤 Enter를 눌러 다시 시도하세요.';
  }
  if (/429|rate limit|제한/i.test(raw)) {
    return '요청이 많아 잠시 대기 중입니다. 잠시 후 다시 시도하세요.';
  }
  if (/[가-힣]/.test(raw)) {
    return `검색하지 못했습니다. ${raw}`;
  }
  return '검색하지 못했습니다. Enter를 눌러 다시 시도하세요.';
}

function readWatchlist() {
  try {
    const raw = JSON.parse(localStorage.getItem(WATCH_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    const unique = new Map();
    for (const row of raw) {
      if (
        row &&
        Object.hasOwn(markets, row.exchange) &&
        typeof row.symbol === 'string' &&
        markets[row.exchange].format.test(row.symbol) &&
        typeof row.name === 'string'
      ) {
        unique.set(keyOf(row), { exchange: row.exchange, symbol: row.symbol, name: row.name });
      }
    }
    return [...unique.values()];
  } catch {
    return [];
  }
}

export async function fetchWatchlistQuote(client, exchange, symbol, { signal, now = Date.now() } = {}) {
  const to = Math.floor(now / 1000);
  const res = await client.getBars(
    { market: exchange, symbol, interval: 'D', from: to - QUOTE_LOOKBACK_SEC, to },
    { signal },
  );
  const bars = Array.isArray(res?.bars) ? res.bars : Array.isArray(res) ? res : [];
  if (!bars.length) return null;
  const latest = bars[bars.length - 1];
  const prev = bars.length >= 2 ? bars[bars.length - 2] : null;
  const price = Number(latest?.close);
  if (!Number.isFinite(price) || price <= 0) return null;
  const base = Number(prev?.close ?? latest?.open);
  const changePct = Number.isFinite(base) && base > 0 ? ((price - base) / base) * 100 : null;
  return { price, changePct };
}

export async function searchWatchlistSymbols(client, query, { signal, market = 'crypto' } = {}) {
  const res = await client.search({ market, q: query }, { signal });
  const list = Array.isArray(res?.items) ? res.items : Array.isArray(res?.results) ? res.results : Array.isArray(res) ? res : [];
  return list
    .map(item => {
      const exchange = item?.exchange || item?.market;
      const symbol = typeof item?.symbol === 'string' ? item.symbol.trim() : '';
      if (!Object.hasOwn(markets, exchange) || !symbol || !markets[exchange].format.test(symbol)) return null;
      // 카탈로그 이름 끝의 ' · 거래소' 꼬리표는 배지와 중복되므로 뺀다.
      const parts = typeof item?.name === 'string' ? item.name.split(' · ') : [];
      if (parts.length > 1) parts.pop();
      const name = parts.join(' · ').trim() || symbol;
      return { exchange, symbol, name };
    })
    .filter(Boolean)
    .slice(0, SEARCH_LIMIT);
}

async function defaultGetQuote(exchange, symbol, options) {
  if (typeof window === 'undefined' || typeof deskClient?.getBars !== 'function') return null;
  return fetchWatchlistQuote(deskClient, exchange, symbol, options);
}

async function defaultSearchSymbols(query, options) {
  if (typeof window === 'undefined' || typeof deskClient?.search !== 'function') return [];
  return searchWatchlistSymbols(deskClient, query, options);
}

function readSort() {
  try {
    const raw = JSON.parse(localStorage.getItem(SORT_KEY) || 'null');
    if (raw && SORT_COLUMNS.some(column => column.key === raw.key)) {
      return { key: raw.key, dir: raw.dir === 'desc' ? 'desc' : 'asc' };
    }
  } catch {}
  return { key: 'manual', dir: 'asc' };
}

export function mountWatchlist(container, { selectSymbol, onStatus, getQuote, searchSymbols, pollIntervalMs, onOpenScreener, onOpenSettings } = {}) {
  if (!container) {
    return { refresh() {}, setActive() {}, setVisible() {}, destroy() {} };
  }

  const quoteFetcher = typeof getQuote === 'function' ? getQuote : (typeof window !== 'undefined' ? defaultGetQuote : null);
  const symbolSearcher = typeof searchSymbols === 'function' ? searchSymbols : (typeof window !== 'undefined' ? defaultSearchSymbols : null);

  container.classList.add('watchlist-panel');
  const head = document.createElement('div');
  head.className = 'watchlist-head';
  const headTop = document.createElement('div');
  headTop.className = 'watchlist-head-top';
  const title = document.createElement('strong');
  title.textContent = '관심종목';
  const headActions = document.createElement('div');
  headActions.className = 'watchlist-head-actions';
  const count = document.createElement('span');
  count.className = 'watchlist-count';
  count.setAttribute('aria-live', 'polite');
  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'watchlist-refresh';
  refreshBtn.textContent = '↻';
  refreshBtn.title = '관심종목 시세 새로고침';
  refreshBtn.setAttribute('aria-label', '관심종목 시세 새로고침');
  headActions.append(count, refreshBtn);
  headTop.append(title, headActions);

  const addBar = document.createElement('div');
  addBar.className = 'watchlist-add-bar';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'watchlist-search';
  searchInput.placeholder = '종목 검색 후 추가 (예: BTC, 삼성전자, AAPL)';
  searchInput.setAttribute('aria-label', '관심종목 검색 후 추가');
  const searchResults = document.createElement('ul');
  searchResults.className = 'watchlist-search-results';
  searchResults.hidden = true;
  addBar.append(searchInput, searchResults);

  const sortBar = document.createElement('div');
  sortBar.className = 'watchlist-sortbar';
  sortBar.setAttribute('role', 'group');
  sortBar.setAttribute('aria-label', '관심종목 정렬');
  const sortButtons = SORT_COLUMNS.map(column => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'watchlist-sort';
    button.dataset.sort = column.key;
    sortBar.append(button);
    return button;
  });
  head.append(headTop, addBar, sortBar);

  const list = document.createElement('ul');
  list.className = 'watchlist-items';
  list.setAttribute('aria-label', '관심종목 목록');

  const STARTER_SYMBOLS = [
    { exchange: 'crypto', symbol: 'BTCUSDT', name: 'BTC/USDT' },
    { exchange: 'crypto', symbol: 'ETHUSDT', name: 'ETH/USDT' },
    { exchange: 'crypto', symbol: 'SOLUSDT', name: 'SOL/USDT' },
  ];

  const emptyCard = document.createElement('div');
  emptyCard.className = 'watchlist-empty-card';
  emptyCard.dataset.firstRunEmpty = 'true';

  const empty = document.createElement('p');
  empty.className = 'watchlist-empty';
  empty.setAttribute('role', 'status');
  empty.textContent = '등록된 관심종목이 없습니다. 스크리너에서 ☆를 눌러 추가하세요.';

  const emptyGuide = document.createElement('p');
  emptyGuide.className = 'watchlist-empty-guide';
  emptyGuide.textContent = '코인(암호화폐)은 API 키 없이 바로 조회됩니다. 국내·미국 주식의 실시간 시세·호가는 설정에서 API 키를 등록하세요.';

  const emptyActions = document.createElement('div');
  emptyActions.className = 'watchlist-empty-actions';

  const addStarterBtn = document.createElement('button');
  addStarterBtn.type = 'button';
  addStarterBtn.className = 'watchlist-empty-btn primary';
  addStarterBtn.dataset.starterWatchlist = 'true';
  addStarterBtn.textContent = '기본 암호화폐 담기';
  addStarterBtn.addEventListener('click', () => {
    const focusWasInEmpty = Boolean(document.activeElement && emptyCard.contains?.(document.activeElement));
    if (addItems(STARTER_SYMBOLS) > 0 && focusWasInEmpty) {
      list.querySelector?.('.watchlist-select')?.focus?.();
    }
  });

  const focusSearchBtn = document.createElement('button');
  focusSearchBtn.type = 'button';
  focusSearchBtn.className = 'watchlist-empty-btn';
  focusSearchBtn.dataset.focusWatchlistSearch = 'true';
  focusSearchBtn.textContent = '종목 검색해 추가';
  focusSearchBtn.addEventListener('click', () => {
    searchInput.focus?.();
  });

  emptyActions.append(addStarterBtn, focusSearchBtn);

  if (typeof onOpenScreener === 'function') {
    const openScreenerBtn = document.createElement('button');
    openScreenerBtn.type = 'button';
    openScreenerBtn.className = 'watchlist-empty-btn';
    openScreenerBtn.dataset.openScreener = 'true';
    openScreenerBtn.textContent = '스크리너 열기';
    openScreenerBtn.addEventListener('click', () => onOpenScreener());
    emptyActions.append(openScreenerBtn);
  }

  if (typeof onOpenSettings === 'function') {
    const openSettingsBtn = document.createElement('button');
    openSettingsBtn.type = 'button';
    openSettingsBtn.className = 'watchlist-empty-btn';
    openSettingsBtn.dataset.openSettings = 'true';
    openSettingsBtn.textContent = 'API 키 설정';
    openSettingsBtn.addEventListener('click', () => onOpenSettings());
    emptyActions.append(openSettingsBtn);
  }

  emptyCard.append(empty, emptyGuide, emptyActions);
  container.replaceChildren(head, list, emptyCard);

  let items = [];
  let activeKey = null;
  let destroyed = false;
  let quoteAbort = null;
  let searchAbort = null;
  let searchTimer = null;
  let visible = false;
  let pollTimer = null;
  let sort = readSort();
  let dragKey = null;
  const quoteCache = new Map();
  const failedQuotes = new Set();

  function saveItems(next) {
    try {
      localStorage.setItem(WATCH_KEY, JSON.stringify(next));
      return true;
    } catch {
      onStatus?.('관심종목을 이 PC에 저장하지 못했습니다.');
      return false;
    }
  }

  function addItems(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return 0;
    const current = readWatchlist();
    const seen = new Set(current.map(keyOf));
    const groupCounts = new Map();
    for (const item of current) {
      const g = markets[item.exchange].group;
      groupCounts.set(g, (groupCounts.get(g) ?? 0) + 1);
    }
    const next = [...current];
    let added = 0;
    let hitLimit = false;
    for (const entry of entries) {
      if (!entry || !Object.hasOwn(markets, entry.exchange) || !markets[entry.exchange].format.test(entry.symbol)) {
        continue;
      }
      const key = keyOf(entry);
      if (seen.has(key)) continue;
      const group = markets[entry.exchange].group;
      const count = groupCounts.get(group) ?? 0;
      if (count >= GROUP_LIMIT) {
        hitLimit = true;
        continue;
      }
      seen.add(key);
      groupCounts.set(group, count + 1);
      next.push({ exchange: entry.exchange, symbol: entry.symbol, name: entry.name || entry.symbol });
      added += 1;
    }
    if (hitLimit && added === 0) {
      onStatus?.(`시장별 관심종목은 최대 ${GROUP_LIMIT}개입니다.`);
      return 0;
    }
    if (added === 0) return 0;
    if (!saveItems(next)) return 0;
    render();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('desk:watchlist-changed'));
    }
    if (hitLimit) {
      onStatus?.(`시장별 관심종목은 최대 ${GROUP_LIMIT}개입니다.`);
    }
    return added;
  }

  function addItem(entry) {
    return addItems([entry]) > 0;
  }

  function syncActiveRow() {
    const rows = [...list.querySelectorAll('li[data-key]')];
    for (const li of rows) {
      const isActive = Boolean(activeKey && li.dataset.key === activeKey);
      li.classList?.toggle?.('is-active', isActive);
      const selectBtn = li.querySelector?.('.watchlist-select');
      if (selectBtn) {
        if (isActive) selectBtn.setAttribute('aria-current', 'true');
        else selectBtn.removeAttribute?.('aria-current');
      }
    }
  }

  function applyQuoteToRow(li, exchange, quote) {
    if (!li) return;
    const priceEl = li.querySelector?.('.watchlist-price');
    const changeEl = li.querySelector?.('.watchlist-change');
    if (priceEl) {
      priceEl.textContent = quote ? formatWatchlistPrice(exchange, quote.price) : '—';
    }
    if (changeEl) {
      const formatted = quote ? formatWatchlistChange(quote.changePct) : { text: '—', dir: 'flat' };
      changeEl.textContent = formatted.text;
      if (changeEl.dataset) changeEl.dataset.dir = formatted.dir;
    }
  }

  function applyQuoteHealth(li, key) {
    if (!li) return;
    const failed = failedQuotes.has(key);
    const hasCache = quoteCache.has(key);
    const quoteEl = li.querySelector?.('.watchlist-quote');
    const priceEl = li.querySelector?.('.watchlist-price');
    const changeEl = li.querySelector?.('.watchlist-change');
    const note = !failed
      ? (hasCache ? '' : '시세 불러오는 중')
      : hasCache
        ? '시세 갱신 실패 · 마지막으로 받은 값'
        : '시세를 받지 못했습니다. 상단 새로고침(↻) 버튼으로 다시 시도하세요.';
    if (priceEl) priceEl.title = failed ? note : '';
    if (quoteEl) quoteEl.title = note;
    if (failed && !hasCache) {
      if (priceEl) priceEl.textContent = '—';
      if (changeEl) {
        changeEl.textContent = '시세 없음';
        if (changeEl.dataset) changeEl.dataset.dir = 'none';
      }
    }
    if (li.dataset) li.dataset.quote = failed ? 'error' : hasCache ? 'ok' : 'pending';
  }

  const findRow = key => [...list.querySelectorAll('li[data-key]')].find(el => el.dataset.key === key);
  const displayNameOf = row => row.name.trim() || row.symbol;

  function displayRows() {
    if (sort.key === 'manual') return items;
    const mul = sort.dir === 'asc' ? 1 : -1;
    const valueOf = row => {
      const cached = quoteCache.get(keyOf(row));
      const value = sort.key === 'price' ? cached?.price : cached?.changePct;
      return value == null || !Number.isFinite(Number(value)) ? null : Number(value);
    };
    return [...items].sort((a, b) => {
      if (sort.key === 'name') return displayNameOf(a).localeCompare(displayNameOf(b), 'ko') * mul;
      const va = valueOf(a);
      const vb = valueOf(b);
      if (va === null || vb === null) return (va === null) - (vb === null); // 값 없는 행은 항상 뒤
      return (va - vb) * mul;
    });
  }

  function updateSortButtons() {
    sortBar.hidden = items.length < 2;
    sortButtons.forEach((button, index) => {
      const column = SORT_COLUMNS[index];
      const on = sort.key === column.key;
      const second = column.first === 'asc' ? 'desc' : 'asc';
      const dirLabel = dir => (dir === 'asc' ? '오름차순' : '내림차순');
      button.textContent = column.label + (on ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '');
      button.setAttribute('aria-pressed', String(on));
      if (button.dataset) button.dataset.dir = on ? sort.dir : '';
      if (!on) {
        button.title = `${column.label} ${dirLabel(column.first)} 정렬`;
      } else if (sort.dir === column.first) {
        button.title = `${column.label} ${dirLabel(second)}으로 전환`;
      } else {
        button.title = '직접 정한 순서로 복원';
      }
    });
  }

  function setSort(next) {
    sort = next;
    try {
      localStorage.setItem(SORT_KEY, JSON.stringify(next));
    } catch {}
    updateSortButtons();
  }

  // 시세 도착으로 순위가 바뀌면 행을 다시 만들지 않고 자리만 옮긴다.
  function reorderRows() {
    if (sort.key !== 'price' && sort.key !== 'change') return;
    const current = [...list.querySelectorAll('li[data-key]')];
    const wanted = displayRows().map(row => current.find(el => el.dataset.key === keyOf(row))).filter(Boolean);
    if (wanted.length !== current.length || wanted.every((el, i) => el === current[i])) return;
    const focused = document.activeElement;
    list.replaceChildren(...wanted);
    if (focused && wanted.some(el => el.contains?.(focused))) focused.focus?.();
  }

  function moveRow(key, toIndex) {
    const ordered = displayRows();
    const from = ordered.findIndex(row => keyOf(row) === key);
    const to = Math.max(0, Math.min(ordered.length - 1, toIndex));
    if (from === -1 || from === to) return false;
    const next = [...ordered];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    if (!saveItems(next)) return false;
    // 정렬 중에 옮기면 지금 보이는 순서가 직접 정한 순서가 된다.
    setSort({ key: 'manual', dir: 'asc' });
    render();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('desk:watchlist-changed'));
    }
    return true;
  }

  function schedulePoll() {
    if (pollTimer != null) clearTimeout(pollTimer);
    pollTimer = null;
    if (!visible || destroyed || !quoteFetcher) return;
    const delay = pollIntervalMs ?? Math.max(POLL_MIN_MS, items.length * POLL_PER_ITEM_MS);
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      if (typeof document === 'undefined' || !document.hidden) await refreshQuotes({ force: true });
      schedulePoll();
    }, delay);
    pollTimer?.unref?.();
  }

  function setVisible(next) {
    if (destroyed) return;
    visible = Boolean(next);
    if (visible) render();
    schedulePoll();
  }

  async function refreshQuotes({ force = false } = {}) {
    if (destroyed || !quoteFetcher || !items.length) return;
    quoteAbort?.abort?.();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    quoteAbort = controller;
    const now = Date.now();
    const pending = items.filter(row => {
      if (force) return true;
      const cached = quoteCache.get(keyOf(row));
      return !cached || now - cached.ts > QUOTE_TTL_MS;
    });
    if (!pending.length) {
      // 방금 중단한 새로고침은 자기 로딩 표시를 지우지 않으므로 여기서 지운다.
      if (refreshBtn.dataset) delete refreshBtn.dataset.loading;
      refreshBtn.removeAttribute?.('aria-busy');
      return;
    }

    let cursor = 0;
    const worker = async () => {
      while (!destroyed && !controller?.signal?.aborted) {
        const idx = cursor++;
        if (idx >= pending.length) break;
        const row = pending[idx];
        const key = keyOf(row);
        let quote = null;
        try {
          quote = await quoteFetcher(row.exchange, row.symbol, { signal: controller?.signal });
        } catch {
          quote = null;
        }
        if (destroyed || controller?.signal?.aborted) break;
        const li = findRow(key);
        if (quote && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0) {
          quoteCache.set(key, { price: Number(quote.price), changePct: quote.changePct, ts: Date.now() });
          failedQuotes.delete(key);
          applyQuoteToRow(li, row.exchange, quote);
        } else {
          failedQuotes.add(key);
        }
        applyQuoteHealth(li, key);
      }
    };
    const workers = [];
    if (refreshBtn.dataset) refreshBtn.dataset.loading = 'true';
    refreshBtn.setAttribute('aria-busy', 'true');
    try {
      for (let i = 0; i < Math.min(QUOTE_CONCURRENCY, pending.length); i++) {
        workers.push(worker());
      }
      await Promise.allSettled(workers);
      if (!destroyed && !controller?.signal?.aborted) reorderRows();
    } finally {
      if (quoteAbort === controller) {
        if (refreshBtn.dataset) delete refreshBtn.dataset.loading;
        refreshBtn.removeAttribute?.('aria-busy');
      }
    }
  }

  function render() {
    items = readWatchlist();
    count.textContent = items.length + '개';
    const isEmpty = items.length === 0;
    list.hidden = isEmpty;
    empty.hidden = !isEmpty;
    emptyCard.hidden = !isEmpty;
    refreshBtn.disabled = isEmpty;
    refreshBtn.title = isEmpty
      ? '등록된 관심종목이 없어 시세를 새로고침할 수 없습니다'
      : '관심종목 시세 새로고침';
    refreshBtn.setAttribute(
      'aria-label',
      isEmpty ? '관심종목 시세 새로고침 (등록된 종목 없음)' : '관심종목 시세 새로고침',
    );

    const frag = document.createDocumentFragment();
    updateSortButtons();
    for (const row of displayRows()) {
      const key = keyOf(row);
      const displayName = displayNameOf(row);
      const li = document.createElement('li');
      li.className = 'watchlist-row';
      li.dataset.key = key;
      li.draggable = true;
      if (activeKey && key === activeKey) {
        li.classList.add('is-active');
      }

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'watchlist-select';
      selectBtn.title = `${displayName} (${row.symbol}) · Alt+↑/↓ 또는 끌어서 순서 변경 · Delete 키로 관심 해제`;
      if (activeKey && key === activeKey) {
        selectBtn.setAttribute('aria-current', 'true');
      }

      const infoEl = document.createElement('span');
      infoEl.className = 'watchlist-info';
      const nameEl = document.createElement('span');
      nameEl.className = 'watchlist-name';
      nameEl.textContent = displayName;
      nameEl.title = displayName;
      const metaEl = document.createElement('span');
      metaEl.className = 'watchlist-meta';
      const badgeEl = document.createElement('span');
      badgeEl.className = 'watchlist-badge';
      badgeEl.textContent = markets[row.exchange]?.name ?? row.exchange;
      const symbolEl = document.createElement('span');
      symbolEl.className = 'watchlist-symbol';
      symbolEl.textContent = row.symbol;
      metaEl.append(badgeEl, symbolEl);
      infoEl.append(nameEl, metaEl);

      const quoteEl = document.createElement('span');
      quoteEl.className = 'watchlist-quote';
      const priceEl = document.createElement('span');
      priceEl.className = 'watchlist-price';
      const changeEl = document.createElement('span');
      changeEl.className = 'watchlist-change';
      const cached = quoteCache.get(key);
      priceEl.textContent = cached ? formatWatchlistPrice(row.exchange, cached.price) : '—';
      const ch = cached ? formatWatchlistChange(cached.changePct) : { text: '—', dir: 'flat' };
      changeEl.textContent = ch.text;
      if (changeEl.dataset) changeEl.dataset.dir = ch.dir;
      quoteEl.append(priceEl, changeEl);

      selectBtn.append(infoEl, quoteEl);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'watchlist-remove';
      removeBtn.textContent = '☆';
      removeBtn.title = displayName + ' 관심 해제';
      removeBtn.setAttribute('aria-label', displayName + ' 관심 해제');

      li.append(selectBtn, removeBtn);
      applyQuoteHealth(li, key);
      frag.append(li);
    }
    list.replaceChildren(frag);
    void refreshQuotes({ force: false });
  }

  function removeItemAt(li, focusSelector = '.watchlist-remove') {
    const rows = [...list.querySelectorAll('li[data-key]')];
    const idx = rows.indexOf(li);
    const next = items.filter(entry => keyOf(entry) !== li.dataset.key);
    if (!saveItems(next)) return;
    if (activeKey === li.dataset.key) activeKey = null;
    render();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('desk:watchlist-changed'));
    }
    const remaining = [...list.querySelectorAll('li[data-key]')];
    const targetRow = remaining[Math.min(idx, remaining.length - 1)];
    if (targetRow) {
      targetRow.querySelector(focusSelector)?.focus?.();
    } else {
      searchInput.focus?.();
    }
  }

  function renderSearchNote(text, state) {
    const li = document.createElement('li');
    li.className = 'watchlist-search-item watchlist-search-note';
    li.dataset.state = state;
    li.setAttribute('role', 'status');
    li.textContent = text;
    searchResults.replaceChildren(li);
    searchResults.hidden = false;
  }

  function renderSearchResults(results) {
    if (!results.length) {
      searchResults.replaceChildren();
      searchResults.hidden = true;
      return;
    }
    const existing = new Set(items.map(keyOf));
    const frag = document.createDocumentFragment();
    for (const row of results) {
      const key = keyOf(row);
      const li = document.createElement('li');
      li.className = 'watchlist-search-item';
      const meta = document.createElement('span');
      meta.className = 'watchlist-search-meta';
      const badge = document.createElement('span');
      badge.className = 'watchlist-badge';
      badge.textContent = markets[row.exchange]?.name ?? row.exchange;
      const label = document.createElement('span');
      label.className = 'watchlist-name';
      label.textContent = row.name !== row.symbol ? `${row.name} (${row.symbol})` : row.symbol;
      label.title = label.textContent;
      meta.append(badge, label);

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'watchlist-search-add';
      const alreadyAdded = existing.has(key);
      addBtn.disabled = alreadyAdded;
      addBtn.textContent = alreadyAdded ? '등록됨' : '+ 추가';
      addBtn.title = alreadyAdded
        ? '이미 관심종목에 등록된 종목입니다'
        : `${row.name} 관심종목에 추가`;
      addBtn.setAttribute(
        'aria-label',
        alreadyAdded ? `${row.name} 이미 관심종목에 등록됨` : `${row.name} 관심종목에 추가`,
      );
      addBtn.dataset.exchange = row.exchange;
      addBtn.dataset.symbol = row.symbol;
      addBtn.dataset.name = row.name;
      li.append(meta, addBtn);
      frag.append(li);
    }
    searchResults.replaceChildren(frag);
    searchResults.hidden = false;
  }

  // 대기 중인 검색과 진행 중인 요청을 함께 버린다. 지운 검색어의 결과가 뒤늦게 뜨지 않게 한다.
  function cancelSearch() {
    if (searchTimer != null) clearTimeout(searchTimer);
    searchTimer = null;
    searchAbort?.abort?.();
    searchAbort = null;
  }

  function clearSearch() {
    cancelSearch();
    searchInput.value = '';
    renderSearchResults([]);
  }

  async function runSearch(rawQuery) {
    const q = (rawQuery || '').trim();
    if (!q || !symbolSearcher) {
      renderSearchResults([]);
      return;
    }
    searchAbort?.abort?.();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    searchAbort = controller;
    renderSearchNote('검색 중…', 'loading');
    let results;
    try {
      results = await symbolSearcher(q, { signal: controller?.signal, market: activeKey?.split('/')[0] || 'crypto' });
    } catch (error) {
      if (destroyed || controller?.signal?.aborted) return;
      renderSearchNote(formatWatchlistSearchError(error), 'error');
      return;
    }
    if (destroyed || controller?.signal?.aborted) return;
    if (Array.isArray(results) && results.length) renderSearchResults(results);
    else renderSearchNote('검색 결과가 없습니다. 종목명이나 티커(예: BTC, 삼성전자, AAPL)를 확인하세요.', 'empty');
  }

  function onSearchInput() {
    cancelSearch();
    const q = searchInput.value;
    if (!q.trim()) {
      renderSearchResults([]);
      return;
    }
    searchTimer = setTimeout(() => {
      searchTimer = null;
      void runSearch(q);
    }, 220);
  }

  function onSearchKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault?.();
      clearSearch();
      return;
    }
    if (event.key === 'ArrowDown' && !searchResults.hidden) {
      const firstBtn = searchResults.querySelector?.('.watchlist-search-add');
      if (firstBtn) {
        event.preventDefault?.();
        firstBtn.focus?.();
      }
      return;
    }
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault?.();
    const first = [...searchResults.querySelectorAll('.watchlist-search-add')].find(btn => !btn.disabled);
    if (first && searchTimer == null) {
      addFromButton(first);
      return;
    }
    cancelSearch();
    void runSearch(searchInput.value);
  }

  function onSearchResultsKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault?.();
      clearSearch();
      searchInput.focus?.();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...searchResults.querySelectorAll('.watchlist-search-add')];
    if (!buttons.length) return;
    const current = event.target?.closest?.('.watchlist-search-add');
    const idx = buttons.indexOf(current);
    event.preventDefault?.();
    if (event.key === 'ArrowDown') {
      buttons[(idx + 1) % buttons.length]?.focus?.();
    } else if (idx <= 0) {
      searchInput.focus?.();
    } else {
      buttons[idx - 1]?.focus?.();
    }
  }

  function addFromButton(btn) {
    const focusWasInResults = Boolean(document.activeElement && searchResults.contains?.(document.activeElement));
    const added = addItem({
      exchange: btn.dataset.exchange,
      symbol: btn.dataset.symbol,
      name: btn.dataset.name,
    });
    if (added) {
      clearSearch();
      if (focusWasInResults) searchInput.focus?.();
    }
  }

  function onSearchResultsClick(event) {
    const btn = event.target?.closest?.('.watchlist-search-add');
    if (!btn || btn.disabled) return;
    addFromButton(btn);
  }

  function onSortClick(event) {
    const btn = event.target?.closest?.('.watchlist-sort');
    const column = btn && SORT_COLUMNS.find(entry => entry.key === btn.dataset.sort);
    if (!column) return;
    const second = column.first === 'asc' ? 'desc' : 'asc';
    if (sort.key !== column.key) setSort({ key: column.key, dir: column.first });
    else if (sort.dir === column.first) setSort({ key: column.key, dir: second });
    else setSort({ key: 'manual', dir: 'asc' });
    render();
  }

  function clearDragClasses() {
    for (const rowEl of list.querySelectorAll('li[data-key]')) {
      rowEl.classList?.remove?.('is-dragging', 'is-drag-over');
    }
  }

  function onDragStart(event) {
    const li = event.target?.closest?.('li[data-key]');
    if (!li) return;
    dragKey = li.dataset.key;
    clearDragClasses();
    li.classList?.add?.('is-dragging');
    event.dataTransfer?.setData?.('text/plain', dragKey);
  }

  function onDragOver(event) {
    const li = event.target?.closest?.('li[data-key]');
    if (!dragKey || !li) return;
    event.preventDefault();
    for (const rowEl of list.querySelectorAll('li[data-key]')) {
      if (rowEl !== li) rowEl.classList?.remove?.('is-drag-over');
    }
    if (li.dataset.key !== dragKey) li.classList?.add?.('is-drag-over');
  }

  function onDrop(event) {
    const li = event.target?.closest?.('li[data-key]');
    if (!dragKey || !li) return;
    event.preventDefault();
    const index = [...list.querySelectorAll('li[data-key]')].findIndex(el => el.dataset.key === li.dataset.key);
    clearDragClasses();
    moveRow(dragKey, index);
    dragKey = null;
  }

  function onDragEnd() {
    clearDragClasses();
    dragKey = null;
  }

  function onRefreshClick() {
    void refreshQuotes({ force: true });
  }

  function onListClick(event) {
    const li = event.target?.closest?.('li[data-key]');
    if (!li) return;
    const row = items.find(entry => keyOf(entry) === li.dataset.key);
    if (!row) return;

    if (event.target.closest('.watchlist-remove')) {
      removeItemAt(li, '.watchlist-remove');
      return;
    }

    if (event.target.closest('.watchlist-select')) {
      activeKey = keyOf(row);
      syncActiveRow();
      selectSymbol?.(row.exchange, row.symbol);
    }
  }

  const onStorage = event => {
    if (event.key === SORT_KEY) sort = readSort();
    if (!event.key || event.key === WATCH_KEY || event.key === SORT_KEY) render();
  };

  function onListKeyDown(event) {
    const li = event.target?.closest?.('li[data-key]');
    if (!li) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      const focusSelector = event.target.closest?.('.watchlist-remove') ? '.watchlist-remove' : '.watchlist-select';
      removeItemAt(li, focusSelector);
      return;
    }
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const key = li.dataset.key;
      const selector = event.target.closest?.('.watchlist-remove') ? '.watchlist-remove' : '.watchlist-select';
      const index = [...list.querySelectorAll('li[data-key]')].indexOf(li);
      if (moveRow(key, index + (event.key === 'ArrowUp' ? -1 : 1))) findRow(key)?.querySelector(selector)?.focus?.();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const rows = [...list.querySelectorAll('li[data-key]')];
    const idx = rows.indexOf(li);
    if (idx === -1 || rows.length === 0) return;
    event.preventDefault();
    let nextIdx = idx;
    if (event.key === 'ArrowDown') nextIdx = (idx + 1) % rows.length;
    else if (event.key === 'ArrowUp') nextIdx = (idx - 1 + rows.length) % rows.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = rows.length - 1;
    const selector = event.target.closest?.('.watchlist-remove') ? '.watchlist-remove' : '.watchlist-select';
    rows[nextIdx]?.querySelector(selector)?.focus?.();
  }

  function setActive(exchange, symbol) {
    activeKey = exchange && symbol ? `${exchange}/${symbol}` : null;
    syncActiveRow();
  }

  list.addEventListener('click', onListClick);
  list.addEventListener('keydown', onListKeyDown);
  refreshBtn.addEventListener('click', onRefreshClick);
  searchInput.addEventListener('input', onSearchInput);
  searchInput.addEventListener('keydown', onSearchKeyDown);
  searchResults.addEventListener('click', onSearchResultsClick);
  searchResults.addEventListener('keydown', onSearchResultsKeyDown);
  sortBar.addEventListener('click', onSortClick);
  list.addEventListener('dragstart', onDragStart);
  list.addEventListener('dragover', onDragOver);
  list.addEventListener('drop', onDrop);
  list.addEventListener('dragend', onDragEnd);
  if (typeof window !== 'undefined') {
    window.addEventListener('desk:watchlist-changed', render);
    window.addEventListener('storage', onStorage);
  }

  render();

  return {
    refresh: () => {
      render();
      return refreshQuotes({ force: true });
    },
    setActive,
    setVisible,
    destroy() {
      destroyed = true;
      if (pollTimer != null) clearTimeout(pollTimer);
      pollTimer = null;
      quoteAbort?.abort?.();
      searchAbort?.abort?.();
      if (searchTimer != null) clearTimeout(searchTimer);
      list.removeEventListener('click', onListClick);
      list.removeEventListener('keydown', onListKeyDown);
      refreshBtn.removeEventListener('click', onRefreshClick);
      searchInput.removeEventListener('input', onSearchInput);
      searchInput.removeEventListener('keydown', onSearchKeyDown);
      searchResults.removeEventListener('click', onSearchResultsClick);
      searchResults.removeEventListener('keydown', onSearchResultsKeyDown);
      sortBar.removeEventListener('click', onSortClick);
      list.removeEventListener('dragstart', onDragStart);
      list.removeEventListener('dragover', onDragOver);
      list.removeEventListener('drop', onDrop);
      list.removeEventListener('dragend', onDragEnd);
      if (typeof window !== 'undefined') {
        window.removeEventListener('desk:watchlist-changed', render);
        window.removeEventListener('storage', onStorage);
      }
      container.replaceChildren();
    },
  };
}
