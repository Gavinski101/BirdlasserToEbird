-- Bird List Bridge: tables for the hotspot lookup (Edge Function "hotspots").
-- Save in the Supabase SQL editor as "Bird List Bridge 1 - Hotspot lookup tables". Safe to run more than once.
-- Only the Edge Function uses these; the app and its users can't read them.

-- eBird's hotspot list, fetched about once a week, so eBird is not asked for every user.
create table if not exists public.hotspot_cache (
  region text primary key,
  fetched_at timestamptz not null default now(),
  list jsonb not null
);

-- Lookups per day, to stop anyone from copying the whole list. "who" is a scrambled code that changes
-- every day, not an address; 'all' is the total. Positions are never saved.
create table if not exists public.hotspot_usage (
  day date not null,
  who text not null,
  n integer not null default 0,
  primary key (day, who)
);

alter table public.hotspot_cache enable row level security;
alter table public.hotspot_usage enable row level security;
revoke all on public.hotspot_cache, public.hotspot_usage from public, anon, authenticated;
grant select, insert, update, delete on public.hotspot_cache, public.hotspot_usage to service_role;

-- Counts the lookups and answers whether they are still within today's limits.
create or replace function public.hotspot_allow(p_who text, p_points integer, p_max_who integer, p_max_all integer)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
  mine integer;
  everyone integer;
begin
  delete from public.hotspot_usage where day < today;
  insert into public.hotspot_usage as u (day, who, n) values (today, p_who, p_points)
    on conflict (day, who) do update set n = least(u.n + excluded.n, 1000000) returning u.n into mine;
  if mine > p_max_who then return false; end if; -- does not use up the total for everyone else
  insert into public.hotspot_usage as u (day, who, n) values (today, 'all', p_points)
    on conflict (day, who) do update set n = least(u.n + excluded.n, 1000000) returning u.n into everyone;
  return everyone <= p_max_all;
end;
$$;

revoke all on function public.hotspot_allow(text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.hotspot_allow(text, integer, integer, integer) to service_role;
