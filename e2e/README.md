# End-to-end tests

Playwright specs that drive a real browser against a production build
(`next build` + `next start`), covering what unit tests cannot: the locale
redirect in `proxy.ts`, board interaction on a canvas, response status codes,
and the security headers from `next.config.ts`.

```bash
npm run build          # the specs run against a production build
npm run test:e2e       # headless
npm run test:e2e:ui    # Playwright's watch UI
```

The runner starts Next on `127.0.0.1:3100` and a local Redis REST fixture on
the next port. Set `E2E_PORT` to change this pair. The fixture returns an
allowed request without storing keys or payloads. Next uses an ephemeral
signing key, so the tests exercise the real judgment and reveal handlers.
The fixture does not test a hosted limiter. Setting `E2E_BASE_URL` skips
both local servers.

The mobile study test follows the film's puzzle from a mistake to a capture,
undo, comparison, retry and review. It also checks one approved reply and
intercepts coach usage to verify when the panel loads. With local storage
blocked, a guest can study the position until a reload clears the attempt. Set
`PUZZLE_SNAPSHOTS=1` to keep phone screenshots of the signed-out flow in
`test-results/`. The share tests check both social image tags and fetch the
PNG from the server under test.

## Credentials: placeholders, not real keys

Nothing here talks to a real service, but the variables still have to be
present. The two layers disagree about missing Supabase env: `proxy.ts`
short-circuits to anonymous (deliberately, for local bring-up), while the
page-level `createClient()` throws — so `/today` and `/result` would render
their error boundary instead of a board. `playwright.config.ts` therefore
starts the server with placeholder values and a loopback Supabase URL.

One caveat the placeholders cannot cover: `NEXT_PUBLIC_*` is inlined at
build time, so a build made while `.env.local` was present has the real
Supabase URL baked into it and will reach the real project no matter what
the server is started with. Specs must not assert on anything that turns on
which backend answered — assert the invariant instead (see the health spec).

The runner also refuses to reuse an already-running server. One started by
hand picks up `.env.local` and its real Supabase keys, and a suite that
passes against those while failing in CI is worse than no suite.

## What is deliberately not covered here

The monetization chain — sign-up, device registration, coach quota, Stripe
checkout, the webhook, and the entitlement it unlocks — needs live test-mode
credentials, and is covered today only by unit tests against mocked clients
(`tests/api/stripeWebhook.test.ts`, `tests/api/coach.test.ts`,
`tests/api/authDevice.test.ts`).

Wiring it up needs, in the CI environment:

- a Supabase test project (`NEXT_PUBLIC_SUPABASE_URL`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) that can be
  reset between runs,
- Stripe test-mode keys and price ids, plus `stripe listen` (or a forwarded
  webhook secret) so `checkout.session.completed` actually arrives,
- `PUZZLE_REVEAL_SECRET` and `DEEPSEEK_API_KEY`, or a stub upstream for the
  coach so runs cost nothing.

Until those exist, prefer adding to the mocked API suites rather than writing
specs here that would be skipped in CI and rot.
