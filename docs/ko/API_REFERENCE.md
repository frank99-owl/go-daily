# API 라우트 레퍼런스

이 문서는 go-daily의 모든 API 라우트를 도메인별로 정리한 것입니다. 모든 라우트는 `app/api/` 아래에 위치한 Next.js 라우트 핸들러입니다.

---

## 1. 코치 API (`app/api/coach/route.ts`)

**OpenAI 호환** HTTP API를 통한 AI 코칭(기본값 DeepSeek: `COACH_API_URL`, `DEEPSEEK_API_KEY`, `lib/env.ts` 참고).

### `POST /api/coach`

응답은 **SSE(Server-Sent Events)** 로 스트리밍됩니다.

**인증**: 선택 사항. 로그인 사용자는 Supabase 세션 Cookie를 사용합니다. **디바이스 지문을 쓰는 클라이언트는 `x-go-daily-device-id`**(권한 기반 기기석 로직, `getCoachState`). **게스트는 `x-go-daily-guest-device-id`**(더 낮은 할당량).

**요청 본문** (JSON, `CoachRequestSchema`):

**참고**:

- **정답 여부는 클라이언트가 보내지 않습니다**. 서버가 `judgeMove(puzzle, userMove)`로 판별하고 시스템 프롬프트(`buildSystemPrompt`)에 반영합니다.
- 히스토리는 총 **6,000자**(최신 우선) + 메시지당 **2,000자**까지, 그 전에 최대 **6**턴까지 유지됩니다.
- `personaId`는 선택이며 `tempest`, `deep-current`, `still-water`, `bedrock`, `clear-mirror` 중 하나(`CoachRequestSchema`). 생략 시 기본은 `still-water`. 인식할 수 없는 값이어도 요청은 실패하지 않고, 생략한 것으로 처리되어 기본 멘토로 대체됩니다. 멘토는 해설 어조만 결정하므로, 오래된 id 때문에 유료 기능이 400을 반환할 이유가 없습니다. 멘토는 모두 가상의 캐릭터이며 id에 실존 인물의 이름을 써서는 안 됩니다(`lib/coach/personas.ts` 상단의 컴플라이언스 설명 참조).

```typescript
{
  puzzleId: string;      // min 1 char
  locale: "zh" | "en" | "ja" | "ko";
  userMove: { x: number; y: number };
  personaId?: string;    // 기본값 still-water, 알 수 없는 값은 대체
  history: Array<{       // min 1 entry
    role: "user" | "assistant";
    content: string;
    ts: number;
  }>;
}
```

**성공** (`200`): `Content-Type: text/event-stream`. SSE `data:` 한 줄당 JSON 형태는 아래와 같습니다.

| 페이로드                             | 의미                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ "delta": "..." }`                 | 조각별 어시스턴트 텍스트                                                                                                                          |
| `{ "done": true, "usage": { ... } }` | 종료. 본 요청에서 **증가 적용 후** 할당량                                                                                                         |
| `{ "error": "<code>" }`              | 중간 실패. `<code>`: `upstream_error`, `timeout`, `rate_limit`, `auth_error`, `empty_reply`(모델이 보이는 텍스트 없이 종료됨. 해당 호출은 환불됨) |

스트림 시작 전에 사용량이 먼저 증가합니다. 연결을 끊어도 해당 횟수는 차감됩니다.

**JSON 오류**(SSE 시작 전):

| 상태            | 조건                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------- |
| 400             | Content-Type / JSON / 스키마 문제, 또는 기기 헤더가 128자 초과                           |
| 400             | `unsafe_content` … 기록 메시지가 프롬프트 인젝션 방어에 걸림 (`guardUserMessage`)        |
| 400             | `message_too_long` … 정규화 후 기록 메시지가 2000자 초과                                 |
| 401             | `login_required` … 세션·게스트 헤더 모두 없음                                            |
| 403             | `forbidden` … 동일 출처 변이 / CSRF (`parseMutationBody`)                                |
| 403             | `device_limit` … `getCoachState` 기기 한도                                               |
| 403             | `coach_unavailable` … 코칭 미승인 퍼즐 (`getCoachAccess`)                                |
| 404             | 알 수 없는 `puzzleId`                                                                    |
| 413             | 본문 **8 KB** 초과 (`MAX_BODY_BYTES`)                                                    |
| 429             | `daily_limit_reached` … 일일 한도 또는(게스트만) **IP 일일**(`usage`가 `null`일 수 있음) |
| 429             | `monthly_limit_reached`                                                                  |
| 429             | 일반 IP 속도 제한                                                                        |
| 500             | `DEEPSEEK_API_KEY` 누락                                                                  |
| 500             | `quota_write_failed` … 사용량 카운트 쓰기 실패 (DB/RPC 오류)                             |
| 502 / 504 / 429 | SSE 전 프로바이더 실패 시 JSON `{ "error": "..." }`(타임아웃은 `504`)                    |

**가드**:

- 본문 **8 KB**, 동일 출처, IP 제한(`createRateLimiter`: **프로덕션**은 Upstash 필수, **개발**만 인메모리), `guardUserMessage`, `sanitizeInput`, `coachBasicEligibleIds.json` / `coachReadyIds.json` / `variationGroups.json` 및 `checkCoachEligibility` / `getCoachAccess` 런타임 검사, 할당량(Postgres RPC — DATABASE 문서 참고). 게스트 기기별 행은 `service_role`만. **게스트 IP 일일 상한**(`checkIpLimit`, `GUEST_IP_DAILY_LIMIT`, 현재 IP당 UTC 일 **20**회)은 Upstash 설정 시 Redis, 아니면 `guestCoachUsage.ts` 인메모리 `Map`.

코치와 정답 판정에 같은 착수 규칙을 적용합니다. 둘 수 없는 곳에 둔 경우 `400`을 반환하며 코치 이용 횟수를 차감하거나 모델을 호출하지 않습니다.

### `GET /api/coach`

현재 호출자의 코치 사용량 요약.

**인증**: 선택 사항. 로그인 시 Cookie 및 선택적 `x-go-daily-device-id`. 게스트는 `x-go-daily-guest-device-id`. 둘 다 없으면 `401`.

**응답** (`200`):

```json
{
  "usage": {
    "plan",
    "dailyLimit",
    "monthlyLimit",
    "dailyUsed",
    "monthlyUsed",
    "dailyRemaining",
    "monthlyRemaining",
    "timeZone",
    "monthWindowKind",
    "monthWindowStart",
    "monthWindowEnd",
    "billingAnchorDay"
  }
}
```

로그인 사용자는 `coach.available === false`이면 `usage`가 `null`일 수 있습니다. 게스트는 헤더가 있으면 항상 객체입니다.

---

## 2. 퍼즐 API

### `GET /{locale}/puzzles/{id}/preview.png`

필요할 때 처음 모양과 영어 문제 문구를 담은 1200 × 630 PNG를 만듭니다. 제목, 설명, 대체 텍스트는 페이지 언어를 따릅니다. 이미지에는 정답이나 풀이 기록, 계정 정보가 없습니다. 존재하지 않는 문제는 `404`를 반환합니다.

### `POST /api/puzzle/attempt` (`app/api/puzzle/attempt/route.ts`)

퍼즐 정답에 대해 사용자의 수를 검증합니다.

**인증**: 불필요 (공개 엔드포인트).

**요청 본문** (JSON, `PuzzleAttemptRequestSchema`로 유효성 검증):

```typescript
{
  puzzleId: string; // 1–120 chars
  userMove: {
    x: number;
    y: number;
  }
}
```

**응답** (`200`):

```json
{
  "puzzleId": "string",
  "userMove": { "x": 4, "y": 4 },
  "correct": true,
  "revealToken": "string"
}
```

바둑판 왼쪽 위는 (1,1)입니다. 동일 출처를 확인하고 IP와 문제별로 요청 횟수를 제한합니다. 판 밖, 이미 돌이 놓인 곳, 자살수에는 `400`을 반환합니다. 서명된 토큰은 해당 문제와 착수에 연결되며 10분간 유효합니다.

### `POST /api/puzzle/reveal` (`app/api/puzzle/reveal/route.ts`)

유효한 reveal 토큰을 사용하여 퍼즐의 전체 해답을 공개합니다.

**인증**: 불필요 (토큰 기반 접근 제어).

**요청 본문**:

```typescript
{
  puzzleId: string;
  revealToken: string; // /api/puzzle/attempt에서 발급된 서명된 토큰
}
```

응답에는 `correct`, `solutionNote`와 선택 항목인 `solutionSequence`가 포함됩니다. 코치가 지원되는 문제에서 서명된 오답이 승인된 변화도와 일치할 때만 `reply`를 반환합니다. `from`은 제출한 수이고 `move`는 상대의 첫 응수입니다. 착수 정보가 없는 이전 토큰으로도 정답을 볼 수 있습니다. 다른 변화도와 주석은 전송하지 않습니다.

### `POST /api/puzzle/random` (`app/api/puzzle/random/route.ts`)

Today 페이지의 랜덤 연습 액션에서 사용할 임의의 연습 문제를 선택합니다.

**인증**: 불필요.

**요청 본문**:

```json
{
  "attemptedPuzzleIds": ["p-00001"],
  "level": "intermediate",
  "difficulty": 3,
  "tag": "tesuji"
}
```

모든 필드는 선택 사항입니다. `attemptedPuzzleIds`는 아직 풀지 않은 문제를 우선합니다. `level`은 onboarding 구간을 지정하며 생략하면 `beginner`입니다. `tag`는 요청한 유형을 유지합니다. `difficulty`(1–5)는 선택한 구간 안에서 정확한 난이도를 우선하며 후보가 없으면 같은 구간과 유형 안에서 선택합니다. 유효하지 않은 값은 `400`을 반환합니다.

**응답** (`200`):

```json
{ "puzzleId": "string", "level": "intermediate" }
```

선택한 문제 ID와 정규화한 구간을 반환합니다. 후보를 모두 풀었다면 같은 후보 안에서 반복 연습을 허용합니다. 해당 구간과 유형에 후보가 없으면 `404`를 반환합니다. 클라이언트는 이후 문제를 별도로 조회합니다.

---

## 3. Stripe API (`app/api/stripe/`)

### `POST /api/stripe/checkout` (`checkout/route.ts`)

Pro 구독을 위한 Stripe Checkout 세션을 생성합니다.

**인증**: 필수.

**요청 본문**:

```typescript
{
  interval: "monthly" | "yearly";
}
```

**응답** (`200`): `{ "url": "https://checkout.stripe.com/..." }`

서버가 가격을 선택하고 가격이 같은 미완료 세션을 재사용합니다. 기존 구독에서 청구가 가능하면 `409 already_subscribed`, 결제 확인 중이면 `409 checkout_pending`을 반환합니다. 요청 제한 서비스 장애 시 결제와 청구 관리 모두 `503`을 반환합니다.

### `POST /api/stripe/portal` (`portal/route.ts`)

구독 관리를 위한 Stripe Customer Portal 세션을 생성합니다.

**인증**: 필수.

**응답** (`200`): `{ "url": "https://billing.stripe.com/..." }`

### `POST /api/stripe/webhook` (`webhook/route.ts`)

원본 요청 본문으로 Stripe 서명을 검증합니다. 길이 헤더가 없어도 최대 1,000,000바이트만 허용합니다. 처리 전 `stripe_events`에 등록합니다. 처리가 끝난 중복 이벤트는 `200`, 동시 처리 중이면 `503`을 반환합니다.

`checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`

Stripe에서 현재 구독을 조회하고 소유자와 가격을 확인한 뒤 Pro를 부여합니다. 실결제액이 양수인 `invoice.paid`로 최초 결제일을 기록할 수 있습니다. `invoice.payment_failed`는 Stripe 상태를 유지합니다. 처리 후 이메일 수신 거부 설정에 따라 알림을 보냅니다.

### `GET /api/cron/stripe-reconcile`

Vercel이 매일 03:00 UTC에 인증 후 실행합니다. 구독과 결제 세션을 각각 최대 40건 확인합니다. 누락된 결제를 반영하고 완료 처리했거나 만료된 예약을 정리합니다. 성공 시 `synced`, `cleared`, `failed`를 반환합니다. 미인증은 `401`, 부분 또는 전체 실패는 `503`입니다. 이용 권한이 바뀔 수 있어 상태 확인 용도로 호출하지 않습니다.

---

## 4. 인증 API

### `GET /auth/callback` (`app/auth/callback/route.ts`)

Supabase OAuth/매직링크 콜백입니다. 인증 코드를 세션으로 교환하고 적절한 locale 접두사가 붙은 페이지로 리다이렉트합니다.

### `POST /api/account/delete` (`app/api/account/delete/route.ts`)

인증된 사용자의 계정과 관련된 모든 데이터를 삭제합니다.

**인증**: 필수.

**응답** (`200`): `{ "ok": true }`

### `POST /api/auth/device` (`app/api/auth/device/route.ts`)

Stripe 구독 상태와 `manual_grants`로 실효 플랜을 해석한 뒤, 로그인한 브라우저 기기를 `user_devices`에 등록하거나 갱신합니다.

**인증**: Supabase 세션 필수. 동일 출처 JSON 변경 요청.

**요청 본문**:

```json
{ "deviceId": "client-generated-device-id" }
```

**응답** (`200`):

```json
{
  "access": "allow-existing | allow-new",
  "deviceId": "string",
  "existingDeviceCount": 1
}
```

**오류**: `400` 잘못된 기기 ID(비어 있음 또는 128자 초과); `401` 미인증; `403 error: "forbidden"` 동일 출처 가드 실패; `403 error: "device_limit"` 실효 플랜이 Free이고 이미 등록된 기기가 있음; `429` IP 속도 제한(세션 조회 이전에 확인); `500` 구독, 기기 조회, 또는 upsert 실패.

### `POST /api/profile/training-level` (`app/api/profile/training-level/route.ts`)

인증된 사용자가 Onboarding에서 확정한 난이도 구간을 `profiles.training_level`에 저장하여, 다른 기기에서도 오늘의 문제가 같은 레벨 구간을 기준으로 출제되도록 합니다.

**인증**: Supabase 세션 필수. 동일 출처 JSON 변경 요청.

**요청 본문**:

```json
{ "level": "beginner | intermediate | advanced" }
```

**응답** (`200`):

```json
{ "ok": true, "level": "advanced" }
```

**오류**: `400` 잘못된 레벨; `401` 미인증; `403 error: "forbidden"` 동일 출처 가드 실패; `429` IP 속도 제한(세션 조회 이전에 확인); `500` 프로필 upsert 실패.

---

## 5. 이메일 API

### `GET|POST /email/unsubscribe` (`app/email/unsubscribe/route.ts`)

일회성 토큰을 사용하여 일일 퍼즐 이메일 수신을 해제합니다.

**쿼리 파라미터**: `token` (`profiles.email_unsubscribe_token`에서 조회).

**동작**: `GET`은 이메일 하단의 보이는 링크이며 `profiles.email_opt_out = true`를 저장한 뒤 현지화된 확인 페이지를 반환합니다. `POST`는 메일 클라이언트가 `List-Unsubscribe` 및 `List-Unsubscribe-Post` 헤더로 호출하는 RFC 8058 원클릭 수신 거부이며, `profiles.email_opt_out = true`를 저장한 뒤 빈 응답을 반환합니다.

### `GET /api/cron/daily-email` (`app/api/cron/daily-email/route.ts`)

일일 퍼즐 리마인더 이메일 발송을 위한 Vercel Cron 핸들러입니다. 최근 30일 안에 활동한(로그인했거나 풀이 기록이 있는, `lib/email.ts`의 `isRecentlyActive`) 구독 사용자에게만 보내며, 나머지는 응답의 `inactive`에 집계되고 다음 날 다시 판단합니다.

**인증**: `Authorization: Bearer <CRON_SECRET>` 요청 헤더가 서버의 `CRON_SECRET`과 일치해야 합니다(브라우저나 클라이언트 번들에 토큰을 넣지 마세요).

---

## 6. 관찰 가능성 API

### `POST /api/report-error` (`app/api/report-error/route.ts`)

클라이언트 측 오류 보고 엔드포인트입니다. 브라우저의 `error`/`unhandledrejection` 핸들러로부터 구조화된 오류 보고를 수신합니다.

**인증**: 불필요 (공개, 요청 속도 제한). 페이로드에 **스택 트레이스**·URL이 포함될 수 있음 — 자동 기술 텔레메트리 용도로만 사용하고, 최종 사용자 비밀이나 고민감 개인 데이터는 제출하지 마세요.

**요청 본문** (`ClientErrorReportSchema`로 유효성 검증):

```typescript
{
  message: string;
  stack?: string;
  url: string;
  timestamp: number;
  userAgent: string;
  locale?: "zh" | "en" | "ja" | "ko";
  puzzleId?: string;
}
```

---

## 7. 상태 확인 API

### `GET /api/health` (`app/api/health/route.ts`)

모니터링용 경량 헬스 프로브입니다.

**인증**: 불필요.

**동작**: `NEXT_PUBLIC_SUPABASE_URL` 및 `NEXT_PUBLIC_SUPABASE_ANON_KEY`가 설정되어 있으면 `${SUPABASE_URL}/auth/v1/settings`를 프로브합니다(5초 타임아웃). 미설정이면 `supabase`는 `skipped`로 표시되며 여전히 healthy를 반환합니다.

**응답** (`200`): `{ "status": "healthy", "timestamp": ISO8601, "checks": { "supabase": "ok" | "error" | "skipped" } }`

**응답** (`503`): Supabase 프로브 실패 시 `{ "status": "degraded", ... }`.

---

## 8. 관리자 API (`app/api/admin/`)

인앱 `/admin` 전용 운영자 라우트입니다. **서버 전용** 환경 변수에 의존합니다. PIN, 사용자 ID 허용 목록, Cron 시크릿을 클라이언트 코드·공개 채널·프런트 번들에 포함하지 마세요.

### `POST /api/admin/verify` (`verify/route.ts`)

로그인 사용자 이메일이 `ADMIN_EMAILS`(쉼표 구분, 대소문자 무시)에 포함된 뒤 **PIN**을 검증합니다.

**인증**: Supabase 세션 필수. `user.email`이 `ADMIN_EMAILS`와 일치해야 함.

**동일 출처**: 필수.

**요청 본문** (JSON): `{ "pin": string }` — 서버에 설정된 `ADMIN_PIN`과 일치(운영자 기밀 취급).

**응답**: `200` `{ "ok": true }`; 미로그인 `401`; PIN 오류·이메일 미허용 `403`; `ADMIN_PIN` 미설정 `500`.

### 수동 Pro 부여 (`grants/route.ts`)

`GET` / `POST` / `DELETE` `/api/admin/grants`는 PIN 검증과 **별개**입니다. 로그인 **`user.id`(UUID)**가 `ADMIN_USER_IDS`(쉼표로 구분한 Supabase auth 사용자 ID)에 있어야 합니다. 이 엔드포인트는 `ADMIN_PIN`을 읽지 않습니다.

### `GET /api/admin/grants`

`manual_grants` 목록을 반환합니다.

**인증**: 세션 `user.id`가 `ADMIN_USER_IDS`에 포함되어야 합니다.

**응답** (`200`): `{ "grants": [{ "email", "expires_at", "granted_by", "created_at" }, ...] }`

### `POST /api/admin/grants`

이메일 기준으로 수동 부여를 upsert합니다(`onConflict: email`).

**인증**: 세션 `user.id`가 `ADMIN_USER_IDS`에 있어야 함. 동일 출처 POST.

**요청 본문**: `{ "email": string, "days": number /* 1–3650 */, "granted_by"?: string }`

**응답** (`200`): `{ "ok": true, "email", "expires_at" }`

### `DELETE /api/admin/grants`

수동 부여를 제거합니다.

**인증**: 세션 `user.id`가 `ADMIN_USER_IDS`에 있어야 함. 동일 출처 변경.

**요청 본문**: `{ "email": string }`

**응답** (`200`): `{ "ok": true }`

### `GET /api/admin/ops`

`/admin` Operations Snapshot에서 사용하는 읽기 전용 운영 요약을 반환합니다: 콘텐츠 레이어, 최근 30일 코치 사용량, Stripe 구독 상태 및 `past_due` 유예 상태, 최근 Stripe 웹훅 오류 발생 여부, 최근 7일 동기화 쓰기 징후.

**인증**: 세션 `user.id`가 `ADMIN_USER_IDS`에 포함되어야 합니다.

**응답** (`200`): `{ "content", "coach", "stripe", "webhooks", "sync", "generatedAt" }`. 응답에는 사용자 이메일, 원본 메시지 본문, 비밀키 또는 비공개 로그가 포함되지 않습니다.

---

## 9. 공통 관심사

### 요청 속도 제한

쓰기 엔드포인트는 `createRateLimiter()`를 쓰며 동작은 다음과 같습니다.

- **`UPSTASH_REDIS_REST_URL`과 `UPSTASH_REDIS_REST_TOKEN`이 모두 설정됨**: `UpstashRateLimiter`(Redis, 다중 인스턴스).
- **둘 중 하나라도 없고 `NODE_ENV !== "production"`**: `MemoryRateLimiter`(단일 프로세스 전용).
- **둘 중 하나라도 없고 `NODE_ENV === "production"`**: `createRateLimiter()`가 **스텁**을 반환하고 `isLimited()`가 **예외를 던짐** — 프로덕션에서는 Upstash 필수(`lib/rateLimit.ts` 참고; 임포트 시가 아니며 `next build`는 Upstash 없이 완료 가능).

`MemoryRateLimiter`는 키 상한 50,000개, 초과 시 가장 먼저 들어온 키를 제거하고 주기적으로 유휴 키를 정리합니다. 기본값: 키당 60초 윈도우에 10회(`RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX`로 재정의 가능).

채점과 해답 조회는 각각 Redis 스크립트를 한 번 실행합니다. IP를 먼저 확인한 뒤 IP와 문제 조합을 확인합니다. IP 제한에 걸리면 문제별 횟수는 변하지 않습니다. 각 경로의 한도는 독립적이며 메모리에서도 같은 순서를 따릅니다. 오류 로그에서 원래 키와 서비스 오류 세부 정보를 제외합니다.

이 키들의 `${ip}`는 `getClientIP`(`lib/clientIp.ts`)가 반환하는 방문자 주소입니다. 프로덕션 경로는 방문자 → Cloudflare → Vercel이며, Vercel은 `x-forwarded-for`를 자신에게 연결한 주소로 덮어쓰므로 프록시 뒤에서는 이 헤더가 Cloudflare 엣지를 가리킵니다. 따라서 `getClientIP`는 연결 주소가 Cloudflare가 공개한 대역 안에 있을 때에만 `CF-Connecting-IP`를 반환합니다. Vercel로 직접 보낸 요청은 이 헤더에 무엇을 넣든 자신의 연결 주소로 처리됩니다. 2026-11 이전에는 속도 제한이 엣지 주소를 키로 사용해, 같은 엣지 뒤의 방문자들이 하나의 버킷을 공유하고 한 클라이언트의 요청은 여러 버킷으로 흩어졌습니다.

`getClientIP`는 전달 헤더가 없으면 문자열 `"unknown"`을 반환합니다. 따라서 속도 제한 라우트를 대상으로 하는 테스트는 요청마다 다른 `x-forwarded-for`를 보내야 합니다(`tests/api/coach.test.ts`의 `nextTestIp()` 참조).

### 요청 본문 파싱

JSON 본문을 받는 라우트는 `parseMutationBody()`(공통 Content-Type·Content-Length·CSRF·JSON 처리)를 쓰거나, 동등한 동일 출처·JSON 파싱을 수행합니다. `parseMutationBody()` 사용 시 기본 상한 **2KB**, `/api/coach` **8KB**, `/api/puzzle/reveal` **3KB**. `/api/stripe/checkout` 등은 `parseMutationBody()` 대신 라우트 전용 파싱을 사용합니다.

### API 응답 헤더

모든 응답은 `lib/apiHeaders.ts`의 `createApiResponse()`를 거치며, 표준화된 보안 헤더가 설정됩니다.

### 런타임

Stripe, 코치, cron, admin, 퍼즐 변형 등 통합이 무거운 핸들러는 `export const runtime = "nodejs"`를 지정합니다. `/api/health` 같은 경량 라우트는 기본 런타임을 사용합니다.
