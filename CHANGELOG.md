# 변경 기록

## 0.2.0 - 2026-08-12

### 변경

- 홈 DOM 재구성, `head` 정리, timer 취소와 광범위한 media attribute 덮어쓰기를 제거했습니다.
- 검증된 화면 밖 Slick 슬라이드만 처리하는 원본 보존형 `content-visibility` 최적화로 교체했습니다.
- 광고·상호작용 콘텐츠 제외, bounded mutation queue, 변경 journal과 fail-closed rollback을 추가했습니다.
- DOM identity, 폼·timer·iframe·ARIA·광고 geometry와 동적 mutation을 실제 Chrome에서 검사하는 회귀 테스트를 추가했습니다.
- 프로파일러를 명시적 확장 설치, 분리 preflight, PerformanceObserver, CDP 전송량, fresh-profile AB/BA 비교 방식으로 다시 작성했습니다.
- ESLint, Stylelint, Prettier, CI, 보안 audit와 결정적 Chrome 배포 ZIP을 추가했습니다.

### 제거

- 파괴적 renderer 시절의 DOM 감소 목표와 재현할 수 없는 성능 수치를 제거했습니다.

## 0.1.0

- 초기 실험용 확장 프로그램과 Puppeteer 프로파일러를 추가했습니다.
