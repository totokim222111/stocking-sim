# 스타킹 시뮬레이터 · 젬짱 v4 & 지피짱 v1 (`stocking_sim`)

Three.js + 이방성 XPBD 물리 + 64링 HalfFloat 연부조직 탄성("단단한 푸딩") + 픽셀 정밀 올나감/찢김 셰이더 기반의 모바일·데스크톱 웹 스타킹 시뮬레이터입니다.

- **라이브 데모**: https://gemstar-test3dmodel.pages.dev/
- **지원 캐릭터**:
  - **젬짱 v4 (`gemhwang_v4`)** — 슬림 다리 비율 & v3/v4 눈, 기본 레이스 오버니스타킹 + 치마·헤어·바스트 2차 물리
  - **지피짱 v1 (`chatjip`)** — 기본 착용 사이버 블루 V라인 테크 오버니스타킹 + 자켓 스프링 물리·부츠·자켓·파우치 토글
  - 사용자 임의 GLB 드래그 앤 드롭 / 업로드 자동 피팅 지원

## 주요 기능
- **4종 스타킹 스타일**: 기본 테크 (블루V) / 오버니 (레이스) / 팬티스타킹 / 니하이삭스
- **연부조직 물리**: 64링 HalfFloat Kelvin-Voigt 탄성 스프링 — 경계 눌림(Skindentation), 윗단 무릎 흘러내림 시 안 닿는 허벅지 피부 즉각 복원, 당김 눌림, 올나감 구멍 부위 피부 솟음
- **탄도형 전신 반사**: 정지 시 0mm 완전 정숙, 찰싹 타격 순간 "앗 따거!" 전신 움츠림 + 타격 홍조(니하이 강타 시 더 선명한 붉은 자국) + WebAudio 절차적 효과음
- **멀티 캐릭터 교체 & 듀얼 치비 로딩 화면**: 상단 스위처로 1클릭 전환 및 메모리 캐시 재사용

## 스크립트
- `npm run sync:model` — `gemhwang_v4` 및 `chatjip` v1 GLB/모션/매니페스트를 WebP 압축 동기화 (`--char <id> --src <dir>` 지원)
- `npm run dev` — 로컬 개발 서버 실행
- `npm run typecheck` — TypeScript 타입 검사
- `npm run test` — 단위 테스트 실행 (`vitest`)
- `npm run build` — 타입 검사 및 프로덕션 번들 빌드
- `npm run deploy` — Cloudflare Pages(`gemstar-test3dmodel`) 빌드 및 배포
