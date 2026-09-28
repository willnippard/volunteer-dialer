-- Membership lookup for the door screen.
--
-- Deliberately a bare list of Qomon ids rather than a column on
-- event_contacts. Membership is maintained somewhere else entirely and changes
-- on its own schedule, so refreshing it should never mean touching the roster,
-- and a roster re-import should never silently drop or stale it. The two are
-- joined at read time instead.
--
-- Nobody outside this list is treated as a member; an empty table simply means
-- no badges, which is the honest answer when the list hasn't been loaded.
create table public.event_members (
  qomon_id bigint primary key,
  created_at timestamptz not null default now()
);

alter table public.event_members enable row level security;
revoke all on table public.event_members from anon, authenticated;

-- Adds is_member to the door search. Rewritten in full (create or replace
-- cannot change a function's return type, hence the drop) -- the body is
-- otherwise unchanged from 20260927000000.
drop function if exists public.event_contact_search(text, text[], int);

create function public.event_contact_search(
  p_event_key text,
  p_tokens text[],
  p_limit int
)
returns table (
  id uuid,
  qomon_id bigint,
  first_name text,
  last_name text,
  city text,
  membership_status text,
  registered boolean,
  is_member boolean,
  checked_in_at timestamptz,
  checked_in_by text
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
