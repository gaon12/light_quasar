# Light Quasar

Light Quasar는 퀘이사존 웹사이트를 더 가볍게 보기 위한 비공식 Chrome 확장 프로그램입니다.

퀘이사존은 유용한 커뮤니티이지만, 홈 화면 기준 DOM 노드가 6,000개를 넘고 이미지, 슬라이더, 스크립트, 광고 영역이 함께 동작하면서 CPU/RAM/VRAM 부담이 커질 수 있습니다. 이 프로젝트의 목표는 사이트의 UI, 광고, 스폰서, 콘텐츠 영역을 임의로 제거하지 않고 렌더링 비용과 페이지 부하를 줄이는 것입니다.

## 목표

- 퀘이사존의 기존 화면 구조와 사용 흐름을 최대한 유지합니다.
- 광고, 후원, 스폰서, 배너 영역을 차단하거나 삭제하는 확장이 아닙니다.
- 홈 화면의 DOM을 500개 이하로 유지하는 것을 우선 목표로 합니다.
- 스크롤 밖 영역은 필요한 시점에만 붙이고, 이미지와 iframe은 브라우저 기본 lazy load를 적극 사용합니다.
- 게시판, 핫딜, 본문 페이지는 UI가 틀어지지 않도록 보수적인 최적화만 적용합니다.

## 현재 적용된 최적화

- 홈 화면을 가벼운 DOM으로 다시 렌더링합니다.
- 원본 상단 내비게이션, 로그인 박스, 주요 콘텐츠, 랭킹/댓글 영역, 광고/스폰서 위치를 최대한 보존합니다.
- 홈 화면의 하단 섹션은 skeleton 슬롯으로 시작하고, 스크롤 근처에 올 때 실제 내용을 붙입니다.
- 이미지는 `IntersectionObserver` 기반 lazy load와 정적 skeleton UI를 사용합니다.
- 비홈 페이지에서는 원본 DOM을 갈아엎지 않고 `loading="lazy"`, `decoding="async"`, `fetchPriority`, `content-visibility`, containment를 적용합니다.
- 동적으로 추가되는 이미지/iframe/video도 MutationObserver로 묶어서 한 번씩만 가볍게 처리합니다.
- 연속 shimmer 애니메이션처럼 비용이 큰 placeholder 효과는 쓰지 않습니다.

## 성능 비교

`npm run profile:fast`로 측정한 홈 화면 기준 결과입니다. 사이트 상태, 로그인 여부, 광고 응답, 브라우저 상태에 따라 숫자는 달라질 수 있습니다.

| 항목                   | 기본 사이트 | Light Quasar |   변화 |
| ---------------------- | ----------: | -----------: | -----: |
| DOM nodes              |       6,811 |          146 | -97.9% |
| JS heap used           |     57.7 MB |      29.8 MB | -48.3% |
| Layout count           |         296 |          165 | -44.3% |
| Recalc style count     |       1,694 |          317 | -81.3% |
| Task duration          |      20.728 |       13.775 | -33.5% |
| Resources              |         655 |          556 | -15.1% |
| Encoded resource bytes |     13.0 MB |      11.5 MB | -11.5% |

홈 화면은 현재 상단 viewport와 스크롤 중에도 대체로 130-190개 수준의 DOM을 유지했습니다. 게시판/본문/핫딜 페이지는 원본 UI 안정성을 우선해 DOM을 강제로 500개 이하로 줄이지 않고, lazy load와 렌더링 비용 감소 중심으로 처리합니다.

추가 spot check 결과입니다.

| 페이지      |   DOM | JS heap | Recalc style | Script duration | Task duration | Resources |
| ----------- | ----: | ------: | -----------: | --------------: | ------------: | --------: |
| 게시판 목록 | +0.5% |  -14.3% |       -40.9% |          -55.3% |        -52.1% |    -26.6% |
| 본문        |  0.0% |  -27.3% |       -55.8% |          -42.4% |        -16.9% |    +25.2% |

본문 페이지의 resource count와 encoded bytes는 샘플에 따라 증가할 수 있어 추가 개선 대상입니다. UI 안정성을 해치지 않는 선에서 iframe/media 우선순위 조정과 본문 하단 영역의 더 정교한 lazy 처리 여지가 있습니다.

## 설치

1. Chrome 또는 Edge에서 `chrome://extensions`를 엽니다.
2. 개발자 모드를 켭니다.
3. `압축해제된 확장 프로그램을 로드합니다`를 누릅니다.
4. 이 저장소의 `extension` 폴더를 선택합니다.
5. `https://quasarzone.com/`에 접속합니다.

## Puppeteer 측정

의존성을 설치합니다.

```powershell
npm install
```

홈 화면을 빠르게 비교합니다.

```powershell
npm run profile:fast
```

여러 페이지를 비교하려면 PowerShell에서 `QZ_URLS`를 지정합니다.

```powershell
$env:QZ_URLS='https://quasarzone.com/,https://quasarzone.com/bbs/qc_qsz,https://quasarzone.com/bbs/qc_qsz/views/2140940,https://quasarzone.com/bbs/qb_saleinfo'
npm run profile:fast
```

브라우저 창을 직접 보면서 측정하려면 다음을 사용합니다.

```powershell
npm run profile:headed
```

리포트와 스크린샷은 `reports/`에 저장됩니다. Chrome 또는 Edge가 일반적인 위치에 없다면 `PUPPETEER_EXECUTABLE_PATH`를 지정할 수 있습니다.

```powershell
$env:PUPPETEER_EXECUTABLE_PATH='C:\Path\To\chrome.exe'
npm run profile:fast
```

## 한계

- VRAM 사용량은 Puppeteer와 Chrome DevTools Protocol에서 안정적인 페이지 단위 지표로 직접 제공되지 않습니다.
- 그래서 이 프로젝트는 DOM 수, JS heap, layout/recalc style 횟수, task duration, resource 수, 이미지/iframe lazy load 상태를 중심으로 비교합니다.
- 퀘이사존의 HTML 구조나 클래스명이 바뀌면 일부 영역의 수집 또는 렌더링이 달라질 수 있습니다.
- 광고와 스폰서 영역은 보존 대상이므로 광고 차단 확장처럼 네트워크 요청을 제거하지 않습니다.

## 상표 및 비공식 고지

퀘이사존, QUASARZONE, 관련 로고와 명칭은 해당 회사 또는 권리자의 자산입니다. 이 저장소와 확장 프로그램은 퀘이사존 공식 프로젝트가 아니며, 퀘이사존과 제휴하거나 보증을 받은 프로젝트가 아닙니다.

## 기여

개선 여지나 버그 등이 있다면, Issue나 Pull Request로 알려주세요. 특히 다음 정보가 있으면 확인이 훨씬 빠릅니다.

- 문제가 발생한 URL
- 확장 적용 전/후 스크린샷
- `reports/profile-*.json`
- UI가 사라졌거나 광고/스폰서 영역이 의도치 않게 제거된 사례
- CPU/RAM 사용량 또는 스크롤 체감이 나빠진 페이지

## 라이선스

이 확장 프로그램의 소스 코드는 [MIT License](LICENSE)로 배포됩니다.
