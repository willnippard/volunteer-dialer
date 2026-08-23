create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null,
  volunteer_password_hash text not null,
  call_script text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint campaigns_slug_key unique (slug),
  constraint campaigns_name_not_blank check (length(btrim(name)) > 0),
  constraint campaigns_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

create trigger campaigns_set_updated_at
before update on public.campaigns
for each row execute function public.set_updated_at();

alter table public.campaigns enable row level security;
revoke all on table public.campaigns from anon, authenticated;

create table public.campaign_owners (
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  admin_id uuid not null references public.admins(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (campaign_id, admin_id)
);

alter table public.campaign_owners enable row level security;
revoke all on table public.campaign_owners from anon, authenticated;

alter table public.admins add column is_super_admin boolean not null default false;

-- contacts: campaign scoping (nullable during the transition — see the
-- follow-up migration that adds NOT NULL after the one-time backfill script
-- has assigned every existing row to a campaign).
alter table public.contacts add column campaign_id uuid references public.campaigns(id);

drop index if exists public.contacts_available_idx;
create index contacts_available_idx on public.contacts (campaign_id, contacted) where contacted = false;

drop function if exists public.claim_next_contact(text);

create or replace function public.claim_next_contact(
  p_campaign_id uuid,
  p_volunteer_name text
)
returns public.contacts
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed public.contacts;
begin
  update public.contacts
  set contacted = true,
      contacted_at = now(),
      claimed_by = btrim(p_volunteer_name),
      claimed_at = now(),
      updated_at = now()
  where id = (
    select id from public.contacts
    where campaign_id = p_campaign_id
      and contacted = false
    order by random()
    limit 1
    for update skip locked
  )
  returning * into claimed;

  return claimed;
end;
$$;

revoke all on function public.claim_next_contact(uuid, text) from public;
grant execute on function public.claim_next_contact(uuid, text) to service_role;

-- call_audit: campaign scoping (nullable during the transition)
alter table public.call_audit add column campaign_id uuid references public.campaigns(id);

drop function if exists public.reserve_call_session(uuid, text, uuid, uuid, integer);

create or replace function public.reserve_call_session(
  p_user_id uuid,
  p_volunteer_name text,
  p_contact_id uuid,
  p_campaign_id uuid,
  p_idempotency_key uuid,
  p_global_call_limit integer default 30
)
returns public.call_audit
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.call_audit;
  active_count integer;
  created public.call_audit;
  new_id uuid := gen_random_uuid();
  v_destination_e164 text;
  v_contact_campaign_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('volunteer-dialer-active-calls'));

  update public.call_audit
  set status = 'failed',
      ended_at = coalesce(ended_at, now()),
      failure_code = coalesce(failure_code, 'STALE_SESSION'),
      updated_at = now()
  where status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled')
    and created_at < now() - interval '2 hours';

  select * into existing
  from public.call_audit
  where user_id = p_user_id and idempotency_key = p_idempotency_key;

  if found then
    return existing;
  end if;

  if exists (
    select 1 from public.call_audit
    where user_id = p_user_id
      and status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled')
  ) then
    raise exception using errcode = 'P0001', message = 'USER_ALREADY_ACTIVE';
  end if;

  select count(*) into active_count
  from public.call_audit
  where status not in ('completed', 'busy', 'no_answer', 'failed', 'canceled');

  if p_global_call_limit < 1 then
    raise exception using errcode = 'P0001', message = 'INVALID_GLOBAL_CALL_LIMIT';
  end if;

  if active_count >= p_global_call_limit then
    raise exception using errcode = 'P0001', message = 'GLOBAL_CALL_LIMIT';
  end if;

  select phone_e164, campaign_id into v_destination_e164, v_contact_campaign_id
  from public.contacts
  where id = p_contact_id;

  if v_destination_e164 is null then
    raise exception using errcode = 'P0001', message = 'CONTACT_NOT_FOUND';
  end if;

  if v_contact_campaign_id is distinct from p_campaign_id then
    raise exception using errcode = 'P0001', message = 'CONTACT_CAMPAIGN_MISMATCH';
  end if;

  insert into public.call_audit (
    id,
    user_id,
    volunteer_name,
    contact_id,
    campaign_id,
    destination_e164,
    conference_name,
    idempotency_key
  ) values (
    new_id,
    p_user_id,
    btrim(p_volunteer_name),
    p_contact_id,
    p_campaign_id,
    v_destination_e164,
    'call_' || replace(new_id::text, '-', ''),
    p_idempotency_key
  ) returning * into created;

  return created;
end;
$$;

revoke all on function public.reserve_call_session(uuid, text, uuid, uuid, uuid, integer) from public;
grant execute on function public.reserve_call_session(uuid, text, uuid, uuid, uuid, integer) to service_role;

-- contact_interactions: campaign scoping (nullable during the transition).
-- Stamped from the referenced contact by trigger rather than trusted from
-- the app layer, so it's always correct regardless of what the repository
-- passes.
alter table public.contact_interactions add column campaign_id uuid references public.campaigns(id);

create or replace function public.set_contact_interaction_campaign_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  select campaign_id into new.campaign_id from public.contacts where id = new.contact_id;
  return new;
end;
$$;

create trigger contact_interactions_set_campaign_id
before insert on public.contact_interactions
for each row execute function public.set_contact_interaction_campaign_id();
