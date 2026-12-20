import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';

const MAX_RESPONSE_CHARS = 16000;
const MAX_JOURNAL_SYMBOL_CHARS = 30;
const MAX_JOURNAL_REASONS = 10;
const MAX_JOURNAL_REASON_CHARS = 500;
const MAX_JOURNAL_INVALIDATION_CHARS = 2000;
const MAX_JOURNAL_TIMESTAMP_CHARS = 64;
const MAX_JOURNAL_ENTRY_BYTES = 16 * 1024;
const VALID_JOURNAL_VIEWS = new Set(['관망', '진입 후보', '청산 후보']);
const VALID_JOURNAL_SIDES = new Set(['long', 'short', '-']);
const VALID_JOURNAL_QUALITY_MODES = new Set(['realtime', 'delayed', 'sample', 'unavailable']);
const PROTOCOL_VERSION = '2025-11-25';
const SERVICE_DOWN_MSG = '데스크 서비스가 실행 중이 아닙니다. npm run service 로 먼저 실행하세요.';
const VALID_MARKETS = new Set(['crypto', 'spot', 'upbit', 'kr', 'us']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DEFAULT_WATCH_CRYPTO = [
  { market: 'crypto', symbol: 'BTCUSDT', name: 'Bitcoin' },
  { market: 'crypto', symbol: 'ETHUSDT', name: 'Ethereum' },
  { market: 'crypto', symbol: 'SOLUSDT', name: 'Solana' },
];

const TOOLS = Object.freeze([
  {
    name: 'list_watch',
    description: '감시 기본 코인·종목, 시장 접근 권한, 데이터 품질 요약을 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_5m_summary',
    description: '5분봉 OHLCV·직전 대비, 체결 흐름(델타/비율/큰 체결), 호가 벽·스프레드, 최근 5분 알림 이벤트, 데이터 품질을 요약합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: '종목 코드 (예: BTCUSDT, 005930, AAPL)' },
        market: {
          type: 'string',
          enum: ['crypto', 'spot', 'upbit', 'kr', 'us'],
          default: 'crypto',
          description: '시장 구분 (기본값: crypto)',
        },
        since: { type: 'number', description: '기준 시각 (Unix 초 또는 밀리초)' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_footprint',
    description: '5분봉과 체결 내역 기반으로 봉별 POC, 매수/매도 델타, 불균형·흡수 후보를 요약합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: '종목 코드' },
        market: {
          type: 'string',
          enum: ['crypto', 'spot', 'upbit', 'kr', 'us'],
          default: 'crypto',
          description: '시장 구분 (기본값: crypto)',
        },
        range: {
          type: 'integer',
          minimum: 1,
          maximum: 24,
          default: 6,
          description: '조회할 5분봉 개수 (1~24, 기본값: 6)',
        },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_depth_walls',
    description: '현재 호가창의 매수·매도 큰 잔량 벽 상위 5개씩, 스프레드, 중간가, 데이터 품질을 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: '종목 코드' },
        market: {
          type: 'string',
          enum: ['crypto', 'spot', 'upbit', 'kr', 'us'],
          default: 'crypto',
          description: '시장 구분 (기본값: crypto)',
        },
        minSize: { type: 'number', minimum: 0, description: '최소 잔량 필터' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_alert_events',
    description: '발생한 알림 이벤트 이력을 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'number', default: 0, description: '기준 시각 (Unix ms, 기본값: 0)' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 20,
          description: '최대 반환 개수 (1~50, 기본값: 20)',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_data_quality',
    description: '시장별 접근 권한 및 실시간/지연/샘플 데이터 품질 상태를 요약합니다.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'append_journal',
    description: '시황 판단과 근거를 검증한 뒤 일 단위 저널 파일에 기록합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        entry: {
          type: 'object',
          description: '기록할 저널 항목',
          properties: {
            symbol: { type: 'string', description: '종목 코드 (예: BTCUSDT, 005930, AAPL)' },
            view: {
              type: 'string',
              enum: ['관망', '진입 후보', '청산 후보'],
              description: '시장 판단 (관망, 진입 후보, 청산 후보)',
            },
            side: {
              type: 'string',
              enum: ['long', 'short', '-'],
              description: '방향 (long, short, -)',
            },
            reasons: {
              type: 'array',
              items: { type: 'string' },
              minItems: 1,
              description: '판단 근거 문자열 배열 (1개 이상)',
            },
            invalidation: { type: 'string', description: '무효화 조건' },
            confidence: {
              type: 'number',
              minimum: 0,
              maximum: 1,
              description: '신뢰도 (0~1)',
            },
            data_quality: {
              description: "데이터 품질 ('realtime' | 'delayed' | 'sample' | 'unavailable' 또는 { mode, ... } 객체)",
              oneOf: [
                { type: 'string', enum: ['realtime', 'delayed', 'sample', 'unavailable'] },
                {
                  type: 'object',
                  properties: {
                    mode: { type: 'string', enum: ['realtime', 'delayed', 'sample', 'unavailable'] },
                  },
                  required: ['mode'],
                },
              ],
            },
            t: {
              description: '기록 시각 (선택, ISO 문자열 또는 Unix 타임스탬프)',
              oneOf: [
                { type: 'string' },
                { type: 'number' },
              ],
            },
          },
          required: ['symbol', 'view', 'side', 'reasons', 'invalidation', 'confidence', 'data_quality'],
        },
      },
      required: ['entry'],
      additionalProperties: false,
    },
  },
]);

function roundNum(value, digits = 6) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function normalizeMarket(rawMarket) {
  if (rawMarket === undefined || rawMarket === null) return 'crypto';
  if (typeof rawMarket !== 'string') {
    throw new Error('지원하지 않는 market입니다.');
  }
  const trimmed = rawMarket.trim();
  if (!trimmed) return 'crypto';
  const normalized = trimmed.toLowerCase();
  if (!VALID_MARKETS.has(normalized)) {
    throw new Error(`지원하지 않는 market입니다: ${trimmed}`);
  }
  return normalized;
}

function normalizeSince(since) {
  if (since === undefined || since === null || since === '') return null;
  if (typeof since === 'boolean') return null;
  if (typeof since === 'string' && !since.trim()) return null;
  const num = Number(since);
  if (!Number.isFinite(num) || num < 0) return null;
  if (num > 1e12) {
    return { sec: Math.floor(num / 1000), ms: Math.floor(num) };
  }
  return { sec: Math.floor(num), ms: Math.floor(num * 1000) };
}

function normalizeWsUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  let protocol = parsed.protocol;
  if (protocol === 'http:') protocol = 'ws:';
  else if (protocol === 'https:') protocol = 'wss:';
  if (protocol !== 'ws:' && protocol !== 'wss:') return null;
  if (parsed.username || parsed.password) return null;
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  return `${protocol}//${parsed.host}`;
}

function sanitizeJournalDataQuality(rawDq) {
  if (typeof rawDq === 'string') {
    if (!VALID_JOURNAL_QUALITY_MODES.has(rawDq)) {
      throw new Error("data_quality는 'realtime', 'delayed', 'sample', 'unavailable' 또는 해당 mode를 가진 객체여야 합니다.");
    }
    return rawDq;
  }
  if (rawDq && typeof rawDq === 'object' && !Array.isArray(rawDq)) {
    if (!VALID_JOURNAL_QUALITY_MODES.has(rawDq.mode)) {
      throw new Error("data_quality.mode는 'realtime', 'delayed', 'sample', 'unavailable' 중 하나여야 합니다.");
    }
    const sanitized = { mode: rawDq.mode };
    if (typeof rawDq.sourceTime === 'number' && Number.isFinite(rawDq.sourceTime)) {
      sanitized.sourceTime = rawDq.sourceTime;
    } else if (typeof rawDq.sourceTime === 'string' && rawDq.sourceTime.trim() && rawDq.sourceTime.trim().length <= MAX_JOURNAL_TIMESTAMP_CHARS) {
      sanitized.sourceTime = rawDq.sourceTime.trim();
    }
    if (typeof rawDq.note === 'string' && rawDq.note.length <= MAX_JOURNAL_REASON_CHARS) {
      sanitized.note = rawDq.note;
    }
    if (typeof rawDq.reason === 'string' && rawDq.reason.length <= MAX_JOURNAL_REASON_CHARS) {
      sanitized.reason = rawDq.reason;
    }
    if (typeof rawDq.stale === 'boolean') {
      sanitized.stale = rawDq.stale;
    }
    if (typeof rawDq.delayed === 'boolean') {
      sanitized.delayed = rawDq.delayed;
    }
    if (typeof rawDq.provider === 'string' && rawDq.provider.trim() && rawDq.provider.trim().length <= MAX_JOURNAL_TIMESTAMP_CHARS) {
      sanitized.provider = rawDq.provider.trim();
    }
    return sanitized;
  }
  throw new Error("data_quality는 'realtime', 'delayed', 'sample', 'unavailable' 또는 해당 mode를 가진 객체여야 합니다.");
}

/**
 * Whitelist and bound journal.append entry fields at the MCP boundary.
 * Strips unknown keys while preserving all valid journal schema fields.
 * @param {unknown} rawEntry
 * @returns {object}
 */
function sanitizeJournalEntry(rawEntry) {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    throw new Error('entry 객체가 필요합니다.');
  }

  const symbol = typeof rawEntry.symbol === 'string' ? rawEntry.symbol.trim() : '';
  if (!symbol || symbol.length > MAX_JOURNAL_SYMBOL_CHARS) {
    throw new Error(`symbol은 1~${MAX_JOURNAL_SYMBOL_CHARS}자의 비어 있지 않은 문자열이어야 합니다.`);
  }

  if (!VALID_JOURNAL_VIEWS.has(rawEntry.view)) {
    throw new Error("view는 '관망', '진입 후보', '청산 후보' 중 하나여야 합니다.");
  }

  if (!VALID_JOURNAL_SIDES.has(rawEntry.side)) {
    throw new Error("side는 'long', 'short', '-' 중 하나여야 합니다.");
  }

  if (!Array.isArray(rawEntry.reasons) || rawEntry.reasons.length === 0 || rawEntry.reasons.length > MAX_JOURNAL_REASONS) {
    throw new Error(`reasons는 1~${MAX_JOURNAL_REASONS}개의 문자열 배열이어야 합니다.`);
  }
  const reasons = rawEntry.reasons.map((item) => {
    if (typeof item !== 'string') {
      throw new Error('reasons 항목은 문자열이어야 합니다.');
    }
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_JOURNAL_REASON_CHARS) {
      throw new Error(`reasons 각 항목은 1~${MAX_JOURNAL_REASON_CHARS}자여야 합니다.`);
    }
    return trimmed;
  });

  if (typeof rawEntry.invalidation !== 'string' || rawEntry.invalidation.length > MAX_JOURNAL_INVALIDATION_CHARS) {
    throw new Error(`invalidation은 ${MAX_JOURNAL_INVALIDATION_CHARS}자 이하의 문자열이어야 합니다.`);
  }

  if (
    typeof rawEntry.confidence !== 'number'
    || !Number.isFinite(rawEntry.confidence)
    || rawEntry.confidence < 0
    || rawEntry.confidence > 1
  ) {
    throw new Error('confidence는 0 이상 1 이하의 유한한 숫자여야 합니다.');
  }

  const dataQuality = sanitizeJournalDataQuality(rawEntry.data_quality);

  const sanitized = {
    symbol,
    view: rawEntry.view,
    side: rawEntry.side,
    reasons,
    invalidation: rawEntry.invalidation,
    confidence: rawEntry.confidence,
    data_quality: dataQuality,
  };

  if (rawEntry.t !== undefined) {
    if (typeof rawEntry.t === 'number') {
      if (!Number.isFinite(rawEntry.t)) {
        throw new Error('t는 유한한 숫자 또는 ISO 문자열이어야 합니다.');
      }
      sanitized.t = rawEntry.t;
    } else if (typeof rawEntry.t === 'string') {
      const trimmedT = rawEntry.t.trim();
      if (!trimmedT || trimmedT.length > MAX_JOURNAL_TIMESTAMP_CHARS) {
        throw new Error(`t는 1~${MAX_JOURNAL_TIMESTAMP_CHARS}자의 비어 있지 않은 문자열이어야 합니다.`);
      }
      sanitized.t = trimmedT;
    } else {
      throw new Error('t는 ISO 문자열 또는 숫자여야 합니다.');
    }
  }

  const payloadBytes = Buffer.byteLength(JSON.stringify(sanitized), 'utf8');
  if (payloadBytes > MAX_JOURNAL_ENTRY_BYTES) {
    throw new Error(`저널 항목 직렬화 크기는 ${MAX_JOURNAL_ENTRY_BYTES} bytes를 초과할 수 없습니다.`);
  }

  return sanitized;
}

/**
 * Serialize a tool payload within MAX_RESPONSE_CHARS, shrinking arrays or truncating if needed.
 * @param {unknown} payload
 * @returns {string}
 */
export function formatToolResponseText(payload) {
  let text = JSON.stringify(payload, null, 2);
  if (text.length <= MAX_RESPONSE_CHARS) return text;

  const clone = typeof payload === 'object' && payload !== null
    ? structuredClone(payload)
    : { value: payload };

  text = JSON.stringify(clone);
  if (text.length <= MAX_RESPONSE_CHARS) return text;

  if (typeof clone === 'object' && clone !== null && !Array.isArray(clone)) {
    clone.truncated = true;
    const arrayKeys = Object.keys(clone).filter((k) => Array.isArray(clone[k]));
    while (JSON.stringify(clone).length > MAX_RESPONSE_CHARS) {
      let shrank = false;
      for (const key of arrayKeys) {
        if (clone[key].length > 1) {
          clone[key].length = Math.max(1, Math.floor(clone[key].length / 2));
          shrank = true;
        } else if (clone[key].length === 1) {
          clone[key].length = 0;
          shrank = true;
        }
      }
      if (!shrank) break;
    }
    text = JSON.stringify(clone);
    if (text.length <= MAX_RESPONSE_CHARS) return text;
  }

  const head = text.slice(0, MAX_RESPONSE_CHARS - 120);
  return JSON.stringify({ truncated: true, partial: head });
}

/**
 * Create a read-only stdio NDJSON MCP server backed by the local MarketDesk service.
 * @param {object} [options]
 */
export function createMcpServer(options = {}) {
  const here = dirname(fileURLToPath(import.meta.url));
  const rootDir = options.root ? resolve(options.root) : resolve(here, '..');
  const tokenFile = options.tokenFile
    ? resolve(options.tokenFile)
    : resolve(rootDir, 'data', 'service-data', 'service-token.json');
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : 15000;
  const WebSocketImpl = options.WebSocket ?? WebSocket;

  let reqSeq = 0;
  let closed = false;

  async function resolveConnectionInfo() {
    const rawExplicitWsUrl = options.wsUrl ?? process.env.MARKETDESK_WS_URL;
    let wsUrl = normalizeWsUrl(rawExplicitWsUrl);
    if (typeof rawExplicitWsUrl === 'string' && rawExplicitWsUrl.trim() && !wsUrl) {
      throw new Error('MARKETDESK_WS_URL은 loopback(127.0.0.1, localhost, ::1) 주소만 허용됩니다.');
    }
    let token = typeof options.token === 'string' && options.token.trim()
      ? options.token.trim()
      : (typeof process.env.MARKETDESK_TOKEN === 'string' && process.env.MARKETDESK_TOKEN.trim()
        ? process.env.MARKETDESK_TOKEN.trim()
        : null);

    if (!wsUrl || !token) {
      let raw;
      try {
        raw = await readFile(tokenFile, 'utf8');
      } catch {
        throw new Error(SERVICE_DOWN_MSG);
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error(SERVICE_DOWN_MSG);
      }
      if (!wsUrl) {
        const candidateUrl = parsed?.wsUrl
          || (Number.isInteger(Number(parsed?.port)) && Number(parsed.port) > 0
            ? `ws://127.0.0.1:${Number(parsed.port)}`
            : parsed?.url?.replace(/\?.*$/, ''));
        wsUrl = normalizeWsUrl(candidateUrl);
      }
      if (!token && typeof parsed?.token === 'string' && parsed.token.trim()) {
        token = parsed.token.trim();
      }
    }

    if (!wsUrl || !token) {
      throw new Error(SERVICE_DOWN_MSG);
    }
    return { wsUrl, token };
  }

  async function callWsRpc({ reqPayload, resKind, defaultErrorMsg }) {
    const { wsUrl, token } = await resolveConnectionInfo();
    const id = `mcp-${++reqSeq}`;
    const targetUrl = `${wsUrl}/`;

    return new Promise((resolveCall, rejectCall) => {
      let settled = false;
      let timer = null;
      let ws;

      const finish = (err, data) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        try {
          if (ws && (ws.readyState === WebSocketImpl.OPEN || ws.readyState === WebSocketImpl.CONNECTING)) {
            ws.close();
          }
        } catch {}
        if (err) rejectCall(err);
        else resolveCall(data);
      };

      try {
        const u = new URL(targetUrl);
        ws = new WebSocketImpl(targetUrl, {
          headers: {
            'x-marketdesk-client': 'mcp',
            authorization: `Bearer ${token}`,
            origin: `http://${u.host}`,
          },
        });
      } catch {
        finish(new Error(SERVICE_DOWN_MSG));
        return;
      }

      timer = setTimeout(() => {
        finish(new Error(SERVICE_DOWN_MSG));
      }, timeoutMs);

      ws.on('open', () => {
        try {
          ws.send(JSON.stringify({ ...reqPayload, id }));
        } catch {
          finish(new Error(SERVICE_DOWN_MSG));
        }
      });

      ws.on('message', (rawData) => {
        let msg;
        try {
          const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
          msg = JSON.parse(text);
        } catch {
          return;
        }
        if (msg?.kind !== resKind || msg.id !== id) return;
        if (msg.ok) {
          finish(null, msg.data);
        } else {
          const err = new Error(msg?.error?.message || defaultErrorMsg);
          if (msg?.error?.code) err.code = msg.error.code;
          finish(err);
        }
      });

      ws.on('error', () => {
        finish(new Error(SERVICE_DOWN_MSG));
      });

      ws.on('close', () => {
        if (!settled) {
          finish(new Error(SERVICE_DOWN_MSG));
        }
      });
    });
  }

  async function callEngine(method, params = {}) {
    if (typeof options.callEngine === 'function') {
      return options.callEngine(method, params);
    }
    return callWsRpc({
      reqPayload: { kind: 'call', method, params },
      resKind: 'res',
      defaultErrorMsg: '엔진 요청 처리 중 오류가 발생했습니다.',
    });
  }

  async function callApp(action, params = {}) {
    if (typeof options.callApp === 'function') {
      return options.callApp(action, params);
    }
    return callWsRpc({
      reqPayload: { kind: 'app-call', action, params },
      resKind: 'app-res',
      defaultErrorMsg: '앱 요청 처리 중 오류가 발생했습니다.',
    });
  }

  function buildQualitySummary(access) {
    const krLive = Boolean(access?.kr);
    const usLive = Boolean(access?.us);
    const usDepthLive = Boolean(access?.usDepth);
    return {
      crypto: { mode: 'realtime', sideInferred: false, note: 'Binance USDⓈ-M 공개 실시간' },
      spot: { mode: 'realtime', sideInferred: false, note: 'Binance 현물 공개 실시간' },
      upbit: { mode: 'realtime', sideInferred: false, note: '업비트 공개 실시간' },
      kr: {
        mode: krLive ? 'realtime' : 'delayed',
        sideInferred: !krLive,
        note: krLive ? '키움 실시간 시세·체결' : '공개 지연 시세·매경 체결',
      },
      us: {
        mode: usLive ? 'realtime' : 'delayed',
        sideInferred: true,
        depthMode: usDepthLive ? 'realtime' : 'sample',
        note: usLive ? 'Alpaca 실시간 시세 (체결 방향 추정)' : '공개 지연 시세·Nasdaq 공개 체결',
      },
    };
  }

  async function handleListWatch() {
    const [accessRes, ranksRes] = await Promise.allSettled([
      callEngine('access.get', {}),
      callEngine('ranks.get', {}),
    ]);
    if (accessRes.status === 'rejected') {
      throw accessRes.reason;
    }
    const access = accessRes.value ?? {};
    const ranks = ranksRes.status === 'fulfilled' ? ranksRes.value : null;

    const topKr = Array.isArray(ranks?.kr)
      ? ranks.kr.slice(0, 5).map((r) => ({ market: 'kr', symbol: r.symbol, name: r.name, rank: r.rank }))
      : [];
    const topUs = Array.isArray(ranks?.us)
      ? ranks.us.slice(0, 5).map((r) => ({ market: 'us', symbol: r.symbol, name: r.name, rank: r.rank }))
      : [];

    return {
      access: {
        kr: Boolean(access.kr),
        us: Boolean(access.us),
        usDepth: Boolean(access.usDepth),
      },
      watch: {
        crypto: DEFAULT_WATCH_CRYPTO,
        kr: topKr,
        us: topUs,
      },
      ranksFetchedAt: ranks?.fetchedAt ?? null,
      data_quality: buildQualitySummary(access),
    };
  }

  async function handleGet5mSummary(args = {}) {
    const symbol = typeof args.symbol === 'string' ? args.symbol.trim() : '';
    if (!symbol) throw new Error('symbol이 필요합니다.');
    const market = normalizeMarket(args.market);
    const sinceNorm = normalizeSince(args.since);
    const sinceParam = sinceNorm ? sinceNorm.sec : undefined;

    let summaryRes = null;
    try {
      summaryRes = await callApp('summary.list', {
        symbol,
        market,
        ...(sinceParam !== undefined ? { since: sinceParam } : {}),
      });
    } catch {
      summaryRes = null;
    }

    if (Array.isArray(summaryRes?.summaries) && summaryRes.summaries.length > 0) {
      const summaries = summaryRes.summaries;
      const latestQuality = summaries[summaries.length - 1]?.quality ?? null;
      return {
        symbol,
        market,
        summaries,
        nextCursor: summaryRes.nextCursor ?? summaries[summaries.length - 1]?.barEnd ?? null,
        data_quality: latestQuality ?? { mode: 'local', note: '저장된 5분 요약' },
      };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const nowMs = Date.now();
    const fromSec = sinceNorm
      ? Math.max(0, Math.min(sinceNorm.sec - 300, nowSec - 3600))
      : Math.max(0, nowSec - 3600);

    const [barsRes, printsRes, depthRes, alertsRes] = await Promise.all([
      callEngine('bars.get', { market, symbol, interval: '5m', from: fromSec, to: nowSec }),
      callEngine('prints.get', { market, symbol }),
      callEngine('depth.snapshot', { market, symbol }),
      callEngine('alerts.get', {}),
    ]);

    const allBars = Array.isArray(barsRes?.bars) ? barsRes.bars : [];
    const filteredBars = sinceNorm ? allBars.filter((b) => b.time >= sinceNorm.sec) : allBars;
    const latestBar = filteredBars.at(-1) ?? allBars.at(-1) ?? null;
    const prevBar = filteredBars.length >= 2
      ? filteredBars[filteredBars.length - 2]
      : (allBars.length >= 2 ? allBars[allBars.length - 2] : null);

    const change = latestBar && prevBar ? roundNum(latestBar.close - prevBar.close) : null;
    const changePct = latestBar && prevBar && prevBar.close > 0
      ? roundNum(((latestBar.close - prevBar.close) / prevBar.close) * 100, 4)
      : null;

    const cutoffSec = sinceNorm ? sinceNorm.sec : nowSec - 300;
    const allPrints = Array.isArray(printsRes?.prints) ? printsRes.prints : [];
    const recentPrints = allPrints.filter((p) => Number(p.time) >= cutoffSec);
    let buyVol = 0;
    let sellVol = 0;
    for (const p of recentPrints) {
      const qty = Number(p.qty) || 0;
      if (p.side === 'ask') buyVol += qty;
      else if (p.side === 'bid') sellVol += qty;
    }
    const totalFlow = buyVol + sellVol;
    const largeTrades = [...recentPrints]
      .sort((a, b) => (Number(b.qty) * Number(b.price)) - (Number(a.qty) * Number(a.price)))
      .slice(0, 5)
      .map((p) => ({
        time: p.time,
        price: p.price,
        qty: p.qty,
        side: p.side ?? 'unknown',
        notional: roundNum(Number(p.price) * Number(p.qty), 4),
      }));

    const bids = Array.isArray(depthRes?.bids) ? [...depthRes.bids].sort((a, b) => b[0] - a[0]) : [];
    const asks = Array.isArray(depthRes?.asks) ? [...depthRes.asks].sort((a, b) => a[0] - b[0]) : [];
    const bestBid = bids[0]?.[0] ?? null;
    const bestAsk = asks[0]?.[0] ?? null;
    const mid = bestBid !== null && bestAsk !== null ? roundNum((bestBid + bestAsk) / 2) : null;
    const spread = bestBid !== null && bestAsk !== null ? roundNum(bestAsk - bestBid) : null;
    const spreadBps = spread !== null && mid > 0 ? roundNum((spread / mid) * 10000, 2) : null;

    const alertCutoffMs = sinceNorm ? sinceNorm.ms : nowMs - 300000;
    const recentEvents = (Array.isArray(alertsRes?.history) ? alertsRes.history : [])
      .filter((ev) => (ev.at ?? 0) >= alertCutoffMs && (!ev.symbol || ev.symbol === symbol))
      .slice(0, 10);

    return {
      market,
      symbol,
      interval: '5m',
      since: sinceNorm ? sinceNorm.sec : cutoffSec,
      price: latestBar
        ? {
            time: latestBar.time,
            open: latestBar.open,
            high: latestBar.high,
            low: latestBar.low,
            close: latestBar.close,
            volume: latestBar.volume,
            prevClose: prevBar?.close ?? null,
            change,
            changePct,
          }
        : null,
      orderflow: {
        tradeCount: recentPrints.length,
        buyVol: roundNum(buyVol),
        sellVol: roundNum(sellVol),
        delta: roundNum(buyVol - sellVol),
        buyRatio: totalFlow > 0 ? roundNum(buyVol / totalFlow, 4) : null,
        largeTrades,
      },
      depth: {
        bestBid,
        bestAsk,
        mid,
        spread,
        spreadBps,
        topBidWalls: [...bids].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([price, qty]) => ({ price, qty })),
        topAskWalls: [...asks].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([price, qty]) => ({ price, qty })),
      },
      events: recentEvents,
      data_quality: {
        bars: barsRes?.quality ?? null,
        prints: printsRes?.quality ?? null,
        depth: depthRes?.quality ?? null,
      },
    };
  }

  async function handleGetFootprint(args = {}) {
    const symbol = typeof args.symbol === 'string' ? args.symbol.trim() : '';
    if (!symbol) throw new Error('symbol이 필요합니다.');
    const market = normalizeMarket(args.market);
    const range = Math.min(24, Math.max(1, Math.trunc(Number(args.range) || 6)));
    const nowSec = Math.floor(Date.now() / 1000);
    const fromSec = Math.max(0, nowSec - range * 300 - 300);

    const [barsRes, printsRes] = await Promise.all([
      callEngine('bars.get', { market, symbol, interval: '5m', from: fromSec, to: nowSec }),
      callEngine('prints.get', { market, symbol }),
    ]);

    const bars = (Array.isArray(barsRes?.bars) ? barsRes.bars : []).slice(-range);
    const prints = Array.isArray(printsRes?.prints) ? printsRes.prints : [];

    const bucketMap = new Map();
    for (const p of prints) {
      const t = Number(p.time);
      const price = Number(p.price);
      const qty = Number(p.qty);
      if (!Number.isFinite(t) || !Number.isFinite(price) || !Number.isFinite(qty) || qty <= 0) continue;
      const bucketTime = Math.floor(t / 300) * 300;
      let levels = bucketMap.get(bucketTime);
      if (!levels) {
        levels = new Map();
        bucketMap.set(bucketTime, levels);
      }
      let cell = levels.get(price);
      if (!cell) {
        cell = { price, bidVol: 0, askVol: 0 };
        levels.set(price, cell);
      }
      if (p.side === 'ask') cell.askVol += qty;
      else if (p.side === 'bid') cell.bidVol += qty;
    }

    const barSummaries = bars.map((bar) => {
      const levels = bucketMap.get(bar.time);
      if (!levels || levels.size === 0) {
        return {
          time: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          poc: null,
          delta: null,
          imbalances: [],
          absorptionCandidate: false,
        };
      }

      let poc = null;
      let maxVol = -1;
      let totalAsk = 0;
      let totalBid = 0;
      const imbalances = [];

      for (const cell of levels.values()) {
        const total = cell.bidVol + cell.askVol;
        totalAsk += cell.askVol;
        totalBid += cell.bidVol;
        if (total > maxVol) {
          maxVol = total;
          poc = { price: cell.price, volume: roundNum(total) };
        }
        if (cell.askVol > 0 && cell.askVol >= cell.bidVol * 3) {
          imbalances.push({
            price: cell.price,
            side: 'buy',
            askVol: roundNum(cell.askVol),
            bidVol: roundNum(cell.bidVol),
            ratio: cell.bidVol > 0 ? roundNum(cell.askVol / cell.bidVol, 2) : null,
          });
        } else if (cell.bidVol > 0 && cell.bidVol >= cell.askVol * 3) {
          imbalances.push({
            price: cell.price,
            side: 'sell',
            askVol: roundNum(cell.askVol),
            bidVol: roundNum(cell.bidVol),
            ratio: cell.askVol > 0 ? roundNum(cell.bidVol / cell.askVol, 2) : null,
          });
        }
      }

      imbalances.sort((a, b) => (b.askVol + b.bidVol) - (a.askVol + a.bidVol));
      const delta = totalAsk - totalBid;
      const barRange = bar.high - bar.low;
      const bodyRatio = barRange > 0 ? Math.abs(bar.close - bar.open) / barRange : 0;
      const absorptionCandidate = bodyRatio < 0.35 && (totalAsk + totalBid) > 0;

      return {
        time: bar.time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        poc,
        delta: roundNum(delta),
        imbalances: imbalances.slice(0, 3),
        absorptionCandidate,
      };
    });

    return {
      market,
      symbol,
      interval: '5m',
      range,
      bars: barSummaries,
      data_quality: {
        bars: barsRes?.quality ?? null,
        prints: printsRes?.quality ?? null,
      },
    };
  }

  async function handleGetDepthWalls(args = {}) {
    const symbol = typeof args.symbol === 'string' ? args.symbol.trim() : '';
    if (!symbol) throw new Error('symbol이 필요합니다.');
    const market = normalizeMarket(args.market);
    const minSize = Number.isFinite(Number(args.minSize)) && Number(args.minSize) > 0
      ? Number(args.minSize)
      : 0;

    const depthRes = await callEngine('depth.snapshot', { market, symbol });
    const bids = Array.isArray(depthRes?.bids) ? [...depthRes.bids].sort((a, b) => b[0] - a[0]) : [];
    const asks = Array.isArray(depthRes?.asks) ? [...depthRes.asks].sort((a, b) => a[0] - b[0]) : [];

    const bestBid = bids[0]?.[0] ?? null;
    const bestAsk = asks[0]?.[0] ?? null;
    const mid = bestBid !== null && bestAsk !== null ? roundNum((bestBid + bestAsk) / 2) : null;
    const spread = bestBid !== null && bestAsk !== null ? roundNum(bestAsk - bestBid) : null;
    const spreadBps = spread !== null && mid > 0 ? roundNum((spread / mid) * 10000, 2) : null;

    const bidWalls = bids
      .filter(([, qty]) => qty >= minSize)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([price, qty]) => ({ price, qty, notional: roundNum(price * qty, 4) }));

    const askWalls = asks
      .filter(([, qty]) => qty >= minSize)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([price, qty]) => ({ price, qty, notional: roundNum(price * qty, 4) }));

    return {
      market,
      symbol,
      minSize,
      bestBid,
      bestAsk,
      mid,
      spread,
      spreadBps,
      bidWalls,
      askWalls,
      data_quality: depthRes?.quality ?? null,
    };
  }

  async function handleGetAlertEvents(args = {}) {
    const since = Number.isFinite(Number(args.since)) && Number(args.since) >= 0 ? Number(args.since) : 0;
    const limit = Math.min(50, Math.max(1, Math.trunc(Number(args.limit) || 20)));

    const alertsRes = await callEngine('alerts.get', {});
    const history = Array.isArray(alertsRes?.history) ? alertsRes.history : [];
    const matched = history.filter((item) => (Number(item?.at) || 0) >= since);
    const events = matched.slice(0, limit);

    return {
      since,
      limit,
      totalMatched: matched.length,
      count: events.length,
      events,
      data_quality: {
        mode: 'local',
        sourceTime: events[0]?.at ?? null,
        note: alertsRes?.enabled === false ? '백그라운드 알림 감시 비활성화됨' : '백그라운드 알림 이력',
      },
    };
  }

  async function handleGetDataQuality() {
    const access = await callEngine('access.get', {});
    return {
      access: {
        kr: Boolean(access?.kr),
        us: Boolean(access?.us),
        usDepth: Boolean(access?.usDepth),
      },
      markets: buildQualitySummary(access),
      data_quality: {
        mode: 'local',
        note: '시장별 시세·체결·호가 접근 권한 및 품질 상태',
      },
    };
  }

  async function handleAppendJournal(args = {}) {
    // Bare entry fallback (passing journal fields directly as arguments without { entry })
    // is retained for backwards compatibility with existing callers and test/mcp-server.test.js.
    const rawEntry = args?.entry !== undefined
      ? args.entry
      : (args && typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length > 0 ? args : null);
    const entry = sanitizeJournalEntry(rawEntry);
    const saved = await callApp('journal.append', { entry });
    return {
      ok: true,
      entry: saved,
    };
  }

  const toolHandlers = {
    list_watch: handleListWatch,
    get_5m_summary: handleGet5mSummary,
    get_footprint: handleGetFootprint,
    get_depth_walls: handleGetDepthWalls,
    get_alert_events: handleGetAlertEvents,
    get_data_quality: handleGetDataQuality,
    append_journal: handleAppendJournal,
  };

  function writeMessage(msg) {
    if (closed) return;
    output.write(JSON.stringify(msg) + '\n');
  }

  async function handleRequest(req) {
    if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      if (req && typeof req === 'object' && 'id' in req && req.id !== undefined) {
        writeMessage({
          jsonrpc: '2.0',
          id: req.id ?? null,
          error: { code: -32600, message: 'Invalid Request' },
        });
      }
      return;
    }

    const { id, method, params } = req;

    // Notifications must not carry an id; if notifications/* includes an id, return -32600.
    if (method.startsWith('notifications/')) {
      if ('id' in req && id !== undefined) {
        writeMessage({
          jsonrpc: '2.0',
          id: id ?? null,
          error: { code: -32600, message: 'Invalid Request' },
        });
      }
      return;
    }

    // Notifications (no id) require no response.
    if (id === undefined || id === null) {
      return;
    }

    if (method === 'initialize') {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'market-desk-mcp', version: '1.0.0' },
        },
      });
      return;
    }

    if (method === 'ping') {
      writeMessage({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS },
      });
      return;
    }

    if (method === 'tools/call') {
      const name = params?.name;
      const toolArgs = params?.arguments ?? {};
      const handler = typeof name === 'string' && Object.hasOwn(toolHandlers, name)
        ? toolHandlers[name]
        : null;

      if (!handler) {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: formatToolResponseText({ error: `알 수 없는 도구입니다: ${String(name ?? '')}` }) }],
            isError: true,
          },
        });
        return;
      }

      try {
        const data = await handler(toolArgs);
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: formatToolResponseText(data) }],
            isError: false,
          },
        });
      } catch (error) {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: formatToolResponseText({ error: error?.message || '도구 실행 중 오류가 발생했습니다.' }) }],
            isError: true,
          },
        });
      }
      return;
    }

    writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }

  let rl = null;
  let queue = Promise.resolve();

  function start() {
    if (rl || closed) return;
    rl = createInterface({ input, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        writeMessage({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        });
        return;
      }
      queue = queue
        .then(() => handleRequest(parsed))
        .catch((err) => {
          console.error('[market-desk-mcp] request error:', err?.message || err);
        });
    });
    rl.on('close', () => {
      closed = true;
    });
  }

  function close() {
    closed = true;
    if (rl) {
      rl.close();
      rl = null;
    }
  }

  return {
    start,
    close,
    callEngine,
    callApp,
    handleRequest,
  };
}

const isDirectExecution = Boolean(
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href,
);

if (isDirectExecution) {
  const server = createMcpServer();
  server.start();
}
