-- Run this in the Supabase SQL Editor BEFORE the next deploy.
-- Both migrations at once; one transaction, safe to abort.
begin;

-- 1. Walk-in notes.
alter table public.event_contacts
  add column if not exists notes text;

-- 2. Membership lookup: a bare list of Qomon ids, joined at read time so that
--    refreshing it never touches the roster and vice versa.
create table if not exists public.event_members (
  qomon_id bigint primary key,
  created_at timestamptz not null default now()
);
alter table public.event_members enable row level security;
revoke all on table public.event_members from anon, authenticated;

-- 3. Door search gains is_member. Dropped and recreated because create or
--    replace cannot change a function's return type.
drop function if exists public.event_contact_search(text, text[], int);

create function public.event_contact_search(
  p_event_key text,
  p_tokens text[],
  p_limit int
)
returns table (
  id uuid, qomon_id bigint, first_name text, last_name text, city text,
  membership_status text, registered boolean, is_member boolean,
  checked_in_at timestamptz, checked_in_by text
)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.qomon_id, c.first_name, c.last_name, c.city,
         c.membership_status, c.registered,
         exists (select 1 from public.event_members m where m.qomon_id = c.qomon_id) as is_member,
         ci.checked_in_at, ci.checked_in_by
  from public.event_contacts c
  left join public.event_check_ins ci
    on ci.event_contact_id = c.id and ci.event_key = p_event_key
  where coalesce(
    (select bool_and(c.search_text like '% ' || t || '%') from unnest(p_tokens) as t),
    false
  )
  order by c.last_name, c.first_name
  limit p_limit;
$$;

revoke all on function public.event_contact_search(text, text[], int) from public;
grant execute on function public.event_contact_search(text, text[], int) to service_role;

-- Keep migrate.ts's history in step, since these are applied by hand.
insert into public.schema_migrations (version) values
  ('20260928000000_add_event_contact_notes.sql'),
  ('20260928010000_add_event_members.sql')
  on conflict (version) do nothing;

commit;

select 'notes column' as check, count(*)::text as result
  from information_schema.columns
  where table_schema='public' and table_name='event_contacts' and column_name='notes'
union all
select 'event_members table', count(*)::text
  from information_schema.tables
  where table_schema='public' and table_name='event_members';
