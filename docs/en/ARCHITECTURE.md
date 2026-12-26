# Technical Architecture & Core Modules

This document describes the internal structure of go-daily, reflecting the nine-domain structure of the `lib/` directory and the centralized app-root proxy (`proxy.ts`).

## Overview

- **Edge & routing:** Page traffic passes through root `proxy.ts` for session refresh, auth redirects, and locale negotiation (`/{locale}/...`). API routes under `app/api/` skip the global proxy and enforce their own validation (cookies, Stripe signatures, same-origin / CSRF rules, and JSON body handling — including `parseMutationBody()` where applicable).
- **Modular core:** Business logic lives in `lib/<domain>/` (board rules, coach, puzzle, storage, Stripe, …) with shared contracts from `types/schemas.ts`.
- **This document:** Request lifecycle, domain map, and security-relevant boundaries.

## 1. The Global Request Lifecycle (`proxy.ts`)

Everything user-facing passes through root `proxy.ts` (the Next.js app-root proxy). It handles four critical tasks in a single pass:

1.  **Manifest Special-Case Handling**: Intercepts requests for the PWA manifest and serves the appropriate version.
2.  **Exempt Path Passthrough**: Lets certain paths (static assets, API webhooks, etc.) bypass all proxy logic.
3.  **Session Refresh & Auth Redirect**: Using `@supabase/ssr`, it refreshes the session cookie on every navigation to keep Server Components hydrated with fresh user state. Already-prefixed paths (`/en/account`, etc.) are guarded here — unauthenticated users hitting `/account` are redirected to `/login?next=...`, and authenticated users hitting `/login` are redirected to `/account`.
4.  **Locale Negotiation**: For unprefixed paths, it handles the 308 (Permanent) redirect matrix to ensure every path is locale-prefixed (`/{zh|en|ja|ko}/...`).

**Next.js 16 scope**: Global request handling lives in root `proxy.ts` (exported `proxy` + `config.matcher`; Node.js runtime). The matcher skips `/api/*` and `/auth/*`, so API routes and the Supabase auth callback implement their own checks (cookies, Stripe signatures, same-origin / body validation, etc.). Locale negotiation and cookie refresh apply to **page** navigations, not those prefixes.

### Rendering constraints worth knowing

**`notFound()` needs an unbuffered segment.** The HTTP status is committed as soon as anything flushes, so a `loading.tsx` above a segment that calls `notFound()` turns a 404 into a soft 200. `app/[locale]/` therefore has no `loading.tsx`; the segments that want one (`today`, `result`, `review`, `stats`, `puzzles`, `account`, `onboarding`) declare it themselves via the shared `PageSkeleton`. The lowest-priority catch-all `app/[locale]/[...rest]/page.tsx` is `force-dynamic` and calls `notFound()`, which renders the localized `not-found.tsx` boundary with a real 404.

**Page metadata is discarded when `notFound()` throws**, so the 404's own title comes from `app/[locale]/not-found.tsx`. That boundary is a server component (the body lives in `NotFoundContent.tsx`) and resolves the locale from the `x-locale` header `proxy.ts` sets, since a not-found boundary receives no route params.

**The title template lives in `app/[locale]/layout.tsx`** as `"%s — go-daily"`. Metadata strings must not repeat the suffix or it renders twice. The home page is exempt: a template does not apply to the page sitting in the same segment as the layout that defines it, so `metadata.home.title` is complete on its own.

## 2. Core Domain Modules (`lib/`)

### `lib/env.ts` (Environment Validation)

A centralized, Zod-based environment variable validator. Each domain (Coach, Stripe, Supabase, Reveal) has its own schema and a lazy-validated singleton accessor (`getCoachEnv()`, `getStripeEnv()`, etc.). Missing variables surface as clear startup-style errors at first use rather than silent 500s deep in a route handler. Browser `client.ts` and the session-refresh helper `lib/supabase/middleware.ts` keep their own inline checks since `lib/env.ts` is server-only.

### `lib/auth/` & `lib/supabase/`

- **The Bridge**: We use a dual-client strategy. `client.ts` for browser-side hooks and `server.ts` for App Router async server components.
- **Service Layer**: `service.ts` uses the `service_role` key to bypass RLS for background tasks like Stripe webhooks or cron emails.

### `lib/storage/` (Persistence Engine)

The system operates on a three-state synchronization model:

1.  **`anon` (LocalStorage only)** Guest attempts stay in this browser. The server still judges submitted moves.
2.  **`logged-in-online` (LocalStorage + IndexedDB queue + Supabase)** `syncStorage.ts` saves locally and queues attempts in IndexedDB by account. A successful upload removes only the acknowledged attempts.
3.  **`logged-in-offline` (LocalStorage + IndexedDB queue)** While offline, the queue survives reloads. Reconnecting pushes pending attempts. An explicit sync also fetches remote history. If IndexedDB fails, unsent retries remain only in the current tab.

Local attempt history is shared on this browser. The old queue has no account identifier, so it is preserved without automatic upload. The Pro review page applies synced attempts in the profile time zone.

### `lib/coach/` (AI Intelligence)

- **Prompting**: Centralized in `coachPrompt.ts` so every puzzle shares the same coaching contract (solution notes and variation metadata treated as ground truth, persona tone, locale-specific style blocks).
- **Quality Gates**: `coachEligibility.ts` groups puzzles into `blocked`, `thin`, `explained`, or `coach-ready` tiers, returning `hasVariationSupport`. Data files `coachBasicEligibleIds.json`, `coachReadyIds.json`, and `variationGroups.json` carry basic eligibility, full Coach approval, and variation groups respectively. `getCoachAccess()` layers these with runtime quality checks. Puzzles with explanations but lacking `solutionSequence` or `wrongBranches` are explained but do not qualify as full Coach-ready.
- **Budgeting**: `coachQuota.ts` provides date utility functions (`formatDateInTimeZone`, `getNaturalMonthWindow`, `getBillingAnchoredMonthWindow`) used for billing-period calculations. The actual quota limits are enforced in `lib/entitlements.ts`.
- **Usage counters**: Logged-in and guest coach message counts persist in Postgres; increments go through RPCs (`try_increment_coach_usage`, `try_increment_guest_coach_usage`) for atomic upserts under concurrency.
- **Route Helpers**: `coachRouteHelpers.ts` provides identity resolution, quota checking, usage charging/refunding, and upstream error classification.
- **Streaming**: `coachStreamHandler.ts` handles SSE response construction, history trimming, and upstream streaming with error recovery. `CoachDialogue` stores completed turns separately by account or guest, puzzle, locale and coach. `coachRequest.ts` fits recent complete turns and the current question into 8 KiB. A second provider can take over only before visible output.
- **Analytics**: `coachAnalytics.ts` captures coach request completion and failure events for PostHog.

### `lib/i18n/` (Global Presence)

- **URL-First**: We favor URL parameters over cookies or headers for locale state so search engines can crawl the full localized surface: **12,000+** URLs in `sitemap.xml` today (static pages, collection filters, puzzle details × four locales), growing with `content/data/puzzleIndex.json`.
- **Message Consistency**: `scripts/validateMessages.ts` ensures that keys across `zh`, `en`, `ja`, and `ko` never drift during build time.

### `lib/board/` (Go Board Logic)

- **Core Engine**: Stone placement, rule enforcement (liberties, captures, ko), and board rendering across four modules: `board.ts`, `goRules.ts`, `judge.ts`, and `sgf.ts`.
- **SGF Parsing**: Full SGF (Smart Game Format) import/export for game records and puzzle definitions.

### `lib/puzzle/` (Puzzle Engine)

- **SRS & loading**: Spaced repetition (`srs.ts`, `reviewSrs.ts`), daily selection, collections, reveal tokens, snapshots, and status helpers — eight puzzle modules in `lib/puzzle/` (tests in `tests/lib/puzzle/`).

### `lib/entitlements.ts` & `lib/entitlementsServer.ts` (Plans)

- **Tier matrix**: `entitlements.ts` defines guest / free / Pro coach limits, device seats, ads, and sync behavior for client-safe consumption.
- **Server merge**: `entitlementsServer.ts` resolves the effective plan (Stripe + `manual_grants` via `resolveViewerPlan`) for APIs and server components.

### `lib/stripe/` (Payments)

- **Server SDK Wrapper**: `server.ts` wraps the Stripe Node SDK for client initialization, price ID resolution, and plan inference.
- **Event Store**: `stripeEventStore.ts` provides idempotent event claiming with stale-detection against the `stripe_events` table.
- **Webhook Analytics**: `stripeWebhookAnalytics.ts` captures subscription lifecycle events (trial, payment, cancellation) for PostHog.
- **Webhook Email**: `stripeWebhookEmail.ts` sends transactional emails (subscription started, payment failed) via Resend.
- **Webhook Helpers**: `stripeWebhookHelpers.ts` contains shared utilities (ID extraction, timestamp conversion, period-end calculation).

### `lib/posthog/` (Analytics)

- **Server-Side Tracking**: PostHog event tracking from the server, with typed event definitions to ensure analytics consistency.
- **PII Safety**: Events are filtered through `beforeSend` hooks to strip sensitive user data before leaving the server.

## 3. Data Flow: The Attempt Lifecycle

1. Choose a point on `PuzzleBoard`. Only confirmation sends a request to `/api/puzzle/attempt`. The board, judge and coach use `checkMove` from `lib/board/position.ts`.
2. The server grades a legal move and signs its puzzle ID and coordinates for ten minutes. `/api/puzzle/reveal` verifies the signature before returning a solution. For an approved matching mistake it may include one reply.
3. Save the attempt locally. If the browser denies storage, the guest can review it in memory until reload. Backups omit the temporary signature.
4. For signed-in users, `syncStorage` queues records in IndexedDB and syncs to Supabase without the signature. The deduplication key stays `puzzleId-solvedAtMs`.
5. `ResultBoard` keeps practice moves and solution playback in memory. Undo and comparison leave the recorded answer and review schedule unchanged. The coach loads on request.

## 4. Legal & Compliance Domain

Legal requirements are treated as **Content Assets** rather than hardcoded logic, allowing for rapid jurisdictional adjustments.

- **Source of Truth**: `app/[locale]/legal/_content.ts` centralizes all multilingual legal texts.
- **Dynamic Disclosure**: The system is architected to render components based on the user's active locale and unified pillar structure.
- **Regional Integration**: Regional requirements (like Japan's Tokushoho or Korea's PIPA) are integrated as unified content blocks within the three pillars.

- **Data Residency Strategy**: Documentation explicitly maps data flow to Singapore (Supabase) and the USA (Vercel) to satisfy cross-border disclosure laws (PIPA/GDPR).

## 5. Security & Infrastructure

- RLS scopes account data to its owner. Internal tables including `stripe_checkout_attempts`, `stripe_events` and `guest_coach_usage` have no client access. Verify grants and policies separately from column checks.
- **PII Masking**: AI coach dialogues never go to analytics. PostHog receives only explicit events with allowlisted properties, and client error reports are redacted by `lib/redact.ts` before `/api/report-error` logs them.
- **Unicode Normalization**: Prompt-guard checks apply NFKC normalization plus common Cyrillic/Greek confusable folding before pattern matching.
- **Route-level auth**: `proxy.ts` refreshes Supabase session cookies and guards locale-prefixed **pages** (e.g. `/account`, `/login`). `/api/*` is outside the proxy matcher; Stripe, coach, admin, and puzzle routes enforce sessions, tokens, or signatures themselves.
- **Rate limiting**: `lib/rateLimit.ts` — `UpstashRateLimiter` when both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set; otherwise `MemoryRateLimiter` in non-production. In **`NODE_ENV === "production"`**, missing Upstash variables make `createRateLimiter()` return a **stub** whose `isLimited()` calls throw (first use when a route checks limits; build-time data collection can still run). `MemoryRateLimiter` caps tracked keys (50k) and drops the oldest key when over cap, plus periodic cleanup of idle keys.

---

**See also**:

- [API Reference](API_REFERENCE.md) — complete route catalog with request/response schemas.
- [Database Schema](DATABASE_SCHEMA.md) — Supabase table definitions, indexes, and RLS policies.
