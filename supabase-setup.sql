-- Fast Facts cloud saving. Paste this whole thing into Supabase: SQL Editor -> New query -> Run.
-- One row per family code. Nobody can read the table directly; the app can only
-- save or load a row when it knows the long random family code.

create table if not exists public.family_progress (
  code text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.family_progress enable row level security;
-- No policies on purpose: direct reads and writes are blocked for everyone using the public key.

create or replace function public.save_progress(p_code text, p_data jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into family_progress (code, data, updated_at)
  select p_code, p_data, now()
  where length(p_code) >= 20 and pg_column_size(p_data) < 2000000
  on conflict (code) do update set data = excluded.data, updated_at = now();
$$;

create or replace function public.get_progress(p_code text)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select data from family_progress where code = p_code;
$$;

revoke all on function public.save_progress(text, jsonb) from public;
revoke all on function public.get_progress(text) from public;
grant execute on function public.save_progress(text, jsonb) to anon;
grant execute on function public.get_progress(text) to anon;
