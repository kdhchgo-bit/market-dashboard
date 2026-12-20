const timeFmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const STYLE_ATTR = 'data-journal-panel-style';
const JOURNAL_CSS = `
.journal-panel{display:flex;flex-direction:column;gap:8px;padding:8px 12px 12px;box-sizing:border-box}
.journal-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.journal-head-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.journal-head-actions button,.journal-date{height:28px;font-size:12px}
.journal-date{padding:0 8px;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-sm,4px);background:var(--canvas,#11151c);color:var(--text,#e8edf5)}
.journal-compose-toggle[aria-expanded="true"]{border-color:var(--accent-border,var(--accent,#2962ff));background:var(--accent-soft,rgba(41,98,255,0.16));color:var(--accent-text,var(--text,#e8edf5))}
.journal-compose{display:flex;flex-direction:column;flex:0 1 auto;min-height:0;max-height:100%;overflow-y:auto;gap:8px;padding:10px;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-md,6px);background:var(--surface,#171e28)}
.journal-compose[hidden]{display:none}
.journal-compose-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.journal-compose-field{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--muted,#aeb9c8);min-width:0}
.journal-compose-field input,.journal-compose-field select,.journal-compose-field textarea{padding:4px 8px;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-sm,4px);background:var(--canvas,#11151c);color:var(--text,#e8edf5);font-size:12px;min-width:0}
.journal-compose-field input,.journal-compose-field select{min-height:28px}
.journal-compose-field [aria-invalid="true"]{border-color:var(--ui-bad-border,#b42345)}
.journal-compose-field textarea{min-height:48px;resize:vertical}
.journal-compose-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.journal-panel :is(button,input,select,textarea):focus-visible{outline:2px solid var(--accent,#2962ff);outline-offset:-1px}
.journal-panel button:disabled{cursor:not-allowed;opacity:0.55}
.journal-field[data-side="long"] .journal-value{color:var(--ui-ok-text,#5fd3c0);font-weight:600}
.journal-field[data-side="short"] .journal-value{color:var(--ui-bad-text,#ff9db0);font-weight:600}
.journal-field[data-quality="ok"] .journal-value{color:var(--ui-ok-text,#5fd3c0)}
.journal-field[data-quality="stale"] .journal-value,.journal-field[data-quality="degraded"] .journal-value{color:var(--ui-warn-text,#f7bf69)}
.journal-field[data-quality="error"] .journal-value{color:var(--ui-bad-text,#ff9db0)}
`;

const QUALITY_LABELS = Object.freeze({
  realtime: '실시간',
  delayed: '지연',
  sample: '표본',
  unavailable: '수신 불가',
});

const SIDE_LABELS = Object.freeze({
  long: '롱 (매수)',
  short: '숏 (매도)',
  '-': '-',
});

function ensureStyle(doc) {
  if (!doc?.head) return null;
  let styleEl = doc.head.querySelector?.(`style[${STYLE_ATTR}]`) || null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.setAttribute(STYLE_ATTR, '0');
    styleEl.textContent = JOURNAL_CSS;
    doc.head.appendChild(styleEl);
  }
  const count = Number(styleEl.getAttribute(STYLE_ATTR) || '0') + 1;
  styleEl.setAttribute(STYLE_ATTR, String(count));
  return styleEl;
}

function releaseStyle(styleEl) {
  if (!styleEl) return;
  const count = Number(styleEl.getAttribute(STYLE_ATTR) || '1') - 1;
  if (count <= 0) {
    styleEl.remove?.();
  } else {
    styleEl.setAttribute(STYLE_ATTR, String(count));
  }
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function formatTime(t) {
  if (t == null || t === '') return '-';
  if (typeof t === 'number' && Number.isFinite(t)) {
    const ms = t < 1e12 ? t * 1000 : t;
    return timeFmt.format(new Date(ms));
  }
  const parsed = Date.parse(String(t));
  return Number.isFinite(parsed) ? timeFmt.format(new Date(parsed)) : String(t);
}

function formatConfidence(value) {
  if (value == null || value === '') return '-';
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value >= 0 && value <= 1 ? `${Math.round(value * 100)}%` : String(value);
  }
  return String(value);
}

function formatText(value) {
  if (value == null || value === '') return '-';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function extractQualityMode(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return typeof value.mode === 'string' ? value.mode : '';
  }
  return value == null ? '' : String(value);
}

function formatQuality(value) {
  const raw = extractQualityMode(value).trim();
  if (!raw) return '-';
  const key = raw.toLowerCase();
  return QUALITY_LABELS[key] ?? raw;
}

function formatSide(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '-';
  return SIDE_LABELS[raw.toLowerCase()] ?? raw;
}

function normalizeEntries(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.entries)) return res.entries;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.rows)) return res.rows;
  return [];
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function normalizeSide(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'long' || raw === 'buy' || raw === '매수' || raw === '롱') return 'long';
  if (raw === 'short' || raw === 'sell' || raw === '매도' || raw === '숏') return 'short';
  return raw ? 'neutral' : '';
}

function normalizeQuality(value) {
  const raw = extractQualityMode(value).trim().toLowerCase();
  if (raw.includes('err') || raw.includes('fail') || raw.includes('unavail') || raw.includes('오류') || raw.includes('불가')) return 'error';
  if (raw.includes('stale') || raw.includes('delay') || raw.includes('지연')) return 'stale';
  if (raw.includes('degrad') || raw.includes('warn') || raw.includes('sample') || raw.includes('부분') || raw.includes('표본')) return 'degraded';
  return raw ? 'ok' : '';
}

function makeField(label, value, attrs) {
  const row = el('div', 'journal-field');
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v) row.setAttribute(k, v);
    }
  }
  row.append(
    el('span', 'journal-label', label),
    el('span', 'journal-value', formatText(value)),
  );
  return row;
}

function renderEntry(entry) {
  const item = el('article', 'journal-entry');

  const head = el('div', 'journal-entry-head');
  head.append(
    el('strong', 'journal-symbol', formatText(entry?.symbol)),
    el('span', 'journal-time', formatTime(entry?.t)),
  );
  item.append(head);

  const meta = el('div', 'journal-meta');
  meta.append(
    makeField('판단', entry?.view),
    makeField('방향', formatSide(entry?.side), { 'data-side': normalizeSide(entry?.side) }),
    makeField('신뢰도', formatConfidence(entry?.confidence)),
    makeField('품질', formatQuality(entry?.data_quality), { 'data-quality': normalizeQuality(entry?.data_quality) }),
  );
  item.append(meta);

  const reasonsWrap = el('div', 'journal-reasons');
  reasonsWrap.append(el('span', 'journal-label', '근거'));
  const reasons = Array.isArray(entry?.reasons)
    ? entry.reasons.filter(r => r != null && r !== '')
    : entry?.reasons != null && entry?.reasons !== ''
      ? [entry.reasons]
      : [];
  if (reasons.length) {
    const ul = el('ul', 'journal-reason-list');
    for (const reason of reasons) {
      ul.append(el('li', '', formatText(reason)));
    }
    reasonsWrap.append(ul);
  } else {
    reasonsWrap.append(el('span', 'journal-value', '-'));
  }
  item.append(reasonsWrap);

  item.append(makeField('무효화', entry?.invalidation));
  return item;
}

function makeSelectOption(value, label) {
  const opt = document.createElement('option');
  opt.value = value;
  opt.textContent = label;
  return opt;
}

function csvCell(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function mountJournal(container, { callApp, onStatus } = {}) {
  if (!container) {
    return { refresh: async () => [], destroy() {} };
  }

  const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const styleEl = ensureStyle(doc);

  let destroyed = false;
  let requestId = 0;
  let saving = false;
  let currentEntries = [];
  let exportUrl = null;
  let exportTimer = null;

  container.classList.add('journal-panel');
  container.replaceChildren();

  const header = el('div', 'editor-head journal-head');
  const title = el('h2', 'journal-title', '5분 판단 저널');
  const actions = el('div', 'journal-head-actions');

  const dateInput = el('input', 'journal-date');
  dateInput.type = 'date';
  let defaultDate = todayIsoDate();
  dateInput.value = defaultDate;
  dateInput.setAttribute('aria-label', '저널 조회 날짜');
  dateInput.title = '조회할 저널 날짜를 선택합니다.';

  const composeToggleBtn = el('button', 'journal-compose-toggle', '기록 추가');
  composeToggleBtn.type = 'button';
  composeToggleBtn.setAttribute('aria-expanded', 'false');
  composeToggleBtn.title = '새 5분 판단 저널을 작성합니다.';

  const exportBtn = el('button', 'journal-export', 'CSV 내보내기');
  exportBtn.type = 'button';
  exportBtn.disabled = true;
  exportBtn.title = '내보낼 저널 기록이 없습니다.';

  const refreshBtn = el('button', 'journal-refresh', '새로고침');
  refreshBtn.type = 'button';
  refreshBtn.title = '선택한 날짜의 저널을 다시 불러옵니다.';

  actions.append(dateInput, composeToggleBtn, exportBtn, refreshBtn);
  header.append(title, actions);

  // Compose form for journal.append
  const composeForm = el('form', 'journal-compose');
  composeForm.hidden = true;
  composeForm.setAttribute('aria-label', '판단 저널 기록 작성');

  const grid = el('div', 'journal-compose-grid');

  const symbolLabel = el('label', 'journal-compose-field');
  symbolLabel.append(el('span', '', '종목'));
  const symbolInput = el('input');
  symbolInput.type = 'text';
  symbolInput.name = 'symbol';
  symbolInput.placeholder = '예: BTCUSDT, 005930, AAPL';
  symbolInput.setAttribute('data-journal-input', 'symbol');
  symbolLabel.append(symbolInput);

  const viewLabel = el('label', 'journal-compose-field');
  viewLabel.append(el('span', '', '판단'));
  const viewSelect = el('select');
  viewSelect.name = 'view';
  viewSelect.setAttribute('data-journal-input', 'view');
  for (const v of ['관망', '진입 후보', '청산 후보']) {
    viewSelect.append(makeSelectOption(v, v));
  }
  viewLabel.append(viewSelect);

  const sideLabel = el('label', 'journal-compose-field');
  sideLabel.append(el('span', '', '방향'));
  const sideSelect = el('select');
  sideSelect.name = 'side';
  sideSelect.setAttribute('data-journal-input', 'side');
  sideSelect.append(
    makeSelectOption('-', '- (중립)'),
    makeSelectOption('long', '롱 (매수)'),
    makeSelectOption('short', '숏 (매도)'),
  );
  sideLabel.append(sideSelect);

  const confLabel = el('label', 'journal-compose-field');
  confLabel.append(el('span', '', '신뢰도 (0~100%)'));
  const confInput = el('input');
  confInput.type = 'number';
  confInput.name = 'confidence';
  confInput.min = '0';
  confInput.max = '100';
  confInput.step = '5';
  confInput.value = '70';
  confInput.setAttribute('data-journal-input', 'confidence');
  confLabel.append(confInput);

  const qualityLabel = el('label', 'journal-compose-field');
  qualityLabel.append(el('span', '', '데이터 품질'));
  const qualitySelect = el('select');
  qualitySelect.name = 'data_quality';
  qualitySelect.setAttribute('data-journal-input', 'data_quality');
  qualitySelect.append(
    makeSelectOption('realtime', '실시간'),
    makeSelectOption('delayed', '지연'),
    makeSelectOption('sample', '표본'),
    makeSelectOption('unavailable', '수신 불가'),
  );
  qualityLabel.append(qualitySelect);

  grid.append(symbolLabel, viewLabel, sideLabel, confLabel, qualityLabel);

  const reasonsLabel = el('label', 'journal-compose-field');
  reasonsLabel.append(el('span', '', '근거 (줄바꿈으로 여러 항목 입력)'));
  const reasonsInput = el('textarea');
  reasonsInput.name = 'reasons';
  reasonsInput.placeholder = '예: 거래량 급증 및 주요 지지선 방어';
  reasonsInput.setAttribute('data-journal-input', 'reasons');
  reasonsLabel.append(reasonsInput);

  const invalidationLabel = el('label', 'journal-compose-field');
  invalidationLabel.append(el('span', '', '무효화 조건'));
  const invalidationInput = el('input');
  invalidationInput.type = 'text';
  invalidationInput.name = 'invalidation';
  invalidationInput.placeholder = '예: 직전 저점 이탈 시 관망 전환';
  invalidationInput.setAttribute('data-journal-input', 'invalidation');
  invalidationLabel.append(invalidationInput);

  const composeActions = el('div', 'journal-compose-actions');
  const cancelComposeBtn = el('button', '', '취소');
  cancelComposeBtn.type = 'button';
  const submitComposeBtn = el('button', 'primary journal-save', '저널 저장');
  submitComposeBtn.type = 'submit';
  submitComposeBtn.setAttribute('data-journal-save', '');
  submitComposeBtn.title = '작성한 판단 저널을 저장합니다.';
  composeActions.append(cancelComposeBtn, submitComposeBtn);

  composeForm.append(grid, reasonsLabel, invalidationLabel, composeActions);

  const statusEl = el('p', 'journal-status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  const listEl = el('div', 'journal-list');
  const emptyEl = el('p', 'journal-empty', '기록된 5분 판단 저널이 없습니다. 상단 [기록 추가]로 새 판단을 남기거나 날짜를 변경해 보세요.');
  const errorEl = el('p', 'journal-error', '저널을 불러오지 못했습니다. 새로고침을 눌러 다시 시도하세요.');
  errorEl.setAttribute('role', 'alert');

  container.append(header, composeForm, statusEl, listEl);
  listEl.append(emptyEl);

  function setStatus(text, kind = 'info') {
    statusEl.textContent = text || '';
    if (statusEl.dataset) statusEl.dataset.kind = kind;
    if (typeof onStatus === 'function' && text) {
      onStatus(text);
    }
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

  function syncExportButton() {
    const hasEntries = currentEntries.length > 0;
    exportBtn.disabled = !hasEntries;
    exportBtn.title = hasEntries
      ? '현재 조회된 저널 기록을 CSV 파일로 내보냅니다.'
      : '내보낼 저널 기록이 없습니다.';
  }

  function clearValidationMarks() {
    symbolInput.removeAttribute('aria-invalid');
    reasonsInput.removeAttribute('aria-invalid');
    confInput.removeAttribute('aria-invalid');
  }

  function setComposeOpen(open, { restoreFocus = false } = {}) {
    composeForm.hidden = !open;
    composeToggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    composeToggleBtn.textContent = open ? '작성 닫기' : '기록 추가';
    composeToggleBtn.title = open ? '작성 양식을 닫습니다 (Esc).' : '새 5분 판단 저널을 작성합니다.';
    clearValidationMarks();
    if (open) {
      symbolInput.focus?.();
    } else if (restoreFocus) {
      composeToggleBtn.focus?.();
    }
  }

  if (typeof callApp !== 'function') {
    composeToggleBtn.disabled = true;
    composeToggleBtn.title = '저널 연결이 준비되지 않아 기록을 추가할 수 없습니다.';
    refreshBtn.disabled = true;
    refreshBtn.title = '저널 연결이 준비되지 않아 조회할 수 없습니다.';
    dateInput.disabled = true;
    dateInput.title = '저널 연결이 준비되지 않아 날짜를 변경할 수 없습니다.';
  }

  async function refresh() {
    if (destroyed) return [];
    if (typeof callApp !== 'function') {
      currentEntries = [];
      syncExportButton();
      errorEl.textContent = '저널 조회 연결이 준비되지 않았습니다. 앱 연결 상태를 확인한 뒤 다시 시도하세요.';
      listEl.replaceChildren(errorEl);
      setStatus('저널 조회 기능을 사용할 수 없습니다.', 'error');
      return [];
    }

    // 오늘을 보던 중 날짜가 넘어가면 새 오늘로 옮긴다. 직접 고른 날짜는 유지한다.
    const today = todayIsoDate();
    if (dateInput.value === defaultDate) dateInput.value = today;
    defaultDate = today;

    const seq = ++requestId;
    refreshBtn.disabled = true;
    refreshBtn.title = '저널을 불러오는 중입니다.';
    listEl.setAttribute('aria-busy', 'true');
    setStatus('불러오는 중...', 'loading');

    const selectedDate = String(dateInput.value || '').trim();
    const params = selectedDate && selectedDate !== todayIsoDate()
      ? { date: selectedDate, limit: 100 }
      : { limit: 100 };

    try {
      const res = await callApp('journal.read', params);
      if (destroyed || seq !== requestId) return [];

      const entries = normalizeEntries(res);
      currentEntries = entries;
      syncExportButton();
      if (!entries.length) {
        listEl.replaceChildren(emptyEl);
        setStatus('기록된 5분 판단 저널이 없습니다.', 'empty');
        return [];
      }

      const frag = document.createDocumentFragment();
      for (const entry of entries) {
        frag.append(renderEntry(entry));
      }
      listEl.replaceChildren(frag);
      setStatus(`${entries.length}건 표시`, 'ok');
      return entries;
    } catch (err) {
      if (destroyed || seq !== requestId) return [];
      currentEntries = [];
      syncExportButton();
      errorEl.textContent = err?.message ? `저널 조회 실패: ${err.message}` : '저널을 불러오지 못했습니다. 새로고침을 눌러 다시 시도하세요.';
      listEl.replaceChildren(errorEl);
      setStatus(err?.message ? `조회 실패: ${err.message}` : '저널을 불러오지 못했습니다.', 'error');
      return [];
    } finally {
      if (!destroyed && seq === requestId) {
        refreshBtn.disabled = false;
        refreshBtn.title = '선택한 날짜의 저널을 다시 불러옵니다.';
        listEl.setAttribute('aria-busy', 'false');
      }
    }
  }

  async function handleComposeSubmit(event) {
    event.preventDefault();
    if (destroyed || saving) return;
    if (typeof callApp !== 'function') {
      setStatus('저널 저장 기능을 사용할 수 없습니다.', 'error');
      return;
    }

    clearValidationMarks();
    const symbol = String(symbolInput.value || '').trim();
    if (!symbol) {
      symbolInput.setAttribute('aria-invalid', 'true');
      setStatus('종목 코드를 입력하세요.', 'error');
      symbolInput.focus?.();
      return;
    }

    const reasons = String(reasonsInput.value || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
    if (!reasons.length) {
      reasonsInput.setAttribute('aria-invalid', 'true');
      setStatus('판단 근거를 1개 이상 입력하세요.', 'error');
      reasonsInput.focus?.();
      return;
    }

    const rawConf = Number(confInput.value);
    if (!Number.isFinite(rawConf) || rawConf < 0 || rawConf > 100) {
      confInput.setAttribute('aria-invalid', 'true');
      setStatus('신뢰도는 0~100 사이 숫자로 입력하세요.', 'error');
      confInput.focus?.();
      return;
    }
    const confidence = Number((rawConf / 100).toFixed(4));

    const entry = {
      symbol,
      view: viewSelect.value || '관망',
      side: sideSelect.value || '-',
      reasons,
      invalidation: String(invalidationInput.value || '').trim(),
      confidence,
      data_quality: qualitySelect.value || 'realtime',
    };

    saving = true;
    submitComposeBtn.disabled = true;
    submitComposeBtn.title = '저널을 저장하는 중입니다.';
    setStatus('저널 저장 중...', 'loading');

    try {
      await callApp('journal.append', entry);
      if (destroyed) return;
      reasonsInput.value = '';
      invalidationInput.value = '';
      dateInput.value = todayIsoDate();
      setComposeOpen(false);
      await refresh();
      if (!destroyed) {
        setStatus(`${symbol} 저널을 저장했습니다.`, 'ok');
      }
    } catch (err) {
      if (!destroyed) {
        setStatus(err?.message ? `저널 저장 실패: ${err.message}` : '저널을 저장하지 못했습니다.', 'error');
      }
    } finally {
      if (!destroyed) {
        saving = false;
        submitComposeBtn.disabled = false;
        submitComposeBtn.title = '작성한 판단 저널을 저장합니다.';
      }
    }
  }

  function handleExportClick() {
    if (destroyed || !currentEntries.length) return;
    if (typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
      setStatus('이 환경에서는 CSV 내보내기를 지원하지 않습니다.', 'error');
      return;
    }
    const rows = [
      ['시각', '종목', '판단', '방향', '신뢰도', '데이터 품질', '근거', '무효화 조건'].map(csvCell).join(','),
    ];
    for (const entry of currentEntries) {
      const reasonsText = Array.isArray(entry?.reasons)
        ? entry.reasons.filter(r => r != null && r !== '').join(' / ')
        : formatText(entry?.reasons);
      rows.push([
        formatTime(entry?.t),
        formatText(entry?.symbol),
        formatText(entry?.view),
        formatSide(entry?.side),
        formatConfidence(entry?.confidence),
        formatQuality(entry?.data_quality),
        reasonsText || '-',
        formatText(entry?.invalidation),
      ].map(csvCell).join(','));
    }
    try {
      clearExportHandle();
      const blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8' });
      exportUrl = URL.createObjectURL(blob);
      const link = doc.createElement('a');
      link.href = exportUrl;
      const dateStr = String(dateInput.value || todayIsoDate()).replace(/[^0-9-]+/g, '');
      link.download = `trading-journal-${dateStr || todayIsoDate()}.csv`;
      link.click?.();
      exportTimer = setTimeout(() => { clearExportHandle(); }, 1000);
      setStatus(`${currentEntries.length}건의 저널을 CSV 파일로 내보냈습니다.`, 'ok');
    } catch (err) {
      clearExportHandle();
      setStatus(err?.message ? `저널 내보내기 실패: ${err.message}` : '저널을 내보내지 못했습니다.', 'error');
    }
  }

  const onRefreshClick = () => {
    void refresh();
  };
  const onDateChange = () => {
    void refresh();
  };
  const onComposeToggle = () => {
    setComposeOpen(composeForm.hidden);
  };
  const onComposeCancel = () => {
    setComposeOpen(false, { restoreFocus: true });
  };
  const onComposeKeydown = event => {
    if (event.key === 'Escape' && !composeForm.hidden) {
      event.preventDefault?.();
      event.stopPropagation?.();
      setComposeOpen(false, { restoreFocus: true });
    }
  };
  const onClearInvalid = event => {
    event?.target?.removeAttribute?.('aria-invalid');
  };

  refreshBtn.addEventListener('click', onRefreshClick);
  exportBtn.addEventListener('click', handleExportClick);
  dateInput.addEventListener('change', onDateChange);
  composeToggleBtn.addEventListener('click', onComposeToggle);
  cancelComposeBtn.addEventListener('click', onComposeCancel);
  composeForm.addEventListener('submit', handleComposeSubmit);
  composeForm.addEventListener('keydown', onComposeKeydown);
  symbolInput.addEventListener('input', onClearInvalid);
  reasonsInput.addEventListener('input', onClearInvalid);
  confInput.addEventListener('input', onClearInvalid);

  return {
    refresh,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearExportHandle();
      refreshBtn.removeEventListener('click', onRefreshClick);
      exportBtn.removeEventListener('click', handleExportClick);
      dateInput.removeEventListener('change', onDateChange);
      composeToggleBtn.removeEventListener('click', onComposeToggle);
      cancelComposeBtn.removeEventListener('click', onComposeCancel);
      composeForm.removeEventListener('submit', handleComposeSubmit);
      composeForm.removeEventListener('keydown', onComposeKeydown);
      symbolInput.removeEventListener('input', onClearInvalid);
      reasonsInput.removeEventListener('input', onClearInvalid);
      confInput.removeEventListener('input', onClearInvalid);
      container.replaceChildren();
      container.classList.remove('journal-panel');
      releaseStyle(styleEl);
    },
  };
}
