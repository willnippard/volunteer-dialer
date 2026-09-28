-- Door check-in for a single event.
--
-- Deliberately separate from public.contacts: that table is campaign-scoped
-- and carries dialer semantics (claimed_by, contacted, claim_next_contact),
-- and a door roster shares none of them. Keeping them apart means an event
-- night cannot disturb a live phone canvass.
--
-- The roster is seeded from a Qomon CSV export rather than the API: the host
-- the app talks to (incoming.qomon.app) exposes no contact read endpoint, so
-- there is nothing to poll. Walk-ins are typed in at the door and pushed to
-- Qomon afterwards.
create table public.event_contacts (
  id uuid primary key default gen_random_uuid(),
  -- Null for a walk-in who has no Qomon contact yet. Postgres allows many
  -- nulls under a unique constraint, so this still keeps imported rows unique.
  qomon_id bigint,
  first_name text not null,
  last_name text not null,
  email text,
  mobile_e164 text,
  city text,
  membership_status text,
  -- True once the contact is known to be on the event's registrant list. No
  -- registrant tag existed in Qomon when this shipped, so every imported row
  -- starts false and no-show counts stay honest rather than inventing data.
  registered boolean not null default false,
  source text not null default 'import',
  -- Accent-folded, lowercased, space-delimited name tokens, written by the
  -- app (see normalizeSearchQuery). Precomputed because unaccent() is not
  -- immutable and so cannot back a generated column.
  search_text text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint event_contacts_qomon_id_key unique (qomon_id),
  constraint event_contacts_source_check check (source in ('import', 'walk_in')),
  constraint event_contacts_first_name_not_blank check (length(btrim(first_name)) > 0),
  constraint event_contacts_last_name_not_blank check (length(btrim(last_name)) > 0),
  -- A walk-in must be reachable or it can never become a Qomon contact.
  constraint event_contacts_walk_in_reachable check (
    source <> 'walk_in' or email is not null or mobile_e164 is not null
  )
);

create index event_contacts_search_idx on public.event_contacts (search_text);
create index event_contacts_registered_idx on public.event_contacts (registered)
  where registered = true;

create trigger event_contacts_set_updated_at
before update on public.event_contacts
for each row execute function public.set_updated_at();

alter table public.event_contacts enable row level security;
revoke all on table public.event_contacts from anon, authenticated;

-- One row per person per event. The unique constraint below is the whole
-- idempotency story: a door device retrying a batch over flaky wifi re-sends
-- the same people, and "already checked in" must be a no-op, not a duplicate
-- or an error. No separate dedupe token is needed.
create table public.event_check_ins (
  id uuid primary key default gen_random_uuid(),
  event_key text not null,
  event_contact_id uuid not null references public.event_contacts (id) on delete cascade,
  checked_in_by text not null,
  checked_in_at timestamptz not null default now(),
  -- Qomon push state. A failure here never blocks the door; the row simply
  -- stays unsynced and is retried, mirroring qomon_sync_log's approach.
  qomon_synced_at timestamptz,
  qomon_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint event_check_ins_once_per_event unique (event_key, event_contact_id),
  constraint event_check_ins_checked_in_by_not_blank check (length(btrim(checked_in_by)) > 0)
);

create index event_check_ins_pending_sync_idx on public.event_check_ins (event_key)
  where qomon_synced_at is null;

create trigger event_check_ins_set_updated_at
before update on public.event_check_ins
for each row execute function public.set_updated_at();

alter table public.event_check_ins enable row level security;
revoke all on table public.event_check_ins from anon, authenticated;

-- Door search. Every token must prefix-match some word in the contact's name,
-- which is why search_text is stored space-delimited and space-padded: the
-- pattern '% <token>%' then means "a word starting with <token>" and the first
-- word is reachable too. Tokens arrive already folded to [a-z0-9] by
-- normalizeSearchQuery, so there is nothing to escape here.
--
-- A function rather than PostgREST filters because the check-in state comes
-- from a left join and the token list is variable-length.
create or replace function public.event_contact_search(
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

-- Returns only the rows it actually inserted. A door device retrying a batch
-- re-sends people who are already checked in; those conflict away silently and
-- simply don't come back, which is how the caller tells new from repeat without
-- a second query and without ever erroring at the door.
create or replace function public.event_check_in(
  p_event_key text,
  p_contact_ids uuid[],
  p_staff_name text
)
returns table (event_contact_id uuid)
language sql
security definer
set search_path = public
as $$
  insert into public.event_check_ins (event_key, event_contact_id, checked_in_by)
  select p_event_key, unnest(p_contact_ids), btrim(p_staff_name)
  on conflict (event_key, event_contact_id) do nothing
  returning public.event_check_ins.event_contact_id;
$$;

revoke all on function public.event_check_in(text, uuid[], text) from public;
grant execute on function public.event_check_in(text, uuid[], text) to service_role;

create or replace function public.event_pending_qomon_pushes(p_event_key text)
returns table (
  check_in_id uuid,
  qomon_id bigint,
  checked_in_by text,
  checked_in_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select ci.id, c.qomon_id, ci.checked_in_by, ci.checked_in_at
  from public.event_check_ins ci
  join public.event_contacts c on c.id = ci.event_contact_id
  where ci.event_key = p_event_key
    and ci.qomon_synced_at is null
  order by ci.checked_in_at;
$$;

revoke all on function public.event_pending_qomon_pushes(text) from public;
grant execute on function public.event_pending_qomon_pushes(text) to service_role;

-- Header numbers for the door screen. registered stays 0 until a registrant
-- tag exists in Qomon, so no_shows reports 0 rather than inventing absences.
create or replace function public.event_check_in_stats(p_event_key text)
returns table (checked_in bigint, registered bigint, no_shows bigint, pending_sync bigint)
language sql
stable
security definer
set search_path = public
as $$
  select
    (select count(*) from public.event_check_ins
      where event_key = p_event_key) as checked_in,
    (select count(*) from public.event_contacts
      where registered) as registered,
    (select count(*) from public.event_contacts c
      where c.registered
        and not exists (
          select 1 from public.event_check_ins ci
          where ci.event_contact_id = c.id and ci.event_key = p_event_key
        )) as no_shows,
    (select count(*) from public.event_check_ins
      where event_key = p_event_key and qomon_synced_at is null) as pending_sync;
$$;

revoke all on function public.event_check_in_stats(text) from public;
grant execute on function public.event_check_in_stats(text) to service_role;
