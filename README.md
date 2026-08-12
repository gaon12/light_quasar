# Light Quasar

Light Quasar는 퀘이사존의 원본 DOM과 기능을 유지하면서, 검증된 화면 밖 캐러셀 슬라이드의 렌더링 작업만 줄이는 Chrome 확장 프로그램입니다.

사이트를 다시 그리거나 콘텐츠를 삭제하지 않습니다. 광고·후원 영역, 스크립트, 폼, 접근성 정보, 미디어 로딩 힌트와 네트워크 요청도 변경하지 않습니다. 안전하다고 확인할 수 없는 구조에서는 최적화하지 않는 것이 기본 원칙입니다.

## 현재 동작

확장은 `window.load` 이후 `.content-board-area` 안에서 다음 여섯 종류의 Slick 캐러셀만 검사합니다.

- `column-content-item-area`
- `carousel-grid-content-wrap`
- `news-content-item-area`
- `forum-latest-list-area`
- `best-content-item-area`
- `hotdeal-content-area`

가로 캐러셀에 2~64개의 슬라이드가 있고 모든 슬라이드의 실측 크기가 같을 때, 비활성 상태인 화면 밖 슬라이드에만 다음 확장 소유 상태를 가역적으로 적용합니다.

- `qzl-native-slick-guard` 클래스
- `--qzl-intrinsic-inline-size`, `--qzl-intrinsic-block-size` CSS 변수
- 위 상태에 한정된 `content-visibility: auto`와 실측 `contain-intrinsic-size`

활성 슬라이드는 CSS 선택자에서 자동으로 제외됩니다. 동적으로 추가되거나 상태가 바뀐 슬라이드는 해당 컨테이너 내부만 관찰하고, 제한된 작업 큐에서 짧게 나누어 검사합니다.

다음 조건 중 하나라도 있으면 해당 페이지에서 적용하지 않거나 이미 적용한 변경을 모두 되돌립니다.

- 세로·adaptive-height 캐러셀, 0 크기 또는 서로 다른 크기의 슬라이드
- iframe, video, canvas, form, button, 입력 요소, live region 등 상호작용·임베드 콘텐츠 포함
- 광고·후원 marker 또는 알려진 광고 URL 경계 포함
- DOM 구조 변경, 지원 CSS 부재, 처리 큐·변경 journal 한도 초과
- 실행 중 예외, 창 크기 변경, `pagehide`

rollback 이후에는 새로고침 전까지 다시 시작하지 않습니다.

## 원본 보존 계약

Light Quasar가 유지하려는 계약은 다음과 같습니다.

- 원본 노드의 identity, 부모·형제 순서, 텍스트와 작성자 속성을 보존합니다.
- `head`, script, style, meta, form, ARIA, 포커스 순서와 iframe identity를 변경하지 않습니다.
- 이미지·iframe·video의 `loading`, `decoding`, `fetchpriority`, `preload` 값을 덮어쓰지 않습니다.
- 페이지 timer, interval, animation frame 또는 이벤트 리스너를 취소하지 않습니다.
- 광고·후원 subtree를 삭제·복제·재배치하거나 네트워크 요청을 차단하지 않습니다.
- 확장이 소유한 클래스 하나와 CSS 변수 두 개만 변경하며, compare-and-swap 방식으로 되돌립니다.

광고 판별은 marker와 URL denylist를 이용한 방어적 검사입니다. 알 수 없는 새 사이트 구조를 무조건 안전하다고 증명하지 않으며, 정확한 allowlist와 일치하지 않으면 no-op으로 남습니다.

## 성능 상태

과거 프로토타입의 DOM 재구성 수치와 성능 표는 현재 보존형 구현에 적용되지 않습니다. 현재 버전에 대해 공개할 수 있는 통계적 성능 향상 수치는 아직 없습니다.

`npm run profile:fast`는 한 쌍만 실행하는 동작 확인용 smoke test입니다. 결과에 `nonStatistical: true`가 기록되며 성능 주장에 사용할 수 없습니다. 정식 프로파일은 기본 6쌍을 AB/BA 순서로 교대 실행하지만, 라이브 사이트의 광고·트래픽 제어·콘텐츠 변동 때문에 반복 결과와 원본 JSON을 함께 검토해야 합니다.

보존형 최적화의 의도상 DOM 노드 수와 네트워크 요청 수가 감소하지 않는 것이 정상입니다.

## 설치

1. 저장소를 내려받습니다.
2. Chrome 또는 Edge에서 `chrome://extensions`를 엽니다.
3. 개발자 모드를 켭니다.
4. `압축해제된 확장 프로그램을 로드합니다`를 누릅니다.
5. 이 저장소의 `extension` 디렉터리를 선택합니다.
6. `https://quasarzone.com/` 또는 `https://www.quasarzone.com/`을 새로고침합니다.

Manifest V3이며 별도 권한이나 `host_permissions`를 요청하지 않습니다. content script match 범위는 위 두 HTTPS 호스트뿐입니다.

## 개발과 검증

요구 사항은 Node.js 20.19 이상과 Chrome 또는 Edge입니다. Windows의 Chrome 151과 Puppeteer 24.43.1 조합으로 검증했습니다.

```powershell
npm ci
npm run ci
```

`npm run ci`는 다음 게이트를 순서대로 실행합니다.

- ESLint와 Stylelint
- Prettier formatting 검사
- manifest·패키징·통계 단위 테스트
- 실제 로컬 Chrome을 사용하는 DOM 보존·rollback·접근성·mutation 성능 회귀 테스트
- high 이상 `npm audit`

라이브 퀘이사존 프로파일은 외부 상태에 따라 달라지므로 PR 병합 게이트에 포함하지 않습니다.

## 프로파일러

빠른 smoke test:

```powershell
npm run profile:fast
```

기본 6쌍 AB/BA 비교:

```powershell
npm run profile
```

브라우저 창을 표시하려면 다음 명령을 사용합니다.

```powershell
npm run profile:headed
```

여러 페이지를 지정할 수 있지만 HTTPS 퀘이사존 호스트만 허용됩니다.

```powershell
$env:QZ_URLS='https://quasarzone.com/,https://quasarzone.com/bbs/qb_free'
npm run profile
```

일반 설치 위치에서 브라우저를 찾지 못하면 실행 파일을 지정합니다.

```powershell
$env:PUPPETEER_EXECUTABLE_PATH='C:\Path\To\chrome.exe'
npm run profile:fast
```

고급 환경 변수는 `QZ_PROFILE_PAIRS`, `QZ_PROFILE_SETTLE_MS`, `QZ_PROFILE_NETWORK_IDLE_TIMEOUT_MS`, `QZ_PROFILE_ARM_COOLDOWN_MS`입니다. 조건을 하나라도 바꾼 결과는 자동으로 비통계 실행으로 표시됩니다.

프로파일러는 다음 방식으로 잘못된 비교를 차단합니다.

- baseline과 확장 arm마다 새 Chrome 프로세스와 새 user-data directory 사용
- 측정 브라우저와 분리된 throwaway Chrome에서 baseline·확장 preflight 수행
- `installExtension()` 완료와 설치 경로·이름·버전·활성 상태 확인
- 실제 fixture의 JS·CSS 적용과 대상 페이지 isolated world 주입 확인
- 탐색 실패, HTTP 오류, challenge 페이지, 경로가 달라지는 redirect를 hard failure 처리
- 탐색 전 PerformanceObserver 설치 후 FCP, LCP, session-window CLS, long task와 관측된 INP candidate 수집
- CDP `Network.loadingFinished.encodedDataLength` 기반 전송량 집계와 redirect hop 보존
- 실패 또는 미완료 요청이 있으면 encoded-byte 비교 표본 제외
- URL·pair·arm별 고유 viewport screenshot과 raw run 저장
- complete pair만 사용한 median, IQR, paired absolute/percent delta 출력
- 한 arm이라도 실패하면 partial report를 남기고 exit code 1 반환

결과는 `reports/profile-<run-id>/report.json`과 같은 디렉터리의 PNG에 저장됩니다. 상호작용을 실행하지 않은 경우 INP candidate는 `null`이 정상입니다.

## 배포 ZIP

```powershell
npm run package:extension
```

`dist/light-quasar-v<version>.zip`이 생성됩니다. 아카이브 루트에는 `manifest.json`과 `src/`만 들어가며, 파일 순서·timestamp가 고정되어 같은 소스에서는 동일한 ZIP 바이트가 생성됩니다.

## 프로젝트 구조

```text
extension/                  Chrome 확장 프로그램
  manifest.json
  src/
scripts/
  package-extension.mjs    결정적 배포 ZIP 생성기
  profile-core.mjs         검증·네트워크·통계 순수 로직
  profile.mjs              Chrome 프로파일 실행부
test/                       단위·브라우저 보존 회귀 테스트
```

## 제약

- 사이트의 클래스명이나 Slick 구조가 바뀌면 최적화가 no-op이 될 수 있습니다.
- `content-visibility`와 4-value `contain-intrinsic-size`를 지원하지 않는 브라우저에서는 동작하지 않습니다.
- VRAM은 안정적인 페이지 단위 CDP 지표가 없어 직접 성능 지표로 보고하지 않습니다.
- 라이브 프로파일은 사이트 서버와 광고 응답의 영향을 받으며 결정적 기능 테스트를 대체하지 않습니다.

## 상표와 비공식 고지

퀘이사존, QUASARZONE 및 관련 로고와 명칭은 각 권리자의 자산입니다. 이 저장소와 확장 프로그램은 퀘이사존의 공식 프로젝트가 아니며, 퀘이사존과 제휴하거나 보증받지 않았습니다.

## 라이선스

[MIT License](LICENSE)로 배포합니다.
