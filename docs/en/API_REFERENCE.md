# API Route Reference

This document catalogs every API route in go-daily, organized by domain. All routes are Next.js Route Handlers under `app/api/`.

---

## 1. Coach API (`app/api/coach/route.ts`)

AI coaching via an **OpenAI-compatible** HTTP API (defaults to DeepSeek: `COACH_API_URL`, `DEEPSEEK_API_KEY`; see `lib/env.ts`).

### `POST /api/coach`

Send a user message and receive an AI coach reply as a streamed assistant message.

**Auth**: Optional. Logged-in users use the Supabase session cookie **and should send `x-go-daily-device-id`** when the client tracks a device fingerprint (required for entitlement-aware device-seat logic in `getCoachState`). Guest users send `x-go-daily-guest-device-id` (lower quotas).

**Request Body** (JSON, validated by `CoachRequestSchema`):

**Notes**:

- Move correctness is **not** part of the request. The handler runs `judgeMove(puzzle, userMove)` and passes the result into the system prompt (`buildSystemPrompt`).
- History messages are subject to a total character budget of 6,000 characters (newest-first truncation), in addition to per-message truncation at 2,000 characters. At most the last 6 turns are kept before the budget trim.
- `personaId` is optional and one of `tempest`, `deep-current`, `still-water`, `bedrock`, `clear-mirror` (`CoachRequestSchema`); omitted selects `still-water`. An unrecognized value does not fail the request — it is treated as omitted and falls back to the default, because the persona only picks a teaching register and a stale id is not worth a 400 on the paid feature. Personas are fictional characters and ids must never be named after a real person (see the compliance note at the top of `lib/coach/personas.ts`).

```typescript
{
  puzzleId: string;      // min 1 char
  locale: "zh" | "en" | "ja" | "ko";
  userMove: { x: number; y: number };
  personaId?: string;    // defaults to still-water; unknown values fall back
  history: Array<{       // min 1 entry
    role: "user" | "assistant";
    content: string;
    ts: number;
  }>;
}
```

**Success Response** (`200`): Server-Sent Events (`Content-Type: text/event-stream`). The body is SSE `data:` lines whose JSON payloads may be:

| Payload                              | Meaning                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `{ "delta": "..." }`                 | Partial assistant text (streamed)                                                                                                                                                          |
| `{ "done": true, "usage": { ... } }` | Stream finished; `usage` is the quota snapshot **after** the increment applied for this request                                                                                            |
| `{ "error": "<code>" }`              | Stream failed mid-flight; `<code>` is one of `upstream_error`, `timeout`, `rate_limit`, `auth_error`, or `empty_reply` (the model finished without any visible text; the call is refunded) |

Counters are incremented **before** streaming begins, so aborted connections still consume quota.

**JSON error responses** (no SSE body — returned before streaming starts):

| Status          | Code / body             | Condition                                                                                                                        |
| --------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 400             | —                       | Invalid Content-Type, JSON, schema, malformed request, or a device header exceeds 128 characters                                 |
| 400             | `unsafe_content`        | A history message tripped the prompt-injection guard (`guardUserMessage`)                                                        |
| 400             | `message_too_long`      | A history message exceeds 2000 characters after normalization                                                                    |
| 401             | `login_required`        | No session and no `x-go-daily-guest-device-id`                                                                                   |
| 403             | `error: "forbidden"`    | Failed same-origin mutation / CSRF guard (`parseMutationBody`)                                                                   |
| 403             | `device_limit`          | Free user exceeded device limit (`getCoachState`)                                                                                |
| 403             | `coach_unavailable`     | Puzzle not coach-eligible (`getCoachAccess`)                                                                                     |
| 404             | —                       | Unknown `puzzleId`                                                                                                               |
| 413             | —                       | Body larger than **8 KB** (`MAX_BODY_BYTES`)                                                                                     |
| 429             | `daily_limit_reached`   | User or guest **daily** coach quota exhausted, **or** (guest-only) **per-IP daily** cap (`checkIpLimit` — `usage` may be `null`) |
| 429             | `monthly_limit_reached` | **Monthly** quota exhausted                                                                                                      |
| 429             | —                       | Generic IP rate limiter (`rateLimiter`)                                                                                          |
| 500             | —                       | Missing `DEEPSEEK_API_KEY` on server                                                                                             |
| 500             | `quota_write_failed`    | Failed to increment usage counter (DB/RPC error)                                                                                 |
| 502 / 504 / 429 | —                       | Provider fails before SSE starts (JSON `{ "error": "..." }`; timeout uses `504`)                                                 |

**Guards Applied**:

- Content-Length cap (**8 KB** body via `parseMutationBody`; same-origin check)
- IP rate limiting via `createRateLimiter` (Upstash Redis **required** in production; in-process `MemoryRateLimiter` only in non-production)
- Prompt injection screening on all user messages (`guardUserMessage`)
- Input sanitization (`sanitizeInput`)
- Coach eligibility check (`coachBasicEligibleIds.json` for basic eligibility, `coachReadyIds.json` for full Coach approval, `variationGroups.json` for variation-ready groups, plus runtime quality gates via `checkCoachEligibility` / `getCoachAccess`)
- Usage quota enforcement (per-user daily + monthly counters; Postgres RPC increments — see Database Schema)
- Guest usage persisted in Supabase `guest_coach_usage` via `service_role`; **per-IP daily** guest caps (`checkIpLimit`, `GUEST_IP_DAILY_LIMIT` — currently 20/IP/UTC day) use **Upstash** when `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` are set, otherwise an in-process `Map` in `guestCoachUsage.ts`.

Coach requests use the same move rules as puzzle submissions. An illegal move returns `400` before charging the coach quota or calling the model.

### `GET /api/coach`

Retrieve coach usage summary for the current caller.

**Auth**: Optional. Logged-in users use the Supabase session cookie and may pass `x-go-daily-device-id` for device-seat evaluation. Guests may pass `x-go-daily-guest-device-id` to read guest quota usage. Requests with neither session nor guest header return `401`.

**Response** (`200`):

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

For logged-in users, `usage` may be `null` when coach entitlements resolve to unavailable (`coach.available === false`). Guests always receive a numeric guest quota object when `x-go-daily-guest-device-id` is present.

**Headers**: Same optional `x-go-daily-device-id` / `x-go-daily-guest-device-id` convention as POST.

---

## 2. Puzzle API

### `GET /{locale}/puzzles/{id}/preview.png`

An on-demand 1200 × 630 PNG shows the starting board with an English caption. Page titles, descriptions and image alternatives follow the locale. The image contains no solution, attempt or account data. Unknown puzzles return `404`.

### `POST /api/puzzle/attempt` (`app/api/puzzle/attempt/route.ts`)

Validate a user's move against the puzzle solution.

**Auth**: Not required (public endpoint).

**Request Body** (JSON, validated by `PuzzleAttemptRequestSchema`):

```typescript
{
  puzzleId: string; // 1–120 chars
  userMove: {
    x: number;
    y: number;
  }
}
```

**Response** (`200`):

```json
{
  "puzzleId": "string",
  "userMove": { "x": 4, "y": 4 },
  "correct": true,
  "revealToken": "string"
}
```

Coordinates start at (1,1) in the top left. The route checks the origin and applies IP and puzzle rate limits. It rejects occupied, out-of-bounds and suicidal moves with `400`. The signed token binds the puzzle and the move for ten minutes.

### `POST /api/puzzle/reveal` (`app/api/puzzle/reveal/route.ts`)

Reveal the full solution for a puzzle using a valid reveal token.

**Auth**: Not required (token-gated).

**Request Body**:

```typescript
{
  puzzleId: string;
  revealToken: string; // signed token from /api/puzzle/attempt
}
```

The response contains `correct`, `solutionNote` and an optional `solutionSequence`. An exact match between the signed mistake and an approved branch on a full-coach puzzle also returns `reply` with the submitted point in `from` and the first opponent stone in `move`. Older tokens without a move still unlock the solution. The route omits the other branches and their notes.

### `POST /api/puzzle/random` (`app/api/puzzle/random/route.ts`)

Pick a random practice puzzle, used from the Today page random-practice action.

**Auth**: Not required.

**Request Body**:

```json
{
  "attemptedPuzzleIds": ["p-00001"],
  "level": "intermediate",
  "difficulty": 3,
  "tag": "tesuji"
}
```

All fields are optional. `attemptedPuzzleIds` prefers unattempted puzzles. `level` selects an onboarding difficulty band and defaults to `beginner` when omitted. `tag` keeps a requested topic. `difficulty` (1–5) prefers an exact difficulty, clamped to the selected band; if that pool is empty, selection falls back within the same band and topic. Invalid field values return `400`.

**Response** (`200`):

```json
{ "puzzleId": "string", "level": "intermediate" }
```

Returns the selected puzzle ID and normalized level. If all candidates were attempted, selection permits repeats within that pool. A band/topic combination with no candidates returns `404`. The client then fetches the puzzle separately.

---

## 3. Stripe API (`app/api/stripe/`)

### `POST /api/stripe/checkout` (`checkout/route.ts`)

Create a Stripe Checkout session for Pro subscription.

**Auth**: Required.

**Request Body**:

```typescript
{
  interval: "monthly" | "yearly";
}
```

**Response** (`200`): `{ "url": "https://checkout.stripe.com/..." }`

The server selects the price and reuses a matching open session. A subscription that may still collect payment returns `409 already_subscribed`. A checkout still being confirmed returns `409 checkout_pending`. A limiter outage blocks both Checkout and the billing portal with `503`.

### `POST /api/stripe/portal` (`portal/route.ts`)

Create a Stripe Customer Portal session for managing subscription.

**Auth**: Required.

**Response** (`200`): `{ "url": "https://billing.stripe.com/..." }`

### `POST /api/stripe/webhook` (`webhook/route.ts`)

Verify the Stripe signature on the raw body, capped at 1,000,000 bytes even without a length header. Claim the event in `stripe_events` before processing. Completed duplicates return `200`. A concurrent claim returns `503`.

`checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`

Read the current subscription from Stripe and check account ownership and price before granting Pro. A positive `invoice.paid` can establish the first paid date. `invoice.payment_failed` preserves Stripe’s status. Email notices follow successful processing and respect opt-outs.

### `GET /api/cron/stripe-reconcile`

Vercel calls this authenticated job daily at 03:00 UTC. It checks up to 40 subscriptions and 40 checkout sessions, recovers missed completions and clears resolved or expired reservations. It returns `synced`, `cleared` and `failed` on success. Unauthorized calls return `401`. Partial or total failure returns `503`. The job can change access and must never be used as a health probe.

---

## 4. Auth API

### `GET /auth/callback` (`app/auth/callback/route.ts`)

Supabase OAuth/magic-link callback. Exchanges the auth code for a session and redirects to the appropriate locale-prefixed page.

### `POST /api/account/delete` (`app/api/account/delete/route.ts`)

Delete the authenticated user's account and all associated data.

**Auth**: Required.

**Response** (`200`): `{ "ok": true }`

### `POST /api/auth/device` (`app/api/auth/device/route.ts`)

Register or refresh the signed-in browser device in `user_devices`, after resolving the effective plan from Stripe subscription state plus `manual_grants`.

**Auth**: Required Supabase session. Same-origin JSON mutation.

**Request Body**:

```json
{ "deviceId": "client-generated-device-id" }
```

**Response** (`200`):

```json
{
  "access": "allow-existing | allow-new",
  "deviceId": "string",
  "existingDeviceCount": 1
}
```

**Errors**: `400` invalid device ID (empty or over 128 characters); `401` unauthenticated; `403 error: "forbidden"` same-origin guard; `403 error: "device_limit"` when the resolved Free plan already has a registered device; `429` IP rate limiter (checked before the session lookup); `500` subscription, device lookup, or upsert failure.

### `POST /api/profile/training-level` (`app/api/profile/training-level/route.ts`)

Persist the authenticated user's onboarding difficulty band to `profiles.training_level`, so Today's Puzzle can stay level-aware across devices.

**Auth**: Required Supabase session. Same-origin JSON mutation.

**Request Body**:

```json
{ "level": "beginner | intermediate | advanced" }
```

**Response** (`200`):

```json
{ "ok": true, "level": "advanced" }
```

**Errors**: `400` invalid level; `401` unauthenticated; `403 error: "forbidden"` same-origin guard; `429` IP rate limiter (checked before the session lookup); `500` profile upsert failure.

---

## 5. Email API

### `GET|POST /email/unsubscribe` (`app/email/unsubscribe/route.ts`)

Unsubscribe from daily puzzle emails using a one-time token.

**Query Params**: `token` (from `profiles.email_unsubscribe_token`).

**Behavior**: `GET` is the visible footer link and returns a localized confirmation page after setting `profiles.email_opt_out = true`. `POST` supports RFC 8058 one-click unsubscribe from mail clients via the `List-Unsubscribe` and `List-Unsubscribe-Post` headers and returns an empty response after setting `profiles.email_opt_out = true`.

### `GET /api/cron/daily-email` (`app/api/cron/daily-email/route.ts`)

Vercel Cron handler for sending daily puzzle reminder emails. It mails only subscribed users active in the last 30 days — signed in, or recorded an attempt (`isRecentlyActive` in `lib/email.ts`); everyone else is counted under `inactive` in the response and checked again the next day.

**Auth**: `Authorization: Bearer <CRON_SECRET>` must match the server’s `CRON_SECRET` (never send this token from browsers or embed it in client bundles).

---

## 6. Observability API

### `POST /api/report-error` (`app/api/report-error/route.ts`)

Client-side error reporting endpoint. Accepts structured error reports from browser `error`/`unhandledrejection` handlers.

**Auth**: Not required (public, rate-limited). Payloads may include **stack traces** and URLs — use only for automated technical telemetry; do not submit end-user secrets or highly sensitive personal data through this endpoint.

**Request Body** (validated by `ClientErrorReportSchema`):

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

## 7. Health API

### `GET /api/health` (`app/api/health/route.ts`)

Lightweight uptime probe for monitoring.

**Auth**: Not required.

**Behavior**: When `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are set, probes `${SUPABASE_URL}/auth/v1/settings` (5s timeout). If env vars are missing, Supabase is marked `skipped` and the handler still returns healthy.

**Response** (`200`): `{ "status": "healthy", "timestamp": ISO8601, "checks": { "supabase": "ok" | "error" | "skipped" } }`

**Response** (`503`): `{ "status": "degraded", ... }` when the Supabase probe fails.

---

## 8. Admin API (`app/api/admin/`)

Operator-only routes used from the in-app `/admin` experience. They depend on **server-only** environment configuration. Never ship PINs, ID allowlists, or cron secrets in client code, public issues, or front-end bundles.

### `POST /api/admin/verify` (`verify/route.ts`)

Verify a **PIN** after the signed-in user’s email is on the `ADMIN_EMAILS` allowlist (comma-separated, case-insensitive).

**Auth**: Supabase session required; `user.email` must match `ADMIN_EMAILS`.

**Same-origin**: Required.

**Request Body** (JSON): `{ "pin": string }` — must match the server-configured `ADMIN_PIN` (treat as a confidential operator secret).

**Responses**: `200` `{ "ok": true }`; `401` if not signed in; `403` wrong PIN or email not allowlisted; `500` if `ADMIN_PIN` is unset.

### Manual Pro grants (`grants/route.ts`)

`GET` / `POST` / `DELETE` `/api/admin/grants` are **separate** from PIN verification: the signed-in user’s **`user.id` (UUID)** must appear in `ADMIN_USER_IDS` (comma-separated Supabase auth user IDs). These endpoints do **not** read `ADMIN_PIN`.

### `GET /api/admin/grants`

List manual Pro grants (`manual_grants`).

**Auth**: Session user id must be listed in `ADMIN_USER_IDS`.

**Response** (`200`): `{ "grants": [{ "email", "expires_at", "granted_by", "created_at" }, ...] }`

### `POST /api/admin/grants`

Upsert a manual grant by email (`onConflict: email`).

**Auth**: Session `user.id` must be in `ADMIN_USER_IDS`. Same-origin POST.

**Request Body**: `{ "email": string, "days": number /* 1–3650 */, "granted_by"?: string }`

**Response** (`200`): `{ "ok": true, "email", "expires_at" }`

### `DELETE /api/admin/grants`

Remove a manual grant.

**Auth**: Session `user.id` must be in `ADMIN_USER_IDS`. Same-origin mutation.

**Request Body**: `{ "email": string }`

**Response** (`200`): `{ "ok": true }`

### `GET /api/admin/ops`

Return the read-only Operations Snapshot used by `/admin`: content tiers, 30-day Coach usage, Stripe subscription status and `past_due` grace counts, recent Stripe webhook issues, and 7-day sync write signals.

**Auth**: Session user id must be listed in `ADMIN_USER_IDS`.

**Response** (`200`): `{ "content", "coach", "stripe", "webhooks", "sync", "generatedAt" }`. The response does not include user emails, raw message bodies, secrets, or private logs.

---

## 9. Cross-Cutting Concerns

### Rate Limiting

Write endpoints use `createRateLimiter()`, which behaves as follows:

- When **`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are both set**: `UpstashRateLimiter` (Redis-backed, multi-instance).
- When **either is missing** and `NODE_ENV !== "production"`: `MemoryRateLimiter` (in-process only).
- When **either is missing** and `NODE_ENV === "production"`: `createRateLimiter()` returns a **stub** whose `isLimited()` **throws** — production deploys must configure Upstash (see `lib/rateLimit.ts`; not at import time, so `next build` can complete without these vars).

`MemoryRateLimiter` caps tracked keys at 50,000; when over cap it deletes the oldest key by insertion order, and a periodic sweep drops idle keys. Default window: 10 requests per 60-second window per key (override via `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX`).

The attempt and reveal routes each run one Redis script. It checks the IP first, then the IP and puzzle pair. A blocked IP leaves the puzzle counter untouched. Each route has its own budget. The memory limiter checks in the same order. Limiter failures omit raw keys and provider errors from logs.

The `${ip}` in those keys is the visitor's address from `getClientIP` (`lib/clientIp.ts`). Production is visitor → Cloudflare → Vercel, and Vercel overwrites `x-forwarded-for` with the address that connected to it, so behind the proxy that header names a Cloudflare edge. `getClientIP` therefore returns `CF-Connecting-IP` when — and only when — the connecting address is inside Cloudflare's published ranges; a request sent straight to Vercel keeps its own connecting address, whatever it puts in that header. Until 2026-11 the limiters keyed on the edge address: visitors behind one edge shared a bucket, and one client's requests were spread over several.

`getClientIP` falls back to the literal string `"unknown"` when no forwarding header is present. Tests against a rate-limited route must therefore send a distinct `x-forwarded-for` per request, or the whole file shares one bucket — see `nextTestIp()` in `tests/api/coach.test.ts`.

### Body Parsing

Routes that accept JSON bodies use either `parseMutationBody()` (shared Content-Type / Content-Length / CSRF / JSON parsing) or equivalent same-origin + JSON parsing. Default body cap when using `parseMutationBody()` is **2 KB**; `/api/coach` allows **8 KB**; `/api/puzzle/reveal` allows **3 KB**. Endpoints such as `/api/stripe/checkout` use route-specific parsing instead of `parseMutationBody()`.

### API Response Headers

All responses pass through `createApiResponse()` from `lib/apiHeaders.ts`, which sets standardized security headers.

### Runtime

Integration-heavy handlers (Stripe, coach, cron, admin, puzzle mutations, etc.) set `export const runtime = "nodejs"` so Node-only APIs are available. Lightweight routes such as `/api/health` rely on the default runtime.
