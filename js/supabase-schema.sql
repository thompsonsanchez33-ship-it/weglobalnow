-- Isbank Global: run once in Supabase Dashboard -> SQL Editor -> New query -> Run.
-- One row per client account, so accounts created on any device show up in the Admin Console.
create table if not exists public.isbank_accounts (
  id text primary key,
  email text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists isbank_accounts_email_idx on public.isbank_accounts (lower(email));

-- Shared bank-wide data (loans, cards, email outbox, admin settings).
create table if not exists public.app_snapshots (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

grant select, insert, update, delete on public.isbank_accounts to anon, authenticated;
grant select, insert, update, delete on public.app_snapshots to anon, authenticated;
grant all on public.isbank_accounts to service_role;
grant all on public.app_snapshots to service_role;

alter table public.isbank_accounts enable row level security;
alter table public.app_snapshots enable row level security;

drop policy if exists "isbank public access" on public.isbank_accounts;
create policy "isbank public access" on public.isbank_accounts
  for all to anon, authenticated using (true) with check (true);

drop policy if exists "isbank public access" on public.app_snapshots;
create policy "isbank public access" on public.app_snapshots
  for all to anon, authenticated using (true) with check (true);

notify pgrst, 'reload schema';
