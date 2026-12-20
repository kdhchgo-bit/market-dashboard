# Market Desk Engine Contract (Stage 2–7 Authoritative Specification)

> 확정일: 2026-11-26 (A조 A1~A10 검증 기반 오케스트레이터 확정)
> 전제: HTTP 서버 없음, LISTEN 포트 0개, 프록시 없음, `fetch('/api/...')` 가로채기 없음.

## 1. 전송 계층 (Transport & Wire Protocol)

- **전송 경로**: Electron `MessageChannelMain` 직결 `MessagePort` (`app://desk/` 렌더러 ↔ `utilityProcess` 엔진).
- **단일 프로세스 호환**: 2단계 이후 엔진(`market-service.mjs`)은 순수 Node 22+ ESM 모듈로도 단독 기동 가능해야 함(6단계 `fast-anything` 측정 및 테스트 전제).

### 메시지 포맷
- **Client → Engine**:
  - RPC 호출: `{ kind: 'call', id: string | number, method: string, params?: object }`
  - RPC 취소: `{ kind: 'cancel', id: string | number }`
  - 구독 시작: `{ kind: 'sub', id: string | number, channel: 'trades' | 'depth', params: object }`
  - 구독 해제: `{ kind: 'unsub', id: string | number }`
  - 흐름제어 ACK: `{ kind: 'ack', id: string | number, seq: number }`
- **Engine → Client**:
  - RPC 성공: `{ kind: 'res', id, ok: true, data: any }`
  - RPC 실패: `{ kind: 'res', id, ok: false, error: { code, message, retryable?: boolean } }`
  - 구독 이벤트: `{ kind: 'event', id, seq: number, event: object }`
- **오류 코드 (`error.code`)**:
  - `'INVALID_ARGUMENT' | 'UNAVAILABLE' | 'CONFLICT' | 'UPSTREAM_ERROR' | 'ABORTED' | 'INTERNAL'`
- **보안 규칙**:
  - 메서드/채널 디스패치는 반드시 `Object.hasOwn(...)`으로만 허용 (`toString` 등 프로토타입 접근 차단).
  - `.env` 및 복호화된 API 키는 절대 로그, 오류 메시지, RPC 응답으로 반환하지 않음.

---

## 2. 엔진 초기화 인터페이스 (`createMarketEngine(options)`)

모듈 최상위 `process.loadEnvFile()` 및 `process.cwd()` 기준 `'data'` 기본값 금지. 모든 경로와 비밀키, 알림/로그 콜백을 명시 주입한다.

```ts
export interface MarketSecrets {
  kiwoomAppKey?: string;
  kiwoomSecretKey?: string;
  alpacaKeyId?: string;
  alpacaSecretKey?: string;
  alpacaFeed?: 'iex' | 'sip'; // default: 'iex'
  databentoApiKey?: string;
}

export interface MarketEngineOptions {
  /** 필수: 쓰기 가능한 절대 경로 (예: app.getPath('userData')) */
  dataDirectory: string;
  alertFile?: string;        // 기본: join(dataDirectory, 'alerts.local.json')
  historyFile?: string;      // 기본: join(dataDirectory, 'order-history.local.sqlite')
  ranksFile?: string;        // 사용자 쓰기 경로 (미존재 시 bundledRanksFile 폴백)
  bundledRanksFile: string;  // 앱 번들 내 읽기 전용 data/market-cap.json 절대 경로
  secrets?: MarketSecrets | (() => MarketSecrets);
  onAlertNotify?: (payload: AlertNotificationPayload) => void | Promise<void>;
  onLog?: (entry: { level: 'info' | 'warn' | 'error'; scope: string; message: string; at: number }) => void;
  alertPollMs?: number;      // 기본 15000
  historyPollMs?: number;    // 기본 15000
}
```

---

## 3. 데이터 품질 메타데이터 (`DataQuality`)

3장(데이터 공백) 및 6장(칸별 배지)을 반영해 봉·호가·체결 응답에 구조화 품질 메타데이터를 포함한다.

```ts
export interface DataQuality {
  mode: 'realtime' | 'delayed' | 'sample' | 'unavailable';
  sideInferred?: boolean; // 체결 매수/매도 방향 추정 여부 (예: 미장/지연 표본)
  stale?: boolean;        // 오래된 스냅샷(예: Cboe EDGX >=180초)
  sourceTime?: number;    // 원본 시각 (Unix sec 또는 ms 명시)
  note?: string;          // 사용자 표시용 짧은 안내
}
```

---

## 4. 이름 있는 RPC 함수 규격 (12개)

모든 메서드는 `method(params, { signal })` 형태로 호출되며 `Object.hasOwn` 디스패치 테이블에 등록한다.

| # | 메서드 이름 | 입력 인자 (`params`) | 반환값 (`data`) | 비고 |
|---|---|---|---|---|
| 1 | `access.get` | `{}` | `{ kr: boolean, us: boolean, usDepth: boolean }` | `secrets()` 동적 평가(모듈 로드 고정 금지) |
| 2 | `ranks.get` | `{}` | `{ fetchedAt: string, kr: RankItem[], us: RankItem[], crypto: RankItem[] }` | `ranksFile` 우선, 미존재 시 `bundledRanksFile` |
| 3 | `screener.page` | `{ group: 'kr'\|'us'\|'crypto', interval?: '15m'\|'1h'\|'D', offset?: number, asOf?: number }` | `{ asOf: number, rankedAt: string, total: number, withinTop100: number, next: number\|null, items: ScreenerItem[] }` | 취소 시 15초 에러 캐시 오염 금지, 레인 체인 `.catch(() => {})` 복구 |
| 4 | `search.all` | `{ market: MarketId, q?: string }` | `Instrument[]` (최대 60건) | 접두사(`KRX:`, `US:`, `UPBIT:`, `BINANCE:`, `NASDAQ:`, `NYSE:`) 유지 |
| 5 | `search.symbols` | `{ market: MarketId, q?: string }` | `Instrument[]` (최대 40건) | 단일 시장 검색 |
| 6 | `bars.get` | `{ market: MarketId, symbol: string, interval: string, from: number, to: number }` | `{ bars: Bar[], source: string, tick?: number, quality: DataQuality }` | 기존 `X-Market-Source` / `X-Market-Tick` 헤더를 본문 필드로 승격 |
| 7 | `depth.snapshot` | `{ market: MarketId, symbol: string }` | `{ bids: [number, number][], asks: [number, number][], source: string, message?: string, retryMs?: number, quality: DataQuality }` | Binance `[string, string]`도 `[number, number]`로 정규화 |
| 8 | `prints.get` | `{ market: MarketId, symbol: string, since?: string }` | `{ prints: Print[], source: string, quality: DataQuality }` | `since` `/^\d{1,20}$/` 검증, Upbit `id` 64비트 문자열 보존 & `BigInt` 비교 |
| 9 | `alerts.get` | `{}` | `{ enabled: boolean, desktop: boolean, rules: AlertRuleView[], history: AlertHistoryItem[], recoveredFrom?: string }` | 손상 복구 시 백업 경로 알림 가능 |
| 10 | `alerts.change` | `AlertCommand` (`settings` \| `bulk` \| `combine` \| `create` \| `edit` \| `remove` \| `toggle`) | `{ snapshot: AlertsSnapshot, bulkResult?: { created: number, existing: number } }` | `bulk` 포함 일관 스냅샷 반환 |
| 11 | `orderHistory.read` | `{ market: MarketId, symbol: string, from?: number, to?: number, minute?: number }` | `OrderHistoryResult` | 최대 2시간(`7200`초) 제한, 분 경계 정렬 |
| 12 | `orderHistory.setRecording` | `{ market: MarketId, symbol: string, enabled: boolean }` | `OrderHistoryMeta` | 최대 4종목 제한, `kr` 접미사 거부 |

---

## 5. 이름 있는 구독 함수 규격 (2개) — 공유 허브 · 취소 · 흐름제어

### 5.1 `trades` 채널 (`subscribeTrades`)
- **허브 공유 키**: `trades:${market}:${symbol}` (동일 종목 다중 창/분할 차트는 상위 WebSocket 1개 공유).
- **입력**: `{ market: MarketId, symbol: string }` (`crypto` 또는 `access[market]` 필수, 미충족 시 `UNAVAILABLE`).
- **흐름 제어**:
  - 체결(`trade`): `50ms` 배칭 창으로 `{ type: 'trades', items: TradeTick[], dropped?: number, resyncRequired?: boolean }` 전송.
  - 구독자별 ACK 윈도우(`maxInFlight: 4`), 미확인 적체 버퍼 상한(`maxQueuedTrades: 2000`). 초과 시 오래된 틱 드롭 + `resyncRequired: true` 통지.
  - 국장 `0D` 호가(`depth`): latest-wins 덮어쓰기 + `250ms` 스로틀.
- **수신 이벤트**:
  - `{ type: 'open' }`
  - `{ type: 'status', message: string, level: 'info' | 'warn' | 'error' }`
  - `{ type: 'trades', items: TradeTick[], dropped?: number, resyncRequired?: boolean }`
  - `{ type: 'depth', bids: [number, number][], asks: [number, number][] }`
  - `{ type: 'close', reason: string, recoverable: boolean }`

### 5.2 `depth` 채널 (`subscribeDepth`)
- **허브 공유 키**: `depth:${market}:${symbol}`.
- **입력**: `{ market: 'us', symbol: string }`.
- **흐름 제어**: latest-wins 덮어쓰기 + `1500ms` 전송. 타이머는 `socket.on('close')`와 마지막 구독자 `unsub` 양쪽에서 멱등 정리.
- **수신 이벤트**:
  - `{ type: 'open' }`
  - `{ type: 'depth', bids: [number, number][], asks: [number, number][], observedAt: number }`
  - `{ type: 'unavailable', message: string }`
  - `{ type: 'close', reason: string, recoverable: boolean }`

---

## 6. 취소 · 동시성 · 종료 계약 (2단계 필수 준수)

1. **`catalog.mjs` `request()` 타임아웃 합성**: `options.signal` 전달 시 `AbortSignal.any([options.signal, AbortSignal.timeout(10000)])`로 10초 타임아웃이 소실되지 않도록 보장.
2. **공유 in-flight 작업 격리**: `catalog()`, `kiwoomToken()`, `screener`의 공유 Promise는 개별 호출자 `signal`로 중단하지 않고 호출자 대기만 race로 탈출. 엔진 종료 시에만 `shutdownSignal`로 일괄 중단.
3. **`AbortError` 삼킴 금지**: `stockBars` 폴백 `catch`와 `publicTrades` 페이지네이션 `catch`는 `if (signal?.aborted) throw error;`를 최우선 수행.
4. **`orderHistory` SQLite 안정성**: `open()` 반쪽 초기화 방지(완전 초기화 후 `db` 대입), `DatabaseSync(file, { timeout: 5000 })` + `PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=16777216;`, `BEGIN IMMEDIATE` + 안전 `ROLLBACK`, `close()` 시 `PRAGMA wal_checkpoint(TRUNCATE)` 후 `db.close()`.
5. **종료 시퀀스 (`engine.close()`)**:
   - 모든 구독 허브·타이머·소켓 종료 → `shutdownController.abort()` → `monitor.close()`(`state.enabled` 보존한 채 `dirty`만 저장) → `orderHistory.close()`(WAL 체크포인트 후 닫기).
   - Electron `main`은 `before-quit`에서 `{ type: 'shutdown' }` 전송 후 최대 3초 대기, 미종료 시 `engine.kill()`로 잔여 프로세스 0개 보장.
