-- One checkout per account, shared across tabs, billing intervals and servers.
-- Only the service role may see session IDs. Never persist checkout URLs.
create table if not exists public.stripe_checkout_attempts (
  user_id uuid primary key references auth.users(id) on delete restrict,
  attempt_id uuid not null default gen_random_uuid(),
  price_id text not null,
  session_id text unique,
  created_at timestamptz not null default now()
);
alter table public.stripe_checkout_attempts enable row level security;
revoke all on public.stripe_checkout_attempts from public, anon, authenticated;
grant select, insert, update, delete on public.stripe_checkout_attempts to service_role;
