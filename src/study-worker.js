import { pineInput, runBacktest } from './strategy-engine.js';
import { createSecurityProvider } from './pine-security.js';

const BLOCKED_GLOBALS = [
  'fetch',
  'WebSocket',
  'WebSocketStream',
  'EventSource',
  'XMLHttpRequest',
  'importScripts',
  'Worker',
  'SharedWorker',
  'indexedDB',
  'caches',
  'BroadcastChannel',
  'WebTransport',
  'RTCPeerConnection',
];

const BLOCKED_NAVIGATOR_PROPS = ['storage', 'locks', 'sendBeacon'];

function lockProperty(target, name) {
  try {
    Object.defineProperty(target, name, {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch {}
}

function lockProperties(target, names, { defineOnRoot = false } = {}) {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return;
  if (defineOnRoot) {
    for (const name of names) lockProperty(target, name);
  }
  let proto = Object.getPrototypeOf(target);
  while (proto) {
    for (const name of names) {
      try {
        if (Object.getOwnPropertyDescriptor(proto, name)) {
          lockProperty(proto, name);
        }
      } catch {}
    }
    proto = Object.getPrototypeOf(proto);
  }
}

lockProperties(globalThis, BLOCKED_GLOBALS, { defineOnRoot: true });
if (typeof navigator !== 'undefined') {
  lockProperties(navigator, BLOCKED_NAVIGATOR_PROPS, { defineOnRoot: true });
}

const postReply = self.postMessage.bind(self);
lockProperties(self, ['postMessage'], { defineOnRoot: true });

const pendingSecurityRequests = new Map();
let securityRequestSeq = 0;
const MAX_REMOTE_SECURITY_FETCHES = 8;
const SECURITY_FETCH_TIMEOUT_MS = 3500;

function createRemoteBarsRequester() {
  let fetchCount = 0;
  return (req) => new Promise((resolve) => {
    if (fetchCount >= MAX_REMOTE_SECURITY_FETCHES) {
      resolve({ bars: [], error: `외부 종목·주기 조회 한도(${MAX_REMOTE_SECURITY_FETCHES}건) 초과` });
      return;
    }
    fetchCount += 1;
    const requestId = `sec_${++securityRequestSeq}`;
    const timer = setTimeout(() => {
      pendingSecurityRequests.delete(requestId);
      resolve({ bars: [], error: '외부 종목·주기 조회 시간 초과' });
    }, SECURITY_FETCH_TIMEOUT_MS);
    pendingSecurityRequests.set(requestId, (payload) => {
      clearTimeout(timer);
      resolve(payload ?? { bars: [] });
    });
    postReply({ type: 'security-request', requestId, ...req });
  });
}

const pineVersionPattern = /^\s*\/\/@version\s*=\s*([5-9]|\d{2,})\b/m;
const MAX_CODE_CHARS = 250000;
const MAX_PINE_BARS = 10000;
const MAX_DRAWINGS_PER_TYPE = 500;
const MAX_TABLES = 20;

function normalize(values, bars) {
  if (!Array.isArray(values) || values.length !== bars.length) {
    throw new Error('JavaScript 지표는 캔들 수와 같은 길이의 배열을 반환해야 합니다.');
  }
  return values.map((value, index) => Number.isFinite(value)
    ? { time: bars[index].time, value }
    : { time: bars[index].time });
}

const INDICATOR_META_KEYS = ['title', 'shorttitle', 'overlay', 'format', 'precision', 'scale'];
const COLOR_OPTION_KEYS = [
  'color',
  'textcolor',
  'top_color',
  'bottom_color',
  'colorup',
  'colordown',
  'wickcolor',
  'bordercolor',
];

const DRAWING_PLOT_META = {
  __lines__: { style: 'drawing_line', title: '라인' },
  __labels__: { style: 'label', title: '라벨' },
  __boxes__: { style: 'drawing_box', title: '박스' },
  __linefills__: { style: 'linefill', title: '라인필' },
  __polylines__: { style: 'drawing_polyline', title: '폴리라인' },
  __tables__: { style: 'table', title: '테이블' },
};

const UNSUPPORTED_REQUEST_LABELS = {
  'request.dividends': '배당 데이터(request.dividends)',
  'request.earnings': '실적 데이터(request.earnings)',
  'request.financial': '재무제표(request.financial)',
  'request.splits': '액면분할(request.splits)',
  'request.quandl': '외부 데이터(request.quandl)',
  'request.economic': '거시경제 지표(request.economic)',
  'request.seed': '외부 시드 데이터(request.seed)',
  'request.currency_rate': '환율 데이터(request.currency_rate)',
  'request.footprint': '풋프린트 데이터(request.footprint)',
};

function sanitizeColor(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'na' || lower === 'nan' || lower === 'null' || lower === 'undefined') return null;
  return trimmed;
}

function extractIndicatorMeta(indicator) {
  if (!indicator || typeof indicator !== 'object') return null;
  const meta = {};
  for (const key of INDICATOR_META_KEYS) {
    if (indicator[key] !== undefined) {
      meta[key] = indicator[key];
    }
  }
  return meta;
}

function normalizePlotRef(ref) {
  if (typeof ref === 'string') return ref;
  if (ref && typeof ref === 'object') {
    return ref.title ?? ref.options?.title ?? ref.name ?? ref.id ?? '';
  }
  return '';
}

function normalizeRichOptions(rawOptions) {
  if (!rawOptions || typeof rawOptions !== 'object') return {};
  const options = { ...rawOptions };
  for (const key of COLOR_OPTION_KEYS) {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      const valid = sanitizeColor(options[key]);
      if (valid) {
        options[key] = valid;
      } else {
        delete options[key];
      }
    }
  }
  if (options.style === 'fill') {
    options.plot1 = normalizePlotRef(options.plot1);
    options.plot2 = normalizePlotRef(options.plot2);
  }
  return options;
}

function hydrateFillPoints(richPlots) {
  const byRef = new Map();
  for (const plot of richPlots) {
    if (!plot || plot.options?.style === 'fill' || !Array.isArray(plot.points)) continue;
    const timeMap = new Map();
    for (const pt of plot.points) {
      if (Number.isFinite(pt.value)) {
        timeMap.set(pt.time, pt.value);
      }
    }
    const price = Number.isFinite(plot.options?.price) ? plot.options.price : null;
    const entry = { timeMap, price };
    if (plot.name) byRef.set(plot.name, entry);
    if (plot.title) byRef.set(plot.title, entry);
  }

  for (const plot of richPlots) {
    if (plot.options?.style !== 'fill') continue;
    const p1 = byRef.get(plot.options.plot1);
    const p2 = byRef.get(plot.options.plot2);
    if (!p1 || !p2) continue;
    for (const pt of plot.points) {
      if (Array.isArray(pt.value)) continue;
      const v1 = p1.timeMap.get(pt.time) ?? p1.price;
      const v2 = p2.timeMap.get(pt.time) ?? p2.price;
      if (Number.isFinite(v1) || Number.isFinite(v2)) {
        pt.value = [Number.isFinite(v1) ? v1 : null, Number.isFinite(v2) ? v2 : null];
      }
    }
  }
}

function extractDrawingItems(plot) {
  if (!plot || !Array.isArray(plot.data)) return [];
  for (let i = plot.data.length - 1; i >= 0; i -= 1) {
    const val = plot.data[i]?.value;
    if (Array.isArray(val)) {
      return val.filter(item => item && typeof item === 'object' && item._deleted !== true);
    }
  }
  return [];
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripCommentsAndStrings(line) {
  let out = '';
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\' && i + 1 < line.length) {
        out += '  ';
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      out += ' ';
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') {
      break;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

function stripCommentsPreserveStrings(line) {
  let out = '';
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < line.length) {
        out += line[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') {
      break;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function normalizeSymbolCore(sym) {
  const s = String(sym ?? '').trim().toUpperCase();
  if (!s) return '';
  const colonIdx = s.lastIndexOf(':');
  return colonIdx >= 0 ? s.slice(colonIdx + 1) : s;
}

function scanUnsupportedFeatures(code, currentSymbol) {
  if (typeof code !== 'string' || !code) return [];
  const warnings = [];
  const seen = new Set();
  const lines = code.split(/\r?\n/);
  const curCore = normalizeSymbolCore(currentSymbol);
  const curFull = String(currentSymbol ?? '').trim().toUpperCase();
  let hasIndicatorDecl = false;
  let strategyDeclLine = null;

  const pushWarning = (key, entry) => {
    if (seen.has(key)) return;
    seen.add(key);
    warnings.push(entry);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const noComments = stripCommentsPreserveStrings(lines[i]);
    const stripped = stripCommentsAndStrings(lines[i]);

    if (/\bindicator\s*\(/.test(stripped)) {
      hasIndicatorDecl = true;
    }
    if (strategyDeclLine === null && /\bstrategy\s*\(/.test(stripped)) {
      strategyDeclLine = lineNo;
    }

    // request.security / request.security_lower_tf are validated at runtime by createSecurityProvider.
  }

  if (strategyDeclLine !== null && !hasIndicatorDecl) {
    pushWarning('strategy_in_indicator_mode', {
      code: 'strategy_in_indicator_mode',
      feature: 'strategy()',
      message: 'strategy() 스크립트가 지표 모드로 실행되어 주문·손익은 계산되지 않습니다. 전략 백테스트 탭을 이용해 주세요.',
      line: strategyDeclLine,
    });
  }

  return warnings;
}

function normalizeRuntimeWarnings(contextWarnings, existingWarnings = []) {
  const merged = [...existingWarnings];
  const seen = new Set(merged.map(w => `${w.code}:${w.feature}`));

  for (const w of Array.isArray(contextWarnings) ? contextWarnings : []) {
    if (!w || typeof w !== 'object') continue;
    const method = typeof w.method === 'string' && w.method.trim() ? w.method.trim() : '';
    const rawMsg = typeof w.message === 'string' ? w.message.trim() : String(w);
    const key = method ? `runtime:${method}` : `runtime:${rawMsg}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (method && UNSUPPORTED_REQUEST_LABELS[method]) {
      merged.push({
        code: 'unsupported_request',
        feature: method,
        message: `${UNSUPPORTED_REQUEST_LABELS[method]}는 로컬 차트 환경에서 지원되지 않아 na를 반환했습니다.`,
      });
      continue;
    }
    const notSupportedMatch = /^([A-Za-z_][A-Za-z0-9_.]*)\(\)\s+is not supported/i.exec(rawMsg);
    if (notSupportedMatch) {
      const fnName = notSupportedMatch[1];
      merged.push({
        code: 'unsupported_builtin',
        feature: fnName,
        message: `${fnName}()는 현재 Pine 실행기에서 지원되지 않아 na/무시 처리되었습니다.`,
      });
      continue;
    }
    merged.push({
      code: 'runtime_warning',
      feature: method || '런타임 경고',
      message: rawMsg,
    });
  }

  return merged;
}

function findFirstLoopInCode(code) {
  if (typeof code !== 'string' || !code) return null;
  const lines = code.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const cleaned = stripCommentsAndStrings(lines[i]);
    const match = /\b(while|for)\b/.exec(cleaned);
    if (match) {
      return { line: i + 1, column: match.index + 1 };
    }
  }
  return null;
}

function translatePineErrorDetail(detail) {
  const text = String(detail ?? '').trim();
  if (!text) return '알 수 없는 오류가 발생했습니다.';
  if (/[가-힣]/.test(text)) return text;

  const eofMatch = /Unexpected token EOF\b/i.exec(text);
  if (eofMatch) {
    return '코드가 예상치 못하게 끝났습니다(닫히지 않은 괄호나 식을 확인하세요).';
  }
  const unexpTokMatch = /Unexpected token\s+([^\s]+(?:\s+['"][^'"]*['"])?)/i.exec(text);
  if (unexpTokMatch) {
    return `예상치 못한 토큰(${unexpTokMatch[1]})입니다.`;
  }
  const expectedMatch = /Expected\s+(.+?)(?:\s+at\s+\d+:\d+|\s+but\s+|$)/i.exec(text);
  if (expectedMatch) {
    return `구문에 ${expectedMatch[1].trim()}이(가) 필요합니다.`;
  }
  const undeclaredMatch = /Undeclared identifier\s+["']([^"']+)["']/i.exec(text);
  if (undeclaredMatch) {
    return `선언되지 않은 식별자 "${undeclaredMatch[1]}"입니다. 변수·함수 이름을 확인하세요.`;
  }
  if (/Loop exceeded maximum iterations/i.test(text)) {
    return '반복문이 최대 허용 횟수를 초과해 중단되었습니다(무한 루프 방지).';
  }
  const notFnMatch = /([A-Za-z_$][A-Za-z0-9_$.]*)\s+is not a function/i.exec(text);
  if (notFnMatch) {
    return `"${notFnMatch[1]}"은(는) 함수가 아니거나 현재 실행기에서 지원되지 않습니다.`;
  }
  const notDefMatch = /([A-Za-z_$][A-Za-z0-9_$.]*)\s+is not defined/i.exec(text);
  if (notDefMatch) {
    return `정의되지 않은 식별자 "${notDefMatch[1]}"입니다.`;
  }
  const nullReadMatch = /Cannot read properties of (undefined|null)(?:\s*\(reading ['"]([^'"]+)['"]\))?/i.exec(text);
  if (nullReadMatch) {
    const prop = nullReadMatch[2];
    return prop
      ? `값이 비어 있어 속성 "${prop}"을(를) 읽을 수 없습니다.`
      : '값이 비어 있어 속성을 읽을 수 없습니다.';
  }
  if (/Maximum call stack size exceeded/i.test(text)) {
    return '재귀 호출 한도를 초과했습니다(무한 재귀 방지).';
  }
  if (/Unexpected end of input/i.test(text)) {
    return '코드가 완전히 닫히지 않고 끝났습니다.';
  }
  const unexpCharMatch = /Unexpected character\s+(['"][^'"]*['"]|\S+)/i.exec(text);
  if (unexpCharMatch) {
    return `예상치 못한 문자(${unexpCharMatch[1]})입니다.`;
  }
  if (/Unterminated string/i.test(text)) {
    return '닫히지 않은 문자열 리터럴입니다. 따옴표 짝을 확인하세요.';
  }
  const redeclMatch = /Identifier\s+['"]([^'"]+)['"]\s+has already been declared/i.exec(text);
  if (redeclMatch) {
    return `식별자 "${redeclMatch[1]}"이(가) 이미 선언되었습니다. 값을 변경하려면 ':=' 연산자를 사용하세요.`;
  }
  if (/Assignment to constant variable/i.test(text)) {
    return '상수 변수에 값을 다시 대입할 수 없습니다.';
  }
  if (/Invalid left-hand side/i.test(text)) {
    return '대입 연산자 왼쪽에 올바른 변수 이름이 필요합니다.';
  }
  const tdzMatch = /Cannot access\s+['"]([^'"]+)['"]\s+before initialization/i.exec(text);
  if (tdzMatch) {
    return `변수 "${tdzMatch[1]}"이(가) 초기화되기 전에 참조되었습니다.`;
  }
  if (/Unexpected identifier/i.test(text)) {
    return '예상치 못한 식별자입니다. 구문이나 괄호를 확인하세요.';
  }
  if (/Invalid or unexpected token/i.test(text)) {
    return '잘못되거나 예상치 못한 토큰입니다.';
  }
  if (/is not iterable/i.test(text)) {
    return '반복(순회)할 수 없는 값입니다.';
  }
  const invalidTfMatch = /Invalid value of the 'timeframe' argument \('([^']*)'\)/i.exec(text);
  if (invalidTfMatch) {
    return `request.security 주기 인수('${invalidTfMatch[1]}')가 올바르지 않습니다.`;
  }
  const notLowerTfMatch = /Timeframe\s+([^\s]+)\s+is not lower than or equal to chart timeframe\s+([^\s]+)/i.exec(text);
  if (notLowerTfMatch) {
    return `request.security_lower_tf 주기(${notLowerTfMatch[1]})는 현재 차트 주기(${notLowerTfMatch[2]})보다 같거나 작아야 합니다.`;
  }
  return `실행 오류: ${text}`;
}

function formatFriendlyError(error, code) {
  const raw = error?.message || String(error);
  const importMatch = /imports\s+["']([^"']+)["']\s+but no import resolver/i.exec(raw);
  if (importMatch) {
    const lib = importMatch[1];
    const loc = findTokenInCode(code, 'import');
    return {
      message: `외부 라이브러리 import("${lib}")는 오프라인 샌드박스에서 불러올 수 없습니다. 필요한 함수 코드를 스크립트에 직접 포함해 주세요.`,
      line: loc?.line,
      column: loc?.column,
    };
  }
  if (/Loop exceeded maximum iterations/i.test(raw)) {
    const loc = findFirstLoopInCode(code);
    return {
      message: '반복문이 최대 허용 횟수를 초과해 중단되었습니다(무한 루프 방지).',
      line: loc?.line,
      column: loc?.column,
    };
  }
  const transpileMatch = /^Failed to transpile Pine Script(?: version (\d+))?:\s*(.+)$/i.exec(raw);
  if (transpileMatch) {
    const ver = transpileMatch[1] ? `Pine v${transpileMatch[1]} ` : 'Pine ';
    const loc = extractErrorLocation(error, code);
    const translated = translatePineErrorDetail(transpileMatch[2]);
    return {
      message: `${ver}구문 오류: ${translated}`,
      line: loc?.line,
      column: loc?.column,
    };
  }
  const translated = translatePineErrorDetail(raw);
  const loc = extractErrorLocation(error, code);
  if (error?.method && !translated.includes(error.method)) {
    return {
      message: `${error.method}() 실행 오류: ${translated}`,
      line: loc?.line,
      column: loc?.column,
    };
  }
  return {
    message: translated,
    line: loc?.line,
    column: loc?.column,
  };
}

function findTokenInCode(code, token) {
  if (typeof code !== 'string' || !token) return null;
  const lines = code.split(/\r?\n/);
  const pattern = new RegExp(`(?<![A-Za-z0-9_$.])${escapeRegExp(token)}(?![A-Za-z0-9_$])`);
  for (let i = 0; i < lines.length; i += 1) {
    const cleaned = stripCommentsAndStrings(lines[i]);
    const match = pattern.exec(cleaned);
    if (match) {
      return { line: i + 1, column: match.index + 1 };
    }
  }
  return null;
}

function extractErrorLocation(error, code) {
  const directLine = error?.line ?? error?.lineNumber ?? error?.loc?.line;
  const directCol = error?.column ?? error?.columnNumber ?? error?.loc?.column;
  if (Number.isFinite(Number(directLine)) && Number(directLine) > 0) {
    const loc = { line: Number(directLine) };
    if (Number.isFinite(Number(directCol)) && Number(directCol) > 0) {
      loc.column = Number(directCol);
    }
    return loc;
  }

  const message = error?.message || String(error);

  const atMatch = /\bat\s+(\d+):(\d+)\b/.exec(message);
  if (atMatch) {
    return { line: Number(atMatch[1]), column: Number(atMatch[2]) };
  }

  const lineColMatch = /\bline\s+(\d+)(?:\s*[,:]\s*(?:col(?:umn)?\s*)?(\d+))?/i.exec(message);
  if (lineColMatch) {
    const loc = { line: Number(lineColMatch[1]) };
    if (lineColMatch[2]) loc.column = Number(lineColMatch[2]);
    return loc;
  }

  const parenMatch = /\((\d+):(\d+)\)/.exec(message);
  if (parenMatch) {
    return { line: Number(parenMatch[1]), column: Number(parenMatch[2]) };
  }

  if (/\/\/@version/.test(message)) {
    return { line: 1, column: 1 };
  }

  if (typeof code === 'string' && code.length > 0) {
    const quotedMatch = /identifier\s+["']([A-Za-z_][A-Za-z0-9_.]*)["']/i.exec(message)
      ?? /\b([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s+is not (?:a function|defined)\b/.exec(message);
    if (quotedMatch?.[1]) {
      const found = findTokenInCode(code, quotedMatch[1]);
      if (found) return found;
    }
    if (/request\.security_lower_tf|not lower than or equal to chart timeframe/i.test(message)) {
      const found = findTokenInCode(code, 'request.security_lower_tf');
      if (found) return found;
    }
    if (/request\.security|Invalid value of the 'timeframe' argument/i.test(message)) {
      const found = findTokenInCode(code, 'request.security');
      if (found) return found;
    }
  }

  return null;
}

async function pinePlots(code, bars, symbol, interval, market, inputs, { securityData = null, allowSecurityFetch = false } = {}) {
  if (typeof code !== 'string' || !pineVersionPattern.test(code)) {
    throw new Error('//@version=5 이상의 Pine Script 코드를 입력하세요.');
  }
  if (code.length > MAX_CODE_CHARS) {
    throw new Error(`스크립트 코드가 너무 큽니다(최대 ${MAX_CODE_CHARS.toLocaleString()}자). 불필요한 코드를 줄여 주세요.`);
  }
  const codeLines = code.split(/\r?\n/);
  for (let i = 0; i < codeLines.length; i += 1) {
    const line = stripCommentsPreserveStrings(codeLines[i]);
    let quote = null;
    for (let j = 0; j < line.length; j += 1) {
      const ch = line[j];
      if (quote) {
        if (ch === '\\' && j + 1 < line.length) { j += 1; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === ',') {
        let k = j + 1;
        while (k < line.length && (line[k] === ' ' || line[k] === '\t')) k += 1;
        if (line[k] === ')') {
          const err = new Error('함수 호출의 쉼표(,) 뒤에 인수가 비어 있습니다.');
          err.line = i + 1;
          err.column = j + 1;
          throw err;
        }
      }
    }
  }
  const guardWarnings = [];
  let effectiveBars = Array.isArray(bars) ? bars : [];
  if (effectiveBars.length > MAX_PINE_BARS) {
    guardWarnings.push({
      code: 'bars_clamped',
      feature: 'bars',
      message: `입력 봉 수(${effectiveBars.length}봉)가 많아 화면 멈춤 방지를 위해 최근 ${MAX_PINE_BARS}봉만 계산했습니다.`,
    });
    effectiveBars = effectiveBars.slice(-MAX_PINE_BARS);
  }
  const { PineTS, Indicator } = await import('/vendor/pinets.mjs');
  const { period, bars: data } = pineInput(effectiveBars, interval, market);
  const providerWarnings = [];
  const provider = createSecurityProvider({
    bars: effectiveBars,
    chartBarsPine: data,
    symbol,
    interval,
    market,
    period,
    securityData,
    requestRemoteBars: allowSecurityFetch ? createRemoteBarsRequester() : null,
    onWarning: (w) => providerWarnings.push(w),
  });
  const hasInputs = inputs && typeof inputs === 'object' && !Array.isArray(inputs);
  const target = typeof Indicator === 'function'
    ? new Indicator(code, hasInputs ? inputs : undefined)
    : code;
  const context = await new PineTS(provider, provider.tickerId || symbol, period).run(target);

  let inputsMeta = [];
  if (typeof target?.getInputsMeta === 'function') {
    try {
      const meta = target.getInputsMeta();
      if (Array.isArray(meta)) inputsMeta = meta;
    } catch {}
  }
  const indicatorMeta = extractIndicatorMeta(context?.indicator);

  const byTime = new Set(effectiveBars.map(bar => bar.time));
  const legacyPlots = [];
  const richPlots = [];
  const drawingPlots = [];

  for (const [name, plot] of Object.entries(context.plots ?? {})) {
    if (!plot || !Array.isArray(plot.data)) continue;

    if (Object.prototype.hasOwnProperty.call(DRAWING_PLOT_META, name)) {
      let activeItems = extractDrawingItems(plot);
      const limit = name === '__tables__' ? MAX_TABLES : MAX_DRAWINGS_PER_TYPE;
      if (activeItems.length > limit) {
        const meta = DRAWING_PLOT_META[name];
        guardWarnings.push({
          code: 'drawings_clamped',
          feature: name,
          message: `${meta.title} 객체가 ${activeItems.length}개로 많아 화면 멈춤 방지를 위해 최근 ${limit}개만 표시합니다.`,
        });
        activeItems = activeItems.slice(-limit);
      }
      if (activeItems.length > 0) {
        const meta = DRAWING_PLOT_META[name];
        const normalizedOpts = normalizeRichOptions(plot.options);
        if (!normalizedOpts.style) normalizedOpts.style = meta.style;
        drawingPlots.push({
          name,
          title: meta.title,
          options: normalizedOpts,
          items: activeItems,
          points: [],
        });
      }
      continue;
    }

    if (name.startsWith('__')) continue;

    const legacyPoints = [];
    const richPoints = [];
    for (const point of plot.data) {
      const time = point.time / 1000;
      if (!byTime.has(time)) continue;
      legacyPoints.push(Number.isFinite(point.value) ? { time, value: point.value } : { time });

      const richPoint = { time };
      if (Number.isFinite(point.value) || typeof point.value === 'boolean') {
        richPoint.value = point.value;
      } else if (Array.isArray(point.value)) {
        richPoint.value = point.value.map(v => (Number.isFinite(v) ? v : null));
      }
      if (point.options && typeof point.options === 'object') {
        const ptOpts = { ...point.options };
        for (const colorKey of ['color', 'textcolor', 'wickcolor', 'bordercolor']) {
          if (Object.prototype.hasOwnProperty.call(point.options, colorKey)) {
            const validColor = sanitizeColor(point.options[colorKey]);
            if (colorKey === 'color') {
              richPoint.color = validColor;
              ptOpts.color = validColor;
            } else if (validColor) {
              richPoint[colorKey] = validColor;
              ptOpts[colorKey] = validColor;
            } else {
              delete ptOpts[colorKey];
            }
          }
        }
        if (Number.isFinite(point.options.offset)) richPoint.offset = point.options.offset;
        if (point.options.text != null) richPoint.text = String(point.options.text);
        richPoint.options = ptOpts;
      }
      richPoints.push(richPoint);
    }
    legacyPlots.push({ name, points: legacyPoints });
    if (richPlots.length < 32) {
      const normalizedOpts = normalizeRichOptions(plot.options);
      if (normalizedOpts.style === 'fill' && (!normalizedOpts.top_color || !normalizedOpts.bottom_color)) {
        for (let i = richPoints.length - 1; i >= 0; i -= 1) {
          const po = richPoints[i]?.options;
          if (!po) continue;
          const tc = sanitizeColor(po.top_color);
          const bc = sanitizeColor(po.bottom_color);
          if (tc && bc) {
            normalizedOpts.top_color = tc;
            normalizedOpts.bottom_color = bc;
            if (Number.isFinite(po.top_value)) normalizedOpts.top_value = po.top_value;
            if (Number.isFinite(po.bottom_value)) normalizedOpts.bottom_value = po.bottom_value;
            break;
          }
        }
      }
      richPlots.push({
        name,
        title: plot.title ?? name,
        options: normalizedOpts,
        points: richPoints,
      });
    }
  }

  hydrateFillPoints(richPlots);

  for (const drawingPlot of drawingPlots) {
    richPlots.push(drawingPlot);
  }

  const staticWarnings = [...guardWarnings, ...providerWarnings, ...scanUnsupportedFeatures(code, symbol)];
  const warnings = normalizeRuntimeWarnings(context?.warnings, staticWarnings);
  if (warnings.length > 0) {
    richPlots.push({
      name: '__warnings__',
      title: '지원 제한 안내',
      options: { style: 'warning', force_overlay: true },
      warnings,
      points: [],
    });
  }

  return { legacyPlots, richPlots, inputsMeta, indicatorMeta, warnings };
}

const handleMessage = async ({ data }) => {
  if (data?.type === 'security-response' && data.requestId) {
    const resolver = pendingSecurityRequests.get(data.requestId);
    if (resolver) {
      pendingSecurityRequests.delete(data.requestId);
      resolver(data);
    }
    return;
  }
  try {
    const { code, language, bars, symbol, interval, market, inputs, securityData, allowSecurityFetch } = data ?? {};
    if (language === 'strategy') {
      const { PineTS } = await import('/vendor/pinets.mjs');
      postReply({ backtest: await runBacktest(PineTS, data) });
      return;
    }
    if (language === 'pine') {
      const { legacyPlots, richPlots, inputsMeta, indicatorMeta, warnings } = await pinePlots(
        code,
        bars,
        symbol,
        interval,
        market,
        inputs,
        { securityData, allowSecurityFetch: Boolean(allowSecurityFetch) }
      );
      const plots = legacyPlots.filter(plot => plot.points.some(point => 'value' in point)).slice(0, 12);
      const hasRenderableRich = richPlots.some(p => {
        if (!p || typeof p !== 'object') return false;
        if (Array.isArray(p.items) && p.items.length > 0) return true;
        if (Array.isArray(p.warnings) && p.warnings.length > 0) return true;
        if (p.options?.style === 'hline' && Number.isFinite(p.options?.price)) return true;
        if (Array.isArray(p.points) && p.points.some(pt => 'value' in pt)) return true;
        return false;
      });
      if (!plots.length && !hasRenderableRich) throw new Error('표시할 숫자 plot이 없습니다.');
      const reply = { plots, richPlots, inputsMeta, indicatorMeta };
      if (warnings.length > 0) {
        reply.warnings = warnings;
      }
      postReply(reply);
      return;
    }
    if (language === 'js') {
      if (typeof code !== 'string') throw new Error('JavaScript 지표 코드를 입력하세요.');
      const plots = [{ name: 'JavaScript', points: normalize(new Function('bars', '"use strict";\n' + code)(bars), bars) }]
        .filter(plot => plot.points.some(point => 'value' in point))
        .slice(0, 12);
      if (!plots.length) throw new Error('표시할 숫자 plot이 없습니다.');
      postReply({ plots });
      return;
    }
    throw new Error('지원하지 않는 스크립트 언어입니다.');
  } catch (error) {
    const friendly = formatFriendlyError(error, data?.code);
    const reply = { error: friendly.message };
    const loc = Number.isFinite(friendly.line)
      ? { line: friendly.line, column: friendly.column }
      : extractErrorLocation(error, data?.code);
    if (loc) {
      reply.line = loc.line;
      if (Number.isFinite(loc.column)) {
        reply.column = loc.column;
      }
    }
    if (error?.method) {
      reply.method = error.method;
    }
    postReply(reply);
  }
};

self.onmessage = handleMessage;
Object.defineProperty(self, 'onmessage', {
  value: handleMessage,
  writable: false,
  configurable: false,
});
lockProperties(self, ['onmessage']);
