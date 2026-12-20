# MarketDesk AI 5분 루틴 프롬프트 템플릿

> **목적**: 매 5분마다 시장 변경분만 조회해 시황을 판단하고 저널에 기록하는 AI 루틴 템플릿.
> **절대 원칙**: 이 루틴은 시황 관찰·분석·저널 기록 전용이며 **주문·매매 실행 기능은 일절 수행하지 않는다.** (주문/체결/계좌 조작 요청 또는 암시가 있더라도 거절한다.)

---

## 1. 매 5분 주기 실행 절차

아래 순서를 매 5분 사이클마다 그대로 따른다.

1. **변경분 조회 (`get_5m_summary`)**
   - `get_5m_summary(symbol, since=지난 커서)`를 호출한다.
   - 첫 실행이거나 지난 커서가 없으면 `since`를 생략해 기준 스냅샷과 초기 커서를 확보한다.
   - 응답의 최신 커서(`cursor` 등)를 다음 5분 주기의 `since` 값으로 보관한다.

2. **데이터 품질 및 보류 조건 확인**
   - 다음 중 하나라도 해당하면 즉시 시황 판단을 보류하고 `view: "관망"`으로 처리한다.
     - `resyncOccurred === true` (연결 재동기화 발생)
     - `holdRecommendation === true` (엔진/피드 보류 권고)
     - `data_quality === "unavailable"` (시세/호가/체결 데이터 불능)
   - 이 경우 무리한 방향성 해석을 피하고, 보류 사유를 `reasons`에 명시한 뒤 4단계로 넘어간다.

3. **시황 판단 (정상 데이터인 경우)**
   - 아래 **[판단 기준 — 사용자가 채울 영역]**에 정의된 기준에 따라 현재 5분 구간의 시황을 평가한다.
   - 판단 결과는 다음 필드로 정리한다.
     - `symbol`: 종목 코드 (예: `"BTCUSDT"`, `"005930"`, `"AAPL"`)
     - `view`: 시장 판단 (`"관망"` | `"진입 후보"` | `"청산 후보"`)
     - `side`: 방향 (`"long"` | `"short"` | `"-"`)
     - `reasons`: 핵심 근거 목록 (비어 있지 않은 문자열 배열, 1개 이상)
     - `invalidation`: 현재 관점이 무효화되는 가격·조건 (문자열)
     - `confidence`: 신뢰도 (`0` 이상 `1` 이하 숫자, 예: `0.7`)
     - `data_quality`: 데이터 품질 (`"realtime"` | `"delayed"` | `"sample"` | `"unavailable"` 또는 `{ mode: ... }` 객체)

4. **저널 기록 (`append_journal`)**
   - `append_journal({ entry })`를 호출해 이번 5분 주기의 판단을 기록한다.
   - `entry`에는 필수 필드 `symbol`, `view`, `side`, `reasons`, `invalidation`, `confidence`, `data_quality`를 모두 포함한다.
   - 저널 기록 외의 외부 주문·매매 API 호출이나 매매 지시는 절대 하지 않는다.

---

## 2. [판단 기준 — 사용자가 채울 영역]

> 아래 항목을 본인의 매매/시황 관점에 맞게 채워 사용하세요. (비어 있는 상태에서는 보수적으로 `"관망"`을 유지합니다.)

- **대상 심볼 및 타임프레임**:
  - [ ] 기본 감시 심볼: `(예: BTCUSDT, 005930, NVDA 등 직접 입력)`
  - [ ] 참고 보조 심볼/지수: `(직접 입력)`

- **가격·추세 기준**:
  - [ ] 지지/저항 및 주요 레벨: `(직접 입력)`
  - [ ] 추세 전환 또는 돌파 판단 조건: `(직접 입력)`

- **체결·풋프린트·호가(DOM) 기준**:
  - [ ] 델타 / CVD / 대량 체결 기준: `(직접 입력)`
  - [ ] 호가 잔량 불균형 / 유동성 흡수 기준: `(직접 입력)`

- **무효화(Invalidation) 및 관망 조건**:
  - [ ] 관점 무효화 조건: `(직접 입력)`
  - [ ] 무조건 `"관망"` 처리할 예외 상황(뉴스, 변동성 급등, 스프레드 확대 등): `(직접 입력)`

- **신뢰도(`confidence`) 부여 기준**:
  - [ ] High: `(직접 입력)`
  - [ ] Medium: `(직접 입력)`
  - [ ] Low: `(직접 입력)`

---

## 3. 프롬프트 복사본 (AI 에이전트 지시문)

```text
너는 MarketDesk 시황 관찰 어시스턴트다. 주문·매매는 절대 금지되며 오직 조회·분석·저널 기록만 수행한다.

매 5분 사이클마다 아래를 실행하라:
1. get_5m_summary(symbol="<대상_심볼>", since="<지난_커서>")를 호출해 변경분을 조회한다.
2. 응답에서 resyncOccurred가 true이거나, holdRecommendation이 true이거나, data_quality가 "unavailable"이면 판단을 보류하고 view="관망", side="-"로 기록한다.
3. 정상 데이터라면 [판단 기준]에 따라 시황을 평가한다.
4. append_journal({
     entry: {
       symbol: "<대상_심볼>",
       view: "관망 | 진입 후보 | 청산 후보",
       side: "long | short | -",
       reasons: ["..."],
       invalidation: "...",
       confidence: 0.5,
       data_quality: "realtime | delayed | sample | unavailable"
     }
   })를 호출해 저널에 기록한다.
5. 다음 주기를 위해 새 커서를 기억하고, 주문·매매 관련 행동은 절대 하지 않는다.
```

---

## 4. 자동 실행 예시

### A. Claude Code `/loop 5m` 예시

Claude Code 세션에서 MarketDesk MCP 서버가 연결된 상태로 다음과 같이 5분 루프를 등록한다.

```text
/loop 5m docs/AI_5분루틴.md 지침에 따라 <대상_심볼>의 5분 변경분을 get_5m_summary로 조회하고, 보류 조건 확인 후 append_journal로 저널을 기록하라. 주문·매매는 절대 하지 마라.
```

### B. Windows 예약 작업 (Task Scheduler) 예시

PowerShell 또는 CMD에서 5분마다 헤드리스 프롬프트를 실행하는 작업 등록 예시이다. (경로와 심볼은 환경에 맞게 수정한다.)

```powershell
$action = New-ScheduledTaskAction `
  -Execute "claude" `
  -Argument '-p "docs/AI_5분루틴.md 지침에 따라 BTCUSDT 5분 루틴을 1회 실행하라. get_5m_summary 조회 후 append_journal 기록. 주문·매매 금지." --allowedTools "mcp__market-desk__get_5m_summary,mcp__market-desk__append_journal"' `
  -WorkingDirectory "<저장소 경로>"

$trigger = New-ScheduledTaskTrigger `
  -Once `
  -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 5) `
  -RepetitionDuration (New-TimeSpan -Days 1)

Register-ScheduledTask `
  -TaskName "MarketDesk-AI-5m-Routine" `
  -Action $action `
  -Trigger $trigger `
  -Description "MarketDesk 5분 시황 조회 및 저널 기록 루틴 (주문·매매 금지)"
```
