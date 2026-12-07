-- Organizations, part A: additive only. Everything here is safe to apply while
-- the previous release is still serving traffic -- new tables, nullable
-- columns, and org-aware SQL functions created alongside the old ones. The
-- follow-up migration (part B) makes the new columns required and drops what
-- the old release needed, once the backfill has run and the new code is live.

create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------
-- organizations
-- ---------------------------------------------------------------------------

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null,
  -- *_enc columns hold AES-256-GCM ciphertext written by
  -- src/lib/organizations/secrets.ts; the database never sees plaintext.
  qomon_api_key_enc text,
  qomon_base_url text,
  twilio_account_sid text,
  twilio_auth_token_enc text,
  twilio_api_key_sid text,
  twilio_api_key_secret_enc text,
  twilio_twiml_app_sid text,
  twilio_phone_number text,
  -- The organization the pre-organizations data was moved into. Only it falls
  -- back to the deployment's env credentials for anything left unset here.
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint organizations_slug_key unique (slug),
  constraint organizations_name_not_blank check (length(btrim(name)) > 0),
  constraint organizations_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint organizations_twilio_phone_e164 check (
    twilio_phone_number is null or twilio_phone_number ~ '^[+][1-9][0-9]{6,14}$'
  )
);

create unique index organizations_one_default on public.organizations (is_default) where is_default;

create trigger organizations_set_updated_at
before update on public.organizations
for each row execute function public.set_updated_at();

alter table public.organizations enable row level security;
revoke all on table public.organizations from anon, authenticated;

-- ---------------------------------------------------------------------------
-- staff (the admins table) and their memberships
-- ---------------------------------------------------------------------------

-- Set when an org admin creates the account with a temporary password; the
-- staff member is sent to change it before anything else.
alter table public.admins add column must_change_password boolean not null default false;

create table public.org_memberships (
  staff_id uuid not null references public.admins(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  role text not null,
  texting_access boolean not null default false,
  texting_send boolean not null default false,
  phonebank_settings boolean not null default false,
  phonebank_launch boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (staff_id, org_id),
  constraint org_memberships_role_check check (role in ('org_admin', 'organizer'))
);

create index org_memberships_org_idx on public.org_memberships (org_id);

create trigger org_memberships_set_updated_at
before update on public.org_memberships
for each row execute function public.set_updated_at();

alter table public.org_memberships enable row level security;
revoke all on table public.org_memberships from anon, authenticated;

-- ---------------------------------------------------------------------------
-- campaigns
-- ---------------------------------------------------------------------------

alter table public.campaigns add column org_id uuid references public.organizations(id);
alter table public.campaigns add column require_roster boolean not null default false;
create index campaigns_org_idx on public.campaigns (org_id);

-- ---------------------------------------------------------------------------
-- volunteers and campaign rosters
-- ---------------------------------------------------------------------------

create table public.volunteers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- Trimmed with internal whitespace collapsed, original casing.
  display_name text not null,
  -- Trimmed, whitespace collapsed, accents stripped, lowercased. Computed in
  -- src/lib/volunteers/name.ts and stored, never derived here, so there is a
  -- single implementation of the rule.
  name_key text not null,
  -- Non-null makes this row an alias: signing in with its name resolves to
  -- the target. Merges keep chains one hop long.
  merged_into_id uuid references public.volunteers(id),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  constraint volunteers_org_name_key unique (org_id, name_key),
  constraint volunteers_display_name_not_blank check (length(btrim(display_name)) > 0),
  constraint volunteers_name_key_not_blank check (length(name_key) > 0),
  constraint volunteers_not_merged_into_self check (merged_into_id is distinct from id)
);

create index volunteers_name_key_trgm on public.volunteers using gin (name_key extensions.gin_trgm_ops);
create index volunteers_merged_into_idx on public.volunteers (merged_into_id) where merged_into_id is not null;

alter table public.volunteers enable row level security;
revoke all on table public.volunteers from anon, authenticated;

create table public.campaign_volunteers (
  campaign_id uuid not null references public.campaigns(id) on delete cascade,
  volunteer_id uuid not null references public.volunteers(id) on delete cascade,
  added_at timestamptz not null default now(),
  -- Null when the volunteer's own sign-in to an open campaign added them.
  added_by_staff_id uuid references public.admins(id) on delete set null,
  primary key (campaign_id, volunteer_id)
);

create index campaign_volunteers_volunteer_idx on public.campaign_volunteers (volunteer_id);

alter table public.campaign_volunteers enable row level security;
revoke all on table public.campaign_volunteers from anon, authenticated;

-- ---------------------------------------------------------------------------
-- tenant columns on existing tables
-- ---------------------------------------------------------------------------

alter table public.contacts add column claimed_by_volunteer_id uuid references public.volunteers(id);

alter table public.call_audit add column org_id uuid references public.organizations(id);
alter table public.call_audit add column volunteer_id uuid references public.volunteers(id);
alter table public.call_audit add column price numeric(10, 4);
alter table public.call_audit add column price_unit text;
create index call_audit_org_idx on public.call_audit (org_id);

alter table public.contact_interactions add column org_id uuid references public.organizations(id);
alter table public.contact_interactions add column volunteer_id uuid references public.volunteers(id);
create index contact_interactions_org_idx on public.contact_interactions (org_id);

alter table public.qomon_support_levels add column org_id uuid references public.organizations(id);
alter table public.qomon_interaction_tags add column org_id uuid references public.organizations(id);
-- Alongside the old single-column keys, which the previous release's upserts
-- still target; part B drops those.
create unique index qomon_support_levels_org_option_key on public.qomon_support_levels (org_id, qomon_option_id);
create unique index qomon_interaction_tags_org_label_key on public.qomon_interaction_tags (org_id, label);

alter table public.event_contacts add column org_id uuid references public.organizations(id);
alter table public.event_check_ins add column org_id uuid references public.organizations(id);
alter table public.event_members add column org_id uuid references public.organizations(id);

-- org_id on calls and interactions is stamped from the campaign by trigger
-- rather than trusted from the app, the same way contact_interactions
-- .campaign_id already is. That also covers rows the previous release writes
-- between this migration and the new code going live, once campaigns have an
-- org_id.
create or replace function public.set_contact_interaction_campaign_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  select campaign_id into new.campaign_id from public.contacts where id = new.contact_id;
  select org_id into new.org_id from public.campaigns where id = new.campaign_id;
  return new;
end;
$$;

create or replace function public.set_call_audit_org_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  select org_id into new.org_id from public.campaigns where id = new.campaign_id;
  return new;
end;
$$;

create trigger call_audit_set_org_id
before insert on public.call_audit
for each row execute function public.set_call_audit_org_id();

-- ---------------------------------------------------------------------------
-- org-aware functions, created alongside the old signatures
-- ---------------------------------------------------------------------------

-- Same queue logic as claim_next_contact(uuid, text), plus an organization
-- check and the claiming volunteer's id.
create or replace function public.claim_next_contact(
  p_org_id uuid,
  p_campaign_id uuid,
  p_volunteer_id uuid,
  p_volunteer_name text
)
returns public.contacts
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed public.contacts;
  v_campaign_org_id uuid;
  v_prioritize_donors boolean;
  v_deprioritize_members boolean;
  v_repeat_contacts boolean;
begin
  select org_id,
         coalesce(prioritize_donors, false),
         coalesce(deprioritize_members, false),
         coalesce(repeat_contacts, false)
    into v_campaign_org_id, v_prioritize_donors, v_deprioritize_members, v_repeat_contacts
  from public.campaigns
  where id = p_campaign_id;

  if v_campaign_org_id is distinct from p_org_id then
    raise exception using errcode = 'P0001', message = 'CAMPAIGN_ORG_MISMATCH';
  end if;

  if not exists (select 1 from public.volunteers where id = p_volunteer_id and org_id = p_org_id) then
    raise exception using errcode = 'P0001', message = 'VOLUNTEER_ORG_MISMATCH';
  end if;

  v_prioritize_donors := coalesce(v_prioritize_donors, false);
  v_deprioritize_members := coalesce(v_deprioritize_members, false);
  v_repeat_contacts := coalesce(v_repeat_contacts, false);

  -- See claim_next_contact(uuid, text) for why the repeating branch is a
  -- separate statement.
  if v_repeat_contacts then
    update public.contacts
    set contacted = false,
        contacted_at = null,
        claimed_by = btrim(p_volunteer_name),
        claimed_by_volunteer_id = p_volunteer_id,
        claimed_at = now(),
        updated_at = now()
    where id = (
      select id from public.contacts
      where campaign_id = p_campaign_id
      order by random()
      limit 1
      for update skip locked
    )
    returning * into claimed;

    return claimed;
  end if;

  update public.contacts
  set contacted = true,
      contacted_at = now(),
      claimed_by = btrim(p_volunteer_name),
      claimed_by_volunteer_id = p_volunteer_id,
      claimed_at = now(),
      updated_at = now()
  where id = (
    select id from public.contacts
    where campaign_id = p_campaign_id
      and contacted = false
    order by (v_prioritize_donors and (tags && array['Donor - Medium', 'Donor - Small']::text[])) desc,
             (v_deprioritize_members
               and coalesce(member_status like 'Current%' or member_status like 'New%', false)) asc,
             random()
    limit 1
    for update skip locked
  )
  returning * into claimed;

  return claimed;
end;
$$;

revoke all on function public.claim_next_contact(uuid, uuid, uuid, text) from public;
grant execute on function public.claim_next_contact(uuid, uuid, uuid, text) to service_role;

-- Same reservation logic as reserve_call_session(uuid, text, uuid, uuid, uuid,
-- integer), plus an organization check and the calling volunteer's id. The
-- concurrency cap stays global across organizations.
create or replace function public.reserve_call_session(
  p_org_id uuid,
  p_user_id uuid,
  p_volunteer_id uuid,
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
  if not exists (select 1 from public.campaigns where id = p_campaign_id and org_id = p_org_id) then
    raise exception using errcode = 'P0001', message = 'CAMPAIGN_ORG_MISMATCH';
  end if;

  if not exists (select 1 from public.volunteers where id = p_volunteer_id and org_id = p_org_id) then
    raise exception using errcode = 'P0001', message = 'VOLUNTEER_ORG_MISMATCH';
  end if;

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
    volunteer_id,
    volunteer_name,
    contact_id,
    campaign_id,
    destination_e164,
    conference_name,
    idempotency_key
  ) values (
    new_id,
    p_user_id,
    p_volunteer_id,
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

revoke all on function public.reserve_call_session(uuid, uuid, uuid, text, uuid, uuid, uuid, integer) from public;
grant execute on function public.reserve_call_session(uuid, uuid, uuid, text, uuid, uuid, uuid, integer) to service_role;

-- Per-organization variant of qomon_unsynced_interactions(integer, integer):
-- each organization syncs with its own Qomon key, so the retry run asks once
-- per organization.
create or replace function public.qomon_unsynced_interactions(
  p_org_id uuid,
  p_limit integer,
  p_max_attempts integer
)
returns table (contact_interaction_id uuid, needs_interaction boolean, needs_support_level boolean)
language sql
stable
security definer
set search_path = public
as $$
  with attempts as (
    select l.contact_interaction_id, l.target,
           bool_or(l.success) as succeeded,
           count(*) filter (where not l.success) as failures
    from public.qomon_sync_log l
    group by l.contact_interaction_id, l.target
  ),
  candidates as (
    select ci.id, ci.created_at,
      (not coalesce(ai.succeeded, false) and coalesce(ai.failures, 0) < p_max_attempts) as needs_interaction,
      (ci.support_level is not null
        and not coalesce(asl.succeeded, false)
        and coalesce(asl.failures, 0) < p_max_attempts) as needs_support_level
    from public.contact_interactions ci
    join public.campaigns c on c.id = ci.campaign_id and c.sync_to_qomon and c.org_id = p_org_id
    left join attempts ai on ai.contact_interaction_id = ci.id and ai.target = 'interaction'
    left join attempts asl on asl.contact_interaction_id = ci.id and asl.target = 'support_level'
  )
  select id, needs_interaction, needs_support_level
  from candidates
  where needs_interaction or needs_support_level
  order by created_at
  limit p_limit;
$$;

revoke all on function public.qomon_unsynced_interactions(uuid, integer, integer) from public;
grant execute on function public.qomon_unsynced_interactions(uuid, integer, integer) to service_role;

-- Name suggestions at sign-in. A name scores by the better of plain trigram
-- similarity and word similarity, so a partial name -- "sam" for "Sam Lee",
-- "tremblay" for "Zoe Tremblay" -- still finds its match, which similarity
-- alone scores too low. Open campaigns draw from the whole organization above
-- a 0.45 floor, roster members first; roster campaigns return the closest
-- roster members whatever their score. Aliases are never suggested -- their
-- target is.
create or replace function public.suggest_volunteers(
  p_org_id uuid,
  p_campaign_id uuid,
  p_name_key text,
  p_roster_only boolean,
  p_limit integer
)
returns table (volunteer_id uuid, display_name text, score real, on_roster boolean)
language sql
stable
security definer
set search_path = public, extensions
as $$
  with scored as (
    select v.id,
           v.display_name,
           greatest(
             extensions.similarity(v.name_key, p_name_key),
             extensions.word_similarity(p_name_key, v.name_key)
           ) as score,
           (cv.volunteer_id is not null) as on_roster
    from public.volunteers v
    left join public.campaign_volunteers cv
      on cv.volunteer_id = v.id and cv.campaign_id = p_campaign_id
    where v.org_id = p_org_id
      and v.merged_into_id is null
  )
  select id, display_name, score, on_roster
  from scored
  where (p_roster_only and on_roster) or (not p_roster_only and score >= 0.45)
  order by on_roster desc, score desc, display_name
  limit p_limit;
$$;

revoke all on function public.suggest_volunteers(uuid, uuid, text, boolean, integer) from public;
grant execute on function public.suggest_volunteers(uuid, uuid, text, boolean, integer) to service_role;

-- Folds one volunteer into another in a single transaction: history moves
-- to the kept volunteer, rows already merged into the source are re-pointed
-- so alias chains stay one hop, roster places carry over, and the source
-- stays behind as an alias so its spelling keeps resolving.
create or replace function public.merge_volunteers(
  p_org_id uuid,
  p_source_id uuid,
  p_target_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_source_id = p_target_id then
    raise exception using errcode = 'P0001', message = 'MERGE_SAME_VOLUNTEER';
  end if;

  if not exists (
    select 1 from public.volunteers
    where id = p_target_id and org_id = p_org_id and merged_into_id is null
  ) then
    raise exception using errcode = 'P0001', message = 'MERGE_TARGET_INVALID';
  end if;

  if not exists (
    select 1 from public.volunteers
    where id = p_source_id and org_id = p_org_id and merged_into_id is null
  ) then
    raise exception using errcode = 'P0001', message = 'MERGE_SOURCE_INVALID';
  end if;

  update public.volunteers set merged_into_id = p_target_id where merged_into_id = p_source_id;
  update public.volunteers set merged_into_id = p_target_id where id = p_source_id;

  update public.call_audit set volunteer_id = p_target_id where volunteer_id = p_source_id;
  update public.contact_interactions set volunteer_id = p_target_id where volunteer_id = p_source_id;
  update public.contacts set claimed_by_volunteer_id = p_target_id where claimed_by_volunteer_id = p_source_id;

  insert into public.campaign_volunteers (campaign_id, volunteer_id, added_at, added_by_staff_id)
  select campaign_id, p_target_id, added_at, added_by_staff_id
  from public.campaign_volunteers
  where volunteer_id = p_source_id
  on conflict (campaign_id, volunteer_id) do nothing;

  delete from public.campaign_volunteers where volunteer_id = p_source_id;

  update public.volunteers
  set last_seen_at = greatest(
    last_seen_at,
    (select last_seen_at from public.volunteers where id = p_source_id)
  )
  where id = p_target_id;
end;
$$;

revoke all on function public.merge_volunteers(uuid, uuid, uuid) from public;
grant execute on function public.merge_volunteers(uuid, uuid, uuid) to service_role;

notify pgrst, 'reload schema';
