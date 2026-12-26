# Repository Guide for AI Coding Agents

## Runtime and visual guardrails

Use Node.js 24.x from `mise.toml`. Run `mise exec -- node -v` before installing dependencies. Use `mise run check` for local checks and `mise run e2e` for production-build browser tests in an isolated environment with test configuration. CI also runs npm audit and a production build.

Preserve the existing visual identity and UI/UX. Unless Frank explicitly requests a design change, only change visible styles to fix a reproduced obstruction, clipping, overflow or unusable control. Compare the affected view and a working viewport before and after. Keep typography, colors, spacing and board presentation unchanged elsewhere.

## Quick Orientation

**What**: go-daily — a daily Go (围棋) puzzle platform with DeepSeek-backed streaming AI coaching (`coachPrompt.ts`, personas, quotas), 4-language i18n (zh/en/ja/ko), and Stripe subscriptions.

**Stack**: Next.js 16 (App Router), React 19, Tailwind CSS v4, Supabase (Auth + Postgres), Stripe, DeepSeek AI, Vitest + Playwright.

**Key entry points**:

- `proxy.ts` — global request proxy (Next.js 16; auth refresh, locale negotiation, route guarding)
- `app/[locale]/` — all user-facing pages (locale-prefixed)
- `app/opengraph-image.tsx`, `app/twitter-image.tsx` — default social preview images (`ImageResponse`, **`nodejs` runtime**, statically prerendered); localized OG in `app/[locale]/opengraph-image.tsx`
- `app/api/` — API route handlers
- `lib/` — core business logic (nine domains: auth, board, coach, i18n, posthog, puzzle, storage, stripe, supabase)
- `content/` — puzzle data and i18n messages
- `types/schemas.ts` — Zod schemas (single source of truth for shared types)
- `e2e/` — Playwright end-to-end specs (see `e2e/README.md`)

## Architecture: Nine Domains

All core logic lives in `lib/` organized by domain:

| Domain   | Path            | Responsibility                                                                                   |
| -------- | --------------- | ------------------------------------------------------------------------------------------------ |
| Auth     | `lib/auth/`     | Session management, device registry, guest identity                                              |
| Board    | `lib/board/`    | Go rules, move validation, SGF parsing, board/judge modules (`board`, `goRules`, `judge`, `sgf`) |
| Coach    | `lib/coach/`    | AI prompting, quota management, persona system, eligibility                                      |
| i18n     | `lib/i18n/`     | Locale negotiation, path helpers, message validation                                             |
| PostHog  | `lib/posthog/`  | Analytics events, server-side capture, feature flags                                             |
| Puzzle   | `lib/puzzle/`   | Puzzle loading, SRS scheduling, collections, reveal tokens                                       |
| Storage  | `lib/storage/`  | Three-tier persistence (LocalStorage → IndexedDB → Supabase)                                     |
| Stripe   | `lib/stripe/`   | Payment processing, subscription management, webhooks                                            |
| Supabase | `lib/supabase/` | Auth SSR helpers, service client, RLS bypass for admin ops                                       |

**Root `lib/*.ts` (cross-cutting)**: plan/quotas and server resolution live in `entitlements.ts` / `entitlementsServer.ts`; admin gating in `admin.ts`; shared infra includes `env.ts`, `rateLimit.ts`, `apiHeaders.ts`, `email.ts`, `errorReporting.ts`, `requestSecurity.ts`, `promptGuard.ts` / `promptGuardCodes.ts`, `jsonLd.ts`, etc.

## Critical Rules

1. **Never import server-only modules from client code.** `lib/stripe/server.ts`, `lib/coach/coachState.ts`, and `lib/supabase/service.ts` throw at runtime if imported in browser context.

2. **Zod schemas are the source of truth.** Shared data structures derive from `types/schemas.ts`. Use `z.infer<typeof Schema>` in `types/index.ts`.

3. **Locale-aware routing is mandatory.** Every user-facing page lives under `app/[locale]/`. Use `localePath()` from `lib/i18n/localePath.ts` to build URLs.

4. **RLS is on for every table.** Client-side Supabase queries are scoped to `auth.uid() = user_id`. Use `lib/supabase/service.ts` (service_role) only for background tasks.

5. **Attempt dedup key**: `puzzleId-solvedAtMs` is the global anchor for data sync across devices. Never modify this contract.

## Testing

```bash
npm run test          # Run all Vitest tests
npm run test:watch    # Watch mode
npm run test:coverage # Coverage + ratchet thresholds (this is what CI runs)
npm run eval:coach    # Coach behavioral eval — dry run by default
```

Vitest tests live **only** under `tests/`, mirroring the source path (`tests/lib/`, `tests/components/`, `tests/api/`, `tests/app/`, `tests/scripts/`, `tests/evals/`); Playwright specs live only in `e2e/`. Never co-locate a test beside its source — `tests/repo/testLayout.test.ts` fails CI if one appears. When one module needs two test files because their `vi.mock` setups conflict, name them by coverage (`syncStorage.test.ts`, `syncStorage.backoff.test.ts`).

All logic changes require unit tests. UI changes should have component tests for critical paths.

## Build & CI

```bash
npm run prebuild         # Validates puzzles + i18n message keys
npm run build            # Production build
npm run lint             # ESLint
npm run format:check     # Prettier check
npm run validate:context # CLAUDE.md / AGENTS.md vs. the codebase
npm run test:coverage    # Vitest + coverage thresholds
npm run test:e2e         # Playwright (needs a production build first)
```

CI pipeline (`.github/workflows/ci.yml`), two jobs:

- **`check`**: npm audit (blocking on `--omit=dev`; the full scan runs as a reporting-only step) → format:check → lint → validate:puzzles → validate:messages → validate:context → tsc --noEmit → tsc scripts → test:coverage → build.
- **`e2e`**: npm ci → chromium → build → `npm run test:e2e`, uploading the report on failure.

The audit split keeps a dev-only advisory from blocking merges while a runtime one still stops the pipeline. CI runs `test:coverage` rather than `test` because the ratchet thresholds in `vitest.config.mts` are only evaluated under coverage.

## The Harness

Three pieces enforce the rules above mechanically, rather than relying on an agent remembering them:

- **`npm run validate:context`** (`scripts/validateContext.ts`) — fails CI when this file or `CLAUDE.md` names a command, domain, path, or invariant that no longer matches the codebase. A new invariant goes in the pitfalls of **both** files and in `CRITICAL_INVARIANTS`.
- **`evals/`** — grades what the coach model actually does against the rules `buildSystemPrompt` states; `tests/lib/coach/coachPrompt.test.ts` only proves the prompt contains them. Dry run by default, never in CI. See `evals/README.md`.
- **`.claude/commands/`** — the repeatable loops, committed as repo assets: `/verify`, `/prompt-change`, `/sync-context`.

Changes to the coach system prompt or a persona brief require an eval case in `evals/coach/cases.ts`, not just a string assertion.

## Common Pitfalls

- **i18n key drift**: Always run `npm run validate:messages` before committing. Keys must match across all 4 locale files in `content/messages/`.
- **Coach eligibility**: Not all puzzles support coaching. Check `content/data/coachBasicEligibleIds.json`, `content/data/coachReadyIds.json`, `content/data/variationGroups.json`, and `lib/coach/coachEligibility.ts`.
- **Stripe webhook idempotency**: Events are logged in `stripe_events` before processing. Never bypass this.
- **Production migrations are applied by hand**: nothing runs `supabase/migrations/` against production on deploy, and in 2026-09 two of them (0008, 0009) turned out never to have been applied — `/api/profile/training-level` returned 500 from May to October. After adding a migration, check it locally and report the pending production step. Apply it to production (Supabase MCP `apply_migration` or the SQL editor) only after Frank explicitly approves the target and change. Then run `npm run preflight:prod -- --check-remote` to confirm the columns. The expected columns live in `scripts/supabaseSchema.ts`, and `tests/scripts/supabaseSchema.test.ts` fails if that list falls behind the migrations. Policies and grants are invisible to that check; confirm them with SQL or the Supabase security advisor.
- **Handled 5xx responses are logged through `createApiResponse`**: a route that catches a failure and answers 500 never throws, so nothing else records it — that is how `/api/profile/training-level` returned 500 from May to October 2026 unnoticed. `createApiResponse` (`lib/apiHeaders.ts`) writes one `[api-5xx]` line with the status and error code for every status ≥ 500, visible in the Vercel runtime logs. It also records the same failure in PostHog as `api_server_error` (`httpStatus`, `errorCode`), sent with `after()` so it survives the function freezing — that copy outlives the one-hour log window and can alert. Keep answering errors through it and keep `error` a short stable code rather than a raw message. (Sentry was removed in 2026-10; there is no external error tracker. `.github/workflows/uptime.yml` probes production on a 30-minute schedule — which GitHub runs only a few times a day — and keeps an issue open while it fails.)
- **Three-tier storage**: Anonymous users use LocalStorage only. Logged-in users double-write to LocalStorage + IndexedDB queue, then sync to Supabase.
- **Environment variables**: See `.env.example` for the full list. Never commit `.env.local`. Server-only secrets must NOT use `NEXT_PUBLIC_` prefix.
- **Manual Pro grants**: Email-based grants live in `manual_grants` and are merged in `resolveViewerPlan()` (`lib/entitlementsServer.ts`). Admin routes call `verifyAdmin()` from `lib/admin.ts`, which admits on _either_ an `ADMIN_USER_IDS` (session UUID) match or an `ADMIN_EMAILS` match; **`/api/admin/verify`** additionally requires `ADMIN_PIN`. Keep all of these server-only; do not add permissive RLS policies to `manual_grants`.
- **Coach personas are fictional characters**: the five mentors in `lib/coach/personas.ts` are original characters, never real players. No real names (any script), no national flags, no identifying biography, no "you are <person>" instructions, and no persona id named after a person — the id travels in API payloads and analytics. This is a publicity/personality-rights boundary, not style; `tests/lib/coach/personas.test.ts` enforces it and `docs/*/LEGAL_COMPLIANCE.md` section 4 explains it. References to real players elsewhere must stay factual and carry no implied endorsement.
- **Guest coach counters**: `guest_coach_usage` is written only via `service_role` in `guestCoachUsage.ts`; clients never query it directly.
- **Coach token budget covers reasoning**: `COACH_MAX_TOKENS` (default 2000) is the whole generation budget, and a reasoning model spends hidden reasoning out of it — it is not a reply-length cap, and must never become a hardcoded literal again. It was `400` until 2026-09, and `deepseek-v4-flash` burned all of it on reasoning: `finish_reason: length`, zero visible content, an empty reply on every analysis question. `COACH_THINKING` left unset sends `disabled` to api.deepseek.com and nothing to other hosts (`resolveThinking` in `lib/coach/coachProvider.ts`), so the default is right whichever DeepSeek model name is configured. Every live `eval:coach` run grades `generation-budget` automatically, so a truncation shows up there first.
- **Coach quota refunds**: `createCoachSseStream` refunds a call only when _nothing_ was streamed. A client disconnect surfaces as an error from the upstream iteration, so refunding after delivery would let a caller read the reply and drop the connection to get the call back. A reply with no visible text counts as nothing streamed: it is refunded and ends with the `empty_reply` error instead of `done`.
- **`notFound()` and buffering**: the HTTP status is committed on first flush, so a `loading.tsx` above a segment that calls `notFound()` produces a soft 200. There is deliberately no `app/[locale]/loading.tsx`. A page that calls `notFound()` also loses its own metadata — the 404 title lives in `app/[locale]/not-found.tsx`.
- **Title template**: `app/[locale]/layout.tsx` supplies `"%s — go-daily"`. Metadata strings must not repeat the suffix. The home page is exempt (a template skips the page in the layout's own segment).
- **Visitor IP**: production is visitor → Cloudflare → Vercel, and Vercel overwrites `x-forwarded-for` with the address that connected to it — a Cloudflare edge. Always use `getClientIP` (`lib/clientIp.ts`), which returns `CF-Connecting-IP` only when the connecting address is inside Cloudflare's published ranges (a request sent straight to Vercel can put anything in that header). Never read a forwarding header directly; `getClientCountry` follows the same rule.
- **Rate limiters in tests**: `getClientIP` falls back to `"unknown"`, so tests hitting a rate-limited route must send a distinct `x-forwarded-for` per request or the whole file shares one bucket. See `nextTestIp()` in `tests/api/coach.test.ts`.
- **Production rate limiting**: When `NODE_ENV === "production"`, missing `UPSTASH_REDIS_*` makes `createRateLimiter()` return a stub that throws on the first `isLimited()` call—configure Upstash for real traffic (`lib/rateLimit.ts`; `next build` can still run without it).
- **`next/og` (Satori)**: Avoid `z-index` in OG/Twitter JSX—layer gradients on the root wrapper `background` instead. Root OG routes intentionally use **`runtime = "nodejs"`** (not Edge) so build output stays clean and those routes prerender statically.

## Documentation

| Document                            | Description                                                 |
| ----------------------------------- | ----------------------------------------------------------- |
| `docs/{locale}/CONCEPT.md`          | Project mission, strategic phases, engineering philosophy   |
| `docs/{locale}/ARCHITECTURE.md`     | Request lifecycle, nine-domain modules, data flow           |
| `docs/{locale}/PRODUCT_SPECS.md`    | Entitlements, SRS algorithm, subscription logic, compliance |
| `docs/{locale}/OPERATIONS_QA.md`    | Deployment, preflight checks, test strategy                 |
| `docs/{locale}/PROJECT_STATUS.md`   | Current phase, recent progress, next steps                  |
| `docs/{locale}/API_REFERENCE.md`    | All API routes with request/response schemas                |
| `docs/{locale}/DATABASE_SCHEMA.md`  | Supabase table definitions and RLS policies                 |
| `docs/{locale}/LEGAL_COMPLIANCE.md` | Multi-jurisdiction legal strategy                           |

**Other Markdown**: root `README.md` / localized `README.*`, `CONTRIBUTING.md` (English; GitHub default) + `CONTRIBUTING.zh.md`, `CHANGELOG.md`, `SECURITY.md`, `LICENSE`. **`reports/**`**: generator output from `audit:puzzles`, `queue:content`, `report:\*`— not committed; not hand-maintained product specs (see`docs/README.md`).

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
