# Market Desk 7단계 패키징 가이드

이 문서는 Market Desk Windows NSIS 설치본(`MarketDesk-Setup-<version>.exe`) 패키징 기준·아이콘·서명 없음 안내·라이선스 고지·검증 항목을 정리합니다. 루트 `package.json` 및 `electron/package.json` 버전(`1.0.0`)과 `electron/electron-builder.json` 설정(`build/icon.ico`, `deleteAppDataOnUninstall: false`)을 기준으로 `npm run dist`로 패키징합니다.

---

## 1. 기본 설치 형태 및 경로: `C:\Program Files\MarketDesk` (NSIS 설치본)

- **기본 배포 방식**: Windows **NSIS 설치본**(머신 전체 설치, `perMachine: true`)을 기본으로 하며, 설치 경로는 **`C:\Program Files\MarketDesk`** 를 사용합니다.
- **선정 사유** (초기 `icacls` 상속 검증 결과):
  - `C:\Program Files`는 `icacls` 상속 검증 결과 개별 AppContainer 제한 항목이 없고, `ALL APPLICATION PACKAGES` 및 제한된 응용 프로그램 패키지 권한을 상속받습니다.
  - 따라서 Electron의 렌더러/유틸리티 프로세스 샌드박스(`sandbox: true`)를 해제하거나 폴더 권한(`icacls`)을 수동으로 변경하지 않고도 정상 실행이 예상됩니다.
  - 단, `C:\Program Files\MarketDesk` 설치 시 관리자 권한(UAC) 승인이 필요하며, 실제 NSIS 설치본 생성 후 해당 경로 실기동은 7단계에서 최종 검증합니다(0단계 실기동은 `C:\MarketDesk`, Electron `45.3.4` / 내장 Node `24.22.3` 환경에서 통과 확인).

---

## 2. `%LOCALAPPDATA%` 및 `%TEMP%` 휴대용 EXE 사용 불가 사유

다음 두 방식은 **사용하지 않습니다**:

1. **사용자 폴더 설치본** (`%LOCALAPPDATA%\Programs\...` 등 `%USERPROFILE%` 하위 설치)
2. **휴대용 SFX(Self-Extracting) 단일 EXE** (`%TEMP%` 즉 `AppData\Local\Temp`에 압축을 풀어 실행하는 포터블 패키지)

**불가 사유**:
- 초기 `icacls` 상속 검증 결과, `%USERPROFILE%`, `AppData\Local` (`%LOCALAPPDATA%`), `AppData\Local\Temp` (`%TEMP%`), `AppData\Roaming` (`%APPDATA%`) 폴더에는 특정 AppContainer 항목 5개가 상속되어 있는 반면 **`ALL APPLICATION PACKAGES` 항목이 없습니다**.
- 이 ACL 조건에서 Electron을 실행하면 Chromium 샌드박스 프로세스가 실행 폴더를 읽지 못해 즉시 종료됩니다.
- 본 프로젝트의 보안 원칙상 `icacls`로 폴더 ACL을 임의로 변경하거나 `--no-sandbox` / `sandbox: false`로 샌드박스를 끄지 않으므로, `%LOCALAPPDATA%` 설치본과 `%TEMP%` 기반 휴대용 EXE는 채택할 수 없습니다.

---

## 3. `asarUnpack` 및 외부 리소스(`extraResources`) 구성 기준

Electron 패키징 시 `asar: true`를 기본으로 사용하되, 아카이브 내부에서 직접 로드할 수 없거나 사용자가 파일 시스템에서 직접 열람해야 하는 항목은 `asarUnpack` 또는 `extraResources`로 분리해야 합니다.

### 3.1 현재 코드베이스 기준 확인 사항
- **SQLite (`node:sqlite`)**: 현재 `feeds/order-history.mjs`(69행)는 외부 네이티브 애드온이 아니라 Electron 내장 Node의 `node:sqlite` (`DatabaseSync`)를 사용합니다. 따라서 현재 의존성 기준으로는 별도의 SQLite `.node` 바이너리가 없습니다.
- **런타임 데이터 저장 경로**: `electron/main.mjs`(96행)와 `market-service.mjs`(93, 991행)는 `app.getPath('userData')`를 데이터 디렉터리로 받아 `order-history.local.sqlite`(WAL 모드 포함)를 저장합니다. 읽기 전용인 `C:\Program Files\MarketDesk`가 아니라 쓰기 가능한 `%APPDATA%\market-desk-app` 등 `userData` 경로에 저장되므로 권한 충돌이 발생하지 않습니다.
- **프로젝트 내 기존 `.node` 파일**: `electron/node_modules/@electron-internal/extract-zip` 및 루트 `node_modules/@rollup` 등 개발/빌드 내부 도구에만 존재하며, 앱 런타임(`package.json`의 `fflate`, `openalgo-charts`, `pinets`)에는 현재 네이티브 `.node` 애드온이 없습니다.

### 3.2 패키징 시 `asarUnpack` / `extraResources` 지정 항목
현재 패키징 설정(`electron/electron-builder.json`)에서도 아래 항목을 포함하도록 구성합니다.

| 구분 | 대상 패턴 / 파일 | 사유 |
|---|---|---|
| 향후 `.node` 네이티브 애드온 | `**/*.node`, `**/*.dll` | Windows OS 로더(`LoadLibrary`)는 `app.asar` 내부의 네이티브 바이너리를 직접 로드할 수 없음. |
| SQLite 관련(향후 확장 및 데이터) | (향후 외부 SQLite 애드온 도입 시) 해당 `.node` 모듈<br>`data/market-cap.json` (또는 별도 `extraResources` 배치) | 향후 `better-sqlite3` 등 네이티브 SQLite 모듈을 추가하면 `.node` 언팩이 필수임. 또한 `electron/main.mjs`가 `utilityProcess.fork` 인자로 넘기는 `data/market-cap.json`처럼 Node/외부 프로세스 경계에서 직접 경로로 읽는 정적 데이터는 `asarUnpack` 또는 `extraResources`로 명확히 분리 관리하는 것이 안전함. 런타임 `order-history.local.sqlite`는 반드시 `app.getPath('userData')` 유지. |
| 라이선스 및 고지 파일 | `THIRD_PARTY_LICENSES.txt`<br>`node_modules/openalgo-charts/LICENSE`, `NOTICE`<br>`node_modules/pinets/LICENSE`<br>`vendor/open-dom-heatmap/LICENSE`<br>`node_modules/fflate/LICENSE` | 사용자가 설치 폴더에서 텍스트 편집기 등으로 직접 열어 확인할 수 있도록 `asarUnpack` 또는 `extraResources`(설치 루트/리소스 폴더)로 평문 배치. |
| Electron/Chromium 기본 라이선스 | `LICENSE`, `LICENSES.chromium.html` | Electron 배포본 루트(예: `C:\MarketDesk\LICENSE` 1,096B, `C:\MarketDesk\LICENSES.chromium.html` 5,705,935B)에 포함된 파일을 설치 루트(`C:\Program Files\MarketDesk\`)에 그대로 유지. |

---

## 4. 레거시 파일 정리 (완료)

`server.mjs`, `desktop/`(Tauri 2 시제품), `src/desktop-bridge.js`와 옛 개선계획 문서는 이미 제거되었습니다. 루트 `package.json`의 `dev`·`start`는 `npm --prefix electron start`를 가리키고, 웹 서비스는 `npm run service`(`server/server.mjs`)로 실행합니다.

---

## 5. 서명 미적용 시 Windows SmartScreen 확인 절차

개인용 배포본은 상용 코드 서명 인증서(EV/OV Code Signing)를 적용하지 않으므로, 패키징 완료 후 Windows Defender SmartScreen 동작을 직접 확인해야 합니다(현재 **미검증** 항목).

### 5.1 확인 절차
1. **Mark of the Web(MoTW) 상태 확인**:
   - 로컬에서 빌드한 직후와 달리 외부/다운로드 경로를 거친 파일에는 `Zone.Identifier` 대체 데이터 스트림(ADS)이 붙어 SmartScreen 검사가 강제됩니다.
   - 확인 시 테스트용 사본에 `Zone.Identifier`가 있는 상태(예: 브라우저/공유 폴더 다운로드 또는 ADS 부여)와 없는 상태 모두에서 NSIS 설치본(`.exe`) 및 설치된 `C:\Program Files\MarketDesk\MarketDesk.exe` 실행 여부를 확인합니다.
2. **SmartScreen 경고 우회 및 정상 기동 확인**:
   - "Windows의 PC 보호(Windows protected your PC)" 파란 창이 표시되면 **추가 정보(More info)** → **실행(Run anyway)** 선택 시 UAC(관리자 권한) 프롬프트로 정상 진입하고 설치가 완료되는지 확인합니다.
   - 설치 후 `C:\Program Files\MarketDesk\` 실행 시 불필요한 재경고나 Windows Defender 오탐 차단(Quarantine)이 발생하지 않는지 확인합니다.
3. **패키징 최종 통과 계측**:
   - 설치본 파일 크기 및 설치 후 디스크 점유 크기 측정
   - 첫 실행 시간(Cold Start) 및 작업 관리자/앱 메트릭 기준 메모리 사용량 측정
   - `C:\Program Files\MarketDesk` 실기동 상태에서 LISTEN 포트 0개, 루프백 연결 0개, 콘솔 오류 0건 재검증

---

## 6. 배포 범위 및 라이선스 준수 유의사항

- 루트 `THIRD_PARTY_LICENSES.txt`에 수록된 12개 구성요소(`openalgo-charts`, `pinets`, `open-dom-heatmap`, `fflate`, `Electron/Chromium`, `ws`, `flowmap-gl`, `oakscript`, `lwc-indicators`, `acorn`, `acorn-walk`, `astring`)의 고지문을 패키징 결과물(`extraResources` 및 앱 내 설정 > 앱 정보 및 라이선스)에 포함해야 합니다.
- 앱 아이콘은 직접 제작한 `build/icon.ico`(16~256px 다중 해상도), `build/icon.png`(256x256), `build/icon.svg`를 사용합니다.
- 특히 `pinets` (`0.13.1`)는 **`AGPL-3.0-only`** 라이선스입니다. 현재 확정된 운영 범위는 **개인(단독) 사용**이므로 내부 실행에 제약이 없으나, 향후 타인에게 설치본을 배포(conveying)하거나 네트워크 서비스 형태로 제공할 경우 AGPL-3.0 제6조·제13조의 소스 코드 공개(Corresponding Source) 의무를 반드시 사전에 검토·충족해야 합니다.
