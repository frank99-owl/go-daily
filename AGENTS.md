# Working on go-daily

go-daily serves daily Go puzzles, streaming coaching and Stripe subscriptions in zh, en, ja and ko.

## Running and checking changes

- Use Node.js 24.x from `mise.toml`. Run `mise exec -- node -v` before installing dependencies.
- Run `mise run check` for formatting, lint, puzzle and locale data, agent context, types and test coverage. Keep the coverage thresholds. CI also runs npm audit and a production build. See `.github/workflows/ci.yml`.
- Put Vitest tests under `tests/`, mirroring the source tree. Add unit tests for logic changes and component tests for critical UI paths. Keep Playwright specs in `e2e/` and run `mise run e2e` in an isolated test environment against a production build.
- When adding an invariant, update this file, `CLAUDE.md` and `CRITICAL_INVARIANTS` in `scripts/validateContext.ts`. Run `mise exec -- npm run validate:context` to check both guides. See `.claude/commands/` for verification, prompt changes and context sync.

Preserve the existing visual identity and UI/UX. Unless Frank explicitly requests a design change, only change visible styles to fix a reproduced obstruction, clipping, overflow or unusable control. Compare the affected view and a working viewport before and after. Keep typography, colors, spacing and board presentation unchanged elsewhere.

## Where to work

- `lib/auth/` handles sessions, devices and guests. `lib/supabase/` provides user and service clients.
- `lib/board/` handles rules, moves, judging and SGF. `lib/puzzle/` handles puzzle loading, collections and spaced repetition. Find puzzle data in `content/data/`.
- `lib/coach/` handles prompts, eligibility and quotas. `lib/stripe/` handles subscriptions and payments. Check plans in `lib/entitlements.ts` and `lib/entitlementsServer.ts`.
- `lib/storage/` manages persistence and sync. `lib/i18n/` handles locales. `lib/posthog/` handles analytics and feature flags.
- Start with `proxy.ts` for request routing and `app/api/` for endpoints. See `docs/README.md` for architecture, schemas, API and operations guides.

## Data and authorization

- **Never import server-only modules from client code.** Keep secrets out of `NEXT_PUBLIC_` variables and never commit `.env.local`.
- Derive shared types from Zod schemas in `types/schemas.ts` using `z.infer` in `types/index.ts`.
- **RLS is enabled on every table.** Keep client queries scoped to the owner (`auth.uid() = user_id`) where policies permit access. The `service_role` client in `lib/supabase/service.ts` bypasses RLS. Use it only in trusted server code after verifying that the caller or job is authorized.
- Preserve the `puzzleId-solvedAtMs` attempt key across devices and imports. Anonymous play uses LocalStorage. Signed-in writes also enter the IndexedDB queue for Supabase sync.
- Claim each webhook event in `stripe_events` before processing it to prevent duplicate effects.
- Email-based `manual_grants` feed `resolveViewerPlan()` in `lib/entitlementsServer.ts`. Keep the table and admin configuration server-only. Grants and ops routes call `verifyAdmin()` in `lib/admin.ts`. A match in either `ADMIN_USER_IDS` or `ADMIN_EMAILS` qualifies. At `/api/admin/verify`, GET reports only the caller's status. POST requires an admin session with an email and a valid `ADMIN_PIN`.
- Production migrations are manual. Validate locally and report the pending change. Apply only with Frank's explicit approval of the target and change. Then run `mise exec -- npm run preflight:prod -- --check-remote` for columns in `scripts/supabaseSchema.ts`. Check policies and grants separately with SQL or the Supabase security advisor.

## Coaching

- Check `lib/coach/coachEligibility.ts` and its eligibility lists and variation groups before enabling coaching for a puzzle. Only server code using `service_role` may access `guest_coach_usage`.
- Coach personas are fictional. Keep real players' names, biographies and identities out of prompts, personas and IDs. Omit national flags. Factual references elsewhere must avoid implied endorsement.
- For prompt or persona changes, add a behavioral case in `evals/coach/cases.ts`. Run `mise exec -- npm run eval:coach` for a dry run. See `evals/README.md` for live grading.
- `COACH_MAX_TOKENS` covers reasoning and the visible answer. Keep it configurable. When `COACH_THINKING` is unset, `resolveThinking` in `lib/coach/coachProvider.ts` disables thinking on api.deepseek.com and omits the setting on other hosts.
- In `lib/coach/coachStreamHandler.ts`, refund at most once, and only if no visible content was delivered. An empty stream ends with `empty_reply`. A disconnect after delivery earns no refund.

## Routing, errors and rendering

- Keep pages under `app/[locale]/` and build links with `localePath()` from `lib/i18n/localePath.ts`. Keep all four locales in `content/messages/` in sync. Run `mise exec -- npm run validate:messages` before committing.
- Use `createApiResponse` in `lib/apiHeaders.ts` with a short, stable error code. It logs handled 5xx failures and schedules the PostHog `api_server_error` event. Keep raw error messages out of responses.
- Use `getClientIP` and `getClientCountry` from `lib/clientIp.ts`. Only trust `CF-Connecting-IP` from a verified Cloudflare peer. Give rate-limited tests distinct `x-forwarded-for` values with `nextTestIp()` in `tests/api/coach.test.ts`. Production requests need `UPSTASH_REDIS_*` even when the build succeeds without it.
- Keep `app/[locale]/loading.tsx` absent. Flushing before `notFound()` can turn a 404 into a 200. Set the 404 title in `app/[locale]/not-found.tsx`.
- The layout applies `%s — go-daily` to child titles. Omit that suffix in child metadata. The home page supplies its own title.
- For `next/og`, layer gradients on the wrapper background and avoid `z-index`. Keep root OG and Twitter images on the `nodejs` runtime so they prerender.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
