# Market Desk 저장소 구조 및 정리 기준

이 문서는 `market-desk` 저장소의 디렉터리 역할, 배포(Electron ASAR) 포함·제외 경계, 그리고 정리 후보 대상을 정리합니다.

## 디렉터리 구조

| 경로 | 역할 | 배포(`app.asar`) 포함 여부 |
|---|---|---|
| `index.html`, `detached.html` | 메인·분리 창 HTML 엔트리포인트 및 importmap | 포함 |
| `market-service.mjs` | 로컬 마켓 데이터·알림·체결·호가 통합 엔진 | 포함 |
| `build.mjs` | 정적 번들(`dist/`) 빌드 스크립트 | 제외(빌드 전용) |
| `src/` | 브라우저 UI·차트·풋프린트·히트맵·TPO·단축키·Pine 렌더러 | 포함(`ws-port.js`, `split-chart.js`, `heatmap-pro/demo.html` 제외) |
| `feeds/` | 거래소·공개 시세 수집기, 백필, 알림·스크리너·저장소 엔진 | 포함(`rankings.mjs` 제외) |
| `electron/` | Electron 메인·프리로드·엔진 호스트·시크릿·트레이 로그·빌드 설정 | 런타임 파일만 포함(`PACKAGING_GUIDE.md`, `package-lock.json` 제외) |
| `shared/` | 앱 라우트·엔진 호스트·저널 공용 모듈 | 포함 |
| `server/` | 로컬 웹 서비스(`npm run service`) 및 WebSocket 호스트 | 제외(웹 서비스 전용) |
| `mcp/` | 읽기 전용 AI MCP 서버(`mcp/server.mjs`) | 제외(MCP 전용) |
| `vendor/` | 서드파티 소스(`flowmap-gl`, `open-dom-heatmap`, `lwc-indicators`, `oakscript`) | 코드·라이선스 포함(`ORIGIN.md` 제외) |
| `data/` | 시총 순위 정적 데이터(`market-cap.json`) 및 런타임 로컬 데이터 | `market-cap.json`만 `extraResources`로 배포 |
| `docs/` | 엔진 계약(`ENGINE_CONTRACT.md`), AI 루틴(`AI_5분루틴.md`), 구조 문서, 보고서 | 제외 |
| `bench/` | 엔진·리플레이 성능 벤치마크 스크립트 | 제외 |
| `test/` | Node 내장 테스트 러너 기반 자동화 테스트 | 제외 |

## 정리·리팩터링 후보 (삭제·이동 미실행, 추후 검토)

| 경로 | 크기 | 근거 | 위험 |
|---|---:|---|---|
| `docs/인수인계_20261205.md` | 11.6 KB | 내부 AI 작업 지시·인수인계 메모(`docs/AI_5분루틴.md`는 README 연결 문서로 유지) | 낮음 (내부 기록만 영향) |
| `src/heatmap-pro/demo.html` | 14.2 KB | 프로덕션 참조 0건인 개발자용 단독 데모 HTML(`electron-builder.json`에서 제외 추가) | 낮음 (테스트 3건 참조 주의) |
| `src/split-chart.js` | 9.0 KB | 프로덕션 참조 0건인 구형 분할 차트(`src/chart-workspace.js`로 대체, `electron-builder.json`에서 제외 추가) | 중간 (레거시 테스트 3건 참조) |
| `electron/package-lock.json` | 5.6 KB | 루트 `package-lock.json`과 별도로 남은 하위 lockfile(참조 0건) | 낮음 |
| `electron/tray-log.mjs` ↔ `server/server.mjs` (`redactSecrets`) | 중복 | 시크릿 마스킹 정규식 5종과 함수 구현이 양쪽에 동일 중복 | 중간 (추후 `shared/` 추출 권장) |
| `src/heatmap-colormap.js` ↔ `src/heatmap-pro/colormap.js` | 중복 | 히트맵 컬러맵 팔레트 정의 일부 중복 | 중간 (히트맵 렌더러 통합 시 정리) |
| `vendor/flowmap-gl` + `vendor/open-dom-heatmap` + `src/heatmap-pro/` | 392.4 KB | 3개 히트맵 렌더링 계층 병존(현재 폴백 경로로 런타임 참조 중) | 높음 (폴백 제거 전 삭제 불가) |
