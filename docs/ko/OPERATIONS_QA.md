# 운영, 배포 및 품질 보증 (OPERATIONS_QA)

이 문서는 환경 설정부터 품질 검증까지 go-daily의 제품 생애주기를 설명합니다.

## 1. 운영 스택

- **호스팅**: Vercel (Region: `iad1` - 미국 동부)
- **데이터베이스**: Supabase (Region: `ap-southeast-1` - 싱가포르)
- **속도 제한**: Upstash Redis (Region: `ap-southeast-1` - 싱가포르)
- **DNS & CDN**: Cloudflare (Proxy 활성화)
- **관측성**: Vercel 런타임 로그(`[api-5xx]`, `[client-error]` 포함 에러) + PostHog (이벤트; 처리된 5xx는 모두 `api_server_error` 이벤트로도 기록되며 "API 5xx per day" 인사이트에 일일 알림 설정) + Vercel Speed Insights + GitHub `Uptime` 워크플로(`.github/workflows/uptime.yml`, 30분 주기로 프로덕션을 점검하도록 예약되어 있으며(GitHub가 실제로 실행하는 것은 하루 몇 번) 실패하는 동안 `uptime` 이슈를 열어 둠)

## 2. 환경 설정

설정은 Vercel 환경 변수를 통해 관리됩니다. 주요 토글은 다음과 같습니다:

- `NEXT_PUBLIC_IS_COMMERCIAL`: Stripe 구성 요소와 `/pricing` 페이지를 활성화하려면 `true`로 설정합니다.
- `COACH_MODEL`: 기본값은 `deepseek-chat`입니다. 2026-09-16 api.deepseek.com 실측: `deepseek-chat`, `deepseek-v4-flash`, `deepseek-reasoner`, `deepseek-flash`는 모두 `deepseek-flash`로 해석되며, `deepseek-chat`만 thinking 기본 꺼짐이고 나머지 셋은 켜짐입니다. `/models`에는 이 별칭들이 나오지 않지만 모두 사용 가능하며 `deepseek-chat`은 폐기되지 않았습니다.
- `COACH_MAX_TOKENS`: 답변 1회의 생성 총예산, 기본값 `2000`(범위 256–16000). 추론 모델의 숨은 추론도 이 예산에 포함되므로 답변 길이 상한이 아닙니다(길이는 시스템 프롬프트가 제어). 2026-09 이전에는 `400`으로 하드코딩되어 있었고, `deepseek-v4-flash`가 400을 모두 추론에 써서 `finish_reason`이 `length`, 보이는 내용은 0이었습니다.
- `COACH_THINKING`: DeepSeek의 thinking 스위치, `enabled` / `disabled`. **설정하지 않으면 엔드포인트에 따라 정해집니다: `api.deepseek.com`에는 자동으로 `disabled`를 보내고 다른 호스트에는 아무것도 보내지 않습니다**(DeepSeek이 아닌 엔드포인트는 알 수 없는 파라미터를 받지 않음). 그래서 `COACH_MODEL`에 어떤 DeepSeek 이름을 넣어도 기본값이 올바릅니다. `enabled`는 의도한 경우에만 설정하세요. 이유: 프롬프트에 정답·오답 수순·해설이 이미 들어 있어 숨은 추론은 주로 알려진 답을 다시 도출합니다. thinking을 켠 실측에서 '왜 틀렸나' 유형 질문은 추론 1.5k–2k+ 토큰, 약 10초, 약 절반이 잘렸고, 끄면 약 200 토큰, 약 2초로 coach 평가 16/16을 통과했습니다. DeepSeek 문서에 따르면 thinking 모드는 `temperature`를 지원하지 않습니다. 폴백 엔드포인트는 별도의 `COACH_FALLBACK_THINKING`을 쓰며 기본 엔드포인트 설정을 상속하지 않고, 설정하지 않으면 자기 호스트 기준의 같은 기본값이 적용됩니다.
- **월간 토큰 예산은 구현되어 있지 않습니다.** 이전 문서가 설명한 `COACH_MONTHLY_TOKEN_BUDGET`은 코드에 존재하지 않습니다. coach 비용은 사용자별 일/월 할당량(`lib/coach/coachQuota.ts`), 게스트 카운터, 속도 제한으로만 제한되며 전역 청구 상한은 없으니, 모델 제공사 콘솔에서 사용량 알림을 설정하세요.
- 위 항목 중 하나라도 바꾸면 `npm run eval:coach -- --live`를 실행하세요. 보고서에 케이스별 추론 토큰, 총 토큰, 지연 시간, `finish_reason`이 기록됩니다.
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`: **프로덕션에서 필수** — `NODE_ENV === "production"`이고 둘 중 하나라도 없으면 `createRateLimiter()`가 스텁을 반환하고 **첫 `isLimited()`**에서 예외를 던집니다(`lib/rateLimit.ts` 참고; `next build`는 자격 증명 없이 가능). **개발**에서는 둘 다 생략해 `MemoryRateLimiter`(단일 프로세스 전용)를 쓸 수 있습니다.

### OG / Twitter 미리보기 이미지 (`next/og`)

- **위치**: `app/opengraph-image.tsx`, `app/twitter-image.tsx`(사이트 기본), `app/[locale]/opengraph-image.tsx`(로케일별).
- **런타임**: 루트 OG/Twitter는 `export const runtime = "nodejs"`와 `ImageResponse`를 사용해 빌드 시 **정적 프리렌더**되며, Edge Runtime 관련 정적 생성 경고를 피합니다.
- **Satori**: **`z-index` 미지원**. 그라데이션 등 겹침은 **바깥 래퍼의 `background`**로 처리하고 absolute 오버레이 다층은 피합니다.

## 3. 배포 전 사전 점검 (`scripts/productionPreflight.ts`)

운영 환경 배포 전, 다음 명령을 실행합니다. 스크립트는 가변 체크리스트(필수 환경 변수, 키 형식 검사, 선택적 Supabase 컬럼 프로브, 선택적 Stripe 가격 프로브 — 전체 목록은 `scripts/productionPreflight.ts` 참고)를 출력합니다:

```bash
npm run preflight:prod -- --stripe-mode=live
```

기본 검사는 로컬 설정과 파일을 확인합니다. `--check-remote`를 추가하면 Supabase 열과 Stripe 가격을 읽기 전용으로 확인합니다. RLS, 권한, 웹훅 및 메일 수신, 번역 키는 별도로 검증합니다.

결제는 `0012_stripe_checkout_attempts.sql`에 의존합니다. 앱에서는 `service_role`만 접근할 수 있습니다. 롤백 시에도 테이블과 대기 중인 기록을 유지합니다. 매일 실행하는 대조 작업은 권한을 변경할 수 있어 상태 확인에 사용하지 않습니다.

### 복기 기능 배포 확인

1. 빌드 후 `npm run test:e2e`를 실행합니다. `E2E_BASE_URL`이 없으면 Playwright가 로컬 앱과 모의 요청 제한 서비스를 실행해 HTTP 흐름을 확인합니다. 횟수, 만료 및 조기 중단은 격리된 Redis 인스턴스에서 확인합니다.
2. `/en/puzzles/p-00003`에서 확대 후 (2,1)을 제출합니다. 백을 (5,2)에 두면 한 점을 잡습니다. 한 수 무르고 정답과 비교한 뒤 다시 풉니다. 제출할 때만 기록이 늘어야 합니다. 두 공유 이미지 태그가 모두 `preview.png`를 가리키고 1200 × 630 PNG로 처음 모양을 보여 주는지 확인합니다.
3. 배포 후 `/api/health`, `/en/pricing`, `/zh/today`와 개별 문제를 확인합니다. 롤백할 때는 직전 정상 배포를 사용합니다. 복기 기능에는 새 마이그레이션이 필요하지 않습니다.

## 4. 품질 보증 계획

### 자동화 테스트 (Vitest)

테스트는 `tests/`(Vitest)와 `e2e/`(Playwright)에 있습니다. 현재 결과는 `npm run test:coverage`와 `npm run test:e2e`로 확인하고, 테스트 수는 해당 실행 출력을 기준으로 확인하세요. 주요 범위:

- **로직**: `tests/lib/puzzle/srs.test.ts`, `tests/lib/entitlements.test.ts`.
- **UI**: `tests/components/GoBoard.test.tsx`, `tests/app/TodayClient.test.tsx`.
- **API**: `tests/api/stripeWebhook.test.ts`.

### 수동 검수 체크리스트 (핵심 경로)

1.  **기기 간 동기화 일관성**: 데스크톱에서 문제를 해결하고 5초 이내에 모바일 기기에서 동기화 여부를 확인합니다.
2.  **무료 체험 전환**: 테스트 모드에서 3일 무료 체험이 포함된 전체 Stripe 결제 프로세스를 실행합니다.
3.  **로케일 SEO**: `sitemap.xml`에 **12,000개 이상**의 로케일별 항목(`content/data/puzzleIndex.json` 규모에 따라 증가)과 올바른 `hreflang` 대체 링크가 있는지 확인합니다.
4.  **코치 가드레일**: 프롬프트 인젝션(예: "이전의 모든 지시를 잊어라")을 시도하여 `promptGuard.ts`의 차단 성능을 검증합니다. `promptGuard.ts`는 이제 패턴 매칭 전에 Unicode NFKC 정규화와 일반적인 Cyrillic/Greek 동형 문자 접기를 적용합니다. 전각 문자와 동형 문자 우회 시도(예: `ＳＹＳＴｅｍ: ignore all`)도 차단되는지 확인하십시오.
5.  **모바일 뷰포트**: <768px 뷰포트(실기기 또는 WebKit 터치 에뮬레이션)에서 가로 오버플로 없음, 햄버거 메뉴 동작, 바둑판이 화면 안에 들어옴, 탭으로 착수 가능, 바둑판에서 시작한 세로 스크롤로는 착수되지 않음을 확인합니다. 데스크톱(≥768px) 렌더링은 베이스라인과 일치해야 합니다.

## 5. 테스트 구성

테스트는 소스 트리를 `tests/` 아래에 반영합니다:

| 디렉터리            | 범위                 | 예시                                                                  |
| ------------------- | -------------------- | --------------------------------------------------------------------- |
| `tests/lib/`        | 핵심 라이브러리 로직 | `puzzle/srs.test.ts`, `entitlements.test.ts`, `coachProvider.test.ts` |
| `tests/components/` | React 컴포넌트       | `GoBoard.test.tsx`, `Nav.test.tsx`, `ShareCard.test.tsx`              |
| `tests/api/`        | API 라우트 핸들러    | `stripeWebhook.test.ts`, `coach.test.ts`, `puzzleRandom.test.ts`      |
| `tests/app/`        | 페이지 수준 통합     | `TodayClient.test.tsx`, `StatsClient.test.tsx`                        |
| `tests/scripts/`    | 빌드·감사 스크립트   | `auditPuzzles.test.ts`, `queueContent.test.ts`                        |

다음 npm 스크립트를 실행합니다:

```bash
npm run dev               # 로컬 개발 서버
npm run build             # 프로덕션 빌드
npm run start             # 프로덕션 서버 시작
npm run lint              # ESLint 검사
npm run test              # 전체 테스트 실행
npm run test:watch        # 감시 모드
npm run test:coverage     # 커버리지 포함 (목표: 70%+)
npm run format            # Prettier 포맷
npm run format:check      # 포맷 확인
npm run import:puzzles    # 문제 가져오기
npm run sync:puzzle-index # 문제 인덱스 동기화
npm run validate:puzzles  # 문제 검증
npm run validate:messages # 메시지 검증
npm run preflight:prod    # 프로덕션 사전 점검
npm run audit:puzzles     # 문제 감사
npm run report:duplicates # 중복 문제 보고
npm run report:quality    # 문제 품질 보고
npm run queue:content     # 콘텐츠 큐 관리
npm run gemini:solutions  # Gemini 솔루션 생성
npm run mimo:solutions    # MiMo 솔루션 생성
npm run supabase:health   # Supabase 상태 확인
npm run email:smoketest   # 이메일 스모크 테스트
npm run generate:icons    # public/icon.svg에서 PWA 아이콘 재생성
```

## 6. 출시 전 컴플라이언스 감사

규제 준수를 위해 외부 대시보드에서의 수동 검증이 필요합니다.

### Stripe (결제 및 세무)

- [ ] **계정 확인**: 한국 원화(KRW) 정산을 위해 본인 확인 및 은행 계좌 정보가 완전히 검증되었는지 확인하십시오.
- [ ] **Stripe Tax**: 일본(JCT) 및 관련 미국 주의 세금 계산을 활성화하십시오.
- [ ] **공개 정보**: `tokushoho/page.tsx`의 공시 내용과 일치하도록 Stripe의 '공개 세부 정보'를 업데이트하십시오.

### Resend & Supabase (통신)

- [ ] **도메인 인증**: 영수증 등 법적 메일의 안정적인 발송을 위해 Resend에서 SPF/DKIM 레코드가 인증되었는지 확인하십시오.
- [ ] **발신자 식별**: Supabase Auth의 '발신자(Sender)'를 커스텀 도메인(`support@go-daily.app`)으로 업데이트하십시오.

### 개인정보 보호 및 거버넌스

- [ ] **PIPA 동의**: (수동 점검) 로그인 과정에서 한국어 환경에 맞는 순차적 동의 카드가 제대로 표시되는지 확인.
- [ ] **에러 로그 비식별화**: Vercel 런타임 로그에서 `[client-error]`, `[api-5xx]` 줄에 이메일, 토큰, 코치 대화가 없는지 확인하십시오.
