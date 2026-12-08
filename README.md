# C·H·N·O Crash — 카페인 타이머 v2

체내 카페인 잔량이 줄어드는 만큼 화면 전체의 색이 **에스프레소 앰버 → 선셋 코랄 → 트와라이트 인디고 → 코발트 블루 → 미드나잇 네이비**로 흐르는 카페인 타이머(PWA)입니다. 1편 [C·H·N·O Timer](https://github.com/jjoljjol/C-H-N-O-Timer)의 음료 DB와 계산을 그대로 잇고, 보는 방식과 기록 방식을 새로 만들었습니다.

- 앱: https://jjoljjol.github.io/C-H-N-O-crash/
- 가이드: https://jjoljjol.github.io/C-H-N-O-crash/guide.html
- 개인정보처리방침: https://jjoljjol.github.io/C-H-N-O-crash/privacy.html
- 1편: https://jjoljjol.github.io/C-H-N-O-Timer/

## v2에서 새로 생긴 것

| 기능 | 내용 |
| --- | --- |
| **Crash Gradient** | 잔량 ÷ 숙면 임계 비율에 따라 배경·카드 글로우·액센트가 연속 변화. 다섯 정거장을 OKLab에서 보간하고 CSS `@property`로 1.2초 전환 |
| **시간 흐름 미리보기** | +0~+14시간 슬라이더. 그 시점의 잔량·숙면까지 남은 시간·색을 즉시 반영, “지금으로” 버튼 |
| **내 음료** | 이름·분류(커피/티/에너지/기타)·용량·카페인을 localStorage에 저장. 기본 DB와 같이 검색·즐겨찾기·원클릭 기록 |
| **바코드 스캔** | 카메라(`getUserMedia`) + 사진 업로드 + 번호 직접 입력. `BarcodeDetector` 우선, 없으면 `@zxing/browser` CDN 폴백. Open Food Facts로 제품명·용량 자동 입력 |
| **수면 피드백 보정** | 누운 시각·잠들기까지 걸린 시간·수면 체감을 기록해 개인 반감기를 3.0~9.0시간 안에서 추정. 한 번에 최대 1.5시간만 보정 |
| **과다 섭취 가드** | 1일 권고량 초과 또는 취침 시 임계 초과 시 확인 모달. `PARTNER_RECOMMENDATION_SLOT` 포함 |
| **PWA** | `manifest.webmanifest`, 서비스 워커 앱 셸 캐시, 오프라인 동작. `beforeinstallprompt`에서 `preventDefault()`를 호출하지 않아 브라우저 자동 설치 배너를 그대로 둠 |
| **AdSense** | `ca-pub-9123074917105769` 소유권 메타·스크립트. 광고가 없어도 앱 기능은 모두 동작 |

서버·계정·로그인이 없습니다. 카페인 기록, 프로필, 내 음료, 수면 기록은 모두 브라우저 localStorage에만 남습니다.

## 계산

```
C(t) = Σ Cᵢ · 0.5 ^ ((t − tᵢ) / t½)

t½ = 기본 5.0시간 × 나이 보정(0.92 / 1.0 / 1.1 / 1.2)
숙면 임계 = 체중 × 민감도(0.5 / 0.7 / 1.0 mg/kg)  또는 직접 지정
1일 권고 = 성인 400mg, 만 19세 미만 체중 × 2.5mg
```

예: 70kg·보통(임계 49mg)이 메가리카노 946ml(354mg)를 마시면 7.2배 → 에스프레소 앰버, 임계 아래로 내려가기까지 약 14시간 16분.

수면 피드백 추정은 `기대 잠들기(분) = 20 + 60·ln(1 + 잔량/임계)`(최대 180분)를 두고, 3.0~9.0시간을 0.05시간 간격으로 탐색해 제곱오차가 가장 작은 반감기를 고릅니다. 표본이 적을수록 현재 값에 강하게 붙잡는 정규화를 넣었습니다.

## 파일 구성

```
index.html                메인 앱
styles.css                앱 스타일 (Crash Gradient 변수·전환)
docs.css                  가이드·개인정보·약관 공용 조판
app-core.js               계산 엔진 (DOM 없는 순수 함수: 카페인, OKLab 보간, 검증, 바코드, 추정)
app.js                    화면·상태·localStorage·모달
js/scanner.js             카메라·사진 바코드 스캔, Open Food Facts 조회
data/caffeine_beverages_ko.json   27개 브랜드 · 63개 음료 · 122개 용량
guide.html                계산·색·스캔·보정 원리와 FAQ (FAQPage 구조화 데이터)
privacy.html              개인정보처리방침
terms.html                이용약관
DATA-SOURCES.md           브랜드별 데이터 출처 메모
manifest.webmanifest      PWA 매니페스트
sw.js                     서비스 워커 (앱 셸 캐시)
icon.svg                  아이콘 원본
icon-192.png / icon-512.png / icon-maskable-512.png
scripts/make_icons.py     icon.svg → PNG 아이콘 생성
scripts/test_unit.py      단위 테스트 실행기 (headless Chromium)
tests/unit.html           단위 테스트 러너 페이지
tests/unit.test.js        app-core 단위 테스트 47개
tests/e2e_test.py         Playwright E2E (데스크톱·모바일·PWA·스크린샷)
```

## 로컬에서 실행

정적 사이트입니다. 파일을 바로 열면 `fetch`가 막히므로 간단한 서버를 씁니다.

```bash
python3 -m http.server 8080
# http://localhost:8080/
```

테스트:

```bash
python3 scripts/test_unit.py     # 단위 테스트 47개
python3 tests/e2e_test.py -v     # E2E (Chromium 필요)
```

E2E는 데스크톱 1280×800과 모바일 390×844에서 콘솔 오류 0, 가로 오버플로 0을 확인하고
`downloads/chno-crash-desktop.png`, `downloads/chno-crash-mobile.png`를 저장합니다.
바코드 조회는 네트워크 대신 고정 응답을 가로채 검증합니다.

## 배포

`main` 브랜치 루트를 GitHub Pages로 게시합니다. 푸시 후 `gh api repos/jjoljjol/C-H-N-O-crash/pages`로
`status: built`를 확인하세요. Pages가 꺼져 있으면 저장소 `Settings → Pages`에서
`Deploy from a branch: main / (root)`를 선택합니다.

## 라이선스

MIT. 브랜드 이름과 상표는 각 소유자에게 있으며 이 앱은 어느 브랜드와도 제휴하지 않았습니다.
이 앱은 의료기기가 아니며 계산 결과는 참고용 추정치입니다.
