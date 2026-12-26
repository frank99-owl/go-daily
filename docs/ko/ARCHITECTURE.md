# 기술 아키텍처 및 핵심 모듈 (ARCHITECTURE)

이 문서는 go-daily의 내부 구조, `lib/` 디렉토리의 "9개 도메인 분리" 리팩토링 및 루트 `proxy.ts`(Next.js 16 앱 루트 프록시)에 모인 요청 처리 로직에 대해 설명합니다.

## 개요

- **엣지·라우팅:** 페이지 트래픽은 루트 `proxy.ts`에서 세션 갱신·인증 리다이렉트·로케일 협상(`/{locale}/...`)을 처리한다. `app/api/` 라우트는 전역 프록시를 우회하고 Cookie·Stripe 서명·동일 출처/CSRF 및 JSON 본문 처리(`parseMutationBody()` 등 해당 시)를 직접 검증한다.
- **모듈형 코어:** 비즈니스 로직은 `lib/<domain>/`에 두며 공유 계약은 `types/schemas.ts`에서 정의한다.
- **이 문서:** 요청 생명주기, 도메인 맵, 보안 경계.

## 1. 글로벌 요청 생명주기 (`proxy.ts`)

모든 사용자 대상 요청은 루트 `proxy.ts`(Next.js 16 앱 루트 프록시)를 통과합니다. 이 프록시는 단일 패스로 다음과 같은 네 가지 핵심 작업을 처리합니다:

1.  **매니페스트 특수 처리 (Manifest Special-Case)**: PWA 매니페스트 요청을 가로채어 적절한 버전을 반환합니다.
2.  **면제 경로 통과 (Exempt Path Passthrough)**: 특정 경로(정적 자산, API 웹훅 등)가 모든 프록시 로직을 우회하도록 허용합니다.
3.  **세션 갱신 및 인증 리다이렉트 (Auth Refresh & Redirect)**: `@supabase/ssr`을 사용하여 페이지 이동 시마다 세션 쿠키를 갱신함으로써, 서버 컴포넌트(RSC)가 항상 최신 사용자 상태를 유지하도록 합니다. 접두사가 붙은 경로(`/en/account` 등)는 여기서 보호되며, 인증되지 않은 사용자가 `/account`에 접근하면 `/login?next=...`로 리다이렉트되고, 인증된 사용자가 `/login`에 접근하면 `/account`로 리다이렉트됩니다.
4.  **로케일 협상 (Locale Negotiation)**: 접두사가 없는 경로에 대해 모든 경로에 언어 접두사(`/{zh|en|ja|ko}/...`)가 포함되도록 308(영구) 리다이렉트 매트릭스를 처리합니다.

**Next.js 16 범위**: 전역 요청 처리는 프로젝트 루트의 `proxy.ts`에 있습니다(`proxy` 및 `config.matcher` 내보내기, Node.js 런타임). `config.matcher`는 `/api/*`와 `/auth/*`를 제외하므로, API와 Supabase 인증 콜백은 각 라우트에서 세션·Stripe 서명·동일 출처/본문 검증 등을 수행합니다. 로케일 협상과 쿠키 갱신은 주로 **페이지** 내비게이션용입니다.

### 알아둘 렌더링 제약

**`notFound()`에는 버퍼링되지 않은 세그먼트가 필요합니다.** HTTP 상태 코드는 최초 flush 시점에 확정되므로, `notFound()`를 호출하는 세그먼트 위에 `loading.tsx`가 있으면 404가 소프트 200이 됩니다. 그래서 `app/[locale]/`에는 의도적으로 `loading.tsx`를 두지 않고, 로딩 상태가 필요한 세그먼트(`today`, `result`, `review`, `stats`, `puzzles`, `account`, `onboarding`)가 공유 `PageSkeleton`으로 각자 선언합니다. 우선순위가 가장 낮은 캐치올 `app/[locale]/[...rest]/page.tsx`는 `force-dynamic`이며 `notFound()`를 호출해 현지화된 `not-found.tsx` 경계를 실제 404로 렌더링합니다.

**`notFound()`가 던져지면 페이지 자체의 메타데이터는 폐기됩니다.** 따라서 404 제목은 `app/[locale]/not-found.tsx`에서 옵니다. 이 경계는 서버 컴포넌트이며(본문은 `NotFoundContent.tsx`), 라우트 파라미터를 받을 수 없으므로 `proxy.ts`가 설정하는 `x-locale` 헤더에서 로케일을 해석합니다.

**제목 템플릿은 `app/[locale]/layout.tsx`** 의 `"%s — go-daily"` 입니다. 메타데이터 문자열이 같은 접미사를 다시 담으면 두 번 렌더링됩니다. 홈페이지는 예외로, 템플릿은 이를 정의한 layout과 같은 세그먼트의 page에는 적용되지 않으므로 `metadata.home.title`은 그 자체로 완결됩니다.

## 2. 핵심 도메인 모듈 (`lib/`)

### `lib/env.ts` (환경 변수 검증)

Zod 기반 중앙 집중식 환경 변수 검증기. 각 도메인(Coach, Stripe, Supabase, Reveal)에 고유한 스키마와 지연 검증 싱글턴 접근자(`getCoachEnv()`, `getStripeEnv()` 등)를 보유한다. 누락된 변수는 라우트 핸들러 깊숙이 조용한 500 에러를 발생시키는 대신, 첫 사용 시 명확한 시작 스타일 오류로 표면화된다. 브라우저용 `client.ts`와 세션 갱신 헬퍼(`lib/supabase/middleware.ts`)는 `lib/env.ts`가 서버 전용이므로 각자의 인라인 검증을 유지한다.

### `lib/auth/` & `lib/supabase/`

- **이중 클라이언트 전략**: 브라우저 환경을 위한 `client.ts`와 App Router의 비동기 서버 컴포넌트를 위한 `server.ts`를 별도로 운용합니다.
- **권한 서비스 계층**: `service.ts`는 `service_role` 키를 사용하여 RLS(행 수준 보안)를 우회하며, Stripe 웹훅이나 Cron 이메일 등 백그라운드 작업을 처리합니다.

### `lib/storage/` (영속성 엔진)

시스템은 3상태 동기화 모델을 채택하고 있습니다:

1.  **`anon` (LocalStorage 전용)** 게스트의 학습 기록은 현재 브라우저에만 저장합니다. 제출한 수는 서버에서 판정합니다.
2.  **`logged-in-online` (LocalStorage + IndexedDB 큐 + Supabase)** `syncStorage.ts`는 기기에 먼저 저장하고 계정별 IndexedDB 대기열에 추가합니다. 업로드가 확인된 기록만 대기열에서 제거합니다.
3.  **`logged-in-offline` (LocalStorage + IndexedDB 큐)** 오프라인 대기열은 새로고침 후에도 유지됩니다. 다시 연결되면 미전송 기록을 전송하고, 명시적으로 동기화할 때는 클라우드 기록도 가져옵니다. IndexedDB를 쓸 수 없으면 재시도할 기록은 현재 탭에만 남습니다.

같은 브라우저에서는 기기의 학습 기록을 공유합니다. 계정 정보가 없는 기존 대기열은 보존하고 자동 전송하지 않습니다. Pro 복습 페이지는 프로필 시간대를 기준으로 동기화된 풀이를 처리합니다.

### `lib/coach/` (AI 지능)

- **프롬프트 관리**: `coachPrompt.ts`에 집중하여 모든 문제에 동일한 코칭 계약(해설·분기 정보를 근거로 삼음, 페르소나 톤, 로케일별 스타일 블록)을 적용합니다.
- **품질 관리 및 접근성**: `coachEligibility.ts`는 문제를 `blocked`, `thin`, `explained`, `coach-ready` 등급으로 분류하며 `hasVariationSupport` 여부를 반환합니다. `coachBasicEligibleIds.json`, `coachReadyIds.json`, `variationGroups.json`은 각각 기초 승인, 전체 코치 승인, 변화도 승인 목록을 관리하며 `getCoachAccess()`가 런타임에 이들을 복합 검증합니다. 4개 국어 해설이 존재하더라도 `solutionSequence`나 `wrongBranches`가 누락된 문제는 단순히 '해설 포함' 단계일 뿐, 완전한 AI 코칭 가능 문제로 분류되지 않습니다.
- **할당량·날짜 창**: `coachQuota.ts`는 사용자 타임존 기준 날짜 서식 및 자연월/청구 앵커 월 창(`formatDateInTimeZone`, `getNaturalMonthWindow`, `getBillingAnchoredMonthWindow`)을 제공합니다. 메시지 횟수 상한은 `lib/entitlements.ts`에 정의되며 `getCoachState` 등에서 적용됩니다.
- **사용 카운터**: 로그인·게스트 코치 메시지 수는 Postgres에 저장되며, 동시 접속 시 RPC(`try_increment_coach_usage`, `try_increment_guest_coach_usage`)로 원자적 upsert 증분합니다.
- **라우트 헬퍼**: `coachRouteHelpers.ts`가 ID 확인, 할당량 검증, 사용량 과금/환불, 상류 오류 분류를 담당합니다.
- **스트리밍**: `coachStreamHandler.ts`가 SSE 응답 구성, 기록 트리밍, 상류 스트리밍 전달 및 오류 복구를 처리합니다. `CoachDialogue`는 계정 또는 게스트, 문제, 언어, 코치별로 완료된 대화를 저장합니다. `coachRequest.ts`는 현재 질문과 최근 문답을 8 KiB 이내로 맞춥니다. 답변이 표시되기 전에만 대체 모델로 전환합니다.
- **분석**: `coachAnalytics.ts`가 코치 요청 완료·실패 이벤트를 PostHog에 전송합니다.

### `lib/i18n/` (글로벌 존재감)

- **경로 우선**: 검색 엔진이 로컬라이즈된 전체 표면을 크롤링할 수 있도록 URL을 선호합니다. 현재 `sitemap.xml`에는 **12,000개 이상**의 로케일별 URL(정적·목록·문제 상세 × 4개 언어)이 포함되며 `content/data/puzzleIndex.json`에 따라 늘어납니다.
- **정확성 검증**: `scripts/validateMessages.ts`를 통해 `zh`, `en`, `ja`, `ko` 사이의 번역 키가 빌드 시점에 항상 동기화되도록 보장합니다.

### `lib/board/` (바둑판 로직)

- **핵심 엔진**: 돌 배치, 규칙 적용(호흡점, 사석, 코), 바둑판 렌더링을 `board.ts`, `goRules.ts`, `judge.ts`, `sgf.ts` 네 모듈로 구현합니다.
- **SGF 파싱**: 기보 기록 및 문제 정의를 위한 완전한 SGF(Smart Game Format) 가져오기/내보내기 지원.

### `lib/puzzle/` (문제 엔진)

- **SRS 및 로딩**: 간격 반복(`srs.ts`, `reviewSrs.ts`), 일일 선택, 컬렉션, 리빌 토큰, 스냅샷, 상태 유틸 — `lib/puzzle/`에 구현 모듈 8개(테스트는 `tests/lib/puzzle/`).

### `lib/entitlements.ts` & `lib/entitlementsServer.ts` (플랜)

- **티어 표**: `entitlements.ts`가 게스트/무료/Pro 코치 한도, 기기 수, 광고, 동기화 정책을 클라이언트 안전하게 정의합니다.
- **서버 병합**: `entitlementsServer.ts`가 Stripe + `manual_grants`(`resolveViewerPlan`)로 실효 플랜을 해석합니다.

### `lib/stripe/` (결제)

- **서버 SDK 래퍼**: `server.ts`가 Stripe Node SDK를 래핑하여 클라이언트 초기화, 가격 ID 확인, 플랜 추론을 담당합니다.
- **이벤트 저장소**: `stripeEventStore.ts`가 `stripe_events` 테이블에 대해 멱등성 이벤트 클레임과 스테일 감지를 제공합니다.
- **웹훅 분석**: `stripeWebhookAnalytics.ts`가 구독 생명주기 이벤트(체험, 결제, 취소)를 PostHog에 전송합니다.
- **웹훅 이메일**: `stripeWebhookEmail.ts`가 Resend를 통해 트랜잭션 이메일(구독 시작, 결제 실패)을 발송합니다.
- **웹훅 헬퍼**: `stripeWebhookHelpers.ts`가 공유 유틸리티(ID 추출, 타임스탬프 변환, 기간 종료 계산)를 제공합니다.

### `lib/posthog/` (애널리틱스)

- **서버 사이드 트래킹**: 서버에서 PostHog 이벤트를 추적하며, 타입이 지정된 이벤트 정의로 애널리틱스 일관성을 보장.
- **PII 안전성**: 이벤트는 서버를 떠나기 전 `beforeSend` 훅을 통해 필터링되어 민감한 사용자 데이터를 제거.

## 3. 데이터 흐름: 연습 기록의 생명주기

1. `PuzzleBoard`에서 선택한 수는 확정할 때 `/api/puzzle/attempt`로 보냅니다. 바둑판과 판정, 코치는 `lib/board/position.ts`의 `checkMove`를 함께 씁니다.
2. 서버는 유효한 수를 채점하고 문제 ID와 좌표가 담긴 서명 토큰을 발급합니다. 유효 시간은 10분입니다. `/api/puzzle/reveal`은 서명을 확인하고 정답을 반환합니다. 검토된 오답과 일치하면 첫 응수도 제공할 수 있습니다.
3. 풀이 기록을 기기에 저장합니다. 저장이 차단되면 게스트는 새로고침 전까지 메모리에 남은 기록으로 복기할 수 있습니다. 백업에서 임시 토큰을 제외합니다.
4. 로그인하면 `syncStorage`가 토큰을 제외한 기록을 IndexedDB에 넣고 Supabase와 동기화합니다. 중복 제거 키는 `puzzleId-solvedAtMs`를 유지합니다.
5. `ResultBoard`의 연습과 정답 재생은 메모리 안에서 처리합니다. 무르기와 비교는 성적이나 복습 일정을 바꾸지 않습니다. 코치는 열 때만 불러옵니다.

## 4. 법적 준수 도메인 (Legal & Compliance)

법적 요구 사항은 하드코딩된 로직이 아닌 **콘텐츠 자산 (Content Assets)**으로 취급되어 관할 구역에 따른 신속한 조정이 가능합니다.

- **신뢰할 수 있는 단일 소스 (SSOT)**: `app/[locale]/legal/_content.ts`에서 다국어 법적 텍스트를 통합 관리합니다.
- **동적 공시**: 사용자의 로케일 및 통합된 지주 구조에 기반하여 컴포넌트를 렌더링하는 아키텍처를 채택했습니다.
- **지역적 통합**: 특정 지역의 요구 사항(일본의 특상법 또는 한국의 PIPA 등)은 3대 지주 내의 통합된 콘텐츠 블록으로 포함되었습니다.

- **데이터 거주 전략**: 국외 데이터 이전 관련 법률(PIPA/GDPR)을 충족하기 위해 데이터가 싱가포르(Supabase) 및 미국(Vercel)으로 흐르는 경로를 명문화했습니다.

## 5. 보안 및 인프라

- RLS로 본인 데이터에만 접근하도록 제한합니다. 클라이언트는 `stripe_checkout_attempts`, `stripe_events`, `guest_coach_usage` 등 내부 테이블에 접근할 수 없습니다. 열 검사와 별도로 권한 및 정책을 검증합니다.
- **PII 마스킹**: AI 코치와의 대화는 분석 도구로 전송되지 않습니다. PostHog에는 허용 목록에 있는 속성을 가진 명시적 이벤트만 전송되며, 클라이언트 오류 보고는 `/api/report-error`가 로그에 기록하기 전에 `lib/redact.ts`로 비식별화됩니다.
- **Unicode 정규화**: 프롬프트 가드 검사는 패턴 매칭 전에 NFKC 정규화와 일반적인 Cyrillic/Greek 동형 문자 접기를 적용합니다.
- **라우트 계층 인증**: `proxy.ts`는 Supabase 세션 쿠키를 갱신하고 로케일이 붙은 **페이지**(예: `/account`, `/login`)를 보호합니다. `/api/*`는 프록시 matcher 밖이므로 Stripe·코치·관리·퍼즐 라우트가 세션·서명 등을 각자 검증합니다.
- **속도 제한**: `lib/rateLimit.ts` — `UPSTASH_REDIS_REST_URL`과 `UPSTASH_REDIS_REST_TOKEN`이 모두 있으면 `UpstashRateLimiter`, 비프로덕션에서는 `MemoryRateLimiter`。**`NODE_ENV === "production"`**에서 Upstash가 없으면 `createRateLimiter()`는 **스텁**을 반환하고 **`isLimited()` 첫 호출에서 예외**를 던집니다(모듈 로드 시가 아니며 `next build` 가능. 프로덕션 트래픽은 Redis 필요). `MemoryRateLimiter`는 키 상한 5만 개, 초과 시 가장 오래된 키를 제거하고 주기적으로 유휴 키를 정리합니다.

---

**관련 문서**:

- [API 레퍼런스](API_REFERENCE.md) — 전체 API 라우트 카탈로그.
- [데이터베이스 스키마](DATABASE_SCHEMA.md) — Supabase 테이블 정의, 인덱스, RLS 정책.
